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
$processor = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
$arch = switch ($processor) {
  'AMD64' { 'x64' }
  'ARM64' { 'arm64' }
  default { throw "Unsupported processor architecture: $processor" }
}
$target = "win32-$arch"
# The helper checks the manifest signature on every update; setup trusts the deployment's HTTPS.
$latest = Invoke-RestMethod -UseBasicParsing "$baseUrl/downloads/latest.json"
$manifest = $latest.manifest | ConvertFrom-Json
$artifact = $manifest.targets.$target
if (-not $artifact -or $manifest.version -notmatch '\A\d+\.\d+\.\d+\z' -or $artifact.file -notmatch '\Ahither-win32-(arm64|x64)\.tar\.gz\z' -or $artifact.sha256 -notmatch '\A[a-f0-9]{64}\z') {
  throw "This Hither deployment has no helper release for $target yet."
}
$version = $manifest.version
$releases = Join-Path $installDir 'releases'
$release = Join-Path $releases $version
$executable = Join-Path $installDir 'current\hither.exe'
if (-not (Test-Path (Join-Path $release 'hither.exe'))) {
  Write-Host "Installing the Hither helper $version."
  $work = Join-Path $installDir ('.install-' + [System.IO.Path]::GetRandomFileName())
  New-Item -ItemType Directory -Force -Path $work, $releases | Out-Null
  try {
    $archive = Join-Path $work $artifact.file
    Invoke-WebRequest -UseBasicParsing "$baseUrl/downloads/$version/$($artifact.file)" -OutFile $archive
    $actual = (Get-FileHash $archive -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -ne $artifact.sha256) { throw 'Download checksum mismatch.' }
    $unpacked = Join-Path $work 'release'
    New-Item -ItemType Directory -Path $unpacked | Out-Null
    & "$env:SystemRoot\System32\tar.exe" -xzf $archive -C $unpacked
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path (Join-Path $unpacked 'hither.exe'))) { throw 'Invalid Hither release archive.' }
    & (Join-Path $unpacked 'hither.exe') --version | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'The Hither helper cannot start on this computer.' }
    if (Test-Path $release) { Remove-Item -Recurse -Force $release }
    Move-Item $unpacked $release
  } finally {
    Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
  }
}
$current = Join-Path $installDir 'current'
if (Test-Path $current) { (Get-Item $current).Delete() }
New-Item -ItemType Junction -Path $current -Target $release | Out-Null
$commandName = 'hither'
if ($stateDir -ne (Join-Path $HOME '.hither')) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try { $stateSuffix = ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($stateDir)))).Replace('-', '').ToLowerInvariant().Substring(0, 12) } finally { $sha.Dispose() }
  $commandName = "hither-$stateSuffix"
}
$launcher = Join-Path $binDir "$commandName.cmd"
$launcherUrl = $baseUrl.Replace('%', '%%')
$launcherState = $stateDir.Replace('%', '%%')
$launcherExecutable = $executable.Replace('%', '%%')
Set-Content -Path $launcher -Value "@echo off`r`nsetlocal`r`nset `"HITHER_URL=$launcherUrl`"`r`nset `"HITHER_STATE_DIR=$launcherState`"`r`n`"$launcherExecutable`" %*`r`n" -Encoding ASCII
$paired = $true
if ($PSBoundParameters.ContainsKey('Code')) {
  $previousWindow = $env:HITHER_SETUP_WINDOW
  try {
    if ([Environment]::UserInteractive) { $env:HITHER_SETUP_WINDOW = '1' }
    if ($Enroll) { & $executable enroll $Code }
    else { & $executable pair $Code }
  } finally { $env:HITHER_SETUP_WINDOW = $previousWindow }
  $paired = $LASTEXITCODE -eq 0
}
# Start the installed helper even when the code was refused: an earlier version
# may still be running.
if (Test-Path (Join-Path $stateDir 'device.json')) {
  & $executable service install
  if ($LASTEXITCODE -ne 0) { throw "Helper startup failed. Run & '$launcher' run to see the error." }
}
if (-not $paired) { throw 'Pairing failed.' }
$command = Get-Command $commandName -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
$managementCommand = if ($command -and $command.Source -eq $launcher) { $commandName } else { "& '" + $launcher.Replace("'", "''") + "'" }
Write-Host "  Check it:    $managementCommand status"
Write-Host "  Disconnect:  $managementCommand revoke"
