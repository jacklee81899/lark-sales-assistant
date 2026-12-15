@echo off
cd /d "%~dp0"
call npm run export-history
pause
