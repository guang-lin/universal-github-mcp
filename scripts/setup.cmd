@echo off
chcp 65001 >nul
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup.ps1" %*
set "RC=%ERRORLEVEL%"
echo.
echo,%CMDCMDLINE% | find /i "%~nx0" >nul
if errorlevel 1 goto :from_shell
echo 向导已结束（退出码 %RC%）。按任意键关闭这个窗口...
pause >nul
exit /b %RC%
:from_shell
if not "%RC%"=="0" pause
exit /b %RC%