$ErrorActionPreference='Stop'
$root=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$fixture=Join-Path $root '.runtime\video-fixture'
New-Item -ItemType Directory -Force -Path (Join-Path $fixture 'Source'),(Join-Path $fixture 'Library'),(Join-Path $fixture 'AppData') | Out-Null
$ffmpeg=Join-Path $root '.deps\tools\ffmpeg.exe'
$items=@(
  @{Name='20261003_120000_DemoVideo_001.mp4';Codec='libx264';Time='2026-10-03T04:00:00Z'},
  @{Name='20261003_120100_DemoVideo_001.mp4';Codec='libx265';Time='2026-10-03T04:01:00Z'},
  @{Name='20261003_120200_DemoVideo_001.mov';Codec='libx264';Time='2026-10-03T04:02:00Z'}
)
foreach($item in $items){
  $output=Join-Path $fixture ('Source\'+$item.Name)
  $videoArguments=@('-nostdin','-hide_banner','-loglevel','error','-y','-f','lavfi','-i','testsrc2=size=640x360:rate=24','-f','lavfi','-i','sine=frequency=440:sample_rate=48000','-t','3','-c:v',$item.Codec,'-preset','ultrafast','-threads','2','-pix_fmt','yuv420p','-c:a','aac','-metadata',('creation_time='+$item.Time))
  if($item.Codec -eq 'libx265'){$videoArguments+=@('-x265-params','pools=1:frame-threads=1:log-level=error','-tag:v','hvc1')}
  & $ffmpeg @videoArguments $output
  if($LASTEXITCODE -ne 0){throw 'Video fixture generation failed'}
}
Write-Output $fixture
