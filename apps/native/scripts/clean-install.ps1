# Helpers for .github/workflows/windows-clean-install.yml. Dot-source this file at the top of a step.
# It drives the installed product on a disposable Windows machine. Do not run it on a workstation: the steps
# stop, unregister and replace the OpenGTM-Desktop WSL distribution of the signed-in user.
$ErrorActionPreference = 'Stop'
$env:WSL_UTF8 = '1'
$Distribution = 'OpenGTM-Desktop'
$LocalEngine = 'http://127.0.0.1:43123'
$Smoke = Join-Path $PSScriptRoot 'smoke-clean-install.cjs'
. (Join-Path $PSScriptRoot 'clean-install-diagnostics.ps1')

function Wait-Exit($Process, [int]$Minutes, [string]$What) {
  $null = $Process.Handle
  if (-not $Process.WaitForExit($Minutes * 60000)) {
    $Process.Kill()
    throw "$What did not finish in $Minutes minutes"
  }
  return $Process.ExitCode
}

# Runs the setup executable silently and returns its exit code. The engine CLI and the installer are started
# without waiting on their descendants, because a started engine outlives the command that started it.
function Install-OpenGTM([string]$Installer) {
  $process = Start-Process -FilePath $Installer -ArgumentList '/S' -PassThru
  $null = $process.Handle
  # A fresh install takes about a minute. Record what holds a slow one, then give it more time.
  if (-not $process.WaitForExit(4 * 60000)) {
    Show-Diagnostics "$(Split-Path $Installer -Leaf) still running after 4 minutes"
  }
  $code = Wait-Exit $process 4 "Installer $Installer"
  Write-Host "$(Split-Path $Installer -Leaf) /S exited $code"
  return $code
}

function Get-InstallDirectory {
  $default = Join-Path $env:LOCALAPPDATA 'Programs\OpenGTM'
  if (Test-Path (Join-Path $default 'OpenGTM.exe')) { return $default }
  $found = Get-ChildItem (Join-Path $env:LOCALAPPDATA 'Programs') -Filter OpenGTM.exe -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $found) { throw 'OpenGTM.exe was not installed for this user' }
  return $found.DirectoryName
}

# Checks the installed files and returns the manifest of the bundled engine.
function Test-Installation([string]$Version) {
  $target = Get-InstallDirectory
  foreach ($file in 'OpenGTM.exe', 'resources\engine\runtime.tar.gz', 'resources\engine\manifest.json',
      'resources\engine\update-components.py', 'resources\engine\opengtm.exe',
      'resources\engine\remote-server.tar.gz', 'resources\engine\remote-server.sha256') {
    if (-not (Test-Path (Join-Path $target $file))) { throw "The installation is missing $file" }
  }
  $installed = (Get-Item (Join-Path $target 'OpenGTM.exe')).VersionInfo.ProductVersion
  if ($Version -and $installed -notlike "$Version*") { throw "OpenGTM.exe is $installed, expected $Version" }
  $manifest = Get-Content (Join-Path $target 'resources\engine\manifest.json') -Raw | ConvertFrom-Json
  $runtime = Get-FileHash (Join-Path $target 'resources\engine\runtime.tar.gz') -Algorithm SHA256
  if ($runtime.Hash.ToLower() -ne $manifest.sha256) { throw 'The installed runtime does not match its manifest' }
  Write-Host "Installed OpenGTM $installed in $target with engine components $($manifest.componentVersion) ($($manifest.sha256))"
  return $manifest
}

function Get-InstallerVersion([string]$Installer) {
  if ((Split-Path $Installer -Leaf) -notmatch '^OpenGTM-(\d+\.\d+\.\d+)-Windows-x64\.exe$') { throw "Unexpected installer name $Installer" }
  return $Matches[1]
}

# Runs a program with its output in files of its own and returns @{ Code; Output }. A started engine inherits
# the standard handles of whatever started it and keeps them open, so a pipe would never reach its end and a
# reused file could not be opened again.
function Invoke-Logged([string]$File, [string[]]$Arguments, [int]$Minutes) {
  $log = Join-Path $env:RUNNER_TEMP ('command-' + [guid]::NewGuid().ToString('N'))
  $process = Start-Process -FilePath $File -ArgumentList $Arguments -NoNewWindow -PassThru `
    -RedirectStandardOutput "$log.out" -RedirectStandardError "$log.err"
  $code = Wait-Exit $process $Minutes "$(Split-Path $File -Leaf) $Arguments"
  return @{ Code = $code; Output = "$(Get-Content "$log.out" -Raw)$(Get-Content "$log.err" -Raw)".Trim() }
}

# opengtm.exe engine ARGUMENTS. Returns @{ Code; Output } and prints both streams.
function Invoke-Engine {
  $cli = Join-Path (Get-InstallDirectory) 'resources\engine\opengtm.exe'
  $result = Invoke-Logged $cli (@('engine') + $args) 25
  Write-Host "opengtm engine $args -> exit $($result.Code)`n$($result.Output)"
  return $result
}

# Runs an engine command that must succeed and returns its output.
function Invoke-EngineOk {
  $result = Invoke-Engine @args
  if ($result.Code -ne 0) { throw "opengtm engine $args failed ($($result.Code)): $($result.Output)" }
  return $result.Output
}

function Assert-EngineStatus([string]$Expected) {
  $status = Invoke-EngineOk status
  if ($status -ne $Expected) { throw "The local engine is $status, expected $Expected" }
}

function Test-Health([string]$Origin) {
  try { return (Invoke-WebRequest "$Origin/healthz" -TimeoutSec 5 -UseBasicParsing).StatusCode -eq 200 } catch { return $false }
}

function Invoke-Distribution([string]$Name) {
  $output = & wsl.exe --distribution $Name --user root --exec @args
  if ($LASTEXITCODE -ne 0) { throw "wsl $Name $args exited $LASTEXITCODE" }
  return ($output | Out-String).Trim()
}

function Get-Distributions {
  $list = & wsl.exe --list --verbose
  Write-Host ($list | Out-String)
  return $list
}

function Assert-Wsl2([string]$Name) {
  $line = Get-Distributions | Where-Object { $_ -match "^\*?\s*$([regex]::Escape($Name))\s" }
  if (-not $line) { throw "WSL distribution $Name is not registered" }
  if (($line.Trim() -split '\s+')[-1] -ne '2') { throw "$Name is not a WSL 2 distribution: $line" }
  $kernel = Invoke-Distribution $Name /bin/uname -r
  if ($kernel -notmatch 'WSL2') { throw "$Name does not run on the WSL 2 kernel: $kernel" }
  Write-Host "$Name runs on $kernel"
}

function Invoke-Smoke([string]$Phase) {
  $env:OPENGTM_DESKTOP_EXE = Join-Path (Get-InstallDirectory) 'OpenGTM.exe'
  $result = Invoke-Logged (Get-Command node.exe).Source @($Smoke, $Phase) 40
  Write-Host $result.Output
  if ($result.Code -ne 0) { throw "smoke-clean-install.cjs $Phase failed ($($result.Code))" }
}

function Stop-OpenGTMApp {
  Get-Process OpenGTM -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
}
