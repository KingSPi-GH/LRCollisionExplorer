@echo off
if "%~1"=="" (
    py -3 "%~dp0explorer.py" --help
) else (
    py -3 "%~dp0explorer.py" %*
)
pause
