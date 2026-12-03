param([Parameter(Mandatory = $true)][string]$Helper)

$ErrorActionPreference = 'Stop'
foreach ($argument in @('--sources', '--devices')) {
    $output = (& $Helper $argument 2>$null | Out-String)
    if ($LASTEXITCODE -ne 0) { throw "Capture helper failed for $argument." }
    try { $rows = @(ConvertFrom-Json -InputObject $output) }
    catch { throw "Capture helper returned invalid JSON for $argument." }
    foreach ($row in $rows) {
        if ($null -eq $row.id -or [string]::IsNullOrWhiteSpace([string]$row.name) -or [string]::IsNullOrWhiteSpace([string]$row.kind)) {
            throw "Capture helper returned an invalid row for $argument."
        }
    }
    if ($argument -eq '--sources' -and -not ($rows | Where-Object { $_.kind -eq 'display' })) {
        throw 'Capture helper did not enumerate an active display.'
    }
    if ($argument -eq '--devices' -and ($rows | Where-Object { $_.kind -notin @('camera', 'microphone') })) {
        throw 'Capture helper returned an unsupported device kind.'
    }
}
