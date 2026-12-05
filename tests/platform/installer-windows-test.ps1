$ErrorActionPreference = 'Stop'
$installer = Join-Path $PSScriptRoot '../../public/install.ps1'
$temporary = Join-Path ([System.IO.Path]::GetTempPath()) ([System.IO.Path]::GetRandomFileName())
$systemNode = (Get-Command node -CommandType Application | Select-Object -First 1).Source
$realNode = Join-Path $temporary 'system-node/node.exe'
$savedEnvironment = @{}
foreach ($name in @('LOCALAPPDATA', 'HITHER_STATE_DIR', 'HITHER_URL', 'PROCESSOR_ARCHITECTURE', 'PROCESSOR_ARCHITEW6432', 'HITHER_RUNTIME_DIR')) {
  $savedEnvironment[$name] = [Environment]::GetEnvironmentVariable($name)
}
$global:HitherInstallerTest = @{ Downloads = 0; Tamper = $false; MissingNode = $true; OldNode = $null; Archive = $null }
function Get-Command {
  param($Name, $CommandType, $ErrorAction)
  if ($Name -eq 'node' -and $global:HitherInstallerTest.OldNode) { return @{ Source = $global:HitherInstallerTest.OldNode } }
  if ($Name -eq 'node' -and $global:HitherInstallerTest.MissingNode) { return $null }
  if ($Name -eq 'node') { return @{ Source = $realNode } }
  Microsoft.PowerShell.Core\Get-Command $Name -CommandType Application -ErrorAction $ErrorAction | Select-Object -First 1
}
function Invoke-WebRequest {
  param($Uri, $OutFile, [switch]$UseBasicParsing)
  if ($Uri -match '/node-v26.13.0-win-x64.zip$') {
    $global:HitherInstallerTest.Downloads++
    Copy-Item $global:HitherInstallerTest.Archive $OutFile
  } elseif ($Uri -match '/SHASUMS256.txt$') {
    $hash = if ($global:HitherInstallerTest.Tamper) { '0' * 64 } else { (Get-FileHash $global:HitherInstallerTest.Archive -Algorithm SHA256).Hash.ToLowerInvariant() }
    Set-Content $OutFile "$hash  node-v26.13.0-win-x64.zip"
  } elseif ($Uri -match '/hither-daemon.mjs$') {
    Set-Content $OutFile @'
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
if (process.argv[3] === 'prepare') { console.log(process.execPath); process.exit(0); }
appendFileSync(join(process.env.HITHER_STATE_DIR, 'calls.jsonl'), JSON.stringify(process.argv.slice(2)) + '\n');
'@
  } elseif ($Uri -match '/checksums.json$') {
    $daemon = Join-Path $global:HitherInstallerTest.InstallDir 'hither-daemon.mjs.tmp'
    $hash = (Get-FileHash $daemon -Algorithm SHA256).Hash.ToLowerInvariant()
    Set-Content $OutFile ('{"daemonSha256":"' + $hash + '"}')
  } else { throw "Unexpected download: $Uri" }
}
try {
  New-Item -ItemType Directory -Path $temporary | Out-Null
  New-Item -ItemType Directory -Force -Path (Join-Path $temporary 'system-node/node_modules/npm/bin') | Out-Null
  [System.IO.File]::WriteAllBytes($realNode, [System.IO.File]::ReadAllBytes($systemNode))
  Set-Content (Join-Path $temporary 'system-node/node_modules/npm/bin/npx-cli.js') '// fixture'
  if ($env:OS -ne 'Windows_NT') { & chmod +x $realNode }
  $fixture = Join-Path $temporary 'node-v26.13.0-win-x64'
  New-Item -ItemType Directory -Path $fixture | Out-Null
  [System.IO.File]::WriteAllBytes((Join-Path $fixture 'node.exe'), [System.IO.File]::ReadAllBytes($realNode))
  if ($env:OS -ne 'Windows_NT') { & chmod +x (Join-Path $fixture 'node.exe') }
  New-Item -ItemType Directory -Force -Path (Join-Path $fixture 'node_modules/npm/bin') | Out-Null
  Set-Content (Join-Path $fixture 'node_modules/npm/bin/npx-cli.js') '// fixture npm/npx'
  $global:HitherInstallerTest.Archive = Join-Path $temporary 'fixture.zip'
  Compress-Archive -Path $fixture -DestinationPath $global:HitherInstallerTest.Archive
  $env:LOCALAPPDATA = Join-Path $temporary 'home'
  $env:HITHER_STATE_DIR = Join-Path $temporary 'state'
  $env:HITHER_URL = 'https://installer.fixture.test'
  # SHA256::HashData is .NET 5+; Windows PowerShell 5.1 only has Create().
  function Get-ShortHash([string]$Text) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try { ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Text)))).Replace('-', '').ToLowerInvariant().Substring(0, 12) } finally { $sha.Dispose() }
  }
  $global:HitherInstallerTest.InstallDir = Join-Path $env:LOCALAPPDATA ('hither/' + (Get-ShortHash $env:HITHER_URL))
  $env:PROCESSOR_ARCHITECTURE = 'AMD64'
  $env:PROCESSOR_ARCHITEW6432 = ''
  & $installer
  $runtime = Join-Path $global:HitherInstallerTest.InstallDir 'runtime/node-v26.13.0-win-x64/node.exe'
  if (-not (Test-Path $runtime)) { throw 'Missing private runtime.' }
  if ($global:HitherInstallerTest.Downloads -ne 1) { throw 'Runtime was not downloaded.' }
  & $installer
  if ($global:HitherInstallerTest.Downloads -ne 1) { throw 'Private runtime was not reused.' }
  $npmCli = Join-Path $temporary 'system-node/node_modules/npm/bin/npx-cli.js'
  Remove-Item $npmCli
  $global:HitherInstallerTest.MissingNode = $false
  & $installer
  if (-not (Get-Content (Join-Path $global:HitherInstallerTest.InstallDir ('bin/hither-' + (Get-ShortHash $env:HITHER_STATE_DIR) + '.cmd')) -Raw).Contains($runtime)) { throw 'Node without npm/npx did not select the private runtime.' }
  if (-not (Test-Path (Join-Path (Split-Path $runtime) 'node_modules/npm/bin/npx-cli.js'))) { throw 'Private runtime is missing npm/npx.' }
  Set-Content $npmCli '// fixture'
  $global:HitherInstallerTest.MissingNode = $true
  $global:HitherInstallerTest.OldNode = Join-Path $temporary 'old-node.ps1'
  Set-Content $global:HitherInstallerTest.OldNode 'Write-Output 18.0.0; $global:LASTEXITCODE = 0'
  & $installer
  if (-not (Get-Content (Join-Path $global:HitherInstallerTest.InstallDir ('bin/hither-' + (Get-ShortHash $env:HITHER_STATE_DIR) + '.cmd')) -Raw).Contains($runtime)) { throw 'Old Node did not select the private runtime.' }
  $global:HitherInstallerTest.OldNode = $null
  $global:HitherInstallerTest.MissingNode = $false
  & $installer
  if (-not (Get-Content (Join-Path $global:HitherInstallerTest.InstallDir ('bin/hither-' + (Get-ShortHash $env:HITHER_STATE_DIR) + '.cmd')) -Raw).Contains($realNode)) { throw 'Existing Node was not reused.' }
  $global:HitherInstallerTest.MissingNode = $true
  Remove-Item -Recurse -Force (Split-Path $runtime)
  $global:HitherInstallerTest.Tamper = $true
  $rejected = $false
  try { & $installer } catch {
    if ($_.Exception.Message -ne 'Runtime checksum mismatch.') { throw }
    $rejected = $true
  }
  if (-not $rejected -or (Test-Path $runtime)) { throw 'Corrupt runtime was accepted.' }
  $global:HitherInstallerTest.Tamper = $false
  New-Item -ItemType Directory -Force -Path $env:HITHER_STATE_DIR | Out-Null
  Set-Content (Join-Path $env:HITHER_STATE_DIR 'device.json') '{"url":"https://installer.fixture.test"}'
  $global:HitherInstallerTest.MissingNode = $false
  function Invoke-RestMethod { param($Uri) Get-Content $installer -Raw }
  & ([scriptblock]::Create((irm 'https://installer.fixture.test/install.ps1'))) TESTCODE
  $calls = Get-Content (Join-Path $env:HITHER_STATE_DIR 'calls.jsonl')
  if ($calls -notcontains '["pair","TESTCODE"]') { throw 'Pairing did not run.' }
  if ($calls -notcontains '["service","install"]') { throw 'An already paired computer did not repair/start its background helper.' }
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
  $launcherText = Get-Content (Join-Path $global:HitherInstallerTest.InstallDir ('bin/hither-' + (Get-ShortHash $env:HITHER_STATE_DIR) + '.cmd')) -Raw
  if (-not $launcherText.Contains('set "HITHER_STATE_DIR=' + $env:HITHER_STATE_DIR + '"')) { throw 'Launcher lost the chosen state directory.' }
  if (-not $launcherText.Contains('set "HITHER_URL=' + $env:HITHER_URL + '"')) { throw 'Launcher lost the chosen server.' }
  Write-Host 'PASS: argument pairing/enrollment, numeric codes, invalid code rejection, served origin; pairing starts or repairs the background helper; missing Node, private runtime reuse, old Node fallback, existing Node reuse, and checksum rejection'
} finally {
  foreach ($name in $savedEnvironment.Keys) { [Environment]::SetEnvironmentVariable($name, $savedEnvironment[$name]) }
  Remove-Item -Recurse -Force $temporary
  Remove-Variable -Scope Global -Name HitherInstallerTest
}
