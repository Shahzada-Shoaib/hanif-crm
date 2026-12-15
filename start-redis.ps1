$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$server = Join-Path $root ".tools\memurai\package\tools\memurai.exe"
$client = Join-Path $root ".tools\memurai\package\tools\memurai-cli.exe"
$data = Join-Path $root ".tools\memurai\data"

if (-not (Test-Path $server)) {
    throw "Memurai is not installed in .tools. Run the project Redis setup first."
}

New-Item -ItemType Directory -Force $data | Out-Null

if (-not (Get-NetTCPConnection -LocalPort 6379 -State Listen -ErrorAction SilentlyContinue)) {
    Start-Process -FilePath $server `
        -ArgumentList @("--bind", "127.0.0.1", "--port", "6379", "--dir", "`"$data`"") `
        -WorkingDirectory (Split-Path $server) `
        -WindowStyle Hidden
    Start-Sleep -Seconds 2
}

& $client -h 127.0.0.1 -p 6379 ping
