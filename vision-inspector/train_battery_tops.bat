@echo off
rem Makes the battery cell top images, trains the vision inspector on them, and reports how well it sorts them.
cd /d "%~dp0"

echo.
echo [1/3] Making battery cell top images (good, scratched, dented)...
.venv\Scripts\python.exe make_battery_tops.py || goto :fail

echo.
echo [2/3] Training the inspector on the good tops. This takes a few minutes...
.venv\Scripts\python.exe train.py battery_top > train_battery_top.log 2>&1 || goto :fail
findstr /C:"image_AUROC" /C:"image_F1Score" train_battery_top.log

echo.
echo [3/3] Checking how PASS / REVIEW / REJECT sorts the test tops...
.venv\Scripts\python.exe band_report.py battery_top > band_report_battery_top.txt 2>&1 || goto :fail
type band_report_battery_top.txt

echo.
echo Done. Start the inspector with:  .venv\Scripts\python.exe service.py
pause
exit /b 0

:fail
echo.
echo Something went wrong. See the messages above, or train_battery_top.log.
pause
exit /b 1
