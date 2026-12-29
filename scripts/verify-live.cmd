@echo off
rem universal-github-mcp live verification launcher (ASCII only: cmd.exe reads .cmd in the console code page)
chcp 65001 >nul
if "%GITHUB_TOKEN%"=="" (
  echo.
  echo   [universal-github-mcp] GITHUB_TOKEN is not set in this window.
  echo   [universal-github-mcp] PowerShell:  $env:GITHUB_TOKEN = "ghp_xxxx"
  echo   [universal-github-mcp] Create one at https://github.com/settings/tokens
  echo.
  pause
  exit /b 2
)
node --use-system-ca "%~dp0verify-live.mjs" %*
set CODE=%ERRORLEVEL%
echo.
pause
exit /b %CODE%