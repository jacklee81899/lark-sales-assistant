@echo off
cd /d "%~dp0"
call npm run list-chats
echo.
echo Copy the test group's chat_id into ALLOWED_CHAT_IDS in .env
pause
