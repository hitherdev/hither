$ErrorActionPreference = 'Stop'
$installer = Join-Path $PSScriptRoot '../../public/install.ps1'
$temporary = Join-Path ([System.IO.Path]::GetTempPath()) ([System.IO.Path]::GetRandomFileName())
$savedEnvironment = @{}
foreach ($name in @('LOCALAPPDATA', 'HITHER_STATE_DIR', 'HITHER_URL', 'PROCESSOR_ARCHITECTURE', 'PROCESSOR_ARCHITEW6432')) {
  $savedEnvironment[$name] = [Environment]::GetEnvironmentVariable($name)
}
$global:HitherInstallerTest = @{ Downloads = 0; Tamper = $false; Archive = $null; Hash = $null }
function Invoke-RestMethod {
  param($Uri, [switch]$UseBasicParsing)
  if ($Uri -match '/downloads/latest\.json$') {
    $manifest = @{ version = '1.0.0'; origin = 'https://installer.fixture.test'; targets = @{ 'win32-x64' = @{ file = 'hither-win32-x64.tar.gz'; sha256 = $global:HitherInstallerTest.Hash; size = 1 } } } | ConvertTo-Json -Depth 5 -Compress
    return [pscustomobject]@{ manifest = $manifest; signature = 'AA==' }
  }
  Get-Content $installer -Raw
}
function Invoke-WebRequest {
  param($Uri, $OutFile, [switch]$UseBasicParsing)
  if ($Uri -notmatch '/downloads/1\.0\.0/hither-win32-x64\.tar\.gz$') { throw "Unexpected download: $Uri" }
  $global:HitherInstallerTest.Downloads++
  Copy-Item $global:HitherInstallerTest.Archive $OutFile
  if ($global:HitherInstallerTest.Tamper) { Add-Content $OutFile 'tampered' }
}
try {
  New-Item -ItemType Directory -Path $temporary | Out-Null
  # A compiled stand-in helper records each command it receives.
  $stub = Join-Path $temporary 'stub.js'
  Set-Content $stub @'
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
if (process.argv[2] === '--version') { console.log('hither protocol 1 version 1.0.0'); process.exit(0); }
appendFileSync(join(process.env.HITHER_STATE_DIR, 'calls.jsonl'), JSON.stringify(process.argv.slice(2)) + '\n');
if (process.argv[3] === 'REFUSED') process.exit(1);
'@
  $release = Join-Path $temporary 'release'
  New-Item -ItemType Directory -Path $release | Out-Null
  & bun build $stub --compile --outfile (Join-Path $release 'hither.exe')
  if ($LASTEXITCODE -ne 0) { throw 'Could not build the stand-in helper.' }
  Set-Content (Join-Path $release 'release.json') '{"version":"1.0.0","origin":"https://installer.fixture.test","target":"win32-x64"}'
  $global:HitherInstallerTest.Archive = Join-Path $temporary 'hither-win32-x64.tar.gz'
  & "$env:SystemRoot\System32\tar.exe" -czf $global:HitherInstallerTest.Archive -C $release .
  $global:HitherInstallerTest.Hash = (Get-FileHash $global:HitherInstallerTest.Archive -Algorithm SHA256).Hash.ToLowerInvariant()
  $env:LOCALAPPDATA = Join-Path $temporary 'home'
  $env:HITHER_STATE_DIR = Join-Path $temporary 'state'
  $env:HITHER_URL = 'https://installer.fixture.test'
  # SHA256::HashData is .NET 5+; Windows PowerShell 5.1 only has Create().
  function Get-ShortHash([string]$Text) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try { ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Text)))).Replace('-', '').ToLowerInvariant().Substring(0, 12) } finally { $sha.Dispose() }
  }
  $installDir = Join-Path $env:LOCALAPPDATA ('hither/' + (Get-ShortHash $env:HITHER_URL))
  $launcher = Join-Path $installDir ('bin/hither-' + (Get-ShortHash $env:HITHER_STATE_DIR) + '.cmd')
  $env:PROCESSOR_ARCHITECTURE = 'AMD64'
  $env:PROCESSOR_ARCHITEW6432 = ''

  $global:HitherInstallerTest.Tamper = $true
  $rejected = $false
  try { & $installer } catch {
    if ($_.Exception.Message -ne 'Download checksum mismatch.') { throw }
    $rejected = $true
  }
  if (-not $rejected -or (Test-Path (Join-Path $installDir 'releases/1.0.0'))) { throw 'A corrupt download was accepted.' }
  $global:HitherInstallerTest.Tamper = $false

  & $installer
  $current = Get-Item (Join-Path $installDir 'current')
  if ($current.LinkType -ne 'Junction' -or ($current.Target | Select-Object -First 1) -notmatch 'releases\\1\.0\.0$') { throw 'current does not point at the verified release.' }
  if (-not (Get-Content $launcher -Raw).Contains((Join-Path $installDir 'current\hither.exe'))) { throw 'Launcher does not run the current release.' }
  $downloads = $global:HitherInstallerTest.Downloads
  & $installer
  if ($global:HitherInstallerTest.Downloads -ne $downloads) { throw 'An installed release was downloaded again.' }

  New-Item -ItemType Directory -Force -Path $env:HITHER_STATE_DIR | Out-Null
  Set-Content (Join-Path $env:HITHER_STATE_DIR 'device.json') '{"url":"https://installer.fixture.test"}'
  & ([scriptblock]::Create((irm 'https://installer.fixture.test/install.ps1'))) TESTCODE
  $calls = Get-Content (Join-Path $env:HITHER_STATE_DIR 'calls.jsonl')
  if ($calls -notcontains '["pair","TESTCODE"]') { throw 'Pairing did not run.' }
  if ($calls -notcontains '["service","install"]') { throw 'An already paired computer did not repair/start its background helper.' }
  Clear-Content (Join-Path $env:HITHER_STATE_DIR 'calls.jsonl')
  $rejected = $false
  try { & ([scriptblock]::Create((irm 'https://installer.fixture.test/install.ps1'))) REFUSED } catch {
    if ($_.Exception.Message -ne 'Pairing failed.') { throw }
    $rejected = $true
  }
  if (-not $rejected) { throw 'A refused setup code was reported as success.' }
  $calls = Get-Content (Join-Path $env:HITHER_STATE_DIR 'calls.jsonl')
  if ($calls -notcontains '["service","install"]') { throw 'A refused setup code left the previous helper running.' }
  & ([scriptblock]::Create((irm 'https://installer.fixture.test/install.ps1'))) ENROLL123 -Enroll
  $calls = Get-Content (Join-Path $env:HITHER_STATE_DIR 'calls.jsonl')
  if ($calls -notcontains '["enroll","ENROLL123"]') { throw 'Enrollment argument did not reach the helper.' }
  foreach ($invalidCode in @('abc', "ABC`n", 'ABC;throw', '$(throw)', '')) {
    $rejected = $false
    try { & ([scriptblock]::Create((irm 'https://installer.fixture.test/install.ps1'))) $invalidCode } catch {
      if ($_.Exception.Message -ne 'Invalid setup code.') { throw }
      $rejected = $true
    }
    if (-not $rejected) { throw 'Invalid setup code was accepted.' }
  }
  & ([scriptblock]::Create((irm 'https://installer.fixture.test/install.ps1'))) '001234'
  $calls = Get-Content (Join-Path $env:HITHER_STATE_DIR 'calls.jsonl')
  if ($calls -notcontains '["pair","001234"]') { throw 'Numeric-looking codes lost their leading zeros.' }
  $env:HITHER_URL = ''
  $served = (Get-Content $installer -Raw).Replace('__HITHER_INSTALL_ORIGIN__', 'https://installer.fixture.test')
  & ([scriptblock]::Create($served))
  if ($env:HITHER_URL -ne 'https://installer.fixture.test') { throw 'Served origin did not reach the helper environment.' }
  $launcherText = Get-Content $launcher -Raw
  if (-not $launcherText.Contains('set "HITHER_STATE_DIR=' + $env:HITHER_STATE_DIR + '"')) { throw 'Launcher lost the chosen state directory.' }
  if (-not $launcherText.Contains('set "HITHER_URL=' + $env:HITHER_URL + '"')) { throw 'Launcher lost the chosen server.' }
  Write-Host 'PASS: verified release download and checksum rejection, current junction, release reuse, pairing/enrollment, numeric codes, invalid code rejection, served origin and background helper start'
} finally {
  foreach ($name in $savedEnvironment.Keys) { [Environment]::SetEnvironmentVariable($name, $savedEnvironment[$name]) }
  Remove-Item -Recurse -Force $temporary
  Remove-Variable -Scope Global -Name HitherInstallerTest
}
