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

# Set-Content -Encoding utf8 writes a BOM in Windows PowerShell 5.1. Java reads
# .properties files as ISO-8859-1, so those three bytes become part of the first
# key: "eula" turns into a key the server never looks for, and the EULA reads as
# unaccepted no matter what the file says. Write plain ASCII instead.
function Write-PropertiesFile([string]$path, [string]$content) {
  [System.IO.File]::WriteAllText($path, $content, (New-Object System.Text.UTF8Encoding($false)))
}

# ------------------------------------------------------------------- downloads
# Invoke-WebRequest resolves piston-data.mojang.com to an IPv6 address that does
# not route here, and then fails outright rather than falling back to the A
# record. curl.exe with the address pinned is the reliable path, so try the
# normal request first and fall back to that.
function Get-File([string]$url, [string]$outFile) {
  try {
    Invoke-WebRequest -Uri $url -OutFile $outFile -UseBasicParsing
    return
  } catch {
    Write-Host "             direct request failed ($($_.Exception.Message.Trim())), retrying over IPv4" -ForegroundColor Yellow
  }

  $host_ = ([uri]$url).Host
  $ipv4 = @()
  try {
    $ipv4 = @(Resolve-DnsName $host_ -Type A -ErrorAction Stop | Where-Object { $_.IPAddress } | ForEach-Object { $_.IPAddress })
  } catch { }

  $curl = Get-Command curl.exe -ErrorAction SilentlyContinue
  if (-not $curl) { throw "Could not download $url and curl.exe is not available." }

  # Not $args: that is an automatic variable inside a function.
  $curlArgs = @('-4', '-L', '--fail', '--silent', '--show-error', '--retry', '2', '-o', $outFile)
  foreach ($ip in $ipv4) { $curlArgs += @('--resolve', "${host_}:443:$ip") }
  $curlArgs += $url

  & $curl.Source @curlArgs
  if ($LASTEXITCODE -ne 0) { throw "Download of $url failed (curl exit $LASTEXITCODE)." }
}

# ---------------------------------------------------------------- Java runtime
# NB: `& java -version 2>&1` is deliberately avoided. Java prints its version to
# stderr, and in Windows PowerShell 5.1 redirecting a native command's stderr
# wraps each line in an ErrorRecord, which under $ErrorActionPreference = 'Stop'
# throws. That made this check fail silently and re-download the JRE every run.
function Get-JavaMajor([string]$exe) {
  $errFile = Join-Path $env:TEMP ('javaver-' + [guid]::NewGuid().ToString('N') + '.txt')
  try {
    Start-Process -FilePath $exe -ArgumentList '-version' -NoNewWindow -Wait `
      -RedirectStandardError $errFile -RedirectStandardOutput ($errFile + '.out') | Out-Null
    $out = (Get-Content $errFile -Raw -ErrorAction SilentlyContinue)
    if ($out -match '"(\d+)') { return [int]$Matches[1] }
  } catch {
  } finally {
    Remove-Item $errFile, ($errFile + '.out') -Force -ErrorAction SilentlyContinue
  }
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
  Get-File $api $zip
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
  Get-File $meta.downloads.server.url $jar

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
Write-PropertiesFile (Join-Path $here 'server.properties') $props
Write-Host "properties : written (rcon on port $RconPort, online-mode off)" -ForegroundColor Green

# ------------------------------------------------------------------------ eula
$eulaFile = Join-Path $here 'eula.txt'
if ($AcceptEula) {
  Write-PropertiesFile $eulaFile "eula=true`n"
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
