@echo off
chcp 936 >nul
title 启动查词与英音服务
echo.
echo 正在启动本地容器（Ollama 查词 / Kokoro 英音）……
echo.
docker start freelingo-ollama freelingo-kokoro
echo.
echo 首次加载模型需要 15~40 秒；就绪后词卡页面右上角两个小圆点会变绿。
echo   Ollama  http://127.0.0.1:11434
echo   Kokoro  http://127.0.0.1:8880
echo.
echo 按任意键关闭本窗口。
pause >nul