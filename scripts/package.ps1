param([string]$Dotnet='', [switch]$SkipChecks, [switch]$PayloadOnly, [switch]$PackageOnly)
$ErrorActionPreference='Stop'
$root=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
& (Join-Path $PSScriptRoot 'build.ps1') -Dotnet $Dotnet -SkipTests:$SkipChecks
$current=Get-Content -LiteralPath (Join-Path $root '.packaging\latest-payload.json') -Raw|ConvertFrom-Json
if($PayloadOnly){Write-Output $current.payload;return}
if(-not $env:CINNA_ZIG -and $env:ZIG){$env:CINNA_ZIG=$env:ZIG}
$compiler=$env:INNOSETUP_ISCC
$setup=Join-Path $root ('installers\MediaLibrary-'+$current.version+'-windows-x64-setup.exe')
if(Test-Path -LiteralPath $setup){
  $previous=Join-Path $root ('.packaging\previous-candidates\'+[Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Force -Path $previous|Out-Null
  Copy-Item -LiteralPath $setup -Destination (Join-Path $previous ([IO.Path]::GetFileName($setup)))
}
& (Join-Path $root 'installer\inno\build.ps1') -PayloadDirectory $current.payload -Version $current.version -OutputFile $setup -CompilerPath $compiler -RecordDirectory $current.records
if($LASTEXITCODE -ne 0){throw 'Installer build failed'}
[ordered]@{product='MediaLibrary';version=$current.version;setup=$setup;sha256=(Get-FileHash -LiteralPath $setup).Hash.ToLowerInvariant();payload=$current.payload;records=$current.records;packageOnly=[bool]$PackageOnly;dailyInstalled=$false}|ConvertTo-Json|Set-Content -LiteralPath (Join-Path $root '.packaging\current.json') -Encoding utf8NoBOM
Write-Output $setup
