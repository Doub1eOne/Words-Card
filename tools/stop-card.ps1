# 停止「雅思词卡」后台服务
$ErrorActionPreference = 'Continue'
$AppDir = Split-Path -Parent $PSScriptRoot
$Runtime = Join-Path $AppDir 'runtime.json'
$done = 0

if (Test-Path -LiteralPath $Runtime) {
  try {
    $j = Get-Content -LiteralPath $Runtime -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($j.pid -and (Get-Process -Id $j.pid -ErrorAction SilentlyContinue)) {
      Stop-Process -Id $j.pid -Force
      $done++
    }
  } catch {}
}

if ($done -eq 0) {
  $procs = Get-CimInstance Win32_Process -Filter "Name='python.exe' OR Name='pythonw.exe'" |
    Where-Object { $_.CommandLine -and $_.CommandLine -like '*server.py*' }
  foreach ($p in $procs) { Stop-Process -Id $p.ProcessId -Force; $done++ }
}

Remove-Item -LiteralPath $Runtime -Force -ErrorAction SilentlyContinue

Write-Host ''
if ($done -gt 0) { Write-Host "已停止词卡服务（$done 个进程）。" }
else { Write-Host '词卡服务当前没有在运行。' }
Write-Host ''
Start-Sleep -Milliseconds 700