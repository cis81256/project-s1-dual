#!/usr/bin/env python3
"""
勤務支援管理系統（雙網分離版）— 軍網內網綠色免安裝伺服器（Windows Server 2019）

核心特性：
1. 免安裝 IIS、免安裝 Node.js、免外部資料庫精靈：內建多執行緒 HTTP 伺服器（直接託管 mil-web 靜態檔＋REST API）＋ SQLite WAL 高併發單檔資料庫。
2. 聚焦人事 S1 與軍墓冷鏈（已摘除主戰裝備與野戰醫療）。
3. 內建：
   - 專長代碼維護（UTF-8 / Big5 CSV 一鍵匯入 [AB01]裝甲兵指揮官 格式）
   - 28 欄年籍冊整合與雙軌隨身加密 QR 產生／解密
   - 旅／營／連三級主官五級代理自動派代與士官戰場晉任少尉
   - 戰耗補充梯隊接收點驗、三種教範分配演算與一鍵納入建制
   - 雙網 AES-256-GCM 加密差異同步（僅匯出需外網協作之異動個案並自動遮蔽姓名與身分證；回寫嚴格採欄位白名單防覆寫）
   - 本地帳號＋AD/LDAPS 雙模設定預留＋不可否認稽核日誌
"""

from __future__ import annotations

import base64
import csv
import hashlib
import hmac
import io
import json
import mimetypes
import os
import re
import secrets
import sqlite3
import sys
import threading
import time
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

from crypto_sync import (
    CIV_RETURN_WHITELIST,
    DEFAULT_DEMO_SYNC_KEY,
    decrypt_personal_id_qr,
    decrypt_sync_packet,
    encrypt_personal_id_qr,
    encrypt_sync_packet,
    mask_name,
    mask_service_no,
)

TZ_TW = timezone(timedelta(hours=8))
APP_VERSION = "v1.0.0-dual"

# 支援 PyInstaller 單檔執行環境與原始碼執行環境
if getattr(sys, "frozen", False):
    BASE_DIR = Path(sys.executable).resolve().parent
else:
    BASE_DIR = Path(__file__).resolve().parent


def now_iso() -> str:
    return datetime.now(TZ_TW).replace(microsecond=0).isoformat()


def load_config() -> dict[str, Any]:
    cfg_path = BASE_DIR / "config.json"
    default_cfg: dict[str, Any] = {
        "host": "0.0.0.0",
        "port": 8080,
        "web_dir": str((BASE_DIR / "web") if (BASE_DIR / "web").exists() else (BASE_DIR.parent / "mil-web" / "dist")),
        "db_path": str(BASE_DIR / "data" / "mil_s1_dual.db"),
        "sync_passphrase": DEFAULT_DEMO_SYNC_KEY,
        "token_secret": "s1-dual-local-jwt-secret-change-in-production",
        "auth_mode": "local_with_ad_fallback",
        "ad_config": {
            "enabled": False,
            "dc_host": "dc01.army.mil.tw",
            "port": 636,
            "use_ldaps": True,
            "base_dn": "DC=army,DC=mil,DC=tw",
            "bind_dn": "CN=svc_s1_readonly,OU=ServiceAccounts,DC=army,DC=mil,DC=tw",
            "account_attr": "sAMAccountName",
        },
    }
    if cfg_path.exists():
        try:
            loaded = json.loads(cfg_path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                default_cfg.update(loaded)
        except Exception as exc:
            print(f"[WARN] 讀取 config.json 失敗，改採預設設定: {exc}", file=sys.stderr)
    return default_cfg


def hash_password(password: str, salt: str | None = None) -> str:
    salt = salt or secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 120_000)
    return f"pbkdf2${salt}${dk.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        scheme, salt, hex_hash = stored.split("$", 2)
        if scheme != "pbkdf2":
            return False
        dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 120_000)
        return hmac.compare_digest(dk.hex(), hex_hash)
    except Exception:
        return False


def sign_token(payload: dict[str, Any], secret: str) -> str:
    body = base64.urlsafe_b64encode(
        json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    ).decode("ascii").rstrip("=")
    sig = hmac.new(secret.encode("utf-8"), body.encode("ascii"), hashlib.sha256).hexdigest()
    return f"{body}.{sig}"


def verify_token(token: str, secret: str) -> dict[str, Any] | None:
    try:
        body, sig = token.split(".", 1)
        expected = hmac.new(secret.encode("utf-8"), body.encode("ascii"), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(sig, expected):
            return None
        pad = "=" * ((4 - len(body) % 4) % 4)
        payload = json.loads(base64.urlsafe_b64decode(body + pad).decode("utf-8"))
        if payload.get("exp", 0) < time.time():
            return None
        return payload
    except Exception:
        return None


class MilDatabase:
    def __init__(self, db_path: str):
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._init_schema_and_seed()

    @contextmanager
    def connect(self):
        conn = sqlite3.connect(str(self.db_path), timeout=15.0, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA synchronous=NORMAL;")
        conn.execute("PRAGMA busy_timeout=5000;")
        conn.execute("PRAGMA foreign_keys=ON;")
        try:
            with conn:
                yield conn
        finally:
            conn.close()

    def _init_schema_and_seed(self) -> None:
        with self._lock, self.connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS units (
                    id TEXT PRIMARY KEY,
                    code TEXT UNIQUE NOT NULL,
                    name TEXT NOT NULL,
                    level TEXT NOT NULL,
                    parent_id TEXT,
                    authorized_count INTEGER NOT NULL DEFAULT 0,
                    sort_order INTEGER NOT NULL DEFAULT 0
                );

                CREATE TABLE IF NOT EXISTS users (
                    id TEXT PRIMARY KEY,
                    username TEXT UNIQUE NOT NULL,
                    password_hash TEXT NOT NULL,
                    display_name TEXT NOT NULL,
                    title TEXT NOT NULL,
                    role TEXT NOT NULL,
                    unit_id TEXT,
                    is_active INTEGER NOT NULL DEFAULT 1,
                    auth_source TEXT NOT NULL DEFAULT 'local',
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS specialty_codes (
                    code TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    formatted TEXT NOT NULL,
                    branch TEXT NOT NULL DEFAULT '通用',
                    is_active INTEGER NOT NULL DEFAULT 1,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS personnel_roster (
                    sync_uid TEXT PRIMARY KEY,
                    unit_id TEXT NOT NULL,
                    rank TEXT NOT NULL,
                    duty_title TEXT NOT NULL DEFAULT '',
                    full_name TEXT NOT NULL,
                    service_no TEXT NOT NULL DEFAULT '',
                    blood_type TEXT NOT NULL DEFAULT 'O+',
                    birth_date TEXT NOT NULL DEFAULT '',
                    mos_specialty TEXT NOT NULL DEFAULT '',
                    emergency_contact TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL DEFAULT 'alive',
                    location_name TEXT NOT NULL DEFAULT '',
                    mgrs TEXT NOT NULL DEFAULT '',
                    status_notes TEXT NOT NULL DEFAULT '',
                    extra_data TEXT NOT NULL DEFAULT '{}',
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS five_level_deputies (
                    id TEXT PRIMARY KEY,
                    unit_id TEXT NOT NULL,
                    command_level TEXT NOT NULL, -- 僅限：旅長 / 營長 / 連長
                    commander_sync_uid TEXT NOT NULL,
                    deputies_json TEXT NOT NULL, -- [{order:1..5, role_label, sync_uid}]
                    active_acting_sync_uid TEXT DEFAULT '',
                    activated_at TEXT DEFAULT '',
                    activated_by TEXT DEFAULT '',
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS battlefield_promotions (
                    id TEXT PRIMARY KEY,
                    sync_uid TEXT NOT NULL,
                    unit_id TEXT NOT NULL,
                    current_rank TEXT NOT NULL,
                    target_rank TEXT NOT NULL DEFAULT '[43]少尉',
                    target_duty TEXT NOT NULL DEFAULT '戰場晉任排長',
                    reason TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'pending', -- pending / approved / rejected
                    submitted_by TEXT NOT NULL,
                    approved_by TEXT DEFAULT '',
                    approved_at TEXT DEFAULT '',
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS replacement_staging (
                    id TEXT PRIMARY KEY,
                    batch_code TEXT NOT NULL,
                    full_name TEXT NOT NULL,
                    service_no TEXT NOT NULL,
                    rank TEXT NOT NULL,
                    blood_type TEXT NOT NULL DEFAULT 'O+',
                    original_mos TEXT NOT NULL DEFAULT '',
                    assessed_mos TEXT NOT NULL DEFAULT '',
                    is_rookie_converted INTEGER NOT NULL DEFAULT 0,
                    id_verified INTEGER NOT NULL DEFAULT 1,
                    medical_passed INTEGER NOT NULL DEFAULT 1,
                    prior_unit_id TEXT DEFAULT '',
                    assigned_unit_id TEXT DEFAULT '',
                    status TEXT NOT NULL DEFAULT 'staging', -- staging / inducted
                    inducted_sync_uid TEXT DEFAULT '',
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS s1_wartime_records (
                    id TEXT PRIMARY KEY,
                    record_type TEXT NOT NULL, -- straggler / pow / returnee / s1_plan / rear_affairs
                    case_no TEXT NOT NULL,
                    unit_id TEXT NOT NULL,
                    title TEXT NOT NULL,
                    payload_json TEXT NOT NULL DEFAULT '{}',
                    status TEXT NOT NULL DEFAULT 'open',
                    deadline_at TEXT DEFAULT '',
                    created_by TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS mortuary_cases (
                    id TEXT PRIMARY KEY,
                    sync_uid TEXT NOT NULL,
                    case_code TEXT UNIQUE NOT NULL,
                    unit_id TEXT NOT NULL,
                    death_time TEXT NOT NULL,
                    death_mgrs TEXT NOT NULL DEFAULT '',
                    death_cause TEXT NOT NULL DEFAULT '',
                    belongings TEXT NOT NULL DEFAULT '',
                    evac_vehicle TEXT NOT NULL DEFAULT '',
                    handover_point_code TEXT NOT NULL DEFAULT 'HP-01',
                    handover_point_desc TEXT NOT NULL DEFAULT '桃園區交流道南側二線交接點',
                    stage TEXT NOT NULL DEFAULT 'frontline_logged', -- frontline_logged / battalion_collected / handed_to_cold_chain / in_freezer
                    sync_to_civ INTEGER NOT NULL DEFAULT 1,
                    cold_chain_plate TEXT NOT NULL DEFAULT '',
                    driver_alias TEXT NOT NULL DEFAULT '',
                    cabin_temp_c TEXT NOT NULL DEFAULT '',
                    handover_signed_at TEXT NOT NULL DEFAULT '',
                    target_facility_id TEXT NOT NULL DEFAULT '',
                    target_facility_name TEXT NOT NULL DEFAULT '',
                    freezer_slot_no TEXT NOT NULL DEFAULT '',
                    in_freezer_at TEXT NOT NULL DEFAULT '',
                    liaison_confirmed_by TEXT NOT NULL DEFAULT '',
                    civ_notes TEXT NOT NULL DEFAULT '',
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS audit_logs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    actor TEXT NOT NULL,
                    module TEXT NOT NULL,
                    action TEXT NOT NULL,
                    detail TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
                """
            )

            # 若為全新資料庫則寫入標準聯兵旅示範資料
            cur = conn.execute("SELECT COUNT(*) AS cnt FROM units")
            if cur.fetchone()["cnt"] == 0:
                self._seed_initial_data(conn)

    def _seed_initial_data(self, conn: sqlite3.Connection) -> None:
        ts = now_iso()
        units = [
            ("u-bde", "BDE-584", "模擬聯兵旅", "brigade", None, 2456, 1),
            ("u-bde-hq", "BDE-HQ", "旅部暨旅部連", "company", "u-bde", 168, 2),
            ("u-cab1", "CAB1", "聯兵一營", "battalion", "u-bde", 520, 3),
            ("u-cab1-tk1", "CAB1-TK1", "戰車一連", "company", "u-cab1", 112, 4),
            ("u-cab1-inf1", "CAB1-INF1", "機步連", "company", "u-cab1", 142, 5),
            ("u-cab1-sup", "CAB1-SUP", "支援連", "company", "u-cab1", 98, 6),
            ("u-cab2", "CAB2", "聯兵二營", "battalion", "u-bde", 520, 7),
            ("u-cab2-tk1", "CAB2-TK1", "戰車一連", "company", "u-cab2", 112, 8),
        ]
        conn.executemany(
            "INSERT INTO units (id, code, name, level, parent_id, authorized_count, sort_order) VALUES (?,?,?,?,?,?,?)",
            units,
        )

        users = [
            ("usr-admin", "s1admin", hash_password("S1Admin@2026"), "林家慶少校", "旅人事科長（管理員）", "admin", "u-bde", 1, "local", ts),
            ("usr-s1", "s1staff", hash_password("S1Staff@2026"), "陳明志上尉", "旅人事參謀", "staff", "u-bde", 1, "local", ts),
            ("usr-bn1", "cab1s1", hash_password("Cab1@2026"), "黃柏翰中尉", "聯兵一營人事官", "staff", "u-cab1", 1, "local", ts),
        ]
        conn.executemany(
            "INSERT INTO users (id, username, password_hash, display_name, title, role, unit_id, is_active, auth_source, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
            users,
        )

        specialties = [
            ("AB01", "裝甲兵指揮官", "[AB01]裝甲兵指揮官", "裝甲兵", 1, ts),
            ("BB11", "戰鬥工兵指揮官", "[BB11]戰鬥工兵指揮官", "工兵", 1, ts),
            ("INF0", "合格步槍兵", "[INF0]合格步槍兵", "步兵", 1, ts),
            ("INF1", "機步排長", "[INF1]機步排長", "步兵", 1, ts),
            ("AR02", "砲兵射擊指揮官", "[AR02]砲兵射擊指揮官", "砲兵", 1, ts),
            ("SC05", "通資系統保修官", "[SC05]通資系統保修官", "通信", 1, ts),
            ("PS01", "人事行政官", "[PS01]人事行政官", "人事", 1, ts),
            ("UA01", "戰術無人機操作手", "[UA01]戰術無人機操作手", "無人機", 1, ts),
        ]
        conn.executemany(
            "INSERT INTO specialty_codes (code, name, formatted, branch, is_active, updated_at) VALUES (?,?,?,?,?,?)",
            specialties,
        )

        # 示範人員名冊（含旅長＋五級代理人、營長＋代理人、連長＋代理人、陣亡案例與戰場晉任候選士官）
        roster = [
            ("P-BDE001", "u-bde-hq", "[21]少將", "旅長", "趙國強", "A101234561", "O+", "1975-03-12", "[AB01]裝甲兵指揮官", "趙妻 0910-000-001", "alive", "旅指揮所", "51RUQ 032 545", "", "{}", ts),
            ("P-BDE002", "u-bde-hq", "[31]上校", "作戰副旅長", "孫志豪", "A102345672", "A+", "1977-08-22", "[AB01]裝甲兵指揮官", "孫妻 0910-000-002", "alive", "旅指揮所", "51RUQ 032 545", "", "{}", ts),
            ("P-BDE003", "u-bde-hq", "[31]上校", "後勤副旅長", "周建銘", "B103456783", "B+", "1978-01-19", "[PS01]人事行政官", "周妻 0910-000-003", "alive", "旅後勤指揮所", "51RUQ 031 540", "", "{}", ts),
            ("P-BDE004", "u-bde-hq", "[31]上校", "參謀主任", "吳承翰", "C104567894", "AB+", "1979-05-08", "[INF1]機步排長", "吳妻 0910-000-004", "alive", "旅指揮所", "51RUQ 032 545", "", "{}", ts),
            ("P-BDE005", "u-bde-hq", "[31]上校", "政戰主任", "鄭文傑", "D105678905", "O+", "1978-11-30", "[PS01]人事行政官", "鄭妻 0910-000-005", "alive", "旅指揮所", "51RUQ 032 545", "", "{}", ts),
            ("P-BDE006", "u-bde-hq", "[32]中校", "作戰科長", "許家豪", "E106789016", "A+", "1982-04-17", "[AB01]裝甲兵指揮官", "許妻 0910-000-006", "alive", "旅作戰中心", "51RUQ 032 545", "", "{}", ts),
            # 聯兵一營與戰車一連
            ("P-BN1001", "u-cab1", "[32]中校", "營長", "劉俊宏", "F112345677", "O+", "1983-07-04", "[AB01]裝甲兵指揮官", "劉妻 0911-111-001", "alive", "一營指揮所", "51RUQ 045 552", "", "{}", ts),
            ("P-BN1002", "u-cab1", "[33]少校", "副營長", "蔡明達", "F113456788", "B+", "1985-09-14", "[AB01]裝甲兵指揮官", "蔡妻 0911-111-002", "alive", "一營指揮所", "51RUQ 045 552", "", "{}", ts),
            ("P-BN1003", "u-cab1", "[33]少校", "營輔導長", "楊宗翰", "G114567899", "A+", "1986-02-28", "[PS01]人事行政官", "楊母 0911-111-003", "alive", "一營指揮所", "51RUQ 045 552", "", "{}", ts),
            ("P-TK1001", "u-cab1-tk1", "[41]上尉", "連長", "郭冠廷", "H121234560", "O+", "1990-06-11", "[AB01]裝甲兵指揮官", "郭父 0912-222-001", "alive", "桃園北側陣地", "51RUQ 048 560", "", "{}", ts),
            ("P-TK1002", "u-cab1-tk1", "[42]中尉", "副連長", "謝宇軒", "H122345671", "A+", "1993-10-05", "[AB01]裝甲兵指揮官", "謝母 0912-222-002", "alive", "桃園北側陣地", "51RUQ 048 560", "", "{}", ts),
            ("P-TK1003", "u-cab1-tk1", "[71]上士", "排副（戰場晉任候選）", "林柏宇", "H123456782", "B+", "1994-12-20", "[AB01]裝甲兵指揮官", "林父 0912-222-003", "alive", "桃園北側陣地", "51RUQ 048 560", "", "{}", ts),
            ("P-TK1004", "u-cab1-tk1", "[72]中士", "副車長", "王寶強", "A123456789", "O+", "1996-05-18", "[AB01]裝甲兵指揮官", "王父 0912-345-678", "deceased", "桃園濱海前線陣地", "51RUQ 051 566", "演訓模擬：砲火彈片擊中陣亡，已自動建立軍墓案", "{}", ts),
            ("P-INF101", "u-cab1-inf1", "[73]下士", "班長", "張家瑋", "B223456781", "AB+", "1998-08-09", "[INF1]機步排長", "張母 0918-888-001", "minor_injury", "中壢南側機動線", "51RUQ 040 538", "左肩輕傷包紮中", "{}", ts),
        ]
        conn.executemany(
            """INSERT INTO personnel_roster
               (sync_uid, unit_id, rank, duty_title, full_name, service_no, blood_type, birth_date, mos_specialty, emergency_contact, status, location_name, mgrs, status_notes, extra_data, updated_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            roster,
        )

        # 三級主官五級代理人（僅限旅長、營長、連長）
        deputies_seed = [
            (
                "dep-bde",
                "u-bde",
                "旅長",
                "P-BDE001",
                json.dumps(
                    [
                        {"order": 1, "role_label": "作戰副旅長", "sync_uid": "P-BDE002"},
                        {"order": 2, "role_label": "後勤副旅長", "sync_uid": "P-BDE003"},
                        {"order": 3, "role_label": "參謀主任", "sync_uid": "P-BDE004"},
                        {"order": 4, "role_label": "政戰主任", "sync_uid": "P-BDE005"},
                        {"order": 5, "role_label": "作戰科長", "sync_uid": "P-BDE006"},
                    ],
                    ensure_ascii=False,
                ),
                ts,
            ),
            (
                "dep-cab1",
                "u-cab1",
                "營長",
                "P-BN1001",
                json.dumps(
                    [
                        {"order": 1, "role_label": "副營長", "sync_uid": "P-BN1002"},
                        {"order": 2, "role_label": "營輔導長", "sync_uid": "P-BN1003"},
                        {"order": 3, "role_label": "資深連長（戰車一連長）", "sync_uid": "P-TK1001"},
                        {"order": 4, "role_label": "次資深幹部（副連長）", "sync_uid": "P-TK1002"},
                        {"order": 5, "role_label": "旅支援預備幹部", "sync_uid": "P-BDE006"},
                    ],
                    ensure_ascii=False,
                ),
                ts,
            ),
            (
                "dep-tk1",
                "u-cab1-tk1",
                "連長",
                "P-TK1001",
                json.dumps(
                    [
                        {"order": 1, "role_label": "副連長", "sync_uid": "P-TK1002"},
                        {"order": 2, "role_label": "排副（資深士官暫代）", "sync_uid": "P-TK1003"},
                        {"order": 3, "role_label": "營派代支援（副營長）", "sync_uid": "P-BN1002"},
                        {"order": 4, "role_label": "營輔導長", "sync_uid": "P-BN1003"},
                        {"order": 5, "role_label": "旅作戰科長", "sync_uid": "P-BDE006"},
                    ],
                    ensure_ascii=False,
                ),
                ts,
            ),
        ]
        conn.executemany(
            "INSERT INTO five_level_deputies (id, unit_id, command_level, commander_sync_uid, deputies_json, updated_at) VALUES (?,?,?,?,?,?)",
            deputies_seed,
        )

        # 預設 1 筆待核定戰場晉任
        conn.execute(
            """INSERT INTO battlefield_promotions
               (id, sync_uid, unit_id, current_rank, target_rank, target_duty, reason, status, submitted_by, created_at)
               VALUES (?,?,?,?,?,?,?,?,?,?)""",
            (
                "promo-001",
                "P-TK1003",
                "u-cab1-tk1",
                "[71]上士",
                "[43]少尉",
                "戰車一連二排長（戰場晉任）",
                "原排長負傷後送，林員臨危指揮戰車排完成反擊任務，依教範 10008 條呈報戰場直接晉任少尉。",
                "pending",
                "郭冠廷上尉",
                ts,
            ),
        )

        # 預設 2 筆戰耗補充梯隊（待接收分配）
        conn.executemany(
            """INSERT INTO replacement_staging
               (id, batch_code, full_name, service_no, rank, blood_type, original_mos, assessed_mos, is_rookie_converted, id_verified, medical_passed, prior_unit_id, assigned_unit_id, status, created_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            [
                ("rep-stg-1", "梯隊-1226-A", "陳冠宇", "K128889901", "[81]上等兵", "O+", "[AB01]裝甲兵指揮官", "[AB01]裝甲兵指揮官", 0, 1, 1, "", "u-cab1-tk1", "staging", ts),
                ("rep-stg-2", "梯隊-1226-A", "黃俊傑", "L127776602", "[82]一等兵", "A+", "[AR02]砲兵射擊指揮官", "[INF0]合格步槍兵", 1, 1, 1, "u-cab1-inf1", "u-cab1-inf1", "staging", ts),
            ],
        )

        # 預設 1 筆軍墓案件（對應王寶強 P-TK1004，已標記 sync_to_civ=1 供雙網加密差異同步實測）
        conn.execute(
            """INSERT INTO mortuary_cases
               (id, sync_uid, case_code, unit_id, death_time, death_mgrs, death_cause, belongings, evac_vehicle, handover_point_code, handover_point_desc, stage, sync_to_civ, updated_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                "mort-001",
                "P-TK1004",
                "M-1226-01",
                "u-cab1-tk1",
                ts,
                "51RUQ 051 566",
                "模擬砲火彈片擊中陣亡",
                "身分證1、軍人證1、手錶1",
                "軍3-1024（五類彈藥回程空車）",
                "HP-01",
                "桃園區交流道南側二線交接點",
                "battalion_collected",
                1,
                ts,
            ),
        )

        # 預設戰時 S1 勤務示範案件（戰俘 4h 倒數 + 留守家屬撫卹）
        deadline_4h = (datetime.now(TZ_TW) + timedelta(hours=3, minutes=20)).replace(microsecond=0).isoformat()
        deadline_pension = (datetime.now(TZ_TW) + timedelta(days=25)).replace(microsecond=0).isoformat()
        conn.executemany(
            """INSERT INTO s1_wartime_records (id, record_type, case_no, unit_id, title, payload_json, status, deadline_at, created_by, updated_at)
               VALUES (?,?,?,?,?,?,?,?,?,?)""",
            [
                (
                    "s1-pow-1",
                    "pow",
                    "POW-1226-01",
                    "u-cab1-inf1",
                    "俘獲敵偵察兵 1 員（4 小時後送管制）",
                    json.dumps({"capture_mgrs": "51RUQ 049 561", "escort": "旅憲兵排", "items": "步槍1、無線電1"}, ensure_ascii=False),
                    "open",
                    deadline_4h,
                    "陳明志上尉",
                    ts,
                ),
                (
                    "s1-rear-1",
                    "rear_affairs",
                    "REAR-1226-01",
                    "u-cab1-tk1",
                    "王寶強中士家屬通知與撫卹核發追蹤",
                    json.dumps({"sync_uid": "P-TK1004", "family_contact": "王父 0912-345-678", "notified": True, "pension_stage": "備妥初審資料"}, ensure_ascii=False),
                    "open",
                    deadline_pension,
                    "林家慶少校",
                    ts,
                ),
            ],
        )

        conn.execute(
            "INSERT INTO audit_logs (actor, module, action, detail, created_at) VALUES (?,?,?,?,?)",
            ("system", "init", "初始化軍網資料庫", "建立 SQLite WAL 資料庫與聯兵旅示範資料（聚焦人事 S1 與軍墓冷鏈）", ts),
        )

    def log(self, conn: sqlite3.Connection, actor: str, module: str, action: str, detail: str) -> None:
        conn.execute(
            "INSERT INTO audit_logs (actor, module, action, detail, created_at) VALUES (?,?,?,?,?)",
            (actor, module, action, detail, now_iso()),
        )

    def get_bundle(self) -> dict[str, Any]:
        with self._lock, self.connect() as conn:
            def rows(sql: str) -> list[dict[str, Any]]:
                return [dict(r) for r in conn.execute(sql).fetchall()]

            roster = rows("SELECT * FROM personnel_roster ORDER BY unit_id, sync_uid")
            for r in roster:
                try:
                    r["extra_data"] = json.loads(r.get("extra_data") or "{}")
                except Exception:
                    r["extra_data"] = {}

            deputies = rows("SELECT * FROM five_level_deputies ORDER BY id")
            roster_map = {r["sync_uid"]: r for r in roster}
            for d in deputies:
                items = json.loads(d.get("deputies_json") or "[]")
                d["deputies"] = items
                cmd = roster_map.get(d["commander_sync_uid"])
                d["commander_status"] = cmd["status"] if cmd else "unknown"
                d["commander_name"] = cmd["full_name"] if cmd else ""
                d["commander_rank"] = cmd["rank"] if cmd else ""
                # 若主官非存活，自動掃描 1..5 順位找出首位存活代理人
                recommended = None
                if cmd and cmd["status"] != "alive":
                    for item in sorted(items, key=lambda x: x["order"]):
                        cand = roster_map.get(item["sync_uid"])
                        if cand and cand["status"] == "alive":
                            recommended = {
                                **item,
                                "full_name": cand["full_name"],
                                "rank": cand["rank"],
                            }
                            break
                d["recommended_deputy"] = recommended

            s1_records = rows("SELECT * FROM s1_wartime_records ORDER BY updated_at DESC")
            for rec in s1_records:
                try:
                    rec["payload"] = json.loads(rec.get("payload_json") or "{}")
                except Exception:
                    rec["payload"] = {}

            return {
                "version": APP_VERSION,
                "units": rows("SELECT * FROM units ORDER BY sort_order"),
                "specialties": rows("SELECT * FROM specialty_codes ORDER BY code"),
                "roster": roster,
                "deputies": deputies,
                "promotions": rows("SELECT * FROM battlefield_promotions ORDER BY created_at DESC"),
                "replacements": rows("SELECT * FROM replacement_staging ORDER BY created_at DESC"),
                "s1_records": s1_records,
                "mortuary_cases": rows("SELECT * FROM mortuary_cases ORDER BY updated_at DESC"),
                "audit_logs": rows("SELECT * FROM audit_logs ORDER BY id DESC LIMIT 100"),
            }

    def export_civ_delta_token(self, actor: str, passphrase: str) -> dict[str, Any]:
        """僅匯出需外網協作（sync_to_civ = 1）之異動個案，強制遮蔽姓名與身分證並移除機敏欄位"""
        with self._lock, self.connect() as conn:
            rows = conn.execute(
                """SELECT m.*, r.full_name, r.service_no, r.blood_type, r.status AS person_status
                   FROM mortuary_cases m
                   LEFT JOIN personnel_roster r ON r.sync_uid = m.sync_uid
                   WHERE m.sync_to_civ = 1
                   ORDER BY m.updated_at DESC"""
            ).fetchall()

            civ_cases: list[dict[str, Any]] = []
            for r in rows:
                civ_cases.append(
                    {
                        "sync_uid": r["sync_uid"],
                        "case_code": r["case_code"],
                        "masked_name": mask_name(r["full_name"] or ""),
                        "masked_service_no": mask_service_no(r["service_no"] or ""),
                        "blood_type": r["blood_type"] or "未知",
                        "status": r["person_status"] or "deceased",
                        "handover_point_code": r["handover_point_code"],
                        "handover_point_desc": r["handover_point_desc"],
                        "piece_count": 1,
                        "cold_chain_plate": r["cold_chain_plate"],
                        "driver_alias": r["driver_alias"],
                        "cabin_temp_c": r["cabin_temp_c"],
                        "handover_signed_at": r["handover_signed_at"],
                        "target_facility_id": r["target_facility_id"],
                        "target_facility_name": r["target_facility_name"],
                        "freezer_slot_no": r["freezer_slot_no"],
                        "in_freezer_at": r["in_freezer_at"],
                        "liaison_confirmed_by": r["liaison_confirmed_by"],
                        "civ_notes": r["civ_notes"],
                        "updated_at": r["updated_at"],
                    }
                )

            packet = {
                "schema_version": 1,
                "direction": "mil_to_civ",
                "packet_id": f"SYNC-{secrets.token_hex(4).upper()}",
                "exported_at": now_iso(),
                "exported_by": actor,
                "cases": civ_cases,
            }
            token = encrypt_sync_packet(packet, passphrase)
            self.log(
                conn,
                actor,
                "dual_sync",
                "匯出外網加密差異同步碼",
                f"封包 {packet['packet_id']}，共 {len(civ_cases)} 筆異動個案（已強制遮蔽姓名中間字與身分證中間四碼）",
            )
            return {"packet": packet, "token": token}

    def import_civ_return_token(self, token: str, actor: str, passphrase: str) -> dict[str, Any]:
        """解密外網回傳同步碼，嚴格依欄位白名單回寫冷鏈與入櫃資訊，強制禁止覆蓋姓名與身分證"""
        packet = decrypt_sync_packet(token, passphrase)
        updated_codes: list[str] = []
        blocked_fields_detected: list[str] = []

        with self._lock, self.connect() as conn:
            for item in packet.get("cases", []):
                sync_uid = item.get("sync_uid")
                case_code = item.get("case_code")
                if not sync_uid and not case_code:
                    continue

                # 檢查是否夾帶被禁止覆蓋之機敏欄位
                for forbidden in ("full_name", "service_no", "emergency_contact", "unit_id", "rank"):
                    if forbidden in item:
                        blocked_fields_detected.append(forbidden)

                existing = conn.execute(
                    "SELECT * FROM mortuary_cases WHERE sync_uid = ? OR case_code = ?",
                    (sync_uid or "", case_code or ""),
                ).fetchone()
                if not existing:
                    continue

                updates: dict[str, Any] = {}
                for field in CIV_RETURN_WHITELIST:
                    if field in item and item[field] is not None:
                        updates[field] = str(item[field])

                # 若外網已填入入櫃時間或簽收時間，自動推進案件階段
                if updates.get("in_freezer_at"):
                    updates["stage"] = "in_freezer"
                elif updates.get("handover_signed_at") and existing["stage"] != "in_freezer":
                    updates["stage"] = "handed_to_cold_chain"

                updates["updated_at"] = now_iso()
                set_clause = ", ".join(f"{k} = ?" for k in updates.keys())
                conn.execute(
                    f"UPDATE mortuary_cases SET {set_clause} WHERE id = ?",
                    (*updates.values(), existing["id"]),
                )
                updated_codes.append(existing["case_code"])

            self.log(
                conn,
                actor,
                "dual_sync",
                "匯入外網回執同步碼",
                f"封包 {packet.get('packet_id')}，白名單回寫 {len(updated_codes)} 案 ({','.join(updated_codes)})；攔截禁寫欄位：{','.join(sorted(set(blocked_fields_detected))) or '無'}",
            )
            return {
                "packet_id": packet.get("packet_id"),
                "updated_count": len(updated_codes),
                "updated_codes": updated_codes,
                "blocked_fields": sorted(set(blocked_fields_detected)),
            }

    def import_specialty_csv(self, csv_text: str, actor: str) -> dict[str, Any]:
        cleaned = csv_text.lstrip("\ufeff")
        reader = csv.reader(io.StringIO(cleaned))
        affix_re = re.compile(r"^\[([A-Za-z0-9_-]{1,16})\](.+)$")
        upserted = 0
        skipped = 0
        ts = now_iso()

        with self._lock, self.connect() as conn:
            for idx, cols in enumerate(reader):
                cols = [c.strip() for c in cols]
                if not cols or not any(cols):
                    continue
                if idx == 0 and ("專長" in cols[0] or "代碼" in cols[0] or "code" in cols[0].lower()):
                    continue

                code = ""
                name = ""
                branch = "通用"
                m = affix_re.match(cols[0])
                if m:
                    code = m.group(1).upper()
                    name = m.group(2).strip()
                    if len(cols) >= 4 and cols[3]:
                        branch = cols[3]
                    elif len(cols) >= 2 and cols[1] and not re.fullmatch(r"[A-Za-z0-9_-]+", cols[1]):
                        branch = cols[1]
                elif len(cols) >= 2 and re.fullmatch(r"[A-Za-z0-9_-]{1,16}", cols[0]) and cols[1]:
                    code = cols[0].upper()
                    name = cols[1]
                    if len(cols) >= 3 and cols[2]:
                        branch = cols[2]
                else:
                    skipped += 1
                    continue

                formatted = f"[{code}]{name}"
                conn.execute(
                    """INSERT INTO specialty_codes (code, name, formatted, branch, is_active, updated_at)
                       VALUES (?,?,?,?,1,?)
                       ON CONFLICT(code) DO UPDATE SET name=excluded.name, formatted=excluded.formatted, branch=excluded.branch, is_active=1, updated_at=excluded.updated_at""",
                    (code, name, formatted, branch, ts),
                )
                upserted += 1

            self.log(conn, actor, "specialty", "匯入專長代碼 CSV", f"更新/新增 {upserted} 筆專長代碼，略過 {skipped} 列")
            return {"upserted": upserted, "skipped": skipped}

    def backup_to(self, target_path: Path) -> Path:
        target_path.parent.mkdir(parents=True, exist_ok=True)
        with self._lock, self.connect() as src:
            dst = sqlite3.connect(str(target_path))
            try:
                src.backup(dst)
            finally:
                dst.close()
        return target_path


def create_server(cfg: dict[str, Any]) -> tuple[ThreadingHTTPServer, MilDatabase]:
    db = MilDatabase(cfg["db_path"])
    web_dir = Path(cfg["web_dir"]).resolve()
    token_secret = str(cfg["token_secret"])
    sync_passphrase = str(cfg["sync_passphrase"])

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt: str, *args: Any) -> None:
            sys.stdout.write(f"[{datetime.now(TZ_TW).strftime('%H:%M:%S')}] {self.address_string()} - {fmt % args}\n")

        def _send_json(self, data: Any, status: int = 200) -> None:
            body = json.dumps(data, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
            self.end_headers()
            self.wfile.write(body)

        def _read_json(self) -> dict[str, Any]:
            length = int(self.headers.get("Content-Length", "0") or "0")
            raw = self.rfile.read(length) if length > 0 else b"{}"
            return json.loads(raw.decode("utf-8"))

        def _current_user(self) -> dict[str, Any] | None:
            auth = self.headers.get("Authorization", "")
            if auth.startswith("Bearer "):
                return verify_token(auth[7:].strip(), token_secret)
            return None

        def do_OPTIONS(self) -> None:
            self.send_response(HTTPStatus.NO_CONTENT)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
            self.send_header("Content-Length", "0")
            self.end_headers()

        def do_GET(self) -> None:
            parsed = urlparse(self.path)
            path = parsed.path

            if path == "/api/health":
                self._send_json(
                    {
                        "status": "ok",
                        "zone": "MIL_INTRANET",
                        "version": APP_VERSION,
                        "db_mode": "SQLite WAL",
                        "ad_enabled": bool(cfg.get("ad_config", {}).get("enabled", False)),
                        "time": now_iso(),
                    }
                )
                return

            if path == "/api/bundle":
                user = self._current_user()
                if not user:
                    self._send_json({"error": "未授權，請先登入軍網帳號"}, 401)
                    return
                bundle = db.get_bundle()
                bundle["ad_config"] = cfg.get("ad_config", {})
                self._send_json(bundle)
                return

            if path == "/api/config/ad":
                user = self._current_user()
                if not user:
                    self._send_json({"error": "未授權"}, 401)
                    return
                self._send_json(cfg.get("ad_config", {}))
                return

            if path.startswith("/api/"):
                self._send_json({"error": "查無此 API 路徑"}, 404)
                return

            # 靜態前端託管（SPA fallback）
            self._serve_static(path)

        def _serve_static(self, req_path: str) -> None:
            rel = req_path.lstrip("/")
            if not rel:
                rel = "index.html"
            candidate = (web_dir / rel).resolve()
            if not str(candidate).startswith(str(web_dir)) or not candidate.is_file():
                candidate = web_dir / "index.html"
            if not candidate.is_file():
                body = "<h1>軍網後端已啟動</h1><p>尚未偵測到建置後之 mil-web/dist 靜態檔。</p>".encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return

            data = candidate.read_bytes()
            ctype, _ = mimetypes.guess_type(str(candidate))
            self.send_response(200)
            self.send_header("Content-Type", ctype or "application/octet-stream")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_POST(self) -> None:
            parsed = urlparse(self.path)
            path = parsed.path

            try:
                body = self._read_json()
            except Exception:
                self._send_json({"error": "無效的 JSON 請求內容"}, 400)
                return

            if path == "/api/auth/login":
                username = str(body.get("username", "")).strip()
                password = str(body.get("password", ""))
                with db._lock, db.connect() as conn:
                    row = conn.execute("SELECT * FROM users WHERE username = ? AND is_active = 1", (username,)).fetchone()
                    if not row or not verify_password(password, row["password_hash"]):
                        self._send_json({"error": "帳號或密碼錯誤"}, 401)
                        return
                    session_id = secrets.token_hex(8).upper()
                    payload = {
                        "uid": row["id"],
                        "username": row["username"],
                        "display_name": row["display_name"],
                        "title": row["title"],
                        "role": row["role"],
                        "unit_id": row["unit_id"],
                        "session_id": session_id,
                        "exp": int(time.time()) + 86400,
                    }
                    token = sign_token(payload, token_secret)
                    db.log(conn, row["display_name"], "auth", "登入軍網系統", f"帳號 {username} (SID:{session_id})")
                    self._send_json({"token": token, "user": payload})
                return

            user = self._current_user()
            if not user:
                self._send_json({"error": "未授權，請先登入"}, 401)
                return
            actor = f"{user['display_name']}({user['username']})"

            if path == "/api/roster/status":
                sync_uid = str(body.get("sync_uid", "")).strip()
                new_status = str(body.get("status", "alive")).strip()
                location_name = str(body.get("location_name", "")).strip()
                mgrs = str(body.get("mgrs", "")).strip()
                notes = str(body.get("status_notes", "")).strip()
                ts = now_iso()
                with db._lock, db.connect() as conn:
                    person = conn.execute("SELECT * FROM personnel_roster WHERE sync_uid = ?", (sync_uid,)).fetchone()
                    if not person:
                        self._send_json({"error": "查無此人員"}, 404)
                        return
                    conn.execute(
                        "UPDATE personnel_roster SET status=?, location_name=?, mgrs=?, status_notes=?, updated_at=? WHERE sync_uid=?",
                        (new_status, location_name or person["location_name"], mgrs or person["mgrs"], notes, ts, sync_uid),
                    )
                    created_case = None
                    # 標記死亡自動立案軍墓案件
                    if new_status == "deceased":
                        exists = conn.execute("SELECT case_code FROM mortuary_cases WHERE sync_uid=?", (sync_uid,)).fetchone()
                        if not exists:
                            cnt = conn.execute("SELECT COUNT(*) AS c FROM mortuary_cases").fetchone()["c"]
                            code = f"M-{datetime.now(TZ_TW).strftime('%m%d')}-{cnt + 1:02d}"
                            conn.execute(
                                """INSERT INTO mortuary_cases
                                   (id, sync_uid, case_code, unit_id, death_time, death_mgrs, death_cause, stage, sync_to_civ, updated_at)
                                   VALUES (?,?,?,?,?,?,?,?,1,?)""",
                                (f"mort-{secrets.token_hex(4)}", sync_uid, code, person["unit_id"], ts, mgrs or person["mgrs"], notes or "戰場陣亡", "frontline_logged", ts),
                            )
                            created_case = code
                    db.log(conn, actor, "roster", "更新人員狀態", f"{person['full_name']} ({sync_uid}) -> {new_status}")
                self._send_json({"ok": True, "created_mortuary_case": created_case})
                return

            if path == "/api/roster/add":
                ts = now_iso()
                sync_uid = str(body.get("sync_uid") or f"P-{secrets.token_hex(3).upper()}")
                with db._lock, db.connect() as conn:
                    conn.execute(
                        """INSERT INTO personnel_roster
                           (sync_uid, unit_id, rank, duty_title, full_name, service_no, blood_type, birth_date, mos_specialty, emergency_contact, status, updated_at)
                           VALUES (?,?,?,?,?,?,?,?,?,?,'alive',?)""",
                        (
                            sync_uid,
                            str(body.get("unit_id", "u-cab1-tk1")),
                            str(body.get("rank", "[73]下士")),
                            str(body.get("duty_title", "")),
                            str(body.get("full_name", "")).strip(),
                            str(body.get("service_no", "")).strip(),
                            str(body.get("blood_type", "O+")),
                            str(body.get("birth_date", "")),
                            str(body.get("mos_specialty", "")),
                            str(body.get("emergency_contact", "")),
                            ts,
                        ),
                    )
                    db.log(conn, actor, "roster", "新增名冊人員", f"{body.get('full_name')} ({sync_uid})")
                self._send_json({"ok": True, "sync_uid": sync_uid})
                return

            if path == "/api/specialties/import-csv":
                csv_text = str(body.get("csv_text", ""))
                res = db.import_specialty_csv(csv_text, actor)
                self._send_json({"ok": True, **res})
                return

            if path == "/api/specialties/upsert":
                code = str(body.get("code", "")).strip().upper()
                name = str(body.get("name", "")).strip()
                branch = str(body.get("branch", "通用")).strip() or "通用"
                if not code or not name:
                    self._send_json({"error": "請填寫專長代碼與名稱"}, 400)
                    return
                ts = now_iso()
                formatted = f"[{code}]{name}"
                with db._lock, db.connect() as conn:
                    conn.execute(
                        """INSERT INTO specialty_codes (code, name, formatted, branch, is_active, updated_at)
                           VALUES (?,?,?,?,1,?)
                           ON CONFLICT(code) DO UPDATE SET name=excluded.name, formatted=excluded.formatted, branch=excluded.branch, updated_at=excluded.updated_at""",
                        (code, name, formatted, branch, ts),
                    )
                    db.log(conn, actor, "specialty", "維護專長代碼", formatted)
                self._send_json({"ok": True, "formatted": formatted})
                return

            if path == "/api/deputies/activate":
                dep_id = str(body.get("id", ""))
                acting_uid = str(body.get("acting_sync_uid", ""))
                ts = now_iso()
                with db._lock, db.connect() as conn:
                    row = conn.execute("SELECT * FROM five_level_deputies WHERE id=?", (dep_id,)).fetchone()
                    cand = conn.execute("SELECT * FROM personnel_roster WHERE sync_uid=?", (acting_uid,)).fetchone()
                    if not row or not cand:
                        self._send_json({"error": "查無代理人或清冊資料"}, 404)
                        return
                    conn.execute(
                        "UPDATE five_level_deputies SET active_acting_sync_uid=?, activated_at=?, activated_by=?, updated_at=? WHERE id=?",
                        (acting_uid, ts, actor, ts, dep_id),
                    )
                    conn.execute(
                        "UPDATE personnel_roster SET duty_title=?, updated_at=? WHERE sync_uid=?",
                        (f"派代{row['command_level']}（原：{cand['duty_title']}）", ts, acting_uid),
                    )
                    db.log(conn, actor, "command_chain", "核定戰時軍職派代", f"{cand['full_name']} 正式派代 {row['command_level']}")
                self._send_json({"ok": True})
                return

            if path == "/api/promotions/create":
                ts = now_iso()
                sync_uid = str(body.get("sync_uid", ""))
                reason = str(body.get("reason", "")).strip()
                target_duty = str(body.get("target_duty", "戰場晉任排長")).strip()
                with db._lock, db.connect() as conn:
                    p = conn.execute("SELECT * FROM personnel_roster WHERE sync_uid=?", (sync_uid,)).fetchone()
                    if not p:
                        self._send_json({"error": "查無候選人員"}, 404)
                        return
                    pid = f"promo-{secrets.token_hex(4)}"
                    conn.execute(
                        """INSERT INTO battlefield_promotions
                           (id, sync_uid, unit_id, current_rank, target_rank, target_duty, reason, status, submitted_by, created_at)
                           VALUES (?,?,?,?,?,?,?,'pending',?,?)""",
                        (pid, sync_uid, p["unit_id"], p["rank"], "[43]少尉", target_duty, reason, actor, ts),
                    )
                    db.log(conn, actor, "promotion", "呈報戰場晉任", f"{p['full_name']} ({p['rank']} -> [43]少尉)")
                self._send_json({"ok": True, "id": pid})
                return

            if path == "/api/promotions/approve":
                pid = str(body.get("id", ""))
                ts = now_iso()
                with db._lock, db.connect() as conn:
                    pr = conn.execute("SELECT * FROM battlefield_promotions WHERE id=?", (pid,)).fetchone()
                    if not pr:
                        self._send_json({"error": "查無晉任案件"}, 404)
                        return
                    conn.execute(
                        "UPDATE battlefield_promotions SET status='approved', approved_by=?, approved_at=? WHERE id=?",
                        (actor, ts, pid),
                    )
                    conn.execute(
                        "UPDATE personnel_roster SET rank=?, duty_title=?, updated_at=? WHERE sync_uid=?",
                        (pr["target_rank"], pr["target_duty"], ts, pr["sync_uid"]),
                    )
                    db.log(conn, actor, "promotion", "核定戰場晉任生效", f"案件 {pid}：{pr['sync_uid']} 晉任為 {pr['target_rank']}／{pr['target_duty']}")
                self._send_json({"ok": True})
                return

            if path == "/api/replacements/induct":
                rep_id = str(body.get("id", ""))
                assigned_unit_id = str(body.get("assigned_unit_id", ""))
                convert_rifleman = bool(body.get("convert_rifleman", False))
                ts = now_iso()
                with db._lock, db.connect() as conn:
                    rep = conn.execute("SELECT * FROM replacement_staging WHERE id=?", (rep_id,)).fetchone()
                    if not rep:
                        self._send_json({"error": "查無待分配補充兵"}, 404)
                        return
                    final_unit = assigned_unit_id or rep["assigned_unit_id"] or "u-cab1-tk1"
                    final_mos = "[INF0]合格步槍兵" if convert_rifleman else (rep["assessed_mos"] or rep["original_mos"] or "[INF0]合格步槍兵")
                    new_uid = f"P-REP{secrets.token_hex(2).upper()}"
                    conn.execute(
                        """INSERT INTO personnel_roster
                           (sync_uid, unit_id, rank, duty_title, full_name, service_no, blood_type, mos_specialty, status, status_notes, updated_at)
                           VALUES (?,?,?,?,?,?,?,?,'alive',?,?)""",
                        (new_uid, final_unit, rep["rank"], "戰耗補充兵", rep["full_name"], rep["service_no"], rep["blood_type"], final_mos, f"來源：{rep['batch_code']}", ts),
                    )
                    conn.execute(
                        "UPDATE replacement_staging SET status='inducted', assigned_unit_id=?, assessed_mos=?, is_rookie_converted=?, inducted_sync_uid=? WHERE id=?",
                        (final_unit, final_mos, 1 if convert_rifleman else rep["is_rookie_converted"], new_uid, rep_id),
                    )
                    db.log(conn, actor, "replacement", "核定補充兵納入建制", f"{rep['full_name']} ({final_mos}) 撥入 {final_unit} -> {new_uid}")
                self._send_json({"ok": True, "sync_uid": new_uid})
                return

            if path == "/api/sync/export-civ":
                passphrase = str(body.get("passphrase") or sync_passphrase)
                res = db.export_civ_delta_token(actor, passphrase)
                self._send_json({"ok": True, **res})
                return

            if path == "/api/sync/import-civ":
                token_str = str(body.get("token", ""))
                passphrase = str(body.get("passphrase") or sync_passphrase)
                try:
                    res = db.import_civ_return_token(token_str, actor, passphrase)
                    self._send_json({"ok": True, **res})
                except ValueError as exc:
                    self._send_json({"error": str(exc)}, 400)
                return

            if path == "/api/qr/personal-encode":
                sync_uid = str(body.get("sync_uid", ""))
                passphrase = str(body.get("passphrase") or sync_passphrase)
                with db._lock, db.connect() as conn:
                    p = conn.execute(
                        """SELECT r.*, u.code AS unit_code, u.name AS unit_name
                           FROM personnel_roster r
                           LEFT JOIN units u ON u.id = r.unit_id
                           WHERE r.sync_uid = ?""",
                        (sync_uid,),
                    ).fetchone()
                    if not p:
                        self._send_json({"error": "查無此人員"}, 404)
                        return
                    payload = {
                        "v": 1,
                        "sync_uid": p["sync_uid"],
                        "full_name": p["full_name"],
                        "rank": p["rank"],
                        "unit_code": p["unit_code"] or "",
                        "unit_name": p["unit_name"] or "",
                        "service_no": p["service_no"],
                        "blood_type": p["blood_type"],
                        "birth_date": p["birth_date"],
                        "mos_specialty": p["mos_specialty"],
                        "emergency_contact": p["emergency_contact"],
                        "issued_at": now_iso(),
                    }
                    qr_token = encrypt_personal_id_qr(payload, passphrase)
                self._send_json({"ok": True, "qr_token": qr_token, "card_front": {"blood_type": p["blood_type"], "sync_uid": p["sync_uid"]}})
                return

            if path == "/api/qr/personal-decode":
                qr_token = str(body.get("qr_token", ""))
                passphrase = str(body.get("passphrase") or sync_passphrase)
                try:
                    decoded = decrypt_personal_id_qr(qr_token, passphrase)
                    self._send_json({"ok": True, "person": decoded})
                except ValueError as exc:
                    self._send_json({"error": str(exc)}, 400)
                return

            if path == "/api/backup":
                stamp = datetime.now(TZ_TW).strftime("%Y%m%d_%H%M%S")
                out = db.backup_to(BASE_DIR / "backups" / f"mil_s1_dual_{stamp}.db")
                with db._lock, db.connect() as conn:
                    db.log(conn, actor, "system", "執行資料庫熱備份", out.name)
                self._send_json({"ok": True, "backup_file": out.name})
                return

            self._send_json({"error": "查無此 API 路徑"}, 404)

    server = ThreadingHTTPServer((cfg["host"], int(cfg["port"])), Handler)
    return server, db


def main() -> int:
    cfg = load_config()
    if "--port" in sys.argv:
        idx = sys.argv.index("--port")
        if idx + 1 < len(sys.argv):
            cfg["port"] = int(sys.argv[idx + 1])

    server, _ = create_server(cfg)
    print("=" * 64)
    print(f"  勤務支援管理系統（軍網內網綠色免安裝版 {APP_VERSION}）")
    print(f"  本機網址：http://localhost:{cfg['port']}")
    print(f"  靜態前端：{cfg['web_dir']}")
    print(f"  資料庫檔：{cfg['db_path']} (SQLite WAL 模式)")
    print(f"  預設管理員帳號：s1admin / S1Admin@2026")
    print("=" * 64)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n[INFO] 正在安全關閉軍網伺服器...")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
