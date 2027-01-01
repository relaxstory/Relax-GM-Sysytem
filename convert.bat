@echo off
setlocal
title Relax GM System - PDF to text manual
set "PYTHONUTF8=1"
set "ENVDIR=%USERPROFILE%\RelaxGM\converter"
set "PY=%ENVDIR%\Scripts\python.exe"

if exist "%ENVDIR%\ready.txt" goto run

rem Only versions supported by the OCR packages, best first.
set "PYV="
for %%v in (3.14 3.13 3.12 3.11) do if not defined PYV py -%%v -c "import sys; sys.exit(sys.maxsize < 2**32)" >nul 2>nul && set "PYV=%%v"
if not defined PYV goto nopython
echo First run: installing the converter, internet connection required...
py -%PYV% -m venv --clear "%ENVDIR%"
if errorlevel 1 goto failed
"%PY%" -m pip install --disable-pip-version-check -r "%~dp0tools\requirements.txt"
if errorlevel 1 goto failed
echo ok> "%ENVDIR%\ready.txt"

:run
"%PY%" "%~dp0tools\convert.py" %*
goto end

:nopython
echo Python 3.14 (64-bit) was not found. Version 3.15 is not supported yet.
echo Please install it from https://www.python.org/downloads/windows/ and run this file again.
goto end

:failed
echo Installation failed. Check the internet connection and try again.

:end
echo.
pause
