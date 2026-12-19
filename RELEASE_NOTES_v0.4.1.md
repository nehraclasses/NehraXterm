# NehraXterm v0.4.1

## Fixed
- **Macros:** recording now works (stale-closure bug fixed). Stopping a recording asks for a macro name in an in-app dialog and saves it. Recorder stores clean command lines (Backspace/arrow keys handled, right-click paste recorded). Macros are saved to disk (localStorage) and can be renamed/deleted; multi-line macros supported; macros refuse to run in RDP/VNC/Browser/File tabs.
- **In-app input dialog** replaces every `window.prompt()` (rename tab, find, new SFTP folder, tunnel, Wake-on-LAN, port scan), which is unreliable in Tauri webviews.
- **Dialog plugin registered** in the Rust backend, so the SSH private-key file picker works. Key mode now has a passphrase field.
- **SSH host-key verification (trust on first use):** keys are stored in the app data `known_hosts`; a changed key refuses the connection.
- **SSH connect/handshake/auth timeouts** (10 s connect, 20 s handshake+auth), IPv6 address support.
- **Blocking-mode guard:** SFTP/monitor commands can no longer leave the shared SSH session stuck in blocking mode.
- **UTF-8 safe terminal streaming** (Hindi/emoji no longer broken across read chunks).
- **Argument-injection protection** for host/user names; Browser protocol only opens http(s).
- **SFTP:** recursive folder delete, download file-name sanitising (no path traversal) and no overwrite of existing downloads.
- **Remote monitor:** CPU % now uses two samples (real current usage).
- **Closing a local terminal tab kills its child process.**
- **"Right-click paste" setting is honoured; auto-copy on select is debounced.**
- **About dialog reads the real app version**; copyright year corrected to 2026; "View log file" now reveals the log in the file manager.
- Servers, Tunnels and Packages dialogs now state clearly that they are previews.
- `ssh2` uses vendored OpenSSL so Windows builds do not need a system OpenSSL.

## Still not done (see KNOWN_LIMITATIONS)
Real SSH tunnels, server services, package manager, X11, OS keychain for passwords, streaming/progress SFTP transfers, saved sessions.
