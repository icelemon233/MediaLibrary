param([string]$FfmpegPath=(Get-Command ffmpeg -ErrorAction SilentlyContinue).Source)
$ErrorActionPreference='Stop'
$root=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$toolRoot=Join-Path $root '.deps\tools'
$exifArchive=Join-Path $root '.deps\exiftool-package.zip'
$expectedExif='ab75b37515385a753aa60a58f68ffffe1ff81e43b319df9540978fb19e0580e5'
$expectedFfmpeg='05f4251bce9293c2ab492cb17ca7724a0ffd0d06c881ba2ee83b82a89c2fc740'
New-Item -ItemType Directory -Force -Path $toolRoot,(Join-Path $root '.deps\licenses') | Out-Null
if(-not (Test-Path -LiteralPath $exifArchive)){
  $response=Invoke-WebRequest 'https://sourceforge.net/projects/exiftool/files/exiftool-13.61_64.zip/download'
  $download=[Net.WebUtility]::HtmlDecode([regex]::Match($response.Content,'https://downloads\.sourceforge\.net/project/exiftool/exiftool-13\.61_64\.zip\?[^"\s<>]+').Value)
  if(-not $download -or ([Uri]$download).Host -ne 'downloads.sourceforge.net'){throw 'Official ExifTool download link unavailable'}
  Invoke-WebRequest -Uri $download -OutFile $exifArchive
}
if((Get-FileHash -LiteralPath $exifArchive).Hash.ToLowerInvariant() -ne $expectedExif){throw 'ExifTool package checksum mismatch'}
if(-not (Test-Path -LiteralPath (Join-Path $toolRoot 'exiftool\exiftool.exe'))){
  $expanded=Join-Path $root '.deps\exiftool'
  Expand-Archive -LiteralPath $exifArchive -DestinationPath $expanded -Force
  Copy-Item -LiteralPath (Join-Path $expanded 'exiftool-13.61_64') -Destination (Join-Path $toolRoot 'exiftool') -Recurse -Force
  Copy-Item -LiteralPath (Join-Path $toolRoot 'exiftool\exiftool(-k).exe') -Destination (Join-Path $toolRoot 'exiftool\exiftool.exe') -Force
}
$bundledFfmpeg=Join-Path $toolRoot 'ffmpeg.exe'
if(-not (Test-Path -LiteralPath $bundledFfmpeg)){
  if(-not $FfmpegPath -or -not (Test-Path -LiteralPath $FfmpegPath)){throw 'Provide the pinned Gyan FFmpeg 9.0 full-build executable using -FfmpegPath.'}
  Copy-Item -LiteralPath $FfmpegPath -Destination $bundledFfmpeg
}
if((Get-FileHash -LiteralPath $bundledFfmpeg).Hash.ToLowerInvariant() -ne $expectedFfmpeg){throw 'FFmpeg checksum mismatch'}
if($FfmpegPath){$distributionRoot=Split-Path (Split-Path $FfmpegPath -Parent) -Parent;foreach($name in @('LICENSE','README.txt')){if(Test-Path -LiteralPath (Join-Path $distributionRoot $name)){Copy-Item -LiteralPath (Join-Path $distributionRoot $name) -Destination (Join-Path $root ('.deps\licenses\ffmpeg-'+$name+'.txt')) -Force}}}
[ordered]@{exiftool=@{version='13.61';url='https://sourceforge.net/projects/exiftool/files/exiftool-13.61_64.zip/download';sha256=$expectedExif};ffmpeg=@{version='9.0-full_build';provider='Gyan';source='https://www.gyan.dev/ffmpeg/builds/';sha256=$expectedFfmpeg}} | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $root '.deps\tools-manifest.json') -Encoding utf8NoBOM
Write-Output 'PASS media tool versions and hashes'
