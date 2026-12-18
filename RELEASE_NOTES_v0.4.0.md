# NehraXterm v0.4.0 — 2027

## Changes
- Synchronized application version metadata to 0.4.0 across npm, Cargo, and Tauri manifests/lockfiles.
- Updated the About dialog and applicable copyright year references to 2027.
- Implemented the previously missing `get_log_path` Tauri command and basic application lifecycle logging to `nehraxterm.log` in the OS application log directory.
- Implemented Wake-on-LAN magic-packet sending with MAC-address validation.
- Changed SSH private-key selection to the native Tauri file picker so the backend receives a filesystem path instead of a browser filename.
- Added a stop signal for SSH terminal reader threads when a session is closed.
- Removed heuristic keyword-based terminal output recoloring to preserve original command output and ANSI formatting.
- Removed the Windows `cmd /C start` URL launch path in favor of `rundll32` argument-based URL opening.
- Replaced starter Vite page metadata and missing Vite favicon reference.
- Updated the installer workflow's manual-dispatch example tag.

## Validation
- JSON manifests parse successfully.
- `npm run build` could not complete in this environment because `npm ci` timed out and the installed dependency tree was incomplete (missing React type definitions).
- Rust/Tauri compilation was not run because the Rust toolchain is not installed in this environment.
