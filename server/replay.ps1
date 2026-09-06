<#
.SYNOPSIS
  Stands up a second Minecraft server holding a recorded run's starting world.

.DESCRIPTION
  Copies runs/<run>/world-start into its own server directory and starts it on a
  different port, so the replay never touches the live world Astra is playing in.
  Both servers can run at once.

  Joiners default to spectator, which is the point: you fly freely, pass through
  blocks and orbit the ghost. The replay controller puts the ghost itself into
  adventure mode, because spectators are invisible and an invisible ghost is not
  much of a replay.

.EXAMPLE
  pwsh -File server/replay.ps1 -Run runs\2026-09-06T10-28-55
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Run,
  [int]$Port = 25566,
  [int]$RconPort = 25576,
  [string]$RconPassword = 'astra',
  [string]$Memory = '2G',
  [switch]$Rebuild
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $here

$runDir = if ([System.IO.Path]::IsPathRooted($Run)) { $Run } else { Join-Path $root $Run }
if (-not (Test-Path $runDir)) { throw "No such run: $runDir" }

$snapshot = Join-Path $runDir 'world-start'
if (-not (Test-Path $snapshot)) {
  throw "This run has no world-start snapshot, so there is nothing to replay into. Runs recorded before the recorder existed cannot be replayed in-game."
}

$replayDir = Join-Path $root 'server-replay'
$world = Join-Path $replayDir 'world'

Write-Host "== replay server ==" -ForegroundColor Cyan
Write-Host "run   : $runDir"
Write-Host "dir   : $replayDir"
Write-Host "port  : $Port (rcon $RconPort)"

# --------------------------------------------------------------------- layout
New-Item -ItemType Directory -Force -Path $replayDir | Out-Null

if ($Rebuild -and (Test-Path $world)) {
  Write-Host "world : rebuilding from snapshot" -ForegroundColor Yellow
  Remove-Item $world -Recurse -Force
}

if (-not (Test-Path $world)) {
  Write-Host "world : copying snapshot..."
  Copy-Item $snapshot $world -Recurse
  Write-Host "world : ready" -ForegroundColor Green
} else {
  Write-Host "world : already present (use -Rebuild to reset it)" -ForegroundColor Green
}

# The jar and JRE are whatever the main install resolved; no second download.
$javaFile = Join-Path $here 'java-path.txt'
$jarFile = Join-Path $here 'jar-path.txt'
if (-not (Test-Path $javaFile) -or -not (Test-Path $jarFile)) {
  throw "The main server is not installed yet. Run: npm run server:install -- -AcceptEula"
}
$java = (Get-Content $javaFile -Raw).Trim()
$jar = (Get-Content $jarFile -Raw).Trim()

# Java reads .properties as ISO-8859-1, so a BOM would corrupt the first key.
function Write-PropertiesFile([string]$path, [string]$content) {
  [System.IO.File]::WriteAllText($path, $content, (New-Object System.Text.UTF8Encoding($false)))
}

$props = @"
# Replay server. Written by server/replay.ps1; safe to edit, rewritten on start.
server-port=$Port
online-mode=false
enable-rcon=true
rcon.port=$RconPort
rcon.password=$RconPassword
broadcast-rcon-to-ops=false
# Spectator by default so a visitor can fly through walls and orbit the ghost.
gamemode=spectator
force-gamemode=false
difficulty=peaceful
level-name=world
max-players=8
spawn-protection=0
view-distance=12
simulation-distance=8
allow-flight=true
enable-command-block=false
sync-chunk-writes=false
motd=Astra replay
"@
Write-PropertiesFile (Join-Path $replayDir 'server.properties') $props

$eula = Join-Path $here 'eula.txt'
if (-not (Test-Path $eula)) { throw "Mojang's EULA has not been accepted on the main server yet." }
Copy-Item $eula (Join-Path $replayDir 'eula.txt') -Force

Write-Host ""
Write-Host "Starting. Join localhost:$Port as any name except AstraGhost." -ForegroundColor Cyan
Write-Host "Then run: npm run replay:game -- --run $Run" -ForegroundColor Cyan
Write-Host ""

Set-Location $replayDir
& $java "-Xms$Memory" "-Xmx$Memory" -XX:+UseG1GC -jar $jar nogui
