# 后台启动「雅思词卡」服务：关掉窗口服务也不会退出
$ErrorActionPreference = 'Continue'
$AppDir = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $AppDir
$Runtime  = Join-Path $AppDir 'runtime.json'
$DefaultUrl = 'http://127.0.0.1:8765/'

function Test-Port([string]$u) {
  try {
    $uri = [uri]$u
    $c = New-Object Net.Sockets.TcpClient
    $ok = $c.ConnectAsync($uri.Host, $uri.Port).Wait(1200)
    $alive = ($ok -and $c.Connected)
    $c.Close()
    return $alive
  } catch { return $false }
}

function Get-Health([string]$u) {
  try { return Invoke-RestMethod -Uri ($u + 'api/health') -TimeoutSec 8 } catch { return $null }
}

function Open-Url([string]$u) { try { Start-Process $u | Out-Null } catch {} }

function Get-RunningUrl {
  if (Test-Path -LiteralPath $Runtime) {
    try {
      $j = Get-Content -LiteralPath $Runtime -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($j.url -and (Test-Port $j.url) -and $j.pid -and (Get-Process -Id $j.pid -ErrorAction SilentlyContinue)) {
        return $j.url
      }
    } catch {}
  }
  if (Test-Port $DefaultUrl) { return $DefaultUrl }
  return $null
}

$url = Get-RunningUrl
if ($url) {
  Write-Host ''
  Write-Host "词卡服务已经在后台运行：$url"
  Write-Host '已在浏览器中打开，不用重复启动。'
  Open-Url $url
  Start-Sleep -Milliseconds 600
  exit 0
}

# 找 Python
$py = $null
$cands = @(
  (Join-Path $env:LOCALAPPDATA 'Python\bin\python.exe'),
  (Join-Path $env:LOCALAPPDATA 'Programs\Python\Python314\python.exe'),
  (Join-Path $env:LOCALAPPDATA 'Programs\Python\Python313\python.exe'),
  (Join-Path $env:LOCALAPPDATA 'Programs\Python\Python312\python.exe'),
  (Join-Path $env:LOCALAPPDATA 'Programs\Python\Python311\python.exe'),
  'C:\Python314\python.exe',
  'C:\Python313\python.exe',
  'C:\Python312\python.exe'
)
foreach ($c in $cands) { if (Test-Path -LiteralPath $c) { $py = $c; break } }
if (-not $py) {
  $w = Get-Command python -ErrorAction SilentlyContinue
  if ($w -and $w.Source -and $w.Source -notlike '*WindowsApps*') { $py = $w.Source }
}
if (-not $py) {
  Write-Host ''
  Write-Host '[错误] 没有找到 Python 3。请安装 Python 3，安装时勾选 Add python.exe to PATH。'
  exit 1
}
if (-not (Test-Path -LiteralPath (Join-Path $AppDir 'server.py'))) {
  Write-Host '[错误] 找不到 server.py，请确认词卡文件完整。'
  exit 1
}

$pyw = Join-Path (Split-Path -Parent $py) 'pythonw.exe'
if (-not (Test-Path -LiteralPath $pyw)) { $pyw = $py }

Write-Host ''
Write-Host "正在后台启动（Python: $py）..."
Start-Process -FilePath $pyw -ArgumentList 'server.py','--no-browser' -WorkingDirectory $AppDir -WindowStyle Hidden | Out-Null

$url = $null
for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Milliseconds 400
  if (Test-Path -LiteralPath $Runtime) {
    try {
      $j = Get-Content -LiteralPath $Runtime -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($j.url -and (Test-Port $j.url)) { $url = $j.url; break }
    } catch {}
  }
}

if (-not $url) {
  Write-Host '[失败] 服务没有启动成功。请检查是否被安全软件拦截，或在命令行运行 python server.py 查看报错。'
  exit 1
}

Write-Host ''
Write-Host "已启动：$url"
$h = Get-Health $url
if ($h) {
  $o = if ($h.ollama) { '已连接' } else { '未连接（查生词不可用）' }
  $t = if ($h.tts) { '已连接' } else { '未连接（会退回系统语音）' }
  Write-Host "  Ollama 查词：$o"
  Write-Host "  英音语音：$t"
}
Write-Host ''
Write-Host '服务已在后台运行，关掉这个窗口不会停止服务。'
Write-Host '停止服务：双击「停止词卡.bat」'
Open-Url $url
Start-Sleep -Milliseconds 900
exit 0