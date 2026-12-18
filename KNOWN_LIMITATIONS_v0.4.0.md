# Known limitations requiring further work or environment-specific validation

1. SSH server host-key verification against a trusted `known_hosts` store is not implemented. This is a security-critical remaining issue; do not treat this build as suitable for environments requiring verified server identity.
2. The remote monitor and SFTP operations still share and lock the same SSH session. Long SFTP/monitor operations may temporarily delay interactive terminal I/O.
3. SSH connect timeout, robust IPv6/credential parsing, streaming SFTP transfers, progress reporting, overwrite confirmation, and safe remote filename handling need additional work.
4. Passwords remain in frontend session state; OS credential-store integration is not implemented.
5. Server management, SSH tunnel forwarding, and the package manager require functional implementation rather than UI-only state where applicable.
6. Several protocols intentionally launch external OS tools and require those tools to be installed.
7. Signed installers require the maintainer's signing certificates/secrets and builds on the target operating systems.
8. Runtime testing is required on Windows, macOS, and Linux, including SSH authentication, SFTP, Wake-on-LAN network behavior, updater operation, and application log paths.
