param([Parameter(Mandatory = $true)][string]$Application)

$ErrorActionPreference = 'Stop'
$testRoot = Join-Path $env:TEMP ("n2-studio-smoke-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $testRoot | Out-Null
$start = New-Object System.Diagnostics.ProcessStartInfo
$start.FileName = $Application
$start.UseShellExecute = $false
$start.WorkingDirectory = Split-Path -Parent $Application
$start.EnvironmentVariables['N2_STUDIO_TEST_ROOT'] = $testRoot
$process = New-Object System.Diagnostics.Process
$process.StartInfo = $start
$started = $false
try {
    if (-not $process.Start()) { throw 'Studio did not start.' }
    $started = $true
    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    do {
        Start-Sleep -Milliseconds 200
        $process.Refresh()
        if ($process.HasExited) { throw "Studio exited during startup with code $($process.ExitCode)." }
    } while ($process.MainWindowHandle -eq [IntPtr]::Zero -and [DateTime]::UtcNow -lt $deadline)
    if ($process.MainWindowHandle -eq [IntPtr]::Zero -or -not $process.Responding) { throw 'Studio did not open a responsive window.' }
    if (-not $process.CloseMainWindow()) { throw 'Studio window did not accept a close request.' }
    if (-not $process.WaitForExit(10000)) { throw 'Studio did not close after the smoke test.' }
} finally {
    if ($started -and -not $process.HasExited) { $process.Kill(); $process.WaitForExit() }
    Remove-Item -LiteralPath $testRoot -Recurse -Force -ErrorAction SilentlyContinue
}
