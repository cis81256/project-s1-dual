<#
.SYNOPSIS
  Windows Server 2019 一鍵打包搬移腳本（含資料庫熱備份，30 秒換伺服器復原）
#>
param(
  [string]$OutDir = ".\backups"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root

if (-not (Test-Path $OutDir)) {
  New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
}

$stamp = Get-Date -Format "yyyyMMdd_HHmmss"
$stage = Join-Path $OutDir "stage_$stamp"
$zipPath = Join-Path $OutDir "ProjectS1_MilPortable_Backup_$stamp.zip"

New-Item -ItemType Directory -Path $stage -Force | Out-Null

# 複製主程式、前端靜態檔、設定與腳本
foreach ($item in @("mil-server.exe", "mil_server.py", "crypto_sync.py", "config.json", "config.example.json", "啟動軍網伺服器.bat", "安裝為Windows背景服務.ps1", "一鍵打包搬移.ps1", "README_WS2019部署手冊.md")) {
  if (Test-Path $item) { Copy-Item $item $stage -Force }
}
if (Test-Path "web") { Copy-Item "web" (Join-Path $stage "web") -Recurse -Force }
New-Item -ItemType Directory -Path (Join-Path $stage "data") -Force | Out-Null

# 使用 SQLite Online Backup API 安全熱備份 WAL 資料庫（不中斷線上服務）
if (Test-Path "data\mil_s1_dual.db") {
  $srcDb = (Resolve-Path "data\mil_s1_dual.db").Path
  $dstDb = Join-Path $stage "data\mil_s1_dual.db"
  $py = Get-Command python -ErrorAction SilentlyContinue
  if ($py) {
    python -c "import sqlite3; s=sqlite3.connect(r'$srcDb'); d=sqlite3.connect(r'$dstDb'); s.backup(d); d.close(); s.close()"
  } else {
    Copy-Item "data\mil_s1_dual.db*" (Join-Path $stage "data") -Force
  }
}

Compress-Archive -Path "$stage\*" -DestinationPath $zipPath -Force
Remove-Item $stage -Recurse -Force

Write-Host "✅ 一鍵搬移備份包已產出：$zipPath" -ForegroundColor Green
Write-Host "   換新伺服器只要將此 ZIP 解壓縮並雙擊「啟動軍網伺服器.bat」即可 30 秒復原上線！"
