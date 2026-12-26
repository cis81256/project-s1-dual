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
  echo [模式] 啟動獨立免安裝執行檔 mil-server.exe ...
  "mil-server.exe"
) else (
  echo [模式] 偵測本機 Python 執行 mil_server.py ...
  python "mil_server.py"
)

pause
