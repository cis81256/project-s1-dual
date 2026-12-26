import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import QRCode from 'qrcode';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  Award,
  Check,
  CheckCircle2,
  ClipboardList,
  Copy,
  Database,
  FileCheck2,
  KeyRound,
  Lock,
  LogOut,
  Printer,
  QrCode,
  RefreshCw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Upload,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  DEFAULT_DEMO_SYNC_KEY,
  DualWatermarkLayer,
  WatermarkInspectorPanel,
  decodeCsvBytes,
  embedZeroWidthTag,
  maskName,
  maskServiceNo,
  parseMilitaryGridToLatLng,
  validateSpecialtyAgainstMaster,
  type PersonalIdQrPayload,
} from '@s1-dual/shared';

interface Unit {
  id: string;
  code: string;
  name: string;
  level: string;
  parent_id: string | null;
  authorized_count: number;
}

interface Specialty {
  code: string;
  name: string;
  formatted: string;
  branch: string;
  is_active: number;
}

interface RosterMember {
  sync_uid: string;
  unit_id: string;
  rank: string;
  duty_title: string;
  full_name: string;
  service_no: string;
  blood_type: string;
  birth_date: string;
  mos_specialty: string;
  emergency_contact: string;
  status: 'alive' | 'minor_injury' | 'severe_injury' | 'deceased' | 'missing' | 'captured';
  location_name: string;
  mgrs: string;
  status_notes: string;
  updated_at: string;
}

interface DeputyChain {
  id: string;
  unit_id: string;
  command_level: '旅長' | '營長' | '連長';
  commander_sync_uid: string;
  commander_status: string;
  commander_name: string;
  commander_rank: string;
  deputies: { order: number; role_label: string; sync_uid: string }[];
  recommended_deputy: { order: number; role_label: string; sync_uid: string; full_name: string; rank: string } | null;
  active_acting_sync_uid: string;
  activated_at: string;
}

interface Promotion {
  id: string;
  sync_uid: string;
  unit_id: string;
  current_rank: string;
  target_rank: string;
  target_duty: string;
  reason: string;
  status: string;
  submitted_by: string;
  approved_by: string;
  approved_at: string;
  created_at: string;
}

interface ReplacementStaging {
  id: string;
  batch_code: string;
  full_name: string;
  service_no: string;
  rank: string;
  blood_type: string;
  original_mos: string;
  assessed_mos: string;
  is_rookie_converted: number;
  id_verified: number;
  medical_passed: number;
  prior_unit_id: string;
  assigned_unit_id: string;
  status: string;
  inducted_sync_uid: string;
}

interface MortuaryCase {
  id: string;
  sync_uid: string;
  case_code: string;
  unit_id: string;
  death_time: string;
  death_mgrs: string;
  death_cause: string;
  evac_vehicle: string;
  handover_point_code: string;
  handover_point_desc: string;
  stage: string;
  cold_chain_plate: string;
  driver_alias: string;
  cabin_temp_c: string;
  handover_signed_at: string;
  target_facility_name: string;
  freezer_slot_no: string;
  in_freezer_at: string;
  liaison_confirmed_by: string;
}

interface S1Record {
  id: string;
  record_type: string;
  case_no: string;
  unit_id: string;
  title: string;
  status: string;
  deadline_at: string;
  payload: Record<string, unknown>;
}

interface AuditLog {
  id: number;
  actor: string;
  module: string;
  action: string;
  detail: string;
  created_at: string;
}

interface Bundle {
  version: string;
  units: Unit[];
  specialties: Specialty[];
  roster: RosterMember[];
  deputies: DeputyChain[];
  promotions: Promotion[];
  replacements: ReplacementStaging[];
  s1_records: S1Record[];
  mortuary_cases: MortuaryCase[];
  audit_logs: AuditLog[];
  ad_config?: {
    enabled: boolean;
    dc_host: string;
    port: number;
    use_ldaps: boolean;
    base_dn: string;
    bind_dn: string;
  };
}

interface AuthUser {
  uid: string;
  username: string;
  display_name: string;
  title: string;
  role: string;
  unit_id: string;
  session_id: string;
}

type MilTab =
  | 'overview'
  | 'roster'
  | 'specialties'
  | 'command_chain'
  | 'replacements'
  | 'mortuary_sync'
  | 'security_audit';

const STATUS_META: Record<
  RosterMember['status'],
  { label: string; cls: string }
> = {
  alive: { label: '存活', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35' },
  minor_injury: { label: '輕傷', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/35' },
  severe_injury: { label: '重傷', cls: 'bg-orange-500/15 text-orange-300 border-orange-500/35' },
  deceased: { label: '陣亡', cls: 'bg-rose-500/15 text-rose-300 border-rose-500/40' },
  missing: { label: '失蹤', cls: 'bg-purple-500/15 text-purple-300 border-purple-500/35' },
  captured: { label: '被俘', cls: 'bg-sky-500/15 text-sky-300 border-sky-500/35' },
};

const API_BASE = '';

export default function App() {
  const [token, setToken] = useState<string>(() => localStorage.getItem('mil_token') || '');
  const [user, setUser] = useState<AuthUser | null>(() => {
    try {
      const raw = localStorage.getItem('mil_user');
      return raw ? (JSON.parse(raw) as AuthUser) : null;
    } catch {
      return null;
    }
  });
  const [loginUser, setLoginUser] = useState('s1admin');
  const [loginPass, setLoginPass] = useState('S1Admin@2026');
  const [loginErr, setLoginErr] = useState('');

  const [bundle, setBundle] = useState<Bundle | null>(null);
  const [loading, setLoading] = useState(false);
  const [activeTab, setActiveTab] = useState<MilTab>('overview');
  const [selectedUnitId, setSelectedUnitId] = useState<string>('ALL');
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // 狀態標記彈窗
  const [marking, setMarking] = useState<RosterMember | null>(null);
  const [markStatus, setMarkStatus] = useState<RosterMember['status']>('alive');
  const [markMgrs, setMarkMgrs] = useState('');
  const [markLoc, setMarkLoc] = useState('');
  const [markNotes, setMarkNotes] = useState('');

  // 雙軌識別卡 QR 彈窗 & 解碼器
  const [qrCardModal, setQrCardModal] = useState<{
    member: RosterMember;
    qrToken: string;
    qrImageUrl: string;
  } | null>(null);
  const [qrScanInput, setQrScanInput] = useState('');
  const [qrDecodedPerson, setQrDecodedPerson] = useState<PersonalIdQrPayload | null>(null);

  // 專長手動新增
  const [newSpecCode, setNewSpecCode] = useState('');
  const [newSpecName, setNewSpecName] = useState('');
  const [newSpecBranch, setNewSpecBranch] = useState('裝甲兵');

  // 雙網同步狀態
  const [syncKey, setSyncKey] = useState(DEFAULT_DEMO_SYNC_KEY);
  const [exportedToken, setExportedToken] = useState('');
  const [exportedQrUrl, setExportedQrUrl] = useState('');
  const [civReturnToken, setCivReturnToken] = useState('');
  const [copiedSync, setCopiedSync] = useState(false);

  const apiFetch = useCallback(
    async <T,>(path: string, opts?: RequestInit): Promise<T> => {
      const res = await fetch(`${API_BASE}${path}`, {
        ...opts,
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(opts?.headers ?? {}),
        },
      });
      const json = await res.json();
      if (!res.ok) {
        if (res.status === 401) {
          localStorage.removeItem('mil_token');
          localStorage.removeItem('mil_user');
          setToken('');
          setUser(null);
        }
        throw new Error(json.error || `HTTP ${res.status}`);
      }
      return json as T;
    },
    [token]
  );

  const loadBundle = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    try {
      const data = await apiFetch<Bundle>('/api/bundle');
      setBundle(data);
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : '載入資料失敗' });
    } finally {
      setLoading(false);
    }
  }, [token, apiFetch]);

  useEffect(() => {
    void loadBundle();
  }, [loadBundle]);

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    setLoginErr('');
    try {
      const res = await fetch(`${API_BASE}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: loginUser, password: loginPass }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '登入失敗');
      localStorage.setItem('mil_token', data.token);
      localStorage.setItem('mil_user', JSON.stringify(data.user));
      setToken(data.token);
      setUser(data.user);
    } catch (err) {
      setLoginErr(err instanceof Error ? err.message : '無法連線至軍網本機伺服器');
    }
  }

  function handleLogout() {
    localStorage.removeItem('mil_token');
    localStorage.removeItem('mil_user');
    setToken('');
    setUser(null);
    setBundle(null);
  }

  const unitMap = useMemo(
    () => new Map((bundle?.units ?? []).map((u) => [u.id, u])),
    [bundle?.units]
  );
  const rosterMap = useMemo(
    () => new Map((bundle?.roster ?? []).map((r) => [r.sync_uid, r])),
    [bundle?.roster]
  );
  const specialtySet = useMemo(
    () => new Set((bundle?.specialties ?? []).map((s) => s.code)),
    [bundle?.specialties]
  );

  const filteredRoster = useMemo(() => {
    if (!bundle) return [];
    if (selectedUnitId === 'ALL') return bundle.roster;
    return bundle.roster.filter((r) => r.unit_id === selectedUnitId);
  }, [bundle, selectedUnitId]);

  const statusCounts = useMemo(() => {
    const c: Record<RosterMember['status'], number> = {
      alive: 0,
      minor_injury: 0,
      severe_injury: 0,
      deceased: 0,
      missing: 0,
      captured: 0,
    };
    for (const r of filteredRoster) c[r.status]++;
    return c;
  }, [filteredRoster]);

  const urgentDeputyAlerts = useMemo(
    () =>
      (bundle?.deputies ?? []).filter(
        (d) => d.commander_status !== 'alive' && !d.active_acting_sync_uid
      ),
    [bundle?.deputies]
  );

  async function handleSaveStatus(e: FormEvent) {
    e.preventDefault();
    if (!marking) return;
    try {
      const res = await apiFetch<{ ok: boolean; created_mortuary_case: string | null }>(
        '/api/roster/status',
        {
          method: 'POST',
          body: JSON.stringify({
            sync_uid: marking.sync_uid,
            status: markStatus,
            mgrs: markMgrs,
            location_name: markLoc,
            status_notes: markNotes,
          }),
        }
      );
      setMarking(null);
      setFeedback({
        type: 'ok',
        text: res.created_mortuary_case
          ? `已更新 ${marking.full_name} 狀態為「陣亡」，並自動建立軍墓脫敏案件 ${res.created_mortuary_case}！`
          : `已更新 ${marking.full_name} 狀態為「${STATUS_META[markStatus].label}」`,
      });
      await loadBundle();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : '更新失敗' });
    }
  }

  async function openPersonalQrCard(member: RosterMember) {
    try {
      const res = await apiFetch<{ ok: boolean; qr_token: string }>('/api/qr/personal-encode', {
        method: 'POST',
        body: JSON.stringify({ sync_uid: member.sync_uid, passphrase: syncKey }),
      });
      const imgUrl = await QRCode.toDataURL(res.qr_token, { width: 220, margin: 1 });
      setQrCardModal({ member, qrToken: res.qr_token, qrImageUrl: imgUrl });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : '產製識別 QR 失敗' });
    }
  }

  async function handleDecodePersonalQr() {
    setQrDecodedPerson(null);
    try {
      const res = await apiFetch<{ ok: boolean; person: PersonalIdQrPayload }>(
        '/api/qr/personal-decode',
        {
          method: 'POST',
          body: JSON.stringify({ qr_token: qrScanInput.trim(), passphrase: syncKey }),
        }
      );
      setQrDecodedPerson(res.person);
      setFeedback({ type: 'ok', text: `成功離線解密個人識別 QR：${res.person.rank} ${res.person.full_name}` });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : '解密失敗' });
    }
  }

  async function handleImportSpecialtyCsv(file: File | null) {
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      const text = decodeCsvBytes(buf);
      const res = await apiFetch<{ ok: boolean; upserted: number; skipped: number }>(
        '/api/specialties/import-csv',
        {
          method: 'POST',
          body: JSON.stringify({ csv_text: text }),
        }
      );
      setFeedback({
        type: 'ok',
        text: `專長代碼 CSV 匯入完成：更新／新增 ${res.upserted} 筆，略過 ${res.skipped} 列。`,
      });
      await loadBundle();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'CSV 匯入失敗' });
    }
  }

  async function handleExportToCiv() {
    try {
      const res = await apiFetch<{ ok: boolean; token: string; packet: { packet_id: string; cases: unknown[] } }>(
        '/api/sync/export-civ',
        {
          method: 'POST',
          body: JSON.stringify({ passphrase: syncKey }),
        }
      );
      setExportedToken(res.token);
      if (res.token.length <= 2400) {
        setExportedQrUrl(await QRCode.toDataURL(res.token, { width: 250, margin: 2 }));
      } else {
        setExportedQrUrl('');
      }
      setFeedback({
        type: 'ok',
        text: `已產生軍網➔民網加密差異同步碼（封包 ${res.packet.packet_id}，共 ${res.packet.cases.length} 筆異動個案；已自動遮蔽姓名與身分證）。`,
      });
      await loadBundle();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : '產生同步碼失敗' });
    }
  }

  async function handleImportFromCiv() {
    try {
      const res = await apiFetch<{
        ok: boolean;
        packet_id: string;
        updated_count: number;
        updated_codes: string[];
        blocked_fields: string[];
      }>('/api/sync/import-civ', {
        method: 'POST',
        body: JSON.stringify({ token: civReturnToken, passphrase: syncKey }),
      });
      setCivReturnToken('');
      setFeedback({
        type: 'ok',
        text: `✅ 封包 ${res.packet_id} 匯入完成：白名單回寫 ${res.updated_count} 案 (${res.updated_codes.join(', ')})；攔截外網禁寫欄位：${res.blocked_fields.length ? res.blocked_fields.join(', ') : '無'}（真實姓名與身分證完全未受影響）。`,
      });
      await loadBundle();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : '匯入回執失敗' });
    }
  }

  function printDualTrackCard() {
    if (!qrCardModal) return;
    const { member, qrImageUrl } = qrCardModal;
    const w = window.open('', '_blank', 'width=520,height=640');
    if (!w) return;
    w.document.write(`<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>雙軌隨身識別卡 ${member.sync_uid}</title>
    <style>body{font-family:"Microsoft JhengHei",sans-serif;padding:24px;background:#fff;color:#0f172a}
    .card{width:86mm;height:54mm;border:2px solid #0f2942;border-radius:8px;padding:10px;display:flex;justify-content:space-between;align-items:center;box-sizing:border-box}
    .left{display:flex;flex-direction:column;gap:4px}.blood{font-size:28px;font-weight:900;color:#be123c}
    .uid{font-family:Consolas,monospace;font-size:13px;font-weight:800;background:#e2e8f0;padding:2px 6px;border-radius:4px}
    .note{font-size:9px;color:#475569;margin-top:4px}.qr img{width:34mm;height:34mm}
    </style></head><body>
    <div class="card">
      <div class="left">
        <div style="font-size:10px;font-weight:800;color:#0f2942">勤務支援雙軌識別卡（免連網）</div>
        <div class="blood">血型 ${member.blood_type}</div>
        <div class="uid">ID: ${member.sync_uid}</div>
        <div class="note">明文僅印血型與編號供急救<br/>右側為 AES-256 系統加密 QR<br/>遺失不洩露番號與個資</div>
      </div>
      <div class="qr"><img src="${qrImageUrl}" /></div>
    </div>
    <p style="font-size:11px;color:#64748b;margin-top:12px">軍網留存備查：${member.rank} ${member.full_name}（${member.service_no}）</p>
    <script>window.print()</script></body></html>`);
    w.document.close();
  }

  function printCodeHandoverTable() {
    if (!bundle) return;
    const w = window.open('', '_blank', 'width=860,height=700');
    if (!w) return;
    const rowsHtml = bundle.mortuary_cases
      .map((m) => {
        const p = rosterMap.get(m.sync_uid);
        return `<tr>
          <td><b>${m.case_code}</b></td><td><code>${m.sync_uid}</code></td>
          <td>${p ? `${p.rank} ${p.full_name}` : '—'}</td><td>${p?.service_no || '—'}</td>
          <td>${p ? maskName(p.full_name) : '—'} / ${p ? maskServiceNo(p.service_no) : '—'}</td>
          <td>${m.handover_point_code}</td><td>${m.target_facility_name || '待分流'} ${m.freezer_slot_no || ''}</td>
        </tr>`;
      })
      .join('');
    w.document.write(`<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>雙網代號對照簿（軍網密件）</title>
    <style>body{font-family:"DFKai-SB","Microsoft JhengHei",serif;padding:24px;color:#000}
    h1{text-align:center;font-size:18pt;margin:0 0 6px}table{width:100%;border-collapse:collapse;font-size:10pt;margin-top:12px}
    th,td{border:1px solid #000;padding:6px 8px;text-align:left}th{background:#e5e7eb}
    .warn{border:1.5px solid #b91c1c;color:#991b1b;padding:6px 10px;font-weight:bold;font-size:10pt}</style></head><body>
    <h1>雙網分治《案件代號 ↔ 真實身分》對照簿（軍網留存密件）</h1>
    <div class="warn">保防規定：本對照表嚴禁攜出軍網或拍照傳至民網；民網僅能使用「案件代號」與「遮蔽顯示」欄位。</div>
    <table><thead><tr><th>民網代號</th><th>sync_uid</th><th>軍網真實姓名</th><th>兵籍／身分證</th><th>民網遮蔽顯示</th><th>二線交接點</th><th>園區與冰櫃回執</th></tr></thead>
    <tbody>${rowsHtml}</tbody></table><script>window.print()</script></body></html>`);
    w.document.close();
  }

  // 未登入畫面
  if (!token || !user) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center p-4">
        <form
          onSubmit={(e) => void handleLogin(e)}
          className="w-full max-w-md rounded-2xl bg-slate-900 border border-sky-500/30 p-6 space-y-5 shadow-2xl"
        >
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-sky-500/15 border border-sky-500/40 flex items-center justify-center text-sky-400">
              <Shield className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-lg font-bold text-white">勤務支援管理系統（軍網內網版）</h1>
              <p className="text-xs text-sky-300">Windows Server 2019 綠色免安裝 · 聚焦人事 S1 與軍墓</p>
            </div>
          </div>

          {loginErr && (
            <div className="px-3.5 py-2.5 rounded-xl bg-rose-500/15 border border-rose-500/40 text-xs text-rose-200">
              {loginErr}
            </div>
          )}

          <div className="space-y-3 text-xs">
            <div>
              <label className="block text-slate-400 mb-1">軍網帳號（本地／AD 雙模驗證）</label>
              <input
                type="text"
                value={loginUser}
                onChange={(e) => setLoginUser(e.target.value)}
                className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2.5 text-sm text-white"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">密碼</label>
              <input
                type="password"
                value={loginPass}
                onChange={(e) => setLoginPass(e.target.value)}
                className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2.5 text-sm text-white"
              />
            </div>
          </div>

          <button
            type="submit"
            className="w-full py-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-sm font-bold transition"
          >
            登入軍網機敏系統
          </button>

          <div className="text-[11px] text-slate-400 bg-slate-950/70 border border-slate-800 rounded-xl p-3 space-y-1">
            <div className="font-semibold text-slate-300">預設試辦帳號（SQLite WAL 內建）：</div>
            <div>管理員：<code className="text-sky-300">s1admin</code> / <code className="text-sky-300">S1Admin@2026</code></div>
            <div>旅參謀：<code className="text-sky-300">s1staff</code> / <code className="text-sky-300">S1Staff@2026</code></div>
          </div>
        </form>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 relative">
      {/* 雙層防截圖外流浮水印（可視防刪 + 不可視 AI-WM 保防微點陣） */}
      <DualWatermarkLayer
        zoneLabel="軍網機敏"
        account={user.username}
        displayName={user.display_name}
        unitLabel={unitMap.get(user.unit_id)?.name || '旅指揮所'}
        sessionId={user.session_id}
      />

      {/* 頂部導覽 */}
      <header className="sticky top-0 z-30 bg-slate-900/95 backdrop-blur border-b border-sky-500/30">
        <div className="max-w-7xl mx-auto px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-sky-500/15 border border-sky-500/40 flex items-center justify-center text-sky-400">
              <Shield className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-base font-bold text-white">勤務支援管理系統</span>
                <span className="px-2 py-0.5 rounded-md bg-sky-500/20 border border-sky-500/45 text-[11px] font-bold text-sky-300">
                  軍網內網機敏版 {bundle?.version || 'v1.0.0'}
                </span>
              </div>
              <div className="text-[11px] text-slate-400">
                WS2019 免安裝 SQLite WAL · 零外網依賴 · {user.display_name}（{user.title}）
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={selectedUnitId}
              onChange={(e) => setSelectedUnitId(e.target.value)}
              className="rounded-xl bg-slate-950 border border-slate-700 px-3 py-1.5 text-xs text-white"
            >
              <option value="ALL">全部單位（全旅檢視）</option>
              {(bundle?.units ?? []).map((u) => (
                <option key={u.id} value={u.id}>
                  {u.code} · {u.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadBundle()}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              重整
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200"
            >
              <LogOut className="w-3.5 h-3.5" />
              登出
            </button>
          </div>
        </div>

        {/* 模組導覽列（已摘除主戰裝備與野戰醫療，純粹聚焦人事 S1 與軍墓） */}
        <div className="max-w-7xl mx-auto px-4 pb-2.5 flex flex-wrap gap-1.5">
          {(
            [
              ['overview', '人事戰力總覽', Users],
              ['roster', '名冊與雙軌識別 QR', QrCode],
              ['specialties', '專長代碼 CSV 維護', ShieldCheck],
              ['command_chain', '五級代理與戰場晉任', Award],
              ['replacements', '補充兵分配與 S1 勤務', UserPlus],
              ['mortuary_sync', '軍墓主檔與雙網加密同步', KeyRound],
              ['security_audit', '浮水印鑑識・AD・稽核', ShieldAlert],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold transition ${
                activeTab === id
                  ? 'bg-sky-600 text-white shadow'
                  : 'bg-slate-800/80 text-slate-300 hover:text-white'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {label}
            </button>
          ))}
        </div>
      </header>

      <main className="max-w-7xl mx-auto p-4 sm:p-6 space-y-5 relative z-10">
        {/* 主官傷亡五級代理即時紅警 */}
        {urgentDeputyAlerts.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-2xl bg-rose-500/20 border border-rose-500/60 text-rose-100 text-xs sm:text-sm">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0 animate-pulse" />
              <span>
                <strong>指揮鏈代理啟動警示：</strong>
                {urgentDeputyAlerts.map((d) => `${d.command_level}（${d.commander_name}）狀態異常`).join('、')}
                ，系統已自動依五級順位推薦首位存活代理人！
              </span>
            </div>
            <button
              type="button"
              onClick={() => setActiveTab('command_chain')}
              className="px-3.5 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold"
            >
              立即核定軍職派代
            </button>
          </div>
        )}

        {feedback && (
          <div
            className={`flex items-center gap-2 px-4 py-3 rounded-xl border text-xs sm:text-sm ${
              feedback.type === 'ok'
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200'
                : 'bg-rose-500/15 border-rose-500/40 text-rose-200'
            }`}
          >
            {feedback.type === 'ok' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
            )}
            <span>{feedback.text}</span>
          </div>
        )}

        {/* ==================== 1. 人事戰力總覽 ==================== */}
        {activeTab === 'overview' && bundle && (
          <div className="space-y-5">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="rounded-2xl bg-slate-900 border border-slate-800 p-4">
                <div className="text-xs text-slate-400">名冊實有人數</div>
                <div className="text-2xl font-bold text-white mt-1 tabular-nums">{filteredRoster.length} 員</div>
                <div className="text-[11px] text-slate-500 mt-0.5">純人事 S1 核心視角（已摘除裝備／醫療）</div>
              </div>
              <div className="rounded-2xl bg-slate-900 border border-slate-800 p-4">
                <div className="text-xs text-slate-400">現員存活率</div>
                <div className="text-2xl font-bold text-emerald-400 mt-1 tabular-nums">
                  {filteredRoster.length ? ((statusCounts.alive / filteredRoster.length) * 100).toFixed(1) : '0.0'}%
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5">存活 {statusCounts.alive} 員</div>
              </div>
              <div className="rounded-2xl bg-slate-900 border border-slate-800 p-4">
                <div className="text-xs text-slate-400">待分配戰耗補充兵</div>
                <div className="text-2xl font-bold text-sky-300 mt-1 tabular-nums">
                  {bundle.replacements.filter((r) => r.status === 'staging').length} 員
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5">核定後一鍵納入名冊建制</div>
              </div>
              <div className="rounded-2xl bg-slate-900 border border-slate-800 p-4">
                <div className="text-xs text-slate-400">軍墓冷鏈協作案件</div>
                <div className="text-2xl font-bold text-amber-300 mt-1 tabular-nums">{bundle.mortuary_cases.length} 案</div>
                <div className="text-[11px] text-slate-500 mt-0.5">支援 AES-256 加密差異同步至民網</div>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-6 gap-2.5">
              {(Object.keys(STATUS_META) as RosterMember['status'][]).map((k) => (
                <div key={k} className={`rounded-xl border p-3 ${STATUS_META[k].cls}`}>
                  <div className="text-xs font-semibold">{STATUS_META[k].label}</div>
                  <div className="text-2xl font-bold tabular-nums mt-1">{statusCounts[k]}</div>
                </div>
              ))}
            </div>

            <div className="rounded-2xl bg-slate-900 border border-slate-800 p-4 text-xs text-slate-300 flex flex-wrap items-center justify-between gap-2">
              <span>
                <Lock className="w-3.5 h-3.5 inline text-sky-400 mr-1" />
                軍網保防標記：{embedZeroWidthTag('本頁所有資料嚴禁以隨身碟攜出或截圖外傳', `MIL|${user.username}|${user.session_id}`)}
              </span>
              <span className="font-mono text-slate-400">專長主檔：{bundle.specialties.length} 筆 · 五級主官代理鏈：{bundle.deputies.length} 組</span>
            </div>
          </div>
        )}

        {/* ==================== 2. 單位名冊與雙軌隨身識別 QR ==================== */}
        {activeTab === 'roster' && bundle && (
          <div className="space-y-5">
            {/* 離線加密 QR 掃描解碼器 */}
            <div className="rounded-2xl bg-slate-900 border border-sky-500/35 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-bold text-sky-300 flex items-center gap-2">
                  <QrCode className="w-4 h-4" />
                  雙軌人員識別卡「系統加密 QR Code」離線解碼器（S1ID:v1）
                </h2>
                <span className="text-[11px] text-slate-400">一般手機掃描僅見亂碼；本系統可離線解密並一鍵標記傷亡</span>
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={qrScanInput}
                  onChange={(e) => setQrScanInput(e.target.value)}
                  placeholder="貼上掃描器讀入之 S1ID:v1:... 加密識別碼"
                  className="flex-1 rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-xs font-mono text-white"
                />
                <button
                  type="button"
                  disabled={!qrScanInput.trim()}
                  onClick={() => void handleDecodePersonalQr()}
                  className="px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-40 text-white text-xs font-semibold shrink-0"
                >
                  離線解密顯示個資
                </button>
              </div>
              {qrDecodedPerson && (
                <div className="rounded-xl bg-emerald-950/40 border border-emerald-500/40 p-3.5 text-xs flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-1">
                    <div className="text-sm font-bold text-white">
                      {qrDecodedPerson.rank} {qrDecodedPerson.full_name}{' '}
                      <span className="font-mono text-emerald-300">({qrDecodedPerson.sync_uid})</span>
                    </div>
                    <div className="text-slate-300">
                      單位：{qrDecodedPerson.unit_name} ({qrDecodedPerson.unit_code}) · 兵籍：{qrDecodedPerson.service_no} · 血型：<strong className="text-rose-300">{qrDecodedPerson.blood_type}</strong> · 專長：{qrDecodedPerson.mos_specialty}
                    </div>
                    <div className="text-slate-400">緊急聯絡人：{qrDecodedPerson.emergency_contact}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const m = rosterMap.get(qrDecodedPerson.sync_uid);
                      if (m) {
                        setMarking(m);
                        setMarkStatus(m.status);
                        setMarkMgrs(m.mgrs);
                        setMarkLoc(m.location_name);
                        setMarkNotes(m.status_notes);
                      }
                    }}
                    className="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-semibold"
                  >
                    一鍵帶入傷亡／軍墓標記
                  </button>
                </div>
              )}
            </div>

            {/* 人員名冊表格 */}
            <div className="rounded-2xl bg-slate-900 border border-slate-800 overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-950 text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="px-3 py-3">sync_uid</th>
                    <th className="px-3 py-3">單位／階級姓名</th>
                    <th className="px-3 py-3">兵籍代碼（民網遮蔽預覽）</th>
                    <th className="px-3 py-3">專長詞綴檢核</th>
                    <th className="px-3 py-3">血型</th>
                    <th className="px-3 py-3">狀態／方格座標</th>
                    <th className="px-3 py-3 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {filteredRoster.map((m) => {
                    const specCheck = validateSpecialtyAgainstMaster(m.mos_specialty, specialtySet);
                    const unit = unitMap.get(m.unit_id);
                    return (
                      <tr key={m.sync_uid} className="hover:bg-slate-800/40">
                        <td className="px-3 py-2.5 font-mono text-sky-300 font-semibold">{m.sync_uid}</td>
                        <td className="px-3 py-2.5">
                          <div className="font-bold text-white">
                            {m.rank} {m.full_name}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            {unit?.name} · {m.duty_title}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 font-mono">
                          <div className="text-slate-200">{m.service_no}</div>
                          <div className="text-[11px] text-emerald-400/80">
                            外網遮蔽：{maskName(m.full_name)} / {maskServiceNo(m.service_no)}
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="text-slate-200">{m.mos_specialty || '—'}</div>
                          {specCheck.valid ? (
                            <span className="text-[10px] text-emerald-400">✔ 符合專長主檔</span>
                          ) : (
                            <span className="text-[10px] text-amber-300">⚠ {specCheck.reason}</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 font-bold text-rose-300">{m.blood_type}</td>
                        <td className="px-3 py-2.5">
                          <span className={`inline-block px-2 py-0.5 rounded-md border text-[11px] font-semibold ${STATUS_META[m.status].cls}`}>
                            {STATUS_META[m.status].label}
                          </span>
                          <div className="text-[11px] font-mono text-slate-400 mt-0.5">{m.mgrs || '—'}</div>
                        </td>
                        <td className="px-3 py-2.5 text-right whitespace-nowrap space-x-1.5">
                          <button
                            type="button"
                            onClick={() => void openPersonalQrCard(m)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/35 border border-emerald-500/40 text-emerald-200 font-semibold"
                          >
                            <QrCode className="w-3.5 h-3.5" />
                            雙軌識別卡
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setMarking(m);
                              setMarkStatus(m.status);
                              setMarkMgrs(m.mgrs);
                              setMarkLoc(m.location_name);
                              setMarkNotes(m.status_notes);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-semibold"
                          >
                            狀態標記
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ==================== 3. 專長代碼 CSV 維護 ==================== */}
        {activeTab === 'specialties' && bundle && (
          <div className="space-y-4">
            <div className="rounded-2xl bg-slate-900 border border-slate-800 p-5 flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="text-base font-bold text-white">專長代碼主檔維護（聯動 28 欄年籍冊詞綴檢核）</h2>
                <p className="text-xs text-slate-400 mt-1">
                  支援一鍵匯入 UTF-8 或 Big5 編碼之專長 CSV 檔，自動解析 <code className="text-sky-300">[AB01]裝甲兵指揮官</code> 或 <code className="text-sky-300">AB01,裝甲兵指揮官</code> 格式。
                </p>
              </div>
              <label className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer">
                <Upload className="w-4 h-4" />
                一鍵匯入專長 CSV 檔
                <input
                  type="file"
                  accept=".csv,text/csv"
                  className="hidden"
                  onChange={(e) => void handleImportSpecialtyCsv(e.target.files?.[0] ?? null)}
                />
              </label>
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  await apiFetch('/api/specialties/upsert', {
                    method: 'POST',
                    body: JSON.stringify({ code: newSpecCode, name: newSpecName, branch: newSpecBranch }),
                  });
                  setNewSpecCode('');
                  setNewSpecName('');
                  setFeedback({ type: 'ok', text: `已新增／更新專長代碼 [${newSpecCode.toUpperCase()}]${newSpecName}` });
                  await loadBundle();
                } catch (err) {
                  setFeedback({ type: 'err', text: err instanceof Error ? err.message : '儲存失敗' });
                }
              }}
              className="rounded-2xl bg-slate-900 border border-slate-800 p-4 flex flex-wrap items-end gap-3 text-xs"
            >
              <div>
                <label className="block text-slate-400 mb-1">專長代碼</label>
                <input
                  type="text"
                  required
                  value={newSpecCode}
                  onChange={(e) => setNewSpecCode(e.target.value)}
                  placeholder="例：AB02"
                  className="rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-white font-mono w-28"
                />
              </div>
              <div className="flex-1 min-w-[180px]">
                <label className="block text-slate-400 mb-1">專長名稱</label>
                <input
                  type="text"
                  required
                  value={newSpecName}
                  onChange={(e) => setNewSpecName(e.target.value)}
                  placeholder="例：戰車車長"
                  className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">官科類別</label>
                <input
                  type="text"
                  value={newSpecBranch}
                  onChange={(e) => setNewSpecBranch(e.target.value)}
                  className="rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-white w-28"
                />
              </div>
              <button type="submit" className="px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-semibold">
                新增／更新
              </button>
            </form>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {bundle.specialties.map((s) => (
                <div key={s.code} className="rounded-xl bg-slate-900 border border-slate-800 p-3.5 flex items-center justify-between">
                  <div>
                    <div className="font-mono text-sm font-bold text-sky-300">{s.formatted}</div>
                    <div className="text-[11px] text-slate-400 mt-0.5">代碼：{s.code} · 官科：{s.branch}</div>
                  </div>
                  <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[10px] font-semibold">啟用</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ==================== 4. 三級主官五級代理與士官戰場晉任 ==================== */}
        {activeTab === 'command_chain' && bundle && (
          <div className="space-y-6">
            <section className="space-y-3">
              <div>
                <h2 className="text-base font-bold text-white">三級主官（旅長／營長／連長）五級代理人清冊</h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  依部隊實務僅針對旅、營、連長列管 5 順位代理鏈；主官陣亡或失能時自動跳過傷亡順位推薦首位存活代理人一鍵派代。
                </p>
              </div>
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                {bundle.deputies.map((d) => {
                  const isDown = d.commander_status !== 'alive';
                  return (
                    <div
                      key={d.id}
                      className={`rounded-2xl bg-slate-900 border p-4 space-y-3 ${
                        isDown ? 'border-rose-500/60 ring-1 ring-rose-500/40' : 'border-slate-800'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <div>
                          <span className="px-2 py-0.5 rounded bg-sky-500/20 text-sky-300 text-xs font-bold mr-2">
                            {d.command_level}
                          </span>
                          <span className="text-sm font-bold text-white">
                            {d.commander_rank} {d.commander_name}
                          </span>
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                            STATUS_META[(d.commander_status as RosterMember['status']) || 'alive']?.cls
                          }`}
                        >
                          {STATUS_META[(d.commander_status as RosterMember['status']) || 'alive']?.label}
                        </span>
                      </div>

                      <ol className="space-y-1.5 text-xs">
                        {d.deputies.map((item) => {
                          const p = rosterMap.get(item.sync_uid);
                          const alive = p?.status === 'alive';
                          const isActing = d.active_acting_sync_uid === item.sync_uid;
                          return (
                            <li
                              key={item.order}
                              className={`flex items-center justify-between px-2.5 py-1.5 rounded-lg border ${
                                isActing
                                  ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-200'
                                  : alive
                                    ? 'bg-slate-950 border-slate-800 text-slate-200'
                                    : 'bg-rose-950/30 border-rose-500/30 text-rose-300 line-through'
                              }`}
                            >
                              <span>
                                <strong className="text-sky-400 mr-1.5">{item.order}.</strong>
                                {item.role_label}（{p?.full_name || item.sync_uid}）
                              </span>
                              <span className="text-[10px]">
                                {isActing ? '★ 現正派代' : alive ? '存活' : '已傷亡(略過)'}
                              </span>
                            </li>
                          );
                        })}
                      </ol>

                      {isDown && d.recommended_deputy && !d.active_acting_sync_uid && (
                        <button
                          type="button"
                          onClick={async () => {
                            await apiFetch('/api/deputies/activate', {
                              method: 'POST',
                              body: JSON.stringify({
                                id: d.id,
                                acting_sync_uid: d.recommended_deputy!.sync_uid,
                              }),
                            });
                            setFeedback({
                              type: 'ok',
                              text: `已核定由第 ${d.recommended_deputy!.order} 順位「${d.recommended_deputy!.role_label} ${d.recommended_deputy!.full_name}」正式戰時軍職派代${d.command_level}！`,
                            });
                            await loadBundle();
                          }}
                          className="w-full py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold"
                        >
                          一鍵派代：第 {d.recommended_deputy.order} 順位 {d.recommended_deputy.role_label}（{d.recommended_deputy.full_name}）
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>

            {/* 士官戰場晉任少尉 */}
            <section className="space-y-3">
              <h2 className="text-base font-bold text-white">戰場晉任管制（教範 10008 條：士官直接晉任少尉）</h2>
              <div className="space-y-2.5">
                {bundle.promotions.map((pr) => {
                  const p = rosterMap.get(pr.sync_uid);
                  return (
                    <div key={pr.id} className="rounded-2xl bg-slate-900 border border-slate-800 p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
                      <div className="space-y-1">
                        <div className="text-sm font-bold text-white flex items-center gap-2">
                          <span>{p?.full_name || pr.sync_uid}</span>
                          <span className="font-mono text-amber-300">{pr.current_rank} ➔ {pr.target_rank}</span>
                          <span className="text-sky-300">({pr.target_duty})</span>
                        </div>
                        <div className="text-slate-300">事由：{pr.reason}</div>
                        <div className="text-[11px] text-slate-400">呈報人：{pr.submitted_by}</div>
                      </div>
                      {pr.status === 'pending' ? (
                        <button
                          type="button"
                          onClick={async () => {
                            await apiFetch('/api/promotions/approve', {
                              method: 'POST',
                              body: JSON.stringify({ id: pr.id }),
                            });
                            setFeedback({
                              type: 'ok',
                              text: `✅ 已核定戰場晉任生效！名冊階級已自動晉升為 ${pr.target_rank}。`,
                            });
                            await loadBundle();
                          }}
                          className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold"
                        >
                          核定戰場晉任生效
                        </button>
                      ) : (
                        <span className="px-3 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 font-semibold">
                          ✔ 已核定生效（{pr.approved_by}）
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          </div>
        )}

        {/* ==================== 5. 戰耗補充梯隊分配與 S1 戰時勤務 ==================== */}
        {activeTab === 'replacements' && bundle && (
          <div className="space-y-6">
            <section className="space-y-3">
              <div>
                <h2 className="text-base font-bold text-white">戰耗補充梯隊「接收 ➔ 專長鑑定 ➔ 一鍵納入建制」工作台</h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  依教範 06026 條：生手不具專長能力時果斷轉「[INF0]合格步槍兵」；健癒歸隊優先歸回原單位；核定後立即寫入名冊並更新戰力。
                </p>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {bundle.replacements.map((r) => (
                  <div key={r.id} className="rounded-2xl bg-slate-900 border border-slate-800 p-4 space-y-3 text-xs">
                    <div className="flex items-center justify-between">
                      <div className="text-sm font-bold text-white">
                        {r.rank} {r.full_name} <span className="font-mono text-slate-400">({r.service_no})</span>
                      </div>
                      <span className="px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 font-mono">{r.batch_code}</span>
                    </div>
                    <div className="text-slate-300 space-y-1">
                      <div>原報專長：{r.original_mos} · 鑑定結果：<strong className="text-amber-300">{r.assessed_mos}</strong></div>
                      <div>證件核對：{r.id_verified ? '✔ 合格' : '待查'} · 體檢：{r.medical_passed ? '✔ 合格' : '待查'} · 血型：{r.blood_type}</div>
                      {r.prior_unit_id && (
                        <div className="text-emerald-300 font-semibold">
                          ★ 健癒／歸建人員：系統建議優先歸回原單位（{unitMap.get(r.prior_unit_id)?.name}）
                        </div>
                      )}
                    </div>
                    {r.status === 'staging' ? (
                      <div className="flex flex-wrap gap-2 pt-1">
                        <button
                          type="button"
                          onClick={async () => {
                            const res = await apiFetch<{ sync_uid: string }>('/api/replacements/induct', {
                              method: 'POST',
                              body: JSON.stringify({ id: r.id, assigned_unit_id: r.assigned_unit_id, convert_rifleman: false }),
                            });
                            setFeedback({ type: 'ok', text: `已核定 ${r.full_name} 納入建制（sync_uid: ${res.sync_uid}），名冊人數已同步更新！` });
                            await loadBundle();
                          }}
                          className="flex-1 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold"
                        >
                          按專長納入建制（{unitMap.get(r.assigned_unit_id)?.name}）
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            const res = await apiFetch<{ sync_uid: string }>('/api/replacements/induct', {
                              method: 'POST',
                              body: JSON.stringify({ id: r.id, assigned_unit_id: r.assigned_unit_id, convert_rifleman: true }),
                            });
                            setFeedback({ type: 'ok', text: `已依教範 06026 條轉註「[INF0]合格步槍兵」並納入建制（${res.sync_uid}）！` });
                            await loadBundle();
                          }}
                          className="px-3 py-2 rounded-xl bg-amber-600/25 border border-amber-500/40 text-amber-200 font-semibold"
                        >
                          生手轉步槍兵入庫
                        </button>
                      </div>
                    ) : (
                      <div className="text-emerald-400 font-semibold">
                        ✔ 已納入建制（sync_uid: {r.inducted_sync_uid}）
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </section>

            <section className="space-y-2.5">
              <h2 className="text-base font-bold text-white">戰時 S1 管制案件（戰俘 4 小時後送／留守家屬撫卹期限）</h2>
              {bundle.s1_records.map((rec) => (
                <div key={rec.id} className="rounded-xl bg-slate-900 border border-slate-800 p-4 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div>
                    <span className="font-mono text-sky-300 font-bold mr-2">{rec.case_no}</span>
                    <strong className="text-white">{rec.title}</strong>
                  </div>
                  <span className="text-amber-300 font-mono">管制期限：{rec.deadline_at}</span>
                </div>
              ))}
            </section>
          </div>
        )}

        {/* ==================== 6. 軍墓主檔與雙網加密差異同步中心 ==================== */}
        {activeTab === 'mortuary_sync' && bundle && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-white flex items-center gap-2">
                  <FileCheck2 className="w-5 h-5 text-sky-400" />
                  軍墓主檔與「內網 ⇄ 民網」AES-256 加密差異同步中心
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  僅匯出需外網冷鏈協作之異動個案（姓名中間字與身分證中間四碼強制遮蔽）；外網回執僅允許白名單回寫冷鏈與入櫃欄位，絕不覆蓋真實個資。
                </p>
              </div>
              <button
                type="button"
                onClick={printCodeHandoverTable}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold"
              >
                <Printer className="w-4 h-4 text-sky-400" />
                列印紙本《代號對照簿》（軍網密件）
              </button>
            </div>

            {/* 軍墓案件列表 */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {bundle.mortuary_cases.map((m) => {
                const p = rosterMap.get(m.sync_uid);
                return (
                  <div key={m.id} className="rounded-2xl bg-slate-900 border border-slate-800 p-4 space-y-2.5 text-xs">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span className="px-2 py-0.5 rounded bg-sky-500/20 text-sky-300 font-mono font-bold">{m.case_code}</span>
                        <span className="text-sm font-bold text-white">{p ? `${p.rank} ${p.full_name}` : m.sync_uid}</span>
                        <span className="font-mono text-slate-400">{p?.service_no}</span>
                      </div>
                      <span className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-300 font-semibold">
                        {m.stage === 'in_freezer' ? '✔ 民網回執已入櫃' : m.stage}
                      </span>
                    </div>
                    <div className="text-slate-300">
                      二線交接點：<strong className="text-amber-300">{m.handover_point_code}</strong> · 軍車：{m.evac_vehicle || '待派三／五類回程空車'}
                    </div>
                    <div className="rounded-lg bg-slate-950 border border-slate-800 p-2.5 text-slate-300 space-y-1">
                      <div>外網遮蔽對照：<span className="text-emerald-300 font-mono">{p ? `${maskName(p.full_name)} / ${maskServiceNo(p.service_no)}` : '—'}</span></div>
                      <div>民網回執：冷鏈車 <strong className="text-white">{m.cold_chain_plate || '待回報'}</strong> · 溫度 {m.cabin_temp_c ? `${m.cabin_temp_c}°C` : '—'} · 園區 <strong className="text-emerald-300">{m.target_facility_name || '待分流'}</strong> {m.freezer_slot_no}</div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* 同步金鑰與雙向加密擺渡 */}
            <div className="rounded-2xl bg-slate-900 border border-slate-800 p-4 space-y-2 text-xs">
              <label className="font-semibold text-slate-300 block">AES-256-GCM 共享同步金鑰（內外網一致）：</label>
              <input
                type="text"
                value={syncKey}
                onChange={(e) => setSyncKey(e.target.value)}
                className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 font-mono text-amber-300"
              />
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <div className="rounded-2xl bg-slate-900 border border-sky-500/35 p-5 space-y-3">
                <h3 className="text-sm font-bold text-sky-300 flex items-center gap-2">
                  <ArrowUpFromLine className="w-4 h-4" />
                  ① 產生「軍網 ➔ 民網」脫敏加密差異同步碼
                </h3>
                <button
                  type="button"
                  onClick={() => void handleExportToCiv()}
                  className="w-full py-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold"
                >
                  一鍵產生加密同步字串與 QR Code（僅匯出協作個案）
                </button>
                {exportedToken && (
                  <div className="space-y-3">
                    <div className="relative">
                      <textarea readOnly rows={4} value={exportedToken} className="w-full rounded-xl bg-slate-950 border border-sky-500/40 p-3 text-[11px] font-mono text-sky-200" />
                      <button
                        type="button"
                        onClick={async () => {
                          await navigator.clipboard.writeText(exportedToken);
                          setCopiedSync(true);
                          setTimeout(() => setCopiedSync(false), 2000);
                        }}
                        className="absolute top-2 right-2 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 text-xs text-white"
                      >
                        {copiedSync ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                        {copiedSync ? '已複製' : '複製'}
                      </button>
                    </div>
                    {exportedQrUrl && (
                      <div className="flex flex-col items-center p-3 rounded-xl bg-white">
                        <img src={exportedQrUrl} alt="軍網匯出同步 QR Code" className="w-48 h-48" />
                        <span className="text-[11px] text-slate-700 font-semibold mt-1">供民網平板掃碼載入脫敏案件</span>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="rounded-2xl bg-slate-900 border border-emerald-500/35 p-5 space-y-3">
                <h3 className="text-sm font-bold text-emerald-300 flex items-center gap-2">
                  <ArrowDownToLine className="w-4 h-4" />
                  ② 匯入「民網 ➔ 軍網」回執加密字串（白名單回寫結案）
                </h3>
                <textarea
                  rows={5}
                  value={civReturnToken}
                  onChange={(e) => setCivReturnToken(e.target.value)}
                  placeholder="貼上民網產出之 S1SYNC:v1:... 回執加密同步字串"
                  className="w-full rounded-xl bg-slate-950 border border-slate-700 p-3 text-xs font-mono text-white"
                />
                <button
                  type="button"
                  disabled={!civReturnToken.trim()}
                  onClick={() => void handleImportFromCiv()}
                  className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-bold"
                >
                  驗證簽章並白名單回寫軍網資料庫
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ==================== 7. 浮水印鑑識、AD 預留與稽核 ==================== */}
        {activeTab === 'security_audit' && bundle && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="rounded-2xl bg-slate-900 border border-slate-800 p-5 space-y-2 text-xs">
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <Database className="w-4 h-4 text-sky-400" />
                  WS2019 綠色免安裝資料庫熱備份與 AD 雙模狀態
                </h3>
                <div className="text-slate-300">
                  AD 網域整合狀態：<strong className="text-amber-300">{bundle.ad_config?.enabled ? '已啟用 LDAPS' : '待通資核配（目前啟用本地帳密）'}</strong>
                </div>
                <div className="text-slate-400 font-mono">
                  預留 DC：{bundle.ad_config?.dc_host}:{bundle.ad_config?.port} · Base DN：{bundle.ad_config?.base_dn}
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    const res = await apiFetch<{ backup_file: string }>('/api/backup', { method: 'POST', body: '{}' });
                    setFeedback({ type: 'ok', text: `✅ 已完成 SQLite WAL 線上熱備份：backups/${res.backup_file}` });
                    await loadBundle();
                  }}
                  className="mt-2 px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-semibold"
                >
                  立即執行 SQLite WAL 線上熱備份
                </button>
              </div>

              <div className="rounded-2xl bg-slate-900 border border-slate-800 p-5 space-y-2 text-xs max-h-56 overflow-y-auto">
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <ClipboardList className="w-4 h-4 text-emerald-400" />
                  不可否認系統異動稽核紀錄（最新 100 筆）
                </h3>
                {bundle.audit_logs.map((l) => (
                  <div key={l.id} className="border-b border-slate-800 pb-1.5">
                    <span className="text-sky-300 font-semibold">{l.action}</span> · <span className="text-slate-300">{l.detail}</span>
                    <div className="text-[10px] text-slate-500">{l.actor} · {l.created_at}</div>
                  </div>
                ))}
              </div>
            </div>

            <WatermarkInspectorPanel />
          </div>
        )}
      </main>

      {/* ==================== 狀態標記彈窗（含離線方格座標驗證） ==================== */}
      {marking && (
        <div className="fixed inset-0 z-50 bg-slate-950/85 flex items-center justify-center p-4" onClick={() => setMarking(null)}>
          <form
            onSubmit={(e) => void handleSaveStatus(e)}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl bg-slate-900 border border-slate-700 overflow-hidden"
          >
            <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
              <div className="font-bold text-white text-sm">標記人員狀態：{marking.rank} {marking.full_name}</div>
              <button type="button" onClick={() => setMarking(null)} className="text-slate-400"><X className="w-5 h-5" /></button>
            </div>
            <div className="p-5 space-y-3 text-xs">
              <div>
                <label className="block text-slate-400 mb-1">即時狀態（標記陣亡自動建立軍墓案；主官陣亡觸發五級代理）</label>
                <select
                  value={markStatus}
                  onChange={(e) => setMarkStatus(e.target.value as RosterMember['status'])}
                  className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-white"
                >
                  {(Object.keys(STATUS_META) as RosterMember['status'][]).map((k) => (
                    <option key={k} value={k}>{STATUS_META[k].label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-slate-400 mb-1">軍用方格座標（支援 UTM 6/8/10 碼或完整 MGRS，純離線換算）</label>
                <input
                  type="text"
                  value={markMgrs}
                  onChange={(e) => setMarkMgrs(e.target.value)}
                  placeholder="例：051 566 或 51RUQ 051 566"
                  className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 font-mono text-white"
                />
                {markMgrs && (() => {
                  const parsed = parseMilitaryGridToLatLng(markMgrs);
                  return parsed ? (
                    <div className="text-[11px] text-emerald-400 mt-1 font-mono">
                      ✔ 離線換算 WGS84：{parsed.lat}, {parsed.lng} ({parsed.grid.full8})
                    </div>
                  ) : null;
                })()}
              </div>
              <div>
                <label className="block text-slate-400 mb-1">地點描述</label>
                <input
                  type="text"
                  value={markLoc}
                  onChange={(e) => setMarkLoc(e.target.value)}
                  className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">處置與附記</label>
                <input
                  type="text"
                  value={markNotes}
                  onChange={(e) => setMarkNotes(e.target.value)}
                  className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-white"
                />
              </div>
            </div>
            <div className="px-5 py-3 border-t border-slate-800 flex justify-end gap-2">
              <button type="button" onClick={() => setMarking(null)} className="px-4 py-2 rounded-xl bg-slate-800 text-xs">取消</button>
              <button type="submit" className="px-4 py-2 rounded-xl bg-sky-600 text-white text-xs font-bold">確認同步寫入</button>
            </div>
          </form>
        </div>
      )}

      {/* ==================== 雙軌人員隨身識別卡彈窗 ==================== */}
      {qrCardModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/85 flex items-center justify-center p-4" onClick={() => setQrCardModal(null)}>
          <div className="w-full max-w-md rounded-2xl bg-slate-900 border border-slate-700 p-5 space-y-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-white text-sm">雙軌隨身人員識別卡（血型明文＋系統加密 QR）</h3>
              <button type="button" onClick={() => setQrCardModal(null)} className="text-slate-400"><X className="w-5 h-5" /></button>
            </div>
            <div className="rounded-xl bg-white text-slate-900 p-4 flex items-center justify-between gap-4 border-2 border-sky-700">
              <div className="space-y-1">
                <div className="text-[11px] font-bold text-slate-500">戰場急救明文區（無番號／無姓名）</div>
                <div className="text-3xl font-black text-rose-700">血型 {qrCardModal.member.blood_type}</div>
                <div className="inline-block px-2 py-0.5 rounded bg-slate-200 font-mono text-xs font-bold">
                  ID: {qrCardModal.member.sync_uid}
                </div>
                <div className="text-[10px] text-slate-500 pt-1">
                  右側為 AES-256 系統加密 QR<br />一般手機掃描僅見亂碼
                </div>
              </div>
              <img src={qrCardModal.qrImageUrl} alt="個人加密識別 QR" className="w-36 h-36 shrink-0" />
            </div>
            <div className="text-[11px] font-mono text-slate-400 break-all bg-slate-950 p-2.5 rounded-lg border border-slate-800 max-h-20 overflow-y-auto">
              {qrCardModal.qrToken}
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={async () => {
                  await navigator.clipboard.writeText(qrCardModal.qrToken);
                  setQrScanInput(qrCardModal.qrToken);
                  setFeedback({ type: 'ok', text: '已複製加密識別碼並帶入上方解碼測試框！' });
                }}
                className="px-3.5 py-2 rounded-xl bg-slate-800 text-slate-200 text-xs font-semibold"
              >
                帶入解碼器實測
              </button>
              <button
                type="button"
                onClick={printDualTrackCard}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 text-white text-xs font-bold"
              >
                <Printer className="w-4 h-4" />
                列印防水識別卡
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
