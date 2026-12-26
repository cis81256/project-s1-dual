/**
 * 雙網實體隔離加密差異同步引擎（Air-Gap Encrypted Delta Sync）
 * 與雙軌人員隨身加密 QR Code 引擎
 *
 * 協定規格（與 Python apps/mil-server AESGCM 位元組完全互通）：
 * - 金鑰派生：SHA-256(UTF-8(passphrase)) -> 32 bytes AES-256 key
 * - 加密演算法：AES-256-GCM（12-byte random IV + ciphertext + 16-byte auth tag）
 * - 編碼格式：
 *   - 差異同步字串：S1SYNC:v1:<base64url(iv || ct || tag)>
 *   - 個人識別 QR ：S1ID:v1:<base64url(iv || ct || tag)>
 */

export const SYNC_PREFIX = 'S1SYNC:v1:';
export const ID_QR_PREFIX = 'S1ID:v1:';
export const DEFAULT_DEMO_SYNC_KEY = 'S1-DUAL-SYNC-2026-DEMO-KEY';

/** 內網 -> 外網 脫敏協作個案紀錄（嚴禁明文姓名、明文身分證、真實番號與家屬電話） */
export interface CivSyncedCase {
  sync_uid: string;
  case_code: string; // 例：M-1226-01
  masked_name: string; // 例：王○強
  masked_service_no: string; // 例：A12****789
  blood_type: string;
  status: 'alive' | 'minor_injury' | 'severe_injury' | 'deceased' | 'missing' | 'captured';
  handover_point_code: string; // 例：HP-01
  handover_point_desc: string;
  piece_count: number;
  // 以下為外網允許回寫之白名單欄位
  cold_chain_plate: string;
  driver_alias: string;
  cabin_temp_c: string;
  handover_signed_at: string;
  target_facility_id: string;
  target_facility_name: string;
  freezer_slot_no: string;
  in_freezer_at: string;
  liaison_confirmed_by: string;
  civ_notes: string;
  updated_at: string;
}

export interface SyncDeltaPacket {
  schema_version: 1;
  direction: 'mil_to_civ' | 'civ_to_mil';
  packet_id: string;
  exported_at: string;
  exported_by: string;
  cases: CivSyncedCase[];
}

export interface PersonalIdQrPayload {
  v: 1;
  sync_uid: string;
  full_name: string;
  rank: string;
  unit_code: string;
  unit_name: string;
  service_no: string;
  blood_type: string;
  birth_date: string;
  mos_specialty: string;
  emergency_contact: string;
  issued_at: string;
}

/** 姓名中間字遮蔽：王寶強 -> 王○強；陳明 -> 陳○；歐陽修文 -> 歐○○文 */
export function maskName(rawName: string): string {
  const s = (rawName || '').trim();
  if (!s) return '無名氏';
  const chars = Array.from(s);
  if (chars.length === 1) return '○';
  if (chars.length === 2) return `${chars[0]}○`;
  return `${chars[0]}${'○'.repeat(chars.length - 2)}${chars[chars.length - 1]}`;
}

/** 身分證／兵籍代碼中間四碼遮蔽：A123456789 -> A12****789 */
export function maskServiceNo(rawId: string): string {
  const s = (rawId || '').trim();
  if (!s) return '****';
  if (s.length <= 4) return '*'.repeat(s.length);
  if (s.length === 10) return `${s.slice(0, 3)}****${s.slice(7)}`;
  const keepStart = Math.max(1, Math.floor((s.length - 4) / 2));
  const keepEnd = s.length - keepStart - 4;
  return `${s.slice(0, keepStart)}****${keepEnd > 0 ? s.slice(s.length - keepEnd) : ''}`;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(b64u: string): Uint8Array {
  const norm = b64u.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (norm.length % 4)) % 4;
  const padded = norm + '='.repeat(padLen);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function deriveAesKey(passphrase: string): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const hash = await crypto.subtle.digest('SHA-256', enc.encode(passphrase));
  return crypto.subtle.importKey('raw', hash, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

async function aesGcmEncryptJson(obj: unknown, passphrase: string, prefix: string): Promise<string> {
  const key = await deriveAesKey(passphrase);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(JSON.stringify(obj));
  const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);
  const cipherBytes = new Uint8Array(cipherBuf);
  const combined = new Uint8Array(iv.length + cipherBytes.length);
  combined.set(iv, 0);
  combined.set(cipherBytes, iv.length);
  return `${prefix}${bytesToBase64Url(combined)}`;
}

async function aesGcmDecryptJson<T>(token: string, passphrase: string, expectedPrefix: string): Promise<T> {
  const trimmed = token.trim();
  if (!trimmed.startsWith(expectedPrefix)) {
    throw new Error(`格式錯誤：必須以 ${expectedPrefix} 開頭`);
  }
  const b64u = trimmed.slice(expectedPrefix.length);
  const combined = base64UrlToBytes(b64u);
  if (combined.length < 12 + 16 + 2) {
    throw new Error('密文長度異常或已損毀');
  }
  const iv = combined.slice(0, 12);
  const cipherBytes = combined.slice(12);
  const key = await deriveAesKey(passphrase);
  try {
    const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, cipherBytes);
    const jsonStr = new TextDecoder().decode(plainBuf);
    return JSON.parse(jsonStr) as T;
  } catch {
    throw new Error('解密失敗：同步金鑰不符或密文已遭竄改');
  }
}

/** 加密差異同步封包（產出 S1SYNC:v1:...） */
export async function encryptSyncPacket(
  packet: SyncDeltaPacket,
  passphrase: string
): Promise<string> {
  return aesGcmEncryptJson(packet, passphrase, SYNC_PREFIX);
}

/** 解密並驗證差異同步封包 */
export async function decryptSyncPacket(
  token: string,
  passphrase: string
): Promise<SyncDeltaPacket> {
  const parsed = await aesGcmDecryptJson<SyncDeltaPacket>(token, passphrase, SYNC_PREFIX);
  if (parsed.schema_version !== 1 || !Array.isArray(parsed.cases)) {
    throw new Error('同步封包結構無效');
  }
  return parsed;
}

/** 加密雙軌人員隨身 QR Code（產出 S1ID:v1:...） */
export async function encryptPersonalIdQr(
  payload: PersonalIdQrPayload,
  passphrase: string
): Promise<string> {
  return aesGcmEncryptJson(payload, passphrase, ID_QR_PREFIX);
}

/** 離線解密雙軌人員隨身 QR Code */
export async function decryptPersonalIdQr(
  token: string,
  passphrase: string
): Promise<PersonalIdQrPayload> {
  const parsed = await aesGcmDecryptJson<PersonalIdQrPayload>(token, passphrase, ID_QR_PREFIX);
  if (parsed.v !== 1 || !parsed.sync_uid) {
    throw new Error('個人識別 QR 資料結構無效');
  }
  return parsed;
}

/** 零寬字元隱寫編碼（防複製貼上文字外流） */
const ZW_ZERO = '\u200B'; // Zero-Width Space
const ZW_ONE = '\u200C'; // Zero-Width Non-Joiner
const ZW_MARK = '\u200D'; // Zero-Width Joiner (delimiter)

export function embedZeroWidthTag(visibleText: string, forensicTag: string): string {
  const bytes = new TextEncoder().encode(forensicTag);
  let bits = '';
  for (const b of bytes) {
    bits += b.toString(2).padStart(8, '0');
  }
  const encoded = bits
    .split('')
    .map((bit) => (bit === '1' ? ZW_ONE : ZW_ZERO))
    .join('');
  return `${visibleText}${ZW_MARK}${encoded}${ZW_MARK}`;
}

export function extractZeroWidthTag(copiedText: string): string | null {
  const matches = copiedText.match(/\u200D[\u200B\u200C]{8,}\u200D/g);
  if (!matches) return null;
  for (const m of matches) {
    const raw = m.slice(1, -1);
    let bits = '';
    for (const ch of raw) {
      if (ch === ZW_ZERO) bits += '0';
      else if (ch === ZW_ONE) bits += '1';
    }
    if (bits.length < 8 || bits.length % 8 !== 0) continue;
    const bytes = new Uint8Array(bits.length / 8);
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = parseInt(bits.slice(i * 8, i * 8 + 8), 2);
    }
    try {
      const decoded = new TextDecoder().decode(bytes);
      if (decoded.trim()) return decoded;
    } catch {
      // try next match
    }
  }
  return null;
}
