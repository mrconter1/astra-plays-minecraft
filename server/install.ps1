<#
.SYNOPSIS
  Bootstraps a local Minecraft Java server for the Astra harness.

.DESCRIPTION
  Downloads a Temurin JRE (only if no Java 21+ is on PATH), fetches the official
  Mojang server jar for the requested version, and writes server.properties with
  RCON enabled and online-mode off so the mineflayer bot can join.

  Mojang's EULA is NOT accepted for you. Re-run with -AcceptEula once you have
  read https://aka.ms/MinecraftEULA, or write server/eula.txt by hand.

.EXAMPLE
  pwsh -File server/install.ps1 -Version 1.21.4 -AcceptEula
#>
[CmdletBinding()]
param(
  [string]$Version = '1.21.4',
  [string]$RconPassword = 'astra',
  [int]$RconPort = 25575,
  [int]$Port = 25565,
  [switch]$AcceptEula
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $here

Write-Host "== astra-plays-minecraft server install ==" -ForegroundColor Cyan
Write-Host "target dir : $here"
Write-Host "version    : $Version"

# ---------------------------------------------------------------- Java runtime
function Get-JavaMajor([string]$exe) {
  try {
    $out = & $exe -version 2>&1 | Out-String
    if ($out -match '"(\d+)') { return [int]$Matches[1] }
  } catch { }
  return 0
}

$javaExe = $null
$onPath = Get-Command java -ErrorAction SilentlyContinue
if ($onPath -and (Get-JavaMajor $onPath.Source) -ge 21) {
  $javaExe = $onPath.Source
  Write-Host "java       : found on PATH ($javaExe)" -ForegroundColor Green
}

$localJava = Join-Path $here 'jre\bin\java.exe'
if (-not $javaExe -and (Test-Path $localJava) -and (Get-JavaMajor $localJava) -ge 21) {
  $javaExe = $localJava
  Write-Host "java       : using bundled JRE ($javaExe)" -ForegroundColor Green
}

if (-not $javaExe) {
  Write-Host "java       : not found, downloading Temurin 21 JRE..." -ForegroundColor Yellow
  $api = 'https://api.adoptium.net/v3/binary/latest/21/ga/windows/x64/jre/hotspot/normal/eclipse'
  $zip = Join-Path $env:TEMP 'temurin21-jre.zip'
  Invoke-WebRequest -Uri $api -OutFile $zip -UseBasicParsing
  $tmp = Join-Path $env:TEMP ('jre-' + [guid]::NewGuid().ToString('N'))
  Expand-Archive -Path $zip -DestinationPath $tmp -Force
  $inner = Get-ChildItem $tmp -Directory | Select-Object -First 1
  if (Test-Path (Join-Path $here 'jre')) { Remove-Item (Join-Path $here 'jre') -Recurse -Force }
  Move-Item $inner.FullName (Join-Path $here 'jre')
  Remove-Item $zip, $tmp -Recurse -Force -ErrorAction SilentlyContinue
  $javaExe = $localJava
  Write-Host "java       : installed to server\jre" -ForegroundColor Green
}

Set-Content -Path (Join-Path $here 'java-path.txt') -Value $javaExe -Encoding utf8

# ------------------------------------------------------------------ server jar
$jar = Join-Path $here "minecraft_server.$Version.jar"
if (Test-Path $jar) {
  Write-Host "jar        : already present" -ForegroundColor Green
} else {
  Write-Host "jar        : resolving $Version from Mojang manifest..."
  $manifest = Invoke-RestMethod 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json' -UseBasicParsing
  $entry = $manifest.versions | Where-Object { $_.id -eq $Version } | Select-Object -First 1
  if (-not $entry) { throw "Version '$Version' is not in Mojang's manifest. Latest release is $($manifest.latest.release)." }
  $meta = Invoke-RestMethod $entry.url -UseBasicParsing
  if (-not $meta.downloads.server) { throw "Version '$Version' publishes no server jar." }
  Write-Host "jar        : downloading $([math]::Round($meta.downloads.server.size/1MB,1)) MB..."
  Invoke-WebRequest -Uri $meta.downloads.server.url -OutFile $jar -UseBasicParsing

  $sha = (Get-FileHash $jar -Algorithm SHA1).Hash.ToLower()
  if ($sha -ne $meta.downloads.server.sha1) { throw "SHA1 mismatch on the downloaded jar. Delete it and retry." }
  Write-Host "jar        : downloaded and SHA1 verified" -ForegroundColor Green
}
Set-Content -Path (Join-Path $here 'jar-path.txt') -Value $jar -Encoding utf8

# ----------------------------------------------------------- server.properties
$props = @"
# Written by server/install.ps1 for the Astra harness. Safe to edit.
# online-mode=false lets the mineflayer bot join without a Mojang account.
# Keep this server bound to localhost; do not port-forward it.
server-port=$Port
online-mode=false
enable-rcon=true
rcon.port=$RconPort
rcon.password=$RconPassword
broadcast-rcon-to-ops=true
gamemode=survival
difficulty=normal
level-name=world
max-players=4
spawn-protection=0
view-distance=8
simulation-distance=8
allow-flight=true
enable-command-block=false
sync-chunk-writes=false
motd=Astra plays Minecraft
"@
Set-Content -Path (Join-Path $here 'server.properties') -Value $props -Encoding utf8
Write-Host "properties : written (rcon on port $RconPort, online-mode off)" -ForegroundColor Green

# ------------------------------------------------------------------------ eula
$eulaFile = Join-Path $here 'eula.txt'
if ($AcceptEula) {
  Set-Content -Path $eulaFile -Value "eula=true" -Encoding utf8
  Write-Host "eula       : accepted (you passed -AcceptEula)" -ForegroundColor Green
} elseif (Test-Path $eulaFile) {
  Write-Host "eula       : already present" -ForegroundColor Green
} else {
  Write-Host ""
  Write-Host "eula       : NOT accepted." -ForegroundColor Yellow
  Write-Host "             Read https://aka.ms/MinecraftEULA, then re-run with -AcceptEula"
  Write-Host "             or write 'eula=true' into server\eula.txt yourself."
}

Write-Host ""
Write-Host "Next: npm run server:start" -ForegroundColor Cyan
