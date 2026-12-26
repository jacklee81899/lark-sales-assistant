@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Please install the LTS version from https://nodejs.org then run this file again.
  start https://nodejs.org
  pause
  exit /b
)
echo Node version:
node -v
echo Installing packages, please wait...
call npm install
echo.
echo Done. Next: open .env and fill in LARK_APP_ID, LARK_APP_SECRET and ANTHROPIC_API_KEY.
if not exist .env copy .env.example .env >nul
notepad .env
pause
