# Windows

`tools/windows/package-windows.ps1` is a fail-closed packaging workflow. Run it on Windows 10/11 x64 after installing Rust with the MSVC target and Inno Setup. The script builds the distribution binary and creates an installer only after the native capture/cloud helpers, offline helper protocol checks and bundled media tools are present.

The package currently refuses to run. The Rust UI passes cargo check for the Windows MSVC target, but the repository does not yet contain Windows capture or cloud helpers. The local sharing bridge still depends on POSIX file locks, process launch behavior, signals, and `python3`; the app data and helper paths now have Windows branches; `open` actions still need Windows implementations. No Windows installer or runtime capture result is available yet.

## Native implementation contract

- Capture helper: enumerate monitors and DirectShow devices; capture desktop, optional camera/microphone, and WASAPI loopback; provide camera preview/compositing; implement the app's newline JSON event protocol and pause/resume/restart/stop commands; finalize MP4 without discarding partial files on error.
- Cloud helper: implement the existing JSON action protocol and media operations. Store OAuth/session material in Windows Credential Manager using unique generic credential targets. Its offline JSON `local_test` action must verify Credential Manager write/read/delete with a random disposable value and report `local_tested`, never logging the value.
- FFmpeg: package `ffmpeg.exe`, `ffprobe.exe`, and their applicable notices/source offer. The workflow verifies that both media executables start; capture and encoding capabilities must be exercised by the actual native helper tests. Standard FFmpeg builds do not provide a WASAPI input device. Use a reviewed license-compatible build; do not assume a binary named FFmpeg is redistributable.
- Sharing: port the local service launcher, locking, shutdown, Python runtime lookup, and local data permissions before packaging. The missing native helpers block packaging; passing static checks alone does not establish runtime compatibility.

PowerShell protocol test runners are included, but the Windows native helpers they exercise do not exist yet. No Windows runtime tests were executed here. The Windows folder, microphone, camera, system-audio, pause/resume, playback, export, upgrade, and uninstall flows still require execution on Windows hardware.
