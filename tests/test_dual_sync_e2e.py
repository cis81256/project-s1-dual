#!/usr/bin/env python3
"""
project-S1-dual 端對端資料轉換、保防隔離與伺服器實機測試套件
"""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "apps" / "mil-server"))

from crypto_sync import DEFAULT_DEMO_SYNC_KEY  # noqa: E402
from mil_server import create_server  # noqa: E402


def http_json(url: str, method: str = "GET", body: dict | None = None, token: str | None = None):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=10) as resp:
        return resp.status, json.loads(resp.read().decode("utf-8"))


def main() -> int:
    with tempfile.TemporaryDirectory() as tmp:
        db_file = Path(tmp) / "test_mil_s1_dual.db"
        cfg = {
            "host": "127.0.0.1",
            "port": 0,  # OS 自動分配可用埠
            "web_dir": str(ROOT / "apps" / "mil-web" / "dist"),
            "db_path": str(db_file),
            "sync_passphrase": DEFAULT_DEMO_SYNC_KEY,
            "token_secret": "test-secret",
            "ad_config": {"enabled": False},
        }
        server, db = create_server(cfg)
        port = server.server_address[1]
        base = f"http://127.0.0.1:{port}"
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        time.sleep(0.2)

        try:
            # 1. 健康檢查與靜態前端託管驗證
            status, health = http_json(f"{base}/api/health")
            assert status == 200 and health["status"] == "ok" and health["db_mode"] == "SQLite WAL"
            with urllib.request.urlopen(f"{base}/", timeout=5) as resp:
                html = resp.read().decode("utf-8")
                assert resp.status == 200 and "勤務支援管理系統" in html
            print("[PASS 1/7] 軍網伺服器啟動、SQLite WAL 與 mil-web 靜態網站託管正常")

            # 2. 登入驗證
            status, login = http_json(f"{base}/api/auth/login", "POST", {"username": "s1admin", "password": "S1Admin@2026"})
            assert status == 200 and login["token"]
            jwt = login["token"]
            print("[PASS 2/7] 帳號密碼驗證與 JWT Session 簽發正常")

            # 3. 軍網 -> 民網 -> 軍網 跨語言 AES-256-GCM 差異同步與白名單防覆寫測試
            _, exp = http_json(f"{base}/api/sync/export-civ", "POST", {}, jwt)
            mil_token = exp["token"]
            assert mil_token.startswith("S1SYNC:v1:")
            assert "王寶強" not in mil_token and "A123456789" not in mil_token

            # 交由 Node.js (與瀏覽器 civ-web 完全相同之 Web Crypto API) 解密驗證、更新入櫃並夾帶竄改回傳
            proc = subprocess.run(
                ["node", str(ROOT / "tests" / "test_cross_lang_crypto.mjs"), "civ-roundtrip", mil_token, DEFAULT_DEMO_SYNC_KEY],
                capture_output=True,
                text=True,
                encoding="utf-8",
                check=True,
            )
            civ_return_token = proc.stdout.strip()
            assert civ_return_token.startswith("S1SYNC:v1:")

            _, imp = http_json(f"{base}/api/sync/import-civ", "POST", {"token": civ_return_token}, jwt)
            assert imp["updated_count"] == 1
            assert "M-1226-01" in imp["updated_codes"]
            assert "full_name" in imp["blocked_fields"] and "service_no" in imp["blocked_fields"]

            # 驗證資料庫：入櫃欄位已更新，且真實姓名與身分證 100% 未被覆寫
            _, bundle = http_json(f"{base}/api/bundle", "GET", None, jwt)
            mort = next(m for m in bundle["mortuary_cases"] if m["case_code"] == "M-1226-01")
            assert mort["stage"] == "in_freezer"
            assert mort["cold_chain_plate"] == "KEA-8821"
            assert mort["freezer_slot_no"] == "B-042"
            assert mort["cabin_temp_c"] == "-18.5"
            person = next(r for r in bundle["roster"] if r["sync_uid"] == "P-TK1004")
            assert person["full_name"] == "王寶強", "Real name must NEVER be overwritten by civ!"
            assert person["service_no"] == "A123456789", "Real service_no must NEVER be overwritten by civ!"
            print("[PASS 3/7] 雙網跨語言 AES-256 差異同步、自動遮蔽與欄位白名單防覆寫驗證通過")

            # 4. 雙軌隨身個人識別 QR 加密／跨語言離線解密測試
            _, qr_res = http_json(f"{base}/api/qr/personal-encode", "POST", {"sync_uid": "P-TK1004"}, jwt)
            assert qr_res["card_front"] == {"blood_type": "O+", "sync_uid": "P-TK1004"}
            qr_proc = subprocess.run(
                ["node", str(ROOT / "tests" / "test_cross_lang_crypto.mjs"), "qr-decode", qr_res["qr_token"], DEFAULT_DEMO_SYNC_KEY],
                capture_output=True,
                text=True,
                encoding="utf-8",
                check=True,
            )
            assert qr_proc.stdout.strip() == "QR_OK"
            print("[PASS 4/7] 雙軌個人隨身識別卡（明文血型＋系統加密 QR 跨語言解密）驗證通過")

            # 5. 專長代碼 CSV 匯入（[AB01]裝甲兵指揮官 格式）
            sample_csv = "專長詞綴完整格式,代碼,名稱,官科\n[AB99]裝甲旅測試指揮官,AB99,裝甲旅測試指揮官,裝甲兵\n[UAV9]偵蒐無人機操作官\n"
            _, spec_res = http_json(f"{base}/api/specialties/import-csv", "POST", {"csv_text": sample_csv}, jwt)
            assert spec_res["upserted"] == 2
            _, bundle = http_json(f"{base}/api/bundle", "GET", None, jwt)
            codes = {s["code"] for s in bundle["specialties"]}
            assert "AB99" in codes and "UAV9" in codes
            print("[PASS 5/7] 專長代碼 CSV 一鍵匯入與主檔 Upsert 驗證通過")

            # 6. 三級主官五級代理自動順延 ＋ 士官戰場晉任少尉 ＋ 補充兵轉步槍兵入庫
            http_json(f"{base}/api/roster/status", "POST", {"sync_uid": "P-BDE001", "status": "deceased", "mgrs": "51RUQ 032 545"}, jwt)
            _, bundle = http_json(f"{base}/api/bundle", "GET", None, jwt)
            bde_dep = next(d for d in bundle["deputies"] if d["id"] == "dep-bde")
            assert bde_dep["recommended_deputy"]["sync_uid"] == "P-BDE002", "Should recommend 1st deputy (作戰副旅長)"

            # 模擬第 1 順位作戰副旅長亦重傷 -> 系統須自動跳過推薦第 2 順位後勤副旅長
            http_json(f"{base}/api/roster/status", "POST", {"sync_uid": "P-BDE002", "status": "severe_injury"}, jwt)
            _, bundle = http_json(f"{base}/api/bundle", "GET", None, jwt)
            bde_dep = next(d for d in bundle["deputies"] if d["id"] == "dep-bde")
            assert bde_dep["recommended_deputy"]["sync_uid"] == "P-BDE003", "Should auto-skip injured #1 and recommend #2 (後勤副旅長)"

            http_json(f"{base}/api/deputies/activate", "POST", {"id": "dep-bde", "acting_sync_uid": "P-BDE003"}, jwt)
            http_json(f"{base}/api/promotions/approve", "POST", {"id": "promo-001"}, jwt)
            _, rep_ind = http_json(f"{base}/api/replacements/induct", "POST", {"id": "rep-stg-1", "assigned_unit_id": "u-cab1-tk1", "convert_rifleman": True}, jwt)

            _, bundle = http_json(f"{base}/api/bundle", "GET", None, jwt)
            promoted = next(r for r in bundle["roster"] if r["sync_uid"] == "P-TK1003")
            assert promoted["rank"] == "[43]少尉"
            inducted = next(r for r in bundle["roster"] if r["sync_uid"] == rep_ind["sync_uid"])
            assert inducted["mos_specialty"] == "[INF0]合格步槍兵"
            print("[PASS 6/7] 五級代理自動順延派代、士官戰場晉任少尉、補充兵生手轉步槍兵入庫驗證通過")

            # 7. 民網編譯產物硬切割零洩密靜態掃描
            civ_dist = ROOT / "apps" / "civ-web" / "dist"
            assert (civ_dist / "index.html").is_file()
            bundle_text = "".join(p.read_text(encoding="utf-8", errors="ignore") for p in civ_dist.rglob("*") if p.is_file() and p.suffix in (".js", ".html", ".css"))
            for forbidden in ("five_level_deputies", "battlefield_promotions", "replacement_staging", "趙國強", "A101234561", "王寶強"):
                assert forbidden not in bundle_text, f"CRITICAL: Civil web dist leaked military term: {forbidden}"
            print("[PASS 7/7] 民網編譯產物硬切割零機敏靜態掃描通過（未含任何軍網路由與明文個資）")

            print("\n🎉 ALL 7 END-TO-END DUAL-NETWORK TESTS PASSED!")
            return 0
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    raise SystemExit(main())
