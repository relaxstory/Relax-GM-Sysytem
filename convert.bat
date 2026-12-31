@echo off
setlocal
title Relax GM System - PDF to text manual
set "PYTHONUTF8=1"
set "ENVDIR=%USERPROFILE%\RelaxGM\converter"
set "PY=%ENVDIR%\Scripts\python.exe"

if exist "%ENVDIR%\ready.txt" goto run

py -3 -c "import sys; sys.exit(sys.version_info < (3, 11) or sys.maxsize < 2**32)" >nul 2>nul
if errorlevel 1 goto nopython
echo First run: installing the converter, internet connection required...
py -3 -m venv "%ENVDIR%"
if errorlevel 1 goto failed
"%PY%" -m pip install --disable-pip-version-check -r "%~dp0tools\requirements.txt"
if errorlevel 1 goto failed
echo ok> "%ENVDIR%\ready.txt"

:run
"%PY%" "%~dp0tools\convert.py" %*
goto end

:nopython
echo Python 3.11 or newer (64-bit) was not found.
echo Please install it from https://www.python.org/downloads/windows/ and run this file again.
goto end

:failed
echo Installation failed. Check the internet connection and try again.

:end
echo.
pause
