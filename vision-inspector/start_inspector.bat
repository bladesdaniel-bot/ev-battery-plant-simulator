@echo off
rem Starts the vision inspector for the plant simulator. Leave this window open while the sim runs.
cd /d "%~dp0"
.venv\Scripts\python.exe service.py
pause
