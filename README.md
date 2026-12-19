# NehraXterm

**Release: v0.4.1 (2026)**

A fast, cross-platform, MobaXterm-inspired multi-protocol terminal emulator built with **Tauri**, **Rust**, **React**, and **xterm.js**.

Created by **Nehra Classes** (Vikas Nehra) — [nehraclasses.in](https://nehraclasses.in)

## Features

- **Multi-Protocol Support:** Native SSH (`ssh2`), SFTP, Local Shell (PowerShell / Bash), Telnet, RDP (`mstsc` / `xfreerdp`), and VNC.
- **Single-Connection SSH Engine:** Enter your password once; one persistent `ssh2` session powers the interactive terminal, GUI SFTP browser, and live remote resource monitor.
- **GUI SFTP Browser:** Browse remote directories, navigate up (`..`), create folders, delete files, and toggle hidden dotfiles (`.ssh`, `.bashrc`, etc.).
- **Live Remote Resource Monitor:** Real-time CPU, RAM, Disk, and Uptime strip in the footer.
- **Tab Management & Context Menu:** Right-click any tab to rename, set color, duplicate, pin/unpin, close tabs, save/print output, or zoom font size.
- **Customizable UI:** Dark/Light mode, live terminal font family & color presets (`Nehra Dark`, `Matrix Green`, `Dracula`, `Ubuntu Dark`, `Classic Light`), and a 7-tab Configuration modal (`General`, `Terminal`, `X11`, `SSH`, `Display`, `Toolbar`, `Misc`).
- **Productivity Extras:** Left-click drag auto-copy, right-click paste, `Ctrl + Scroll` font zoom, MultiExec broadcast, Macros, and split view.

## Release notes (v0.4.1)

See `RELEASE_NOTES_v0.4.1.md` for the full list (macro recording fix, host-key verification, dialog plugin, SFTP/monitor fixes).

## Release notes (v0.4.0)

- Corrected the About dialog version and synchronized application manifests.
- Added an application log file location command and basic lifecycle logging.
- Implemented Wake-on-LAN magic-packet transmission.
- SSH private-key selection now uses the native file picker and passes the selected path to the backend.
- Preserved raw terminal output instead of applying keyword-based color rewriting.
- Replaced the starter Vite page title and missing Vite favicon reference.

## Prerequisites

- **Node.js** (v18+) & npm
- **Rust** (`rustup` / `cargo`)
- **Windows:** WebView2 Runtime & MSVC Build Tools
- **Linux (Ubuntu/Debian):** `libwebkit2gtk-4.1-dev`, `libssl-dev`, `pkg-config`, `build-essential`

## Development

```bash
npm install
npm run tauri dev

## Security and validation notes

- SSH host keys use trust-on-first-use (stored in the app data `known_hosts`); an interactive fingerprint confirmation prompt is not implemented yet.
- Installer signing requires the maintainer's platform-specific signing certificates and secrets; unsigned local builds are not equivalent to signed production installers.
- Protocols that launch system tools (for example RDP, VNC, Telnet, Mosh, Serial, and AWS CLI) still require those tools to be installed on the host operating system.
- The source archive was updated, but a complete native Rust/Tauri build and installer test must be run on supported Windows, macOS, and Linux hosts before publishing.
