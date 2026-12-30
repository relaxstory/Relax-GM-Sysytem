@echo off
setlocal
cd /d "%~dp0"
title Relax GM System - Update

where node >nul 2>nul
if errorlevel 1 goto nonode

rem This block is parsed as a whole, so replacing this file during the update is safe.
(
  node server\update.js
  echo.
  pause
  exit /b
)

:nonode
echo Node.js was not found. Please install the LTS version from https://nodejs.org
echo.
pause
