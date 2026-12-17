# NehraXterm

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

## Prerequisites

- **Node.js** (v18+) & npm
- **Rust** (`rustup` / `cargo`)
- **Windows:** WebView2 Runtime & MSVC Build Tools
- **Linux (Ubuntu/Debian):** `libwebkit2gtk-4.1-dev`, `libssl-dev`, `pkg-config`, `build-essential`

## Development

```bash
npm install
npm run tauri dev