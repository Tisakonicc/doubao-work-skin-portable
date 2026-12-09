@echo off
rem 豆包皮肤 · 绿色版启动器
rem 双击即带皮肤启动豆包工作；所有数据与皮肤都在本文件夹内，不写注册表、不创建桌面快捷方式。
chcp 65001 >nul
setlocal

if /i "%~1"=="__run" goto run
rem 第一次启动时把自己隐藏起来，避免黑框长时间停留；失败会弹窗提示。
powershell -NoProfile -WindowStyle Hidden -Command "Start-Process -WindowStyle Hidden -FilePath '%~f0' -ArgumentList '__run'"
exit /b 0

:run
cd /d "%~dp0"
set "NODE_OPTIONS="
set "NODE_PATH="
set "DWS_STATE_ROOT=%~dp0data"
set "DWS_SKINS_DIR=%~dp0skins"
set "NODE=%~dp0runtime\node.exe"

if not exist "%NODE%" (
  call :fail "缺少 runtime\node.exe。请重新解压完整的绿色版压缩包。"
  exit /b 1
)
if not exist "%~dp0skin.mjs" (
  call :fail "项目文件不完整，缺少 skin.mjs。请重新解压。"
  exit /b 1
)

"%NODE%" "%~dp0skin.mjs" start > "%~dp0launcher.log" 2>&1
if errorlevel 2 (
  rem 豆包工作已在运行但没有调试接口：双击视为授权重启一次
  "%NODE%" "%~dp0skin.mjs" start --force >> "%~dp0launcher.log" 2>&1
)
if errorlevel 1 (
  call :fail "皮肤启动失败，详见同目录 launcher.log。"
  exit /b 1
)
exit /b 0

:fail
powershell -NoProfile -Command "Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show('%~1','豆包皮肤')" >nul 2>&1
exit /b 1
