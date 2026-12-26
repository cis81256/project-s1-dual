@echo off
chcp 65001 >nul
title 勤務支援管理系統（軍網內網版）— Windows Server 2019 綠色免安裝伺服器
cd /d "%~dp0"

if not exist "config.json" (
  copy /Y "config.example.json" "config.json" >nul
)

echo ==============================================================
echo   正在啟動「勤務支援管理系統（軍網內網版）」...
echo   免安裝 IIS / 免安裝資料庫 / 內建 SQLite WAL 高併發引擎
echo ==============================================================

if exist "mil-server.exe" (
  echo [模式] 嘗試啟動獨立免安裝執行檔 mil-server.exe ...
  "mil-server.exe"
  if errorlevel 1 (
    echo [提示] mil-server.exe 受 Windows 應用程式控制或未放行，自動改用內附 mil_server.py 啟動...
    python "mil_server.py"
  )
) else (
  echo [模式] 啟動內附 mil_server.py ...
  python "mil_server.py"
)

pause
