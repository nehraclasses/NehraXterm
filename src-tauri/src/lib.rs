use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use ssh2::Session;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::Path;
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::thread;
use tauri::{AppHandle, Emitter, State};

struct PtySession {
    writer: Box<dyn Write + Send>,
    master: Box<dyn MasterPty + Send>,
    _child: Box<dyn Child + Send + Sync>,
}

struct SshConnection {
    session: Arc<Mutex<Session>>,
    stdin_tx: std::sync::mpsc::Sender<Vec<u8>>,
    resize_tx: std::sync::mpsc::Sender<(u32, u32)>,
}

struct AppState {
    pty_sessions: Arc<Mutex<HashMap<String, PtySession>>>,
    ssh_sessions: Arc<Mutex<HashMap<String, SshConnection>>>,
}

#[derive(serde::Serialize, Clone)]
struct TermOutputPayload {
    session_id: String,
    data: String,
}

#[derive(serde::Serialize, Clone)]
struct TermClosedPayload {
    session_id: String,
}

#[derive(serde::Serialize)]
struct ResourceStats {
    cpu: String,
    mem: String,
    disk: String,
    uptime: String,
}

#[tauri::command]
fn start_terminal(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    rows: u16,
    cols: u16,
    protocol: Option<String>,
    host: Option<String>,
    port: Option<String>,
    username: Option<String>,
    password: Option<String>,
    key_path: Option<String>,
) -> Result<(), String> {
    let proto = protocol.unwrap_or_else(|| "LOCAL".to_string());
    let target_host = host.unwrap_or_default();
    let target_user = username.unwrap_or_else(|| "root".to_string());

    // RDP: Native OS client launch
    if proto == "RDP" {
        let target_port = port.unwrap_or_else(|| "3389".to_string());
        let addr = format!("{}:{}", target_host, target_port);
        if cfg!(target_os = "windows") {
            Command::new("mstsc")
                .arg(format!("/v:{}", addr))
                .spawn()
                .map_err(|e| format!("Failed to launch mstsc: {}", e))?;
        } else {
            Command::new("xfreerdp")
                .arg(format!("/v:{}", addr))
                .arg(format!("/u:{}", target_user))
                .spawn()
                .map_err(|e| format!("Failed to launch xfreerdp: {}", e))?;
        }
        return Ok(());
    }

    // VNC: External viewer launch
    if proto == "VNC" {
        let target_port = port.unwrap_or_else(|| "5900".to_string());
        let addr = format!("{}:{}", target_host, target_port);
        Command::new("vncviewer")
            .arg(addr)
            .spawn()
            .map_err(|e| format!("Failed to launch vncviewer: {}", e))?;
        return Ok(());
    }

    // Native SSH / SFTP using ssh2 (one connection for Terminal + SFTP + Monitor)
    if proto == "SSH" || proto == "SFTP" {
        let target_port = port.unwrap_or_else(|| "22".to_string());
        let addr = format!("{}:{}", target_host, target_port);

        let tcp = TcpStream::connect(&addr)
            .map_err(|e| format!("TCP connect failed to {}: {}", addr, e))?;

        let mut sess = Session::new().map_err(|e| e.to_string())?;
        sess.set_tcp_stream(tcp);
        sess.handshake()
            .map_err(|e| format!("SSH handshake failed: {}", e))?;

        if let Some(kp) = key_path.filter(|s| !s.trim().is_empty()) {
            sess.userauth_pubkey_file(&target_user, None, Path::new(&kp), password.as_deref())
                .map_err(|e| format!("SSH key auth failed: {}", e))?;
        } else if let Some(pw) = password.filter(|s| !s.is_empty()) {
            sess.userauth_password(&target_user, &pw)
                .map_err(|e| format!("SSH password auth failed: {}", e))?;
        } else {
            return Err("Password or SSH key file is required for native SSH.".to_string());
        }

        if !sess.authenticated() {
            return Err("SSH authentication failed.".to_string());
        }

        let mut channel = sess.channel_session().map_err(|e| e.to_string())?;
        channel
            .request_pty("xterm-256color", None, Some((cols as u32, rows as u32, 0, 0)))
            .map_err(|e| e.to_string())?;
        channel.shell().map_err(|e| e.to_string())?;

        sess.set_blocking(false);

        let shared_sess = Arc::new(Mutex::new(sess));
        let term_sess = shared_sess.clone();
        let (stdin_tx, stdin_rx) = std::sync::mpsc::channel::<Vec<u8>>();
        let (resize_tx, resize_rx) = std::sync::mpsc::channel::<(u32, u32)>();

        state.ssh_sessions.lock().unwrap().insert(
            session_id.clone(),
            SshConnection {
                session: shared_sess,
                stdin_tx,
                resize_tx,
            },
        );

        let sid = session_id.clone();
        thread::spawn(move || {
            let mut buf = [0u8; 4096];
            loop {
                // Only touch the SSH channel when SFTP/Monitor is not holding the session lock
                if let Ok(_guard) = term_sess.try_lock() {
                    while let Ok((c, r)) = resize_rx.try_recv() {
                        let _ = channel.request_pty_size(c, r, None, None);
                    }

                    while let Ok(bytes) = stdin_rx.try_recv() {
                        let _ = channel.write_all(&bytes);
                        let _ = channel.flush();
                    }

                    match channel.read(&mut buf) {
                        Ok(0) => break,
                        Ok(n) => {
                            let data = String::from_utf8_lossy(&buf[..n]).to_string();
                            let _ = app.emit(
                                "term-output",
                                TermOutputPayload {
                                    session_id: sid.clone(),
                                    data,
                                },
                            );
                        }
                        Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                            if channel.eof() {
                                break;
                            }
                        }
                        Err(_) => break,
                    }
                }
                thread::sleep(std::time::Duration::from_millis(12));
            }
            let _ = app.emit("term-closed", TermClosedPayload { session_id: sid });
        });

        return Ok(());
    }

    // Local shell (PowerShell / Bash) or Telnet via portable-pty
    state.pty_sessions.lock().unwrap().remove(&session_id);
    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| e.to_string())?;

    let cmd = if proto == "TELNET" {
        let mut c = CommandBuilder::new("telnet");
        c.arg(target_host);
        c.arg(port.unwrap_or_else(|| "23".to_string()));
        c
    } else {
        let shell = if cfg!(target_os = "windows") {
            "powershell.exe"
        } else {
            "bash"
        };
        CommandBuilder::new(shell)
    };

    let child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;

    state.pty_sessions.lock().unwrap().insert(
        session_id.clone(),
        PtySession {
            writer,
            master: pair.master,
            _child: child,
        },
    );

    let sid = session_id.clone();
    thread::spawn(move || {
        let mut buf = [0u8; 4096];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    let data = String::from_utf8_lossy(&buf[..n]).to_string();
                    let _ = app.emit(
                        "term-output",
                        TermOutputPayload {
                            session_id: sid.clone(),
                            data,
                        },
                    );
                }
                Err(_) => break,
            }
        }
        let _ = app.emit("term-closed", TermClosedPayload { session_id: sid });
    });

    Ok(())
}

#[tauri::command]
fn write_terminal(
    state: State<'_, AppState>,
    session_id: String,
    data: String,
) -> Result<(), String> {
    if let Some(ssh) = state.ssh_sessions.lock().unwrap().get(&session_id) {
        let _ = ssh.stdin_tx.send(data.into_bytes());
        return Ok(());
    }
    if let Some(pty) = state.pty_sessions.lock().unwrap().get_mut(&session_id) {
        pty.writer
            .write_all(data.as_bytes())
            .map_err(|e| e.to_string())?;
        pty.writer.flush().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn resize_terminal(
    state: State<'_, AppState>,
    session_id: String,
    rows: u16,
    cols: u16,
) -> Result<(), String> {
    if let Some(ssh) = state.ssh_sessions.lock().unwrap().get(&session_id) {
        let _ = ssh.resize_tx.send((cols as u32, rows as u32));
        return Ok(());
    }
    if let Some(pty) = state.pty_sessions.lock().unwrap().get_mut(&session_id) {
        pty.master
            .resize(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn close_terminal(state: State<'_, AppState>, session_id: String) -> Result<(), String> {
    state.ssh_sessions.lock().unwrap().remove(&session_id);
    state.pty_sessions.lock().unwrap().remove(&session_id);
    Ok(())
}

#[tauri::command]
async fn sftp_list_dir(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
) -> Result<Vec<String>, String> {
    let sess_arc = state
        .ssh_sessions
        .lock()
        .unwrap()
        .get(&session_id)
        .map(|s| s.session.clone())
        .ok_or_else(|| "SSH session not connected yet.".to_string())?;

    tauri::async_runtime::spawn_blocking(move || {
        let sess = sess_arc.lock().unwrap();
        sess.set_blocking(true);
        let result = (|| {
            let sftp = sess.sftp().map_err(|e| format!("SFTP open failed: {}", e))?;
            let entries = sftp
                .readdir(Path::new(&path))
                .map_err(|e| format!("Cannot read {}: {}", path, e))?;

            let mut list: Vec<String> = entries
                .into_iter()
                .filter_map(|(p, stat)| {
                    let name = p.file_name()?.to_string_lossy().to_string();
                    if name == "." || name == ".." {
                        return None;
                    }
                    if stat.is_dir() {
                        Some(format!("{}/", name))
                    } else {
                        Some(name)
                    }
                })
                .collect();
            list.sort();
            Ok(list)
        })();
        sess.set_blocking(false);
        result
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn sftp_mkdir(
    state: State<'_, AppState>,
    session_id: String,
    full_path: String,
) -> Result<(), String> {
    let sess_arc = state
        .ssh_sessions
        .lock()
        .unwrap()
        .get(&session_id)
        .map(|s| s.session.clone())
        .ok_or_else(|| "SSH session not connected.".to_string())?;

    tauri::async_runtime::spawn_blocking(move || {
        let sess = sess_arc.lock().unwrap();
        sess.set_blocking(true);
        let res = sess
            .sftp()
            .map_err(|e| e.to_string())?
            .mkdir(Path::new(&full_path), 0o755)
            .map_err(|e| e.to_string());
        sess.set_blocking(false);
        res
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn sftp_delete(
    state: State<'_, AppState>,
    session_id: String,
    full_path: String,
) -> Result<(), String> {
    let sess_arc = state
        .ssh_sessions
        .lock()
        .unwrap()
        .get(&session_id)
        .map(|s| s.session.clone())
        .ok_or_else(|| "SSH session not connected.".to_string())?;

    tauri::async_runtime::spawn_blocking(move || {
        let sess = sess_arc.lock().unwrap();
        sess.set_blocking(true);
        let res = (|| {
            let sftp = sess.sftp().map_err(|e| e.to_string())?;
            let target = Path::new(&full_path);
            let stat = sftp.stat(target).map_err(|e| e.to_string())?;
            if stat.is_dir() {
                sftp.rmdir(target).map_err(|e| e.to_string())
            } else {
                sftp.unlink(target).map_err(|e| e.to_string())
            }
        })();
        sess.set_blocking(false);
        res
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn remote_monitor(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<ResourceStats, String> {
    let sess_arc = state
        .ssh_sessions
        .lock()
        .unwrap()
        .get(&session_id)
        .map(|s| s.session.clone())
        .ok_or_else(|| "SSH session not connected.".to_string())?;

    tauri::async_runtime::spawn_blocking(move || {
        let sess = sess_arc.lock().unwrap();
        sess.set_blocking(true);
        let res = (|| {
            let mut ch = sess.channel_session().map_err(|e| e.to_string())?;
            let script = "grep -m1 'cpu ' /proc/stat | awk '{usage=($2+$4)*100/($2+$4+$5)} END {printf \"%.1f%%\\n\", usage}'; \
                          free -m | awk 'NR==2{printf \"%s/%sMB (%.0f%%)\\n\", $3,$2,$3*100/$2}'; \
                          df -h / | awk 'NR==2{print $5}'; \
                          uptime -p 2>/dev/null || uptime | awk '{print $3}'";
            ch.exec(script).map_err(|e| e.to_string())?;
            let mut stdout = String::new();
            ch.read_to_string(&mut stdout).map_err(|e| e.to_string())?;
            let _ = ch.wait_close();

            let lines: Vec<&str> = stdout.lines().collect();
            Ok(ResourceStats {
                cpu: lines.first().unwrap_or(&"—").trim().to_string(),
                mem: lines.get(1).unwrap_or(&"—").trim().to_string(),
                disk: lines.get(2).unwrap_or(&"—").trim().to_string(),
                uptime: lines.get(3).unwrap_or(&"—").trim().to_string(),
            })
        })();
        sess.set_blocking(false);
        res
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(AppState {
            pty_sessions: Arc::new(Mutex::new(HashMap::new())),
            ssh_sessions: Arc::new(Mutex::new(HashMap::new())),
        })
        .invoke_handler(tauri::generate_handler![
            start_terminal,
            write_terminal,
            resize_terminal,
            close_terminal,
            sftp_list_dir,
            sftp_mkdir,
            sftp_delete,
            remote_monitor
        ])
        .run(tauri::generate_context!())
        .expect("error while running NehraXterm");
}