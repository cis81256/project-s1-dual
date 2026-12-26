# 更新紀錄（CHANGELOG）

## [v1.0.0] - 2026-12-26

### 新增（Added）
- 建立獨立雙網分離專案 `project-S1-dual`（保留原 `project-S1` 展示系統不動）。
- **外網／民網硬切割版 (`apps/civ-web`)**：桃園／中壢館即時冰櫃與火化量能監控、園區一鍵視訊通話、代號化冷鏈點交、AES-256-GCM 加密差異同步（附 QR Code）、雙層防截圖浮水印與保防鑑識工具。
- **內網／軍網免安裝綠色版 (`apps/mil-server` + `apps/mil-web` + `deploy/ws2019-portable`)**：Windows Server 2019 免安裝 SQLite WAL 單檔高併發後端、一鍵啟動／註冊背景服務／熱備份打包搬移腳本、AD/LDAPS 雙模設定預留、專長代碼 CSV 一鍵匯入、三級主官五級代理、士官戰場晉任、補充兵接收分配工作台、雙軌隨身識別卡（卡面明文血型＋AES-256 系統加密 QR）與欄位白名單防覆寫同步中心。
- **自動化端對端資料轉換測試 (`tests/test_dual_sync_e2e.py`)** 與三條 GitHub Actions 流水線（民網 Pages 部署、30 分鐘冰櫃排程、Windows Server 2019 單檔 `.exe` 綠色一鍵執行包自動打包）。
