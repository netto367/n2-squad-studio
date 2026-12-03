param(
    [string]$OutputDirectory = "$(Join-Path $PSScriptRoot '..\..\dist\windows')"
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$capture = Join-Path $root 'native\bin\windows\n2-capture.exe'
$cloud = Join-Path $root 'native\bin\windows\n2-cloud.exe'
$captureTest = Join-Path $root 'tools\windows\test-capture-protocol.ps1'
$cloudTest = Join-Path $root 'tools\windows\test-cloud-protocol.ps1'
$ffmpeg = Join-Path $root 'tools\windows\ffmpeg\ffmpeg.exe'
$ffprobe = Join-Path $root 'tools\windows\ffmpeg\ffprobe.exe'
$ffmpegLicense = Join-Path $root 'tools\windows\ffmpeg\LICENSE.txt'
$issc = Get-Command ISCC.exe -ErrorAction SilentlyContinue

function Require-File([string]$Path, [string]$Purpose) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        throw "Empacotamento Windows recusado: falta $Purpose ($Path)."
    }
}

if ($env:OS -ne 'Windows_NT') {
    throw 'Empacotamento Windows recusado: execute este script em Windows x64 para validar os helpers e o instalador.'
}
if ($env:PROCESSOR_ARCHITECTURE -ne 'AMD64') {
    throw 'Empacotamento Windows recusado: o host e o instalador suportam somente Windows x64.'
}
if (-not $issc) { throw 'Empacotamento Windows recusado: instale Inno Setup e disponibilize ISCC.exe no PATH.' }
Require-File $capture 'o helper real de captura nativa'
Require-File $cloud 'o helper real de nuvem e Credential Manager'
Require-File $captureTest 'o teste de protocolo do helper de captura'
Require-File $cloudTest 'o teste de protocolo do helper de nuvem'
Require-File $ffmpeg 'FFmpeg para Windows'
Require-File $ffprobe 'FFprobe para Windows'
Require-File $ffmpegLicense 'o aviso de licença da build FFmpeg distribuída'

$ffmpegVersion = (& $ffmpeg -version 2>&1 | Select-Object -First 1)
if ($LASTEXITCODE -ne 0 -or $ffmpegVersion -notmatch '^ffmpeg version ') { throw 'Empacotamento recusado: FFmpeg não iniciou.' }
$ffprobeVersion = (& $ffprobe -version 2>&1 | Select-Object -First 1)
if ($LASTEXITCODE -ne 0 -or $ffprobeVersion -notmatch '^ffprobe version ') { throw 'Empacotamento recusado: FFprobe não iniciou.' }

& $captureTest -Helper $capture
if ($LASTEXITCODE -ne 0) { throw 'Empacotamento recusado: o teste do protocolo de captura falhou.' }
& $cloudTest -Helper $cloud
if ($LASTEXITCODE -ne 0) { throw 'Empacotamento recusado: o teste do protocolo de nuvem falhou.' }

$cargo = Get-Command cargo.exe -ErrorAction SilentlyContinue
if (-not $cargo) { throw 'Empacotamento Windows recusado: cargo.exe não encontrado.' }
Push-Location $root
try {
    & $cargo.Source check --target x86_64-pc-windows-msvc --features distribution
    if ($LASTEXITCODE -ne 0) { throw 'cargo check Windows falhou.' }
    & $cargo.Source test --target x86_64-pc-windows-msvc --features distribution
    if ($LASTEXITCODE -ne 0) { throw 'Testes Rust Windows falharam.' }
    & $cargo.Source build --release --target x86_64-pc-windows-msvc --features distribution
    if ($LASTEXITCODE -ne 0) { throw 'Build release Windows falhou.' }

    $appBinary = Join-Path $root 'target\x86_64-pc-windows-msvc\release\n2-studio.exe'
    $appSmoke = Join-Path $root 'tools\windows\test-app-startup.ps1'
    if ([Environment]::UserInteractive -and (Test-Path -LiteralPath $appSmoke -PathType Leaf)) {
        & $appSmoke -Application $appBinary
        if ($LASTEXITCODE -ne 0) { throw 'Teste de inicialização do Studio falhou.' }
    }

    $stage = Join-Path $env:TEMP ("n2-studio-windows-" + [guid]::NewGuid().ToString('N'))
    $appDir = Join-Path $stage 'App'
    $helperDir = Join-Path $stage 'Helpers'
    New-Item -ItemType Directory -Path $appDir, $helperDir -Force | Out-Null
    Copy-Item $appBinary (Join-Path $appDir 'N2 Squad Studio.exe')
    Copy-Item $capture (Join-Path $helperDir 'n2-capture.exe')
    Copy-Item $cloud (Join-Path $helperDir 'n2-cloud.exe')
    Copy-Item $ffmpeg (Join-Path $appDir 'ffmpeg.exe')
    Copy-Item $ffprobe (Join-Path $appDir 'ffprobe.exe')
    Copy-Item $ffmpegLicense (Join-Path $stage 'FFmpeg-LICENSE.txt')
    Copy-Item (Join-Path $root 'tools\windows\N2Studio.iss') (Join-Path $stage 'N2Studio.iss')
    New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null
    $env:N2_STUDIO_STAGE = $stage
    $env:N2_STUDIO_OUTPUT = (Resolve-Path $OutputDirectory).Path
    $version = [regex]::Match((Get-Content (Join-Path $root 'Cargo.toml') -Raw), '(?m)^version\s*=\s*"([^"]+)"').Groups[1].Value
    if (-not $version) { throw 'Versão Cargo.toml indisponível.' }
    $env:N2_STUDIO_VERSION = $version
    & $issc.Source (Join-Path $stage 'N2Studio.iss')
    if ($LASTEXITCODE -ne 0) { throw 'Inno Setup não conseguiu criar o instalador.' }
    Write-Output (Join-Path $env:N2_STUDIO_OUTPUT 'N2-Squad-Studio-Setup.exe')
} finally {
    Pop-Location
    if ($stage -and (Test-Path -LiteralPath $stage)) { Remove-Item -LiteralPath $stage -Recurse -Force }
    Remove-Item Env:N2_STUDIO_STAGE -ErrorAction SilentlyContinue
    Remove-Item Env:N2_STUDIO_OUTPUT -ErrorAction SilentlyContinue
    Remove-Item Env:N2_STUDIO_VERSION -ErrorAction SilentlyContinue
}
