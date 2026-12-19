@echo off
title EMBEBI - Build Windows Installer (.exe)
cd /d "%~dp0"

if not exist "node_modules" (
  echo [1/2] Dang cai dat thu vien...
  call npm.cmd install
  if errorlevel 1 (
    pause
    exit /b 1
  )
)

echo [2/2] Dang dong goi file cai dat Windows (.exe)...
call npm.cmd run package:win
if errorlevel 1 (
  echo Loi dong goi!
  pause
  exit /b 1
)

echo.
echo Hoan tat! File cai dat nam trong thu muc: %~dp0release\
explorer "%~dp0release"
pause
