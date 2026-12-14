param([string]$Dotnet='', [switch]$SkipTests)
$ErrorActionPreference='Stop'
$root=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if(-not $Dotnet){$Dotnet=if($env:DOTNET_ROOT -and (Test-Path (Join-Path $env:DOTNET_ROOT 'dotnet.exe'))){Join-Path $env:DOTNET_ROOT 'dotnet.exe'}else{'dotnet'}}
Push-Location -LiteralPath $root
try {
  & pnpm assets
  if($LASTEXITCODE -ne 0){throw 'Asset export failed'}
  & pnpm build
  if($LASTEXITCODE -ne 0){throw 'Frontend build failed'}
  if(-not $SkipTests){
    & pnpm test
    if($LASTEXITCODE -ne 0){throw 'Frontend and desktop boundary tests failed'}
    & $Dotnet test tests/MediaLibrary.Tests.csproj --nologo
    if($LASTEXITCODE -ne 0){throw 'Native file workflow tests failed'}
  }
  & (Join-Path $PSScriptRoot 'build-native.ps1') -Dotnet $Dotnet
  if(-not $env:ZIG -and $env:CINNA_ZIG){$env:ZIG=$env:CINNA_ZIG}
  & node scripts/build-window-frame.mjs
  if($LASTEXITCODE -ne 0){throw 'Native window frame build failed'}
  & (Join-Path $PSScriptRoot 'prepare-tools.ps1')
  & node scripts/licenses.mjs
  if($LASTEXITCODE -ne 0){throw 'License collection failed'}
  if(-not $SkipTests){
    & pnpm test:worker
    if($LASTEXITCODE -ne 0){throw 'Worker and media resource regression failed'}
  }
  $version=(Get-Content -LiteralPath package.json -Raw|ConvertFrom-Json).version
  $identifier=[Guid]::NewGuid().ToString('N')
  $stage=Join-Path $root ('.packaging\electron-'+$identifier)
  if(-not(Test-Path -LiteralPath (Join-Path $root 'node_modules\electron\dist\electron.exe'))){
    & node node_modules/electron/install.js
    if($LASTEXITCODE -ne 0){throw 'Electron runtime installation failed'}
  }
  & pnpm exec electron-builder --dir --win --x64 ('--config.directories.output='+$stage)
  if($LASTEXITCODE -ne 0){throw 'Electron application packaging failed'}
  $payload=Join-Path $stage 'win-unpacked'
  $records=Join-Path $stage 'records'
  New-Item -ItemType Directory -Force -Path $records|Out-Null
  & node scripts/verify-package.mjs --payload $payload --record (Join-Path $records 'payload-verification.json')
  if($LASTEXITCODE -ne 0){throw 'Packaged payload validation failed'}
  Copy-Item -LiteralPath (Join-Path $root '.deps\tools-manifest.json') -Destination (Join-Path $records 'media-tools.json')
  $sourceFiles=@(& git -c core.quotepath=false ls-files --cached --others --exclude-standard | Sort-Object -Unique)
  if($LASTEXITCODE -ne 0){throw 'Source inventory failed'}
  $sourceRecord=@($sourceFiles|ForEach-Object {
    $source=[IO.Path]::GetFullPath((Join-Path $root $_))
    if(-not $source.StartsWith($root+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Source path leaves this project'}
    if(Test-Path -LiteralPath $source -PathType Leaf){[ordered]@{path=$_;sha256=(Get-FileHash -LiteralPath $source).Hash.ToLowerInvariant()}}
  })
  $sourceRecord|ConvertTo-Json -Depth 5|Set-Content -LiteralPath (Join-Path $records 'source-files.json') -Encoding utf8NoBOM
  $sourceArchive=[IO.Compression.ZipFile]::Open((Join-Path $records 'source.zip'),[IO.Compression.ZipArchiveMode]::Create)
  try {
    foreach($entry in $sourceRecord){
      $source=Join-Path $root $entry.path
      if(((Get-Item -LiteralPath $source).Attributes -band [IO.FileAttributes]::ReparsePoint) -or (Get-FileHash -LiteralPath $source).Hash.ToLowerInvariant() -ne $entry.sha256){throw ('Source changed during snapshot '+$entry.path)}
      [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($sourceArchive,$source,$entry.path.Replace('\','/'),[IO.Compression.CompressionLevel]::Optimal)|Out-Null
    }
  } finally {$sourceArchive.Dispose()}
  [ordered]@{product='MediaLibrary';version=$version;payload=$payload;records=$records;createdAt=[DateTimeOffset]::UtcNow.ToString('o');tests=(-not $SkipTests);dailyInstalled=$false}|ConvertTo-Json|Set-Content -LiteralPath (Join-Path $root '.packaging\latest-payload.json') -Encoding utf8NoBOM
  Write-Output $payload
} finally {Pop-Location}
