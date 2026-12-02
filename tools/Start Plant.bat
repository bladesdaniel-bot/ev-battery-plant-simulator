@echo off
rem One click to start the whole EV battery plant:
rem   1. the AI vision inspector (port 8091)
rem   2. the SPC monitor (port 8090), which opens its dashboard
rem   3. the plant simulator, plus the Line HMI
rem Anything already running is left alone.
title Start EV battery plant
rem Works from the folder that holds both repos, or from the simulator repo's tools folder.
rem Paths are quoted everywhere, because folder names can have an & in them.
set "HERE=%~dp0"
cd /d "%HERE%"
set "ROOT="
if exist "%HERE%spc-monitor\" set "ROOT=%HERE%"
if not defined ROOT for %%I in ("%HERE%..\..") do set "ROOT=%%~fI\"
set "SIM="
if exist "%HERE%..\dist\Dashboard.html" for %%I in ("%HERE%..") do set "SIM=%%~fI\"
if not defined SIM if exist "%ROOT%EV battery plant simulator\dist\Dashboard.html" set "SIM=%ROOT%EV battery plant simulator\"
if not defined SIM if exist "%ROOT%ev-battery-plant-simulator\dist\Dashboard.html" set "SIM=%ROOT%ev-battery-plant-simulator\"
set "MON=%ROOT%spc-monitor\"
if not defined SIM goto :notfound
if not exist "%MON%spc-monitor.exe" goto :notfound

echo.
echo  [1/3] Vision inspector
curl -s -o nul -m 2 http://localhost:8091/health
if not errorlevel 1 (
  echo        already running
  goto monitor
)
start "Vision inspector - leave this window open" /d "%SIM%vision-inspector" cmd /c start_inspector.bat
echo        starting, the AI model takes about 15 to 30 seconds to load...
set tries=0
:waitvision
timeout /t 2 /nobreak >nul
curl -s -o nul -m 2 http://localhost:8091/health
if not errorlevel 1 goto visionready
set /a tries+=1
if %tries% lss 60 goto waitvision
echo        still not ready after 2 minutes. Check the inspector window for errors.
echo        Carrying on without it: modules pass uninspected until it is up.
goto monitor
:visionready
echo        ready

:monitor
echo  [2/3] SPC monitor
curl -s -o nul -m 2 http://localhost:8090/health
if not errorlevel 1 (
  echo        already running
  goto sim
)
start "" /d "%MON%." "%MON%spc-monitor.exe"
set tries=0
:waitmonitor
timeout /t 1 /nobreak >nul
curl -s -o nul -m 2 http://localhost:8090/health
if not errorlevel 1 goto monitorready
set /a tries+=1
if %tries% lss 20 goto waitmonitor
echo        did not start. Check the SPC monitor window for errors.
pause
exit /b 1
:monitorready
echo        ready, dashboard opened

:sim
echo  [3/3] Plant simulator and Line HMI
rem A sim that is already open keeps sending data. A second copy would fight with it, so skip it.
curl -s -m 2 http://localhost:8090/stations | findstr /c:"\"live\":true" >nul
if not errorlevel 1 (
  echo        sim already running
  goto hmi
)
start "" "%SIM%dist\Dashboard.html"
timeout /t 3 /nobreak >nul
:hmi
start "" http://localhost:8090/hmi

echo.
echo  All started. Leave the vision inspector and SPC monitor windows open while the plant runs.
timeout /t 8
exit /b 0

:notfound
echo.
echo  Could not find both projects. Put the simulator repo (ev-battery-plant-simulator) and the
echo  spc-monitor repo side by side in one folder, build the simulator (npm run build), then run
echo  this file from that folder or from the simulator's tools folder.
pause
exit /b 1
