# Wingman installer for Windows (PowerShell 5.1+).
#   irm https://raw.githubusercontent.com/MaxSpecterZero/wingman/main/scripts/install.ps1 | iex
#   or, from an unpacked release or a clone: powershell -ExecutionPolicy Bypass -File scripts\install.ps1 (installs from that folder)
# Options (env): WINGMAN_HOME (code, default ~\.wingman\app)  WINGMAN_CLIENT (claude | cursor | all …)  WINGMAN_REF (branch/tag)  WINGMAN_NO_EXE=1 (skip the desktop app download)
$ErrorActionPreference = 'Stop'
$Repo = 'https://github.com/MaxSpecterZero/wingman'
$App = if ($env:WINGMAN_HOME) { $env:WINGMAN_HOME } else { Join-Path $HOME '.wingman\app' }
$Ref = if ($env:WINGMAN_REF) { $env:WINGMAN_REF } else { 'main' }
$Bin = Join-Path $HOME '.wingman\bin'
$Here = if ($PSCommandPath) { Split-Path -Parent (Split-Path -Parent $PSCommandPath) } else { $null }
$Local = [bool]($Here -and (Test-Path (Join-Path $Here 'bin\wingman.mjs')) -and -not $env:WINGMAN_HOME)
if ($Local) { $App = $Here }
function Say($m) { Write-Host "▲ $m" -ForegroundColor DarkYellow }

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { throw 'Node.js 20+ is needed. Install it from https://nodejs.org (or: winget install OpenJS.NodeJS.LTS), then run this again.' }
$major = [int](& node -p "process.versions.node.split('.')[0]")
if ($major -lt 20) { throw "Node.js $major found; Wingman needs 20 or newer." }

if ($Local) {
  Say "installing from this folder: $App"
} elseif (Test-Path (Join-Path $App '.git')) {
  Say "updating $App"
  git -C $App fetch --quiet --tags origin; git -C $App checkout --quiet $Ref; git -C $App pull --quiet --ff-only
} elseif (Get-Command git -ErrorAction SilentlyContinue) {
  Say "downloading Wingman into $App"
  New-Item -ItemType Directory -Force (Split-Path $App) | Out-Null
  git clone --quiet --depth 1 --branch $Ref $Repo $App
} else {
  Say "git not found: downloading the $Ref archive"
  $zip = Join-Path $env:TEMP "wingman-$Ref.zip"
  Invoke-WebRequest "$Repo/archive/$Ref.zip" -OutFile $zip -UseBasicParsing
  $tmp = Join-Path $env:TEMP "wingman-$Ref"; Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
  Expand-Archive $zip $tmp; New-Item -ItemType Directory -Force $App | Out-Null
  Copy-Item (Join-Path (Get-ChildItem $tmp | Select-Object -First 1).FullName '*') $App -Recurse -Force
  Remove-Item $zip, $tmp -Recurse -Force
}

New-Item -ItemType Directory -Force $Bin | Out-Null
$nodeExe = $node.Source
[IO.File]::WriteAllText((Join-Path $Bin 'wingman.cmd'), "@echo off`r`n`"$nodeExe`" `"$App\bin\wingman.mjs`" %*`r`n")
$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
if (($userPath -split ';') -notcontains $Bin) {
  [Environment]::SetEnvironmentVariable('Path', (($userPath.TrimEnd(';') + ";$Bin").TrimStart(';')), 'User')
  Say "added $Bin to your user PATH (open a new terminal to use 'wingman')"
}
$exe = Join-Path $App 'app\Wingman.exe'
if (-not (Test-Path $exe) -and -not $env:WINGMAN_NO_EXE) {
  try {
    Invoke-WebRequest "$Repo/releases/latest/download/Wingman.exe" -OutFile $exe -UseBasicParsing
    Say 'desktop app downloaded (app\Wingman.exe, needs the .NET 10 Desktop Runtime)'
  } catch { Say 'no desktop app download right now: the app opens in a chromeless browser window instead' }
}
$client = if ($env:WINGMAN_CLIENT) { $env:WINGMAN_CLIENT } else { 'claude' }
& $nodeExe (Join-Path $App 'bin\wingman.mjs') install --client $client
Say 'next: wingman doctor   ·   wingman providers add deepseek   ·   wingman app'
