/**
 * 跨語言資料轉換測試輔助腳本（Node.js Web Crypto API，與瀏覽器 civ-web / mil-web 100% 相同實作）
 * 用於驗證 Python mil-server 產出之 S1SYNC:v1 / S1ID:v1 密文可被 JS 端無縫解密，
 * 並驗證 JS 端修改冷鏈回執＋惡意夾帶姓名竄改欄位後重新加密，可被 Python 端安全解密且嚴格攔截禁寫欄位。
 */
import assert from 'node:assert/strict';

const SYNC_PREFIX = 'S1SYNC:v1:';
const ID_QR_PREFIX = 'S1ID:v1:';

function bytesToBase64Url(bytes) {
  return Buffer.from(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function base64UrlToBytes(b64u) {
  const norm = b64u.replace(/-/g, '+').replace(/_/g, '/');
  const padded = norm + '='.repeat((4 - (norm.length % 4)) % 4);
  return new Uint8Array(Buffer.from(padded, 'base64'));
}

async function deriveKey(passphrase) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(passphrase));
  return crypto.subtle.importKey('raw', hash, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

async function encryptToken(obj, passphrase, prefix) {
  const key = await deriveKey(passphrase);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const pt = new TextEncoder().encode(JSON.stringify(obj));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, pt));
  const combined = new Uint8Array(iv.length + ct.length);
  combined.set(iv, 0);
  combined.set(ct, iv.length);
  return `${prefix}${bytesToBase64Url(combined)}`;
}

async function decryptToken(token, passphrase, prefix) {
  assert(token.startsWith(prefix), `Token must start with ${prefix}`);
  const combined = base64UrlToBytes(token.slice(prefix.length));
  const iv = combined.slice(0, 12);
  const ct = combined.slice(12);
  const key = await deriveKey(passphrase);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
  return JSON.parse(new TextDecoder().decode(pt));
}

const [mode, tokenArg, passphrase] = process.argv.slice(2);

if (mode === 'civ-roundtrip') {
  const packet = await decryptToken(tokenArg, passphrase, SYNC_PREFIX);
  assert.equal(packet.schema_version, 1);
  assert.equal(packet.direction, 'mil_to_civ');
  assert.equal(packet.cases.length, 1, 'Only collaborative mortuary cases should be exported');

  const c = packet.cases[0];
  assert.equal(c.sync_uid, 'P-TK1004');
  assert.equal(c.case_code, 'M-1226-01');
  assert.equal(c.masked_name, '王○強', 'Name middle char must be masked');
  assert.equal(c.masked_service_no, 'A12****789', 'Service no middle 4 digits must be masked');
  assert.equal('full_name' in c, false, 'Unmasked full_name must not exist');
  assert.equal('service_no' in c, false, 'Unmasked service_no must not exist');
  assert.equal('emergency_contact' in c, false, 'emergency_contact must not leak to civ');

  // 模擬外網冷鏈司機＋聯絡小組更新入櫃回執，並刻意夾帶惡意覆蓋欄位測試軍網白名單防護
  const returnPacket = {
    schema_version: 1,
    direction: 'civ_to_mil',
    packet_id: 'CIV-TEST001',
    exported_at: new Date().toISOString(),
    exported_by: '桃園館聯絡小組長',
    cases: [
      {
        ...c,
        cold_chain_plate: 'KEA-8821',
        driver_alias: '冷鏈司機-A01',
        cabin_temp_c: '-18.5',
        handover_signed_at: '2026-12-26T14:10:00+08:00',
        target_facility_id: 'taoyuan-main',
        target_facility_name: '桃園市政府殯葬管理所－桃園館',
        freezer_slot_no: 'B-042',
        in_freezer_at: '2026-12-26T14:55:00+08:00',
        liaison_confirmed_by: '桃園館聯絡組長',
        civ_notes: '封袋完整已入櫃',
        // 惡意竄改測試（軍網必須攔截不可覆寫）
        full_name: '惡意竄改測試姓名',
        service_no: 'Z999999999',
      },
    ],
  };
  const returnToken = await encryptToken(returnPacket, passphrase, SYNC_PREFIX);
  process.stdout.write(returnToken);
} else if (mode === 'qr-decode') {
  assert(!tokenArg.includes('王寶強'), 'QR ciphertext must not contain plaintext name');
  assert(!tokenArg.includes('A123456789'), 'QR ciphertext must not contain plaintext ID');
  const person = await decryptToken(tokenArg, passphrase, ID_QR_PREFIX);
  assert.equal(person.sync_uid, 'P-TK1004');
  assert.equal(person.full_name, '王寶強');
  assert.equal(person.blood_type, 'O+');
  assert.equal(person.mos_specialty, '[AB01]裝甲兵指揮官');
  process.stdout.write('QR_OK');
} else {
  throw new Error(`Unknown mode: ${mode}`);
}
