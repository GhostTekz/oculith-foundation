# Starts the built or installed Windows program and checks that it comes up:
# the process stays alive, the frontend reports ready in the startup
# diagnostics, and the process survives a further window after that. The
# Windows counterpart of macos-startup-smoke.sh and linux-deb-smoke.sh.
#
# Usage: pwsh scripts/windows-startup-smoke.ps1 -Exe <path to ocudraw-community.exe> [-SurvivalSeconds 10] [-OpenPdf]
#
# With -OpenPdf the program is started with a small generated one-page PDF
# and the check also waits for the page to be drawn: the
# "document-page-shown" line of the startup diagnostics (raster or vector).
#
# The program's data directory is redirected to a fresh temporary directory
# (OPDS_DATA_DIR), so the check reads only what this start wrote and leaves
# the profile of the machine alone.
param(
  [Parameter(Mandatory = $true)][string]$Exe,
  [int]$ReadySeconds = 90,
  [int]$SurvivalSeconds = 10,
  [int]$PageSeconds = 90,
  [switch]$OpenPdf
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

# The same bytes as startup-smoke-pdf.sh writes (startup-smoke-pdf.test.mjs
# checks that they match).
$SmokePdfBase64 = 'JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCA2MTIgNzkyXSAvQ29udGVudHMgNCAwIFIgL1Jlc291cmNlcyA8PCA+PiA+PgplbmRvYmoKNCAwIG9iago8PCAvTGVuZ3RoIDY3ID4+CnN0cmVhbQowIDAgMCBSRyA0IHcgNzIgNzIgNDY4IDY0OCByZSBTIDAuMiAwLjQgMC44IHJnIDE0NCAyODggMzI0IDIxNiByZSBmCmVuZHN0cmVhbQplbmRvYmoKeHJlZgowIDUKMDAwMDAwMDAwMCA2NTUzNSBmIAowMDAwMDAwMDA5IDAwMDAwIG4gCjAwMDAwMDAwNTggMDAwMDAgbiAKMDAwMDAwMDExNSAwMDAwMCBuIAowMDAwMDAwMjE5IDAwMDAwIG4gCnRyYWlsZXIKPDwgL1NpemUgNSAvUm9vdCAxIDAgUiA+PgpzdGFydHhyZWYKMzM2CiUlRU9GCg=='
$pdf = $null
if ($OpenPdf) {
  $pdf = Join-Path $data 'startup-smoke.pdf'
  [System.IO.File]::WriteAllBytes($pdf, [System.Convert]::FromBase64String($SmokePdfBase64))
}

$start = @{ FilePath = $exePath; WorkingDirectory = (Split-Path -Parent $exePath); PassThru = $true }
if ($pdf) { $start.ArgumentList = @('"' + $pdf + '"') }
$process = Start-Process @start
$failure = $null
$pageSkipped = $false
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

  $shown = $null
  # A service session (session 0) has no desktop: the web view runs its
  # script but never paints, so no page can be shown there. Like the macOS
  # check without a GUI session, the page check is then skipped and said,
  # but only where the caller allows it (WINDOWS_SMOKE_ALLOW_NO_DESKTOP=1).
  $sessionId = [System.Diagnostics.Process]::GetCurrentProcess().SessionId
  Write-Host "Windows startup smoke: running in session $sessionId"
  if (-not $failure -and $pdf -and $sessionId -eq 0 -and $env:WINDOWS_SMOKE_ALLOW_NO_DESKTOP -eq '1') {
    Write-Host '::warning::Windows startup smoke: opened-PDF page check skipped, this runner runs in a service session with no desktop'
    $pdf = $null
    $pageSkipped = $true
  }
  if (-not $failure -and $pdf) {
    $deadline = (Get-Date).AddSeconds($PageSeconds)
    while ((Get-Date) -lt $deadline) {
      if ($process.HasExited) { $failure = "The program exited while opening the PDF (exit code $($process.ExitCode))"; break }
      $shown = @(Read-Diagnostics) | Where-Object { $_ -match '"phase":"document-page-shown"' -and $_ -match '"detail":"(raster|vector)"' } | Select-Object -First 1
      if ($shown) { break }
      Start-Sleep -Milliseconds 500
    }
    if (-not $failure -and -not $shown) { $failure = "The page of the opened PDF was not drawn within $PageSeconds s" }
  }

  if (-not $failure) {
    for ($second = 0; $second -lt $SurvivalSeconds; $second++) {
      if ($process.HasExited) { $failure = "The program exited $second s after it reported ready (exit code $($process.ExitCode))"; break }
      Start-Sleep -Seconds 1
    }
  }
  # The installer carries GEOS in its geos folder; a program that could not
  # load it falls back quietly, so say so here.
  if (-not $failure -and (@(Read-Diagnostics) | Where-Object { $_ -match '"phase":"geometry-engine-missing"' })) {
    $failure = 'The program did not load GEOS from its geos folder'
    $geos = Join-Path (Split-Path -Parent $exePath) 'geos'
    $held = if (Test-Path -LiteralPath $geos) { (Get-ChildItem -LiteralPath $geos -Name) -join ', ' } else { 'no such folder' }
    Write-Host "geos folder beside the program: $held"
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
$opened = if ($pdf) { ', the opened PDF''s page drawn' } elseif ($pageSkipped) { ', opened PDF not checked (no desktop)' } else { '' }
Write-Host "Windows startup smoke passed: frontend-ready$opened and ${SurvivalSeconds}s survival"
