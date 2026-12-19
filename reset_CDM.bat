@echo off
title EMBEBI - reset_CDM (Che do hien CMD)
cd /d "%~dp0"

echo ==================================================
echo   EMBEBI - reset_CDM
echo   Reset ung dung + Build code moi + Hien CMD log
echo ==================================================
echo.

echo [1/4] Dang tat tien trinh EMBEBI dang chay ngam (giu nguyen Tunnel)...
taskkill /F /IM electron.exe >nul 2>&1
timeout /t 1 /nobreak >nul

if not exist "node_modules\electron\dist\electron.exe" (
  echo [2/4] Dang cai dat thu vien lan dau...
  call npm.cmd install
  if errorlevel 1 (
    echo Loi cai dat thu vien!
    pause
    exit /b 1
  )
) else (
  echo [2/4] Thu vien da san sang.
)

echo [3/4] Dang build lai code moi nhat...
call npm.cmd run build
if errorlevel 1 (
  echo.
  echo [LOI] Build that bai! Vui long kiem tra thong bao loi o tren.
  pause
  exit /b 1
)

echo [4/4] Dang khoi dong EMBEBI kem man hinh CMD...
echo (Khong tat cua so nay neu ban muon theo doi log CMD; dong bang Ctrl+C hoac nut X)
echo.
call npx.cmd electron .
