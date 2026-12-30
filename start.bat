@echo off
setlocal
cd /d "%~dp0"
title Relax GM System

where node >nul 2>nul
if errorlevel 1 goto nonode

if exist "node_modules\.package-lock.json" goto run
echo First run: installing packages, internet connection required...
call npm ci --omit=optional --no-audit --no-fund
if errorlevel 1 goto failed

:run
node server\index.js
goto end

:nonode
echo Node.js was not found. Please install the LTS version from https://nodejs.org
echo and then run this file again.
goto end

:failed
echo Package installation failed. Check the internet connection and try again.

:end
echo.
pause
