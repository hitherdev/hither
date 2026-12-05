param(
  [string]$Code,
  [switch]$Enroll
)
$ErrorActionPreference = 'Stop'
$baseUrl = if ($env:HITHER_URL) { $env:HITHER_URL } else { '__HITHER_INSTALL_ORIGIN__' }
if ($baseUrl -eq ('__HITHER_' + 'INSTALL_ORIGIN__')) { throw 'Download this installer from your Hither deployment, or set HITHER_URL.' }
if ($PSBoundParameters.ContainsKey('Code')) {
  if ($Code -cnotmatch '\A[A-Z0-9]+\z') { throw 'Invalid setup code.' }
} elseif ($Enroll) { throw 'Enrollment code required.' }
$env:HITHER_URL = $baseUrl
$sha = [System.Security.Cryptography.SHA256]::Create()
try { $originSuffix = ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($baseUrl)))).Replace('-', '').ToLowerInvariant().Substring(0, 12) } finally { $sha.Dispose() }
$installDir = Join-Path $env:LOCALAPPDATA 'hither'
if ($baseUrl -ne 'https://hither.dev') { $installDir = Join-Path $installDir $originSuffix }
$stateDir = if ($env:HITHER_STATE_DIR) { $env:HITHER_STATE_DIR } else { Join-Path $HOME '.hither' }
$configPath = Join-Path $stateDir 'device.json'
if (-not $env:HITHER_STATE_DIR -and (Test-Path $configPath)) {
  $savedUrl = (Get-Content $configPath -Raw | ConvertFrom-Json).url
  if ($savedUrl -ne $baseUrl) { $stateDir = Join-Path $stateDir "connections/$originSuffix" }
}
$env:HITHER_STATE_DIR = $stateDir
$binDir = Join-Path $installDir 'bin'
New-Item -ItemType Directory -Force -Path $installDir, $binDir | Out-Null
function Get-HitherNode {
  $installed = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($installed) {
    $nodeVersion = & $installed.Source -p process.versions.node 2>$null
    $npmCli = Join-Path (Split-Path $installed.Source) 'node_modules/npm/bin/npx-cli.js'
    if ($LASTEXITCODE -eq 0 -and [version]$nodeVersion -ge [version]'22.13.0' -and (Test-Path $npmCli)) { return $installed.Source }
  }
  $version = 'v26.13.0'
  $processor = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
  $arch = switch ($processor) {
    'AMD64' { 'x64' }
    'ARM64' { 'arm64' }
    default { throw "Unsupported processor architecture: $processor" }
  }
  $name = "node-$version-win-$arch"
  $runtimeDir = Join-Path $installDir 'runtime'
  $runtime = Join-Path $runtimeDir $name
  $executable = Join-Path $runtime 'node.exe'
  if (Test-Path $executable) { return $executable }
  Install-HitherRuntime $version $name $runtimeDir $runtime $executable
}
function Install-HitherRuntime($version, $name, $runtimeDir, $runtime, $executable) {
  $temporary = Join-Path ([System.IO.Path]::GetTempPath()) ([System.IO.Path]::GetRandomFileName())
  New-Item -ItemType Directory -Path $temporary | Out-Null
  try {
    Write-Host 'Installing a private runtime for Hither. No system Node installation is needed.'
    $archive = Join-Path $temporary 'node.zip'
    $manifest = Join-Path $temporary 'SHASUMS256.txt'
    Invoke-WebRequest -UseBasicParsing "https://nodejs.org/dist/$version/$name.zip" -OutFile $archive
    Invoke-WebRequest -UseBasicParsing "https://nodejs.org/dist/$version/SHASUMS256.txt" -OutFile $manifest
    $entry = Get-Content $manifest | Where-Object { $_ -match ('^[a-f0-9]{64}\s+' + [regex]::Escape("$name.zip") + '$') }
    if (@($entry).Count -ne 1) { throw 'Missing or ambiguous runtime checksum.' }
    $expected = ($entry -split '\s+')[0]
    $actual = (Get-FileHash $archive -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -ne $expected) { throw 'Runtime checksum mismatch.' }
    Expand-Archive -Path $archive -DestinationPath $temporary
    New-Item -ItemType Directory -Force -Path $runtimeDir | Out-Null
    Move-Item (Join-Path $temporary $name) $runtime
    return $executable
  } finally {
    Remove-Item -Recurse -Force $temporary
  }
}
$node = Get-HitherNode
$daemon = Join-Path $installDir 'hither-daemon.mjs'
$download = "$daemon.tmp"
$checksums = Join-Path $installDir 'checksums.json'
Invoke-WebRequest -UseBasicParsing "$baseUrl/hither-daemon.mjs" -OutFile $download
Invoke-WebRequest -UseBasicParsing "$baseUrl/checksums.json" -OutFile $checksums
$expected = (Get-Content $checksums -Raw | ConvertFrom-Json).daemonSha256
$actual = (Get-FileHash $download -Algorithm SHA256).Hash.ToLowerInvariant()
if ($actual -ne $expected) { Remove-Item $download; throw 'Download checksum mismatch.' }
Move-Item -Force $download $daemon
# The tray icon is optional; a failed download never stops the install.
try {
  $trayKey = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'win32-arm64' } else { 'win32-x64' }
  $trayDir = Join-Path $installDir 'tray'
  New-Item -ItemType Directory -Force -Path $trayDir | Out-Null
  $trayDownload = Join-Path $trayDir 'tray.exe.tmp'
  Invoke-WebRequest -UseBasicParsing "$baseUrl/tray/$trayKey/tray.exe" -OutFile $trayDownload
  $trayExpected = (Get-Content $checksums -Raw | ConvertFrom-Json).traySha256.$trayKey
  $trayActual = (Get-FileHash $trayDownload -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($trayExpected -and $trayActual -eq $trayExpected) { Move-Item -Force $trayDownload (Join-Path $trayDir 'hither-tray.exe') }
  else { Remove-Item -Force $trayDownload }
} catch { }
$env:HITHER_RUNTIME_DIR = Split-Path $node
$node = & $node $daemon service prepare
if ($LASTEXITCODE -ne 0) { throw 'Helper runtime preparation failed.' }
$commandName = 'hither'
if ($stateDir -ne (Join-Path $HOME '.hither')) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try { $stateSuffix = ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($stateDir)))).Replace('-', '').ToLowerInvariant().Substring(0, 12) } finally { $sha.Dispose() }
  $commandName = "hither-$stateSuffix"
}
$launcher = Join-Path $binDir "$commandName.cmd"
$launcherUrl = $baseUrl.Replace('%', '%%')
$launcherState = $stateDir.Replace('%', '%%')
$launcherNode = $node.Replace('%', '%%')
$launcherRuntime = $env:HITHER_RUNTIME_DIR.Replace('%', '%%')
$launcherDaemon = $daemon.Replace('%', '%%')
Set-Content -Path $launcher -Value "@echo off`r`nsetlocal`r`nset `"HITHER_URL=$launcherUrl`"`r`nset `"HITHER_STATE_DIR=$launcherState`"`r`nset `"HITHER_RUNTIME_DIR=$launcherRuntime`"`r`n`"$launcherNode`" `"$launcherDaemon`" %*`r`n" -Encoding ASCII
if ($PSBoundParameters.ContainsKey('Code')) {
  if ($Enroll) { & $node $daemon enroll $Code }
  else { & $node $daemon pair $Code }
  if ($LASTEXITCODE -ne 0) { throw 'Pairing failed.' }
}
if (Test-Path (Join-Path $stateDir 'device.json')) {
  & $node $daemon service install
  if ($LASTEXITCODE -ne 0) { throw "Helper startup failed. Run & '$launcher' run to see the error." }
}
$command = Get-Command $commandName -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
$managementCommand = if ($command -and $command.Source -eq $launcher) { $commandName } else { "& '" + $launcher.Replace("'", "''") + "'" }
Write-Host "  Check it:    $managementCommand status"
Write-Host "  Disconnect:  $managementCommand revoke"
