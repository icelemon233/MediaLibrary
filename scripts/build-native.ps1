param([string]$Dotnet='')
$ErrorActionPreference='Stop'
$root=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if(-not $Dotnet){
  $Dotnet=if($env:DOTNET_ROOT -and (Test-Path (Join-Path $env:DOTNET_ROOT 'dotnet.exe'))){Join-Path $env:DOTNET_ROOT 'dotnet.exe'}else{'dotnet'}
}
$version=(Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw|ConvertFrom-Json).version
$output=Join-Path $root 'native\MediaLibrary.Native\publish'
foreach($process in @(Get-Process -Name 'MediaLibrary.Native' -ErrorAction SilentlyContinue)){
  if($process.Path -and $process.Path.StartsWith($output+'\',[StringComparison]::OrdinalIgnoreCase)){throw '请先正常退出开发版 MediaLibrary，再重新构建服务。'}
}
$stage=Join-Path $root ('.packaging\native-'+[Guid]::NewGuid().ToString('N'))
& $Dotnet publish (Join-Path $root 'native\MediaLibrary.Native\MediaLibrary.Native.csproj') -c Release -r win-x64 --self-contained true -o $stage -p:Version=$version -p:DebugSymbols=false -p:DebugType=None --nologo
if($LASTEXITCODE -ne 0){throw 'Native worker build failed'}
if((Get-Item -LiteralPath (Join-Path $stage 'MediaLibrary.Native.exe')).Length -lt 5000000){throw 'Expected a self-contained worker'}
if(Test-Path -LiteralPath $output){
  $resolved=(Resolve-Path -LiteralPath $output).Path
  if($resolved -ne $output -or -not $resolved.StartsWith($root+'\',[StringComparison]::OrdinalIgnoreCase) -or ((Get-Item -LiteralPath $output).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Native output path is outside this project'}
  Remove-Item -LiteralPath $output -Recurse -Force
}
$resolvedStage=(Resolve-Path -LiteralPath $stage).Path
if(-not $resolvedStage.StartsWith($root+'\',[StringComparison]::OrdinalIgnoreCase) -or ((Get-Item -LiteralPath $stage).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Native staging path is outside this project'}
Move-Item -LiteralPath $stage -Destination $output
Write-Output (Join-Path $output 'MediaLibrary.Native.exe')
