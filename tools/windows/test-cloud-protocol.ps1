param([Parameter(Mandatory = $true)][string]$Helper)

$ErrorActionPreference = 'Stop'
$start = New-Object System.Diagnostics.ProcessStartInfo
$start.FileName = $Helper
$start.UseShellExecute = $false
$start.RedirectStandardInput = $true
$start.RedirectStandardOutput = $true
$start.RedirectStandardError = $true
$process = New-Object System.Diagnostics.Process
$process.StartInfo = $start
if (-not $process.Start()) { throw 'Cloud helper did not start.' }
$process.StandardInput.WriteLine('{"action":"local_test"}')
$process.StandardInput.Close()
if (-not $process.WaitForExit(30000)) { $process.Kill(); throw 'Cloud protocol test timed out.' }
$output = $process.StandardOutput.ReadToEnd()
$errorText = $process.StandardError.ReadToEnd()
if ($process.ExitCode -ne 0) { throw "Cloud helper returned $($process.ExitCode): $errorText" }
$events = @($output -split "`r?`n" | Where-Object { $_ } | ForEach-Object { ConvertFrom-Json -InputObject $_ })
if (-not ($events | Where-Object { $_.state -eq 'local_tested' })) {
    throw 'Cloud helper did not confirm its offline local protocol test.'
}
