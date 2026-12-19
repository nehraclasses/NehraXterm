use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use ssh2::{CheckResult, HostKeyType, KnownHostFileKind, KnownHostKeyFormat, Session};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs, UdpSocket};
use std::time::Duration;
use std::path::Path;
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::thread;
use tauri::{AppHandle, Emitter, Manager, State};

struct PtySession {
    writer: Box<dyn Write + Send>,
    master: Box<dyn MasterPty + Send>,
    _child: Box<dyn Child + Send + Sync>,
}

struct SshConnection {
    session: Arc<Mutex<Session>>,
    stdin_tx: std::sync::mpsc::Sender<Vec<u8>>,
    resize_tx: std::sync::mpsc::Sender<(u32, u32)>,
    stop_tx: std::sync::mpsc::Sender<()>,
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

fn write_app_log(app: &AppHandle, message: &str) {
    if let Ok(dir) = app.path().app_log_dir() {
        if std::fs::create_dir_all(&dir).is_ok() {
            let path = dir.join("nehraxterm.log");
            if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
                use std::io::Write as _;
                let timestamp = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_secs()).unwrap_or_default();
                let _ = writeln!(file, "[{}] {}", timestamp, message.replace('\r', " " ).replace('\n', " "));
            }
        }
    }
}


/// RAII guard: puts an SSH session into blocking mode and ALWAYS restores
/// non-blocking mode when dropped (even on early return / error).
struct BlockingGuard<'a>(&'a Session);
impl<'a> BlockingGuard<'a> {
    fn new(sess: &'a Session) -> Self {
        sess.set_blocking(true);
        BlockingGuard(sess)
    }
}
impl<'a> Drop for BlockingGuard<'a> {
    fn drop(&mut self) {
        self.0.set_blocking(false);
    }
}

/// Returns the longest valid UTF-8 prefix of `pending` and keeps an incomplete
/// trailing multi-byte character for the next read (prevents broken Hindi/emoji output).
fn take_utf8(pending: &mut Vec<u8>) -> String {
    match std::str::from_utf8(pending) {
        Ok(s) => {
            let out = s.to_string();
            pending.clear();
            out
        }
        Err(e) => {
            let valid = e.valid_up_to();
            let mut out = String::from_utf8_lossy(&pending[..valid]).to_string();
            match e.error_len() {
                None => {
                    let rest = pending[valid..].to_vec();
                    *pending = rest;
                }
                Some(n) => {
                    out.push('\u{FFFD}');
                    let rest = pending[valid + n..].to_vec();
                    *pending = rest;
                    out.push_str(&take_utf8(pending));
                }
            }
            out
        }
    }
}

/// Rejects hosts / usernames that could be interpreted as command-line options
/// or contain whitespace / control characters (argument injection protection).
fn validate_target(host: &str, user: &str) -> Result<(), String> {
    let bad = |v: &str| v.starts_with('-') || v.chars().any(|c| c.is_whitespace() || c.is_control());
    if bad(host) {
        return Err("Invalid host name.".into());
    }
    if bad(user) || user.contains('@') {
        return Err("Invalid user name.".into());
    }
    Ok(())
}

fn host_port_addr(host: &str, port: &str) -> String {
    if host.contains(':') && !host.starts_with('[') {
        format!("[{}]:{}", host, port) // IPv6 literal
    } else {
        format!("{}:{}", host, port)
    }
}

fn unique_download_path(dir: &Path, name: &str) -> std::path::PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let p = Path::new(name);
    let stem = p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| name.to_string());
    let ext = p.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    for i in 1..1000 {
        let cand = dir.join(format!("{} ({}){}", stem, i, ext));
        if !cand.exists() {
            return cand;
        }
    }
    first
}

fn remove_remote_recursive(sftp: &ssh2::Sftp, dir: &Path) -> Result<(), String> {
    let entries = sftp.readdir(dir).map_err(|e| format!("Cannot read {}: {}", dir.display(), e))?;
    for (path, stat) in entries {
        let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        if name == "." || name == ".." || name.is_empty() {
            continue;
        }
        if stat.is_dir() {
            remove_remote_recursive(sftp, &path)?;
        } else {
            sftp.unlink(&path).map_err(|e| format!("Cannot delete {}: {}", path.display(), e))?;
        }
    }
    sftp.rmdir(dir).map_err(|e| format!("Cannot remove {}: {}", dir.display(), e))
}

/// Trust-on-first-use host key check against NehraXterm's own known_hosts file.
/// Unknown host -> key is stored. Changed key -> connection is refused.
fn verify_host_key(app: &AppHandle, sess: &Session, host: &str, port: u16) -> Result<(), String> {
    let (key, key_type) = sess.host_key().ok_or_else(|| "Server did not present a host key.".to_string())?;
    let dir = app.path().app_data_dir().map_err(|e| format!("Cannot locate app data dir: {}", e))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("Cannot create app data dir: {}", e))?;
    let file = dir.join("known_hosts");
    let mut kh = sess.known_hosts().map_err(|e| e.to_string())?;
    if file.exists() {
        kh.read_file(&file, KnownHostFileKind::OpenSSH)
            .map_err(|e| format!("Cannot read known_hosts: {}", e))?;
    }
    match kh.check_port(host, port, key) {
        CheckResult::Match => Ok(()),
        CheckResult::NotFound => {
            let fmt = match key_type {
                HostKeyType::Rsa => KnownHostKeyFormat::SshRsa,
                HostKeyType::Dss => KnownHostKeyFormat::SshDss,
                HostKeyType::Ecdsa256 => KnownHostKeyFormat::Ecdsa256,
                HostKeyType::Ecdsa384 => KnownHostKeyFormat::Ecdsa384,
                HostKeyType::Ecdsa521 => KnownHostKeyFormat::Ecdsa521,
                HostKeyType::Ed25519 => KnownHostKeyFormat::Ed25519,
                _ => return Err("Unsupported server host key type.".to_string()),
            };
            let host_entry = if port == 22 { host.to_string() } else { format!("[{}]:{}", host, port) };
            kh.add(&host_entry, key, "added by NehraXterm", fmt)
                .map_err(|e| format!("Cannot remember host key: {}", e))?;
            kh.write_file(&file, KnownHostFileKind::OpenSSH)
                .map_err(|e| format!("Cannot save known_hosts: {}", e))?;
            write_app_log(app, &format!("New host key trusted on first use for {}:{}", host, port));
            Ok(())
        }
        CheckResult::Mismatch => {
            write_app_log(app, &format!("HOST KEY MISMATCH for {}:{} - connection refused", host, port));
            Err(format!(
                "WARNING: the host key for {}:{} has CHANGED. This could be a man-in-the-middle attack. \
                 Connection refused. If the server was reinstalled, remove its line from {} and reconnect.",
                host, port, file.display()
            ))
        }
        CheckResult::Failure => Err("Host key verification failed.".to_string()),
    }
}

#[tauri::command]
fn get_log_path(app: AppHandle) -> Result<String, String> {
    let dir = app.path().app_log_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("Cannot create log directory: {}", e))?;
    let path = dir.join("nehraxterm.log");
    if !path.exists() {
        std::fs::File::create(&path).map_err(|e| format!("Cannot create log file: {}", e))?;
    }
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
fn send_wake_on_lan(mac: String) -> Result<String, String> {
    let normalized = mac.replace([':', '-', '.'], "");
    if normalized.len() != 12 || !normalized.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("Enter a valid 12-digit MAC address (for example AA:BB:CC:DD:EE:FF).".into());
    }
    let bytes: Vec<u8> = (0..12).step_by(2)
        .map(|i| u8::from_str_radix(&normalized[i..i + 2], 16).map_err(|e| e.to_string()))
        .collect::<Result<_, _>>()?;
    let mut packet = vec![0xFF; 6];
    for _ in 0..16 { packet.extend_from_slice(&bytes); }
    let socket = UdpSocket::bind("0.0.0.0:0").map_err(|e| format!("Cannot open UDP socket: {}", e))?;
    socket.set_broadcast(true).map_err(|e| e.to_string())?;
    socket.send_to(&packet, "255.255.255.255:9").map_err(|e| format!("Wake-on-LAN send failed: {}", e))?;
    Ok(format!("Magic packet sent to {} (broadcast UDP port 9).", mac))
}

#[tauri::command]
async fn start_terminal(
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
    write_app_log(&app, &format!("Starting {} session {}", proto, session_id));
    let target_host = host.unwrap_or_default();
    let target_user = username.unwrap_or_else(|| "root".to_string());
    if proto != "BROWSER" && proto != "FILE" {
        validate_target(&target_host, &target_user)?;
    }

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

    // Browser: Open URL in system default browser
    if proto == "BROWSER" {
        let url = if target_host.starts_with("http://") || target_host.starts_with("https://") {
            target_host.clone()
        } else if target_host.contains("://") || target_host.starts_with('-') {
            return Err("Only http:// or https:// URLs can be opened.".to_string());
        } else {
            format!("https://{}", target_host)
        };
        if cfg!(target_os = "windows") {
            Command::new("rundll32")
                .args(["url.dll,FileProtocolHandler", &url])
                .spawn()
                .map_err(|e| e.to_string())?;
        } else {
            Command::new("xdg-open")
                .arg(&url)
                .spawn()
                .map_err(|e| e.to_string())?;
        }
        return Ok(());
    }

    // File: Open local folder / path
    if proto == "FILE" {
        let path = if target_host.is_empty() {
            ".".to_string()
        } else {
            target_host.clone()
        };
        if cfg!(target_os = "windows") {
            Command::new("explorer")
                .arg(&path)
                .spawn()
                .map_err(|e| e.to_string())?;
        } else {
            Command::new("xdg-open")
                .arg(&path)
                .spawn()
                .map_err(|e| e.to_string())?;
        }
        return Ok(());
    }

    // Xdmcp: Launch Xephyr/VcXsrv style query if installed
    if proto == "XDMCP" {
        Command::new("Xephyr")
            .args(["-query", &target_host, ":1"])
            .spawn()
            .map_err(|e| format!("XDMCP requires Xephyr/VcXsrv installed: {}", e))?;
        return Ok(());
    }

    // Native SSH / SFTP using ssh2 (one connection for Terminal + SFTP + Monitor)
    if proto == "SSH" || proto == "SFTP" {
        let target_port = port.unwrap_or_else(|| "22".to_string());
        let port_num: u16 = target_port.trim().parse().map_err(|_| "Invalid port number.".to_string())?;
        let addr = host_port_addr(&target_host, &target_port);

        let sock_addr = addr
            .to_socket_addrs()
            .map_err(|e| format!("Cannot resolve {}: {}", addr, e))?
            .next()
            .ok_or_else(|| format!("No address found for {}", addr))?;
        let tcp = TcpStream::connect_timeout(&sock_addr, Duration::from_secs(10))
            .map_err(|e| format!("TCP connect failed to {}: {}", addr, e))?;
        let _ = tcp.set_nodelay(true);

        let mut sess = Session::new().map_err(|e| e.to_string())?;
        sess.set_tcp_stream(tcp);
        sess.set_timeout(20_000); // handshake + auth must finish within 20 s
        sess.handshake()
            .map_err(|e| format!("SSH handshake failed: {}", e))?;
        verify_host_key(&app, &sess, &target_host, port_num)?;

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
            write_app_log(&app, &format!("SSH authentication failed for session {}", session_id));
            return Err("SSH authentication failed.".to_string());
        }
        sess.set_timeout(0);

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
        let (stop_tx, stop_rx) = std::sync::mpsc::channel::<()>();

        state.ssh_sessions.lock().unwrap().insert(
            session_id.clone(),
            SshConnection {
                session: shared_sess,
                stdin_tx,
                resize_tx,
                stop_tx,
            },
        );

        let sid = session_id.clone();
        thread::spawn(move || {
            let mut buf = [0u8; 4096];
            let mut pending: Vec<u8> = Vec::new();
            loop {
                if stop_rx.try_recv().is_ok() { let _ = channel.close(); break; }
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
                            pending.extend_from_slice(&buf[..n]);
                            let data = take_utf8(&mut pending);
                            if !data.is_empty() {
                                let _ = app.emit(
                                    "term-output",
                                    TermOutputPayload {
                                        session_id: sid.clone(),
                                        data,
                                    },
                                );
                            }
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

    // Local shell (PowerShell / Bash) and CLI protocols via portable-pty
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

    let cmd = match proto.as_str() {
        "BASH" => {
            if cfg!(target_os = "windows") {
                if Path::new(r"C:\Program Files\Git\bin\bash.exe").exists() {
                    CommandBuilder::new(r"C:\Program Files\Git\bin\bash.exe")
                } else {
                    CommandBuilder::new("wsl.exe")
                }
            } else {
                CommandBuilder::new("/bin/bash")
            }
        }
        "TELNET" => {
            let mut c = CommandBuilder::new("telnet");
            c.arg(&target_host);
            c.arg(port.unwrap_or_else(|| "23".to_string()));
            c
        }
        "RSH" => {
            let mut c = CommandBuilder::new("rsh");
            c.arg(&target_host);
            c.arg("-l");
            c.arg(&target_user);
            c
        }
        "FTP" => {
            let mut c = CommandBuilder::new("ftp");
            if !target_host.is_empty() {
                c.arg(&target_host);
            }
            c
        }
        "MOSH" => {
            let mut c = CommandBuilder::new("mosh");
            c.arg(format!("{}@{}", target_user, target_host));
            c
        }
        "SERIAL" => {
            if cfg!(target_os = "windows") {
                let mut c = CommandBuilder::new("plink");
                c.args([
                    "-serial",
                    &target_host,
                    "-sercfg",
                    &port.unwrap_or_else(|| "9600".to_string()),
                ]);
                c
            } else {
                let mut c = CommandBuilder::new("screen");
                c.arg(&target_host);
                c.arg(port.unwrap_or_else(|| "9600".to_string()));
                c
            }
        }
        "AWS_S3" => {
            let mut c = CommandBuilder::new("aws");
            let bucket = if target_host.is_empty() {
                "".to_string()
            } else {
                format!("s3://{}", target_host)
            };
            c.args(["s3", "ls", &bucket]);
            c
        }
        "WSL" => {
            if cfg!(target_os = "windows") {
                CommandBuilder::new("wsl.exe")
            } else {
                CommandBuilder::new("bash")
            }
        }
        _ => {
            let shell = if cfg!(target_os = "windows") {
                "powershell.exe"
            } else {
                "bash"
            };
            CommandBuilder::new(shell)
        }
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
        let mut pending: Vec<u8> = Vec::new();
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    pending.extend_from_slice(&buf[..n]);
                    let data = take_utf8(&mut pending);
                    if !data.is_empty() {
                        let _ = app.emit(
                            "term-output",
                            TermOutputPayload {
                                session_id: sid.clone(),
                                data,
                            },
                        );
                    }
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
fn close_terminal(app: AppHandle, state: State<'_, AppState>, session_id: String) -> Result<(), String> {
    write_app_log(&app, &format!("Closing session {}", session_id));
    if let Some(ssh) = state.ssh_sessions.lock().unwrap().remove(&session_id) {
        let _ = ssh.stop_tx.send(());
    }
    if let Some(mut pty) = state.pty_sessions.lock().unwrap().remove(&session_id) {
        let _ = pty._child.kill();
    }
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
        let _blocking = BlockingGuard::new(&sess);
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
        let _blocking = BlockingGuard::new(&sess);
        let res = sess
            .sftp()
            .map_err(|e| e.to_string())?
            .mkdir(Path::new(&full_path), 0o755)
            .map_err(|e| e.to_string());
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
        let _blocking = BlockingGuard::new(&sess);
        let res = (|| {
            let sftp = sess.sftp().map_err(|e| e.to_string())?;
            let target = Path::new(&full_path);
            let stat = sftp.stat(target).map_err(|e| e.to_string())?;
            if stat.is_dir() {
                remove_remote_recursive(&sftp, target)
            } else {
                sftp.unlink(target).map_err(|e| e.to_string())
            }
        })();
        res
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn sftp_upload_bytes(
    state: State<'_, AppState>,
    session_id: String,
    remote_path: String,
    data: Vec<u8>,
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
        let _blocking = BlockingGuard::new(&sess);
        let res = (|| {
            let sftp = sess.sftp().map_err(|e| format!("SFTP open failed: {}", e))?;
            let mut remote_file = sftp
                .create(Path::new(&remote_path))
                .map_err(|e| format!("Cannot create {}: {}", remote_path, e))?;
            remote_file
                .write_all(&data)
                .map_err(|e| format!("Upload write failed: {}", e))?;
            remote_file.flush().map_err(|e| e.to_string())
        })();
        res
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn sftp_download_to_local(
    state: State<'_, AppState>,
    session_id: String,
    remote_path: String,
    file_name: String,
) -> Result<String, String> {
    let sess_arc = state
        .ssh_sessions
        .lock()
        .unwrap()
        .get(&session_id)
        .map(|s| s.session.clone())
        .ok_or_else(|| "SSH session not connected.".to_string())?;

    tauri::async_runtime::spawn_blocking(move || {
        let sess = sess_arc.lock().unwrap();
        let _blocking = BlockingGuard::new(&sess);
        let res = (|| {
            let sftp = sess.sftp().map_err(|e| format!("SFTP open failed: {}", e))?;
            let mut remote_file = sftp
                .open(Path::new(&remote_path))
                .map_err(|e| format!("Cannot open {}: {}", remote_path, e))?;
            let mut buf = Vec::new();
            remote_file
                .read_to_end(&mut buf)
                .map_err(|e| format!("Download read failed: {}", e))?;

            let home = std::env::var("USERPROFILE")
                .or_else(|_| std::env::var("HOME"))
                .map_err(|_| "Could not locate user home directory.".to_string())?;
            let safe_name = Path::new(&file_name)
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .filter(|n| !n.is_empty() && n != "." && n != "..")
                .ok_or_else(|| "Invalid file name.".to_string())?;
            let dl_dir = Path::new(&home).join("Downloads");
            std::fs::create_dir_all(&dl_dir).map_err(|e| format!("Cannot create Downloads folder: {}", e))?;
            let save_path = unique_download_path(&dl_dir, &safe_name);

            std::fs::write(&save_path, &buf)
                .map_err(|e| format!("Failed to save file locally: {}", e))?;

            Ok(save_path.to_string_lossy().to_string())
        })();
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
        let _blocking = BlockingGuard::new(&sess);
        let res = (|| {
            let mut ch = sess.channel_session().map_err(|e| e.to_string())?;
            let script = r#"a=$(grep -m1 '^cpu ' /proc/stat); sleep 0.4; b=$(grep -m1 '^cpu ' /proc/stat); echo "$a $b" | awk '{i1=$5+$6; t1=0; for(i=2;i<=11;i++) t1+=$i; i2=$16+$17; t2=0; for(i=13;i<=22;i++) t2+=$i; d=t2-t1; if (d>0) printf "%.1f%%\n", ((d-(i2-i1))*100)/d; else print "0.0%"}'; free -m | awk 'NR==2{printf "%s/%sMB (%.0f%%)\n", $3,$2,$3*100/$2}'; df -h / | awk 'NR==2{print $5}'; uptime -p 2>/dev/null || uptime | awk '{print $3}'"#;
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
        res
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(AppState {
            pty_sessions: Arc::new(Mutex::new(HashMap::new())),
            ssh_sessions: Arc::new(Mutex::new(HashMap::new())),
        })
        .invoke_handler(tauri::generate_handler![
            get_log_path,
            send_wake_on_lan,
            start_terminal,
            write_terminal,
            resize_terminal,
            close_terminal,
            sftp_list_dir,
            sftp_mkdir,
            sftp_delete,
            sftp_upload_bytes,
            sftp_download_to_local,
            remote_monitor
        ])
        .run(tauri::generate_context!())
        .expect("error while running NehraXterm");
}#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn utf8_split() {
        let bytes = "नमस्ते".as_bytes().to_vec();
        let mut pending = Vec::new();
        let mut out = String::new();
        for chunk in bytes.chunks(2) { pending.extend_from_slice(chunk); out.push_str(&take_utf8(&mut pending)); }
        assert_eq!(out, "नमस्ते");
    }
    #[test]
    fn validate() {
        assert!(validate_target("-oProxyCommand=x", "u").is_err());
        assert!(validate_target("host.com", "root").is_ok());
        assert_eq!(host_port_addr("::1","22"), "[::1]:22");
    }
}
