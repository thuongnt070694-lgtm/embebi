@echo off
title EMBEBI Launcher
cd /d "%~dp0"

if not exist "node_modules\electron\dist\electron.exe" (
  echo [1/3] Dang cai dat thu vien lan dau...
  call npm.cmd install
  if errorlevel 1 (
    echo Loi cai dat thu vien!
    pause
    exit /b 1
  )
)

if not exist "dist-electron\electron\main.js" goto do_build
if not exist "dist-host\index.html" goto do_build
if not exist "dist-gallery\index.html" goto do_build
goto do_start

:do_build
echo [2/3] Dang build giao dien va Electron...
call npm.cmd run build
if errorlevel 1 (
  echo Loi build ung dung!
  pause
  exit /b 1
)

:do_start
start "" wscript.exe "%~dp0Start-EMBEBI.vbs"
exit
