<#
.SYNOPSIS
  免第三方工具！將「軍網內網版伺服器」註冊為 Windows Server 2019 開機自動背景執行工作
#>
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$exe = Join-Path $root "mil-server.exe"
$pyScript = Join-Path $root "mil_server.py"
$taskName = "ProjectS1_Dual_MilIntranetServer"

if (Test-Path $exe) {
  $action = New-ScheduledTaskAction -Execute $exe -WorkingDirectory $root
} else {
  $pyPath = (Get-Command python).Source
  $action = New-ScheduledTaskAction -Execute $pyPath -Argument "`"$pyScript`"" -WorkingDirectory $root
}

$trigger = New-ScheduledTaskTrigger -AtStartup
$principal = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null

# 開放本機防火牆 TCP 8080 供旅部內網連線
New-NetFirewallRule -DisplayName "勤務支援管理系統(軍網8080)" -Direction Inbound -Protocol TCP -LocalPort 8080 -Action Allow -ErrorAction SilentlyContinue | Out-Null

Start-ScheduledTask -TaskName $taskName
Write-Host "✅ 已註冊並啟動背景服務：$taskName（開機自動啟動，TCP 8080 已放行）" -ForegroundColor Green
