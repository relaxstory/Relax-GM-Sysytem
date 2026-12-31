@echo off
setlocal
cd /d "%~dp0"
title Relax GM System - Manual editor

where node >nul 2>nul
if errorlevel 1 goto nonode

node server\editor.js
goto end

:nonode
echo Node.js was not found. Please install the LTS version from https://nodejs.org
echo and then run this file again.

:end
echo.
pause
