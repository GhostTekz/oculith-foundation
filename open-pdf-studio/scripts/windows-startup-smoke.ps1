# Starts the built or installed Windows program and checks that it comes up:
# the process stays alive, the frontend reports ready in the startup
# diagnostics, and the process survives a further window after that. The
# Windows counterpart of macos-startup-smoke.sh and linux-deb-smoke.sh.
#
# Usage: pwsh scripts/windows-startup-smoke.ps1 -Exe <path to ocudraw-community.exe> [-SurvivalSeconds 10]
#
# The program's data directory is redirected to a fresh temporary directory
# (OPDS_DATA_DIR), so the check reads only what this start wrote and leaves
# the profile of the machine alone.
param(
  [Parameter(Mandatory = $true)][string]$Exe,
  [int]$ReadySeconds = 90,
  [int]$SurvivalSeconds = 10
)
$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $Exe -PathType Leaf)) { throw "Program not found: $Exe" }
$exePath = (Resolve-Path -LiteralPath $Exe).Path
$data = Join-Path ([System.IO.Path]::GetTempPath()) ("foundation-startup-" + [System.Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $data | Out-Null
$env:OPDS_DATA_DIR = $data

function Read-Diagnostics {
  $file = Get-ChildItem -LiteralPath $data -Filter 'startup-diagnostics.jsonl' -Recurse -File -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($file) { return Get-Content -LiteralPath $file.FullName -ErrorAction SilentlyContinue }
  return @()
}

function Stop-Tree([int]$ProcessId) {
  # The program starts PDFium workers and WebView2 processes of its own.
  & taskkill.exe /PID $ProcessId /T /F 2>&1 | Out-Null
}

$process = Start-Process -FilePath $exePath -WorkingDirectory (Split-Path -Parent $exePath) -PassThru
$failure = $null
try {
  $ready = $false
  $deadline = (Get-Date).AddSeconds($ReadySeconds)
  while ((Get-Date) -lt $deadline) {
    if ($process.HasExited) { $failure = "The program exited during start (exit code $($process.ExitCode))"; break }
    $lines = @(Read-Diagnostics)
    if ($lines | Where-Object { $_ -match '"phase":"frontend-ready"' }) { $ready = $true; break }
    Start-Sleep -Milliseconds 500
  }
  if (-not $failure -and -not $ready) { $failure = "The frontend did not report ready within $ReadySeconds s" }

  if (-not $failure) {
    for ($second = 0; $second -lt $SurvivalSeconds; $second++) {
      if ($process.HasExited) { $failure = "The program exited $second s after it reported ready (exit code $($process.ExitCode))"; break }
      Start-Sleep -Seconds 1
    }
  }
  # Like the macOS check, a fault the frontend recorded is shown, not fatal:
  # the pass conditions are ready and alive.
  @(Read-Diagnostics) | Where-Object { $_ -match '"phase":"(frontend-error|frontend-rejection|webview-terminated)"' } |
    ForEach-Object { Write-Host "::warning::Windows startup smoke: the program recorded $_" }
} finally {
  if (-not $process.HasExited) { Stop-Tree $process.Id }
}

if ($failure) {
  Write-Host 'Startup diagnostics:'
  Read-Diagnostics | Select-Object -Last 20 | ForEach-Object { Write-Host "  $_" }
  Remove-Item -LiteralPath $data -Recurse -Force -ErrorAction SilentlyContinue
  throw $failure
}
Remove-Item -LiteralPath $data -Recurse -Force -ErrorAction SilentlyContinue
Write-Host "Windows startup smoke passed: frontend-ready and ${SurvivalSeconds}s survival"
