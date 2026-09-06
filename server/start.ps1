<#
.SYNOPSIS
  Starts the local Minecraft server the harness talks to.

.DESCRIPTION
  Runs the jar that install.ps1 downloaded, using the Java it recorded.
  Leave this window open; the harness connects over the game port and RCON.
  The world starts frozen only once the harness attaches, so the first join is normal.
#>
[CmdletBinding()]
param(
  [string]$Memory = '3G'
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $here

$javaFile = Join-Path $here 'java-path.txt'
$jarFile  = Join-Path $here 'jar-path.txt'
if (-not (Test-Path $javaFile) -or -not (Test-Path $jarFile)) {
  throw "Server is not installed. Run: npm run server:install"
}
if (-not (Test-Path (Join-Path $here 'eula.txt'))) {
  throw "Mojang's EULA has not been accepted. Re-run install.ps1 with -AcceptEula."
}

$java = (Get-Content $javaFile -Raw).Trim()
$jar  = (Get-Content $jarFile  -Raw).Trim()

Write-Host "Starting Minecraft server ($Memory heap)" -ForegroundColor Cyan
Write-Host "  java : $java"
Write-Host "  jar  : $jar"
Write-Host ""

& $java "-Xms$Memory" "-Xmx$Memory" -XX:+UseG1GC -jar $jar nogui
