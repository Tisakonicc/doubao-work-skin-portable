@echo off
rem 撤销自动配置：把豆包快捷方式恢复成原样，并移除开机自启。
chcp 65001 >nul
cd /d "%~dp0"
set "DWS_STATE_ROOT=%~dp0data"
set "DWS_SKINS_DIR=%~dp0skins"

if not exist "%~dp0runtime\node.exe" (
  echo 缺少 runtime\node.exe，请重新解压完整的绿色版压缩包。
  pause
  exit /b 1
)

"%~dp0runtime\node.exe" "%~dp0skin.mjs" autoskin-off
echo.
pause
