@echo off
title APK Vault Server
cd /d "%~dp0"
echo Dang khoi dong APK Vault tai http://localhost:3000 ...
start "" http://localhost:3000
node server.js
pause
