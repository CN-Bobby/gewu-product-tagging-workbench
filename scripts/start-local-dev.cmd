@echo off
setlocal
cd /d "%~dp0.."
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0local-dev.ps1" -Action Start
if errorlevel 1 (
  echo Startup failed. Review local-dev-data\logs\api.err.log or web.err.log.
  pause
  exit /b 1
)
exit /b 0
