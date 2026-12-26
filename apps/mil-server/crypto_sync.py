"""
AES-256-GCM 雙網加密差異同步與隨身識別 QR 引擎（Python 版）
與 packages/shared/src/cryptoSync.ts 採完全相同位元組格式：
- Key = SHA-256(utf8(passphrase))
- Wire = <PREFIX> + base64url(iv_12bytes + ciphertext + gcm_tag_16bytes)
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
from typing import Any

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

SYNC_PREFIX = "S1SYNC:v1:"
ID_QR_PREFIX = "S1ID:v1:"
DEFAULT_DEMO_SYNC_KEY = "S1-DUAL-SYNC-2026-DEMO-KEY"

# 外網回傳內網時，嚴格允許寫入的白名單欄位（嚴禁外網覆蓋姓名、身分證、單位或年籍）
CIV_RETURN_WHITELIST = (
    "cold_chain_plate",
    "driver_alias",
    "cabin_temp_c",
    "handover_signed_at",
    "target_facility_id",
    "target_facility_name",
    "freezer_slot_no",
    "in_freezer_at",
    "liaison_confirmed_by",
    "civ_notes",
)


def mask_name(raw_name: str) -> str:
    """姓名中間字遮蔽：王寶強 -> 王○強；陳明 -> 陳○"""
    s = (raw_name or "").strip()
    if not s:
        return "無名氏"
    chars = list(s)
    if len(chars) == 1:
        return "○"
    if len(chars) == 2:
        return f"{chars[0]}○"
    return f"{chars[0]}{'○' * (len(chars) - 2)}{chars[-1]}"


def mask_service_no(raw_id: str) -> str:
    """身分證／兵籍中間四碼遮蔽：A123456789 -> A12****789"""
    s = (raw_id or "").strip()
    if not s:
        return "****"
    if len(s) <= 4:
        return "*" * len(s)
    if len(s) == 10:
        return f"{s[:3]}****{s[7:]}"
    keep_start = max(1, (len(s) - 4) // 2)
    keep_end = len(s) - keep_start - 4
    return f"{s[:keep_start]}****{s[-keep_end:] if keep_end > 0 else ''}"


def _derive_key(passphrase: str) -> bytes:
    return hashlib.sha256(passphrase.encode("utf-8")).digest()


def _b64u_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def _b64u_decode(b64u: str) -> bytes:
    pad = "=" * ((4 - len(b64u) % 4) % 4)
    return base64.urlsafe_b64decode(b64u + pad)


def encrypt_json_token(obj: Any, passphrase: str, prefix: str) -> str:
    key = _derive_key(passphrase)
    iv = os.urandom(12)
    plaintext = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    ct_and_tag = AESGCM(key).encrypt(iv, plaintext, None)
    return f"{prefix}{_b64u_encode(iv + ct_and_tag)}"


def decrypt_json_token(token: str, passphrase: str, expected_prefix: str) -> dict[str, Any]:
    trimmed = (token or "").strip()
    if not trimmed.startswith(expected_prefix):
        raise ValueError(f"格式錯誤：必須以 {expected_prefix} 開頭")
    combined = _b64u_decode(trimmed[len(expected_prefix) :])
    if len(combined) < 30:
        raise ValueError("密文長度異常或已損毀")
    iv = combined[:12]
    ct_and_tag = combined[12:]
    key = _derive_key(passphrase)
    try:
        plaintext = AESGCM(key).decrypt(iv, ct_and_tag, None)
    except Exception as exc:
        raise ValueError("解密失敗：同步金鑰不符或密文已遭竄改") from exc
    return json.loads(plaintext.decode("utf-8"))


def encrypt_sync_packet(packet: dict[str, Any], passphrase: str) -> str:
    return encrypt_json_token(packet, passphrase, SYNC_PREFIX)


def decrypt_sync_packet(token: str, passphrase: str) -> dict[str, Any]:
    data = decrypt_json_token(token, passphrase, SYNC_PREFIX)
    if data.get("schema_version") != 1 or not isinstance(data.get("cases"), list):
        raise ValueError("同步封包結構無效")
    return data


def encrypt_personal_id_qr(payload: dict[str, Any], passphrase: str) -> str:
    return encrypt_json_token(payload, passphrase, ID_QR_PREFIX)


def decrypt_personal_id_qr(token: str, passphrase: str) -> dict[str, Any]:
    data = decrypt_json_token(token, passphrase, ID_QR_PREFIX)
    if data.get("v") != 1 or not data.get("sync_uid"):
        raise ValueError("個人識別 QR 資料結構無效")
    return data
