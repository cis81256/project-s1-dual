import { useCallback, useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Flame,
  KeyRound,
  Lock,
  LogOut,
  Phone,
  QrCode,
  RefreshCw,
  Save,
  Shield,
  ShieldAlert,
  Snowflake,
  Truck,
  Video,
  X,
} from 'lucide-react';
import {
  DEFAULT_DEMO_SYNC_KEY,
  DualWatermarkLayer,
  WatermarkInspectorPanel,
  decryptSyncPacket,
  embedZeroWidthTag,
  encryptSyncPacket,
  type CivSyncedCase,
  type SyncDeltaPacket,
} from '@s1-dual/shared';

interface LiveFreezerRecord {
  id: string;
  facility: string;
  region?: string;
  source_url?: string;
  updated_at: string;
  status: 'ok' | 'error';
  total: number;
  occupied: number;
  available: number;
  occupancy_rate: number;
  cremator_count?: number;
  daily_cremation_capacity?: number;
  phone?: string;
  video_room_url?: string;
}

interface CivOperator {
  account: string;
  displayName: string;
  role: 'coordinator' | 'liaison' | 'driver';
  unitLabel: string;
  sessionId: string;
}

type CivTab = 'facilities' | 'cold_chain' | 'sync' | 'forensics';

const CASES_STORAGE_KEY = 's1_dual_civ_cases_v1';
const VIDEO_URLS_KEY = 's1_dual_civ_video_urls_v1';

const INITIAL_DEMO_CASES: CivSyncedCase[] = [
  {
    sync_uid: 'P-TK1004',
    case_code: 'M-1226-01',
    masked_name: '王○強',
    masked_service_no: 'A12****789',
    blood_type: 'O+',
    status: 'deceased',
    handover_point_code: 'HP-01',
    handover_point_desc: '桃園區交流道南側二線交接點',
    piece_count: 1,
    cold_chain_plate: '',
    driver_alias: '',
    cabin_temp_c: '-18.5',
    handover_signed_at: '',
    target_facility_id: 'taoyuan-main',
    target_facility_name: '桃園市政府殯葬管理所－桃園館',
    freezer_slot_no: '',
    in_freezer_at: '',
    liaison_confirmed_by: '',
    civ_notes: '待二線交接點冷鏈車進場簽收（範例脫敏案件）',
    updated_at: new Date().toISOString(),
  },
];

const DEMO_ROLES: Omit<CivOperator, 'sessionId'>[] = [
  {
    account: 'civ_coord01',
    displayName: '旅部民網協作官',
    role: 'coordinator',
    unitLabel: '民網去識別化協作端',
  },
  {
    account: 'liaison_ty01',
    displayName: '桃園館聯絡小組長',
    role: 'liaison',
    unitLabel: '桃園園區進駐聯絡組',
  },
  {
    account: 'driver_a01',
    displayName: '冷鏈司機-A01',
    role: 'driver',
    unitLabel: '合約低溫冷鏈車隊（隔離帳號）',
  },
];

function getLightMeta(rate: number) {
  if (rate > 85) {
    return {
      label: '吃緊 (>85%)',
      badge: 'bg-rose-500/15 text-rose-300 border-rose-500/45',
      dot: 'bg-rose-400',
      bar: 'bg-gradient-to-r from-rose-600 to-rose-400',
      text: 'text-rose-300',
    };
  }
  if (rate >= 70) {
    return {
      label: '警戒 (70-85%)',
      badge: 'bg-amber-500/15 text-amber-300 border-amber-500/45',
      dot: 'bg-amber-400',
      bar: 'bg-gradient-to-r from-amber-600 to-amber-400',
      text: 'text-amber-300',
    };
  }
  return {
    label: '正常 (<70%)',
    badge: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/45',
    dot: 'bg-emerald-400',
    bar: 'bg-gradient-to-r from-emerald-600 to-emerald-400',
    text: 'text-emerald-300',
  };
}

function formatTwTime(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-TW', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function isEmbeddableJitsi(url: string): boolean {
  try {
    const u = new URL(url);
    return u.hostname.includes('jit.si') || u.hostname.includes('jitsi');
  } catch {
    return false;
  }
}

export default function App() {
  const [operator, setOperator] = useState<CivOperator | null>(() => {
    const sid = Math.random().toString(16).slice(2, 10).toUpperCase();
    return { ...DEMO_ROLES[0], sessionId: sid };
  });
  const [activeTab, setActiveTab] = useState<CivTab>('facilities');
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // 殯儀館即時量能
  const [freezers, setFreezers] = useState<LiveFreezerRecord[]>([]);
  const [freezerUpdatedAt, setFreezerUpdatedAt] = useState('');
  const [freezerLoading, setFreezerLoading] = useState(false);
  const [freezerError, setFreezerError] = useState(false);

  // 一鍵視訊彈窗
  const [videoFacility, setVideoFacility] = useState<LiveFreezerRecord | null>(null);
  const [customVideoUrls, setCustomVideoUrls] = useState<Record<string, string>>(() => {
    try {
      const raw = localStorage.getItem(VIDEO_URLS_KEY);
      return raw ? (JSON.parse(raw) as Record<string, string>) : {};
    } catch {
      return {};
    }
  });
  const [editingVideoUrl, setEditingVideoUrl] = useState('');
  const [copiedLink, setCopiedLink] = useState(false);

  // 外網去識別化代號點交案件
  const [cases, setCases] = useState<CivSyncedCase[]>(() => {
    try {
      const raw = localStorage.getItem(CASES_STORAGE_KEY);
      if (raw) return JSON.parse(raw) as CivSyncedCase[];
    } catch {
      // ignore
    }
    return INITIAL_DEMO_CASES;
  });
  const [editingCase, setEditingCase] = useState<CivSyncedCase | null>(null);

  // 雙網加密差異同步狀態
  const [syncKey, setSyncKey] = useState(DEFAULT_DEMO_SYNC_KEY);
  const [importToken, setImportToken] = useState('');
  const [exportToken, setExportToken] = useState('');
  const [exportQrUrl, setExportQrUrl] = useState('');
  const [copiedSync, setCopiedSync] = useState(false);

  useEffect(() => {
    try {
      localStorage.setItem(CASES_STORAGE_KEY, JSON.stringify(cases));
    } catch {
      // ignore
    }
  }, [cases]);

  const loadFreezerStatus = useCallback(async () => {
    setFreezerLoading(true);
    try {
      const res = await fetch(`./data/freezer_status.json?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { updated_at?: string; facilities?: LiveFreezerRecord[] };
      const list = Array.isArray(json.facilities) ? json.facilities : [];
      setFreezers(list);
      setFreezerUpdatedAt(json.updated_at || list[0]?.updated_at || '');
      setFreezerError(false);
    } catch {
      setFreezerError(true);
    } finally {
      setFreezerLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadFreezerStatus();
  }, [loadFreezerStatus]);

  function getVideoUrl(f: LiveFreezerRecord): string {
    return (
      customVideoUrls[f.id]?.trim() ||
      f.video_room_url?.trim() ||
      `https://meet.jit.si/ProjectS1-Dual-${f.id}`
    );
  }

  function openVideo(f: LiveFreezerRecord) {
    setVideoFacility(f);
    setEditingVideoUrl(getVideoUrl(f));
    setCopiedLink(false);
  }

  function saveVideoUrl() {
    if (!videoFacility) return;
    const next = { ...customVideoUrls };
    if (editingVideoUrl.trim()) next[videoFacility.id] = editingVideoUrl.trim();
    else delete next[videoFacility.id];
    setCustomVideoUrls(next);
    localStorage.setItem(VIDEO_URLS_KEY, JSON.stringify(next));
    setFeedback({ type: 'ok', text: `已儲存「${videoFacility.facility}」專屬視訊連結` });
  }

  function handleSaveCase(updated: CivSyncedCase) {
    const stamped: CivSyncedCase = { ...updated, updated_at: new Date().toISOString() };
    setCases((prev) => prev.map((c) => (c.sync_uid === stamped.sync_uid ? stamped : c)));
    setEditingCase(null);
    setFeedback({
      type: 'ok',
      text: `已更新代號案件「${stamped.case_code}」（${stamped.masked_name}），請至「雙網加密同步」產出回執字串回傳軍網。`,
    });
  }

  async function handleImportFromMil() {
    setFeedback(null);
    try {
      const packet = await decryptSyncPacket(importToken, syncKey);
      let mergedCount = 0;
      setCases((prev) => {
        const map = new Map(prev.map((c) => [c.sync_uid, c]));
        for (const incoming of packet.cases) {
          const old = map.get(incoming.sync_uid);
          map.set(incoming.sync_uid, {
            ...(old ?? incoming),
            ...incoming,
            // 若外網已經填報入櫃資料而內網尚未回寫，避免被空白蓋掉
            cold_chain_plate: incoming.cold_chain_plate || old?.cold_chain_plate || '',
            driver_alias: incoming.driver_alias || old?.driver_alias || '',
            cabin_temp_c: incoming.cabin_temp_c || old?.cabin_temp_c || '-18.5',
            handover_signed_at: incoming.handover_signed_at || old?.handover_signed_at || '',
            freezer_slot_no: incoming.freezer_slot_no || old?.freezer_slot_no || '',
            in_freezer_at: incoming.in_freezer_at || old?.in_freezer_at || '',
          });
          mergedCount++;
        }
        return Array.from(map.values());
      });
      setImportToken('');
      setFeedback({
        type: 'ok',
        text: `✅ 成功解密並匯入軍網封包 ${packet.packet_id}（共 ${mergedCount} 筆脫敏協作個案；全程無明文姓名／身分證）。`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : '同步碼解密失敗',
      });
    }
  }

  async function handleExportReturnToMil() {
    setFeedback(null);
    try {
      const packet: SyncDeltaPacket = {
        schema_version: 1,
        direction: 'civ_to_mil',
        packet_id: `CIV-${Math.random().toString(16).slice(2, 10).toUpperCase()}`,
        exported_at: new Date().toISOString(),
        exported_by: operator?.displayName || '民網協作端',
        cases,
      };
      const token = await encryptSyncPacket(packet, syncKey);
      setExportToken(token);
      if (token.length <= 2400) {
        const qr = await QRCode.toDataURL(token, { width: 260, margin: 2 });
        setExportQrUrl(qr);
      } else {
        setExportQrUrl('');
      }
      setFeedback({
        type: 'ok',
        text: `已產生外網回執 AES-256 加密差異同步碼（封包 ${packet.packet_id}，含 ${cases.length} 筆案件），可複製字串或掃描 QR 回傳軍網結案。`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : '加密產出失敗',
      });
    }
  }

  const summary = useMemo(() => {
    const total = freezers.reduce((s, f) => s + (Number(f.total) || 0), 0);
    const available = freezers.reduce((s, f) => s + (Number(f.available) || 0), 0);
    const cremators = freezers.reduce((s, f) => s + (Number(f.cremator_count) || 0), 0);
    return { total, available, cremators };
  }, [freezers]);

  if (!operator) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center p-4">
        <div className="w-full max-w-md rounded-2xl bg-slate-900 border border-slate-800 p-6 space-y-5 shadow-2xl">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-emerald-500/15 border border-emerald-500/35 flex items-center justify-center text-emerald-400">
              <Shield className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-lg font-bold text-white">勤務支援管理系統（民網版）</h1>
              <p className="text-xs text-emerald-300">去識別化硬切割協作端 · 嚴禁輸入真實個資與番號</p>
            </div>
          </div>

          <div className="space-y-2.5">
            <div className="text-xs font-semibold text-slate-400">選擇民網協作身分登入：</div>
            {DEMO_ROLES.map((r) => (
              <button
                key={r.account}
                type="button"
                onClick={() => {
                  const sid = Math.random().toString(16).slice(2, 10).toUpperCase();
                  setOperator({ ...r, sessionId: sid });
                  setActiveTab(r.role === 'driver' ? 'cold_chain' : 'facilities');
                }}
                className="w-full text-left p-3.5 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-800 hover:border-emerald-500/50 transition"
              >
                <div className="text-sm font-bold text-white">{r.displayName}</div>
                <div className="text-xs text-slate-400 mt-0.5">
                  {r.unitLabel} · 帳號 <span className="font-mono text-emerald-300">{r.account}</span>
                </div>
              </button>
            ))}
          </div>
        </div>
      </div>
    );
  }

  const isDriverOnly = operator.role === 'driver';

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 relative">
      {/* 雙層防截圖外流浮水印（可視淡浮水印防刪 + 不可視 AI-WM 微點陣） */}
      <DualWatermarkLayer
        zoneLabel="民網去識別化"
        account={operator.account}
        displayName={operator.displayName}
        unitLabel={operator.unitLabel}
        sessionId={operator.sessionId}
      />

      {/* 頂部導覽列 */}
      <header className="sticky top-0 z-30 bg-slate-900/95 backdrop-blur border-b border-emerald-500/25">
        <div className="max-w-7xl mx-auto px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/40 flex items-center justify-center text-emerald-400">
              <Shield className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-base font-bold text-white">勤務支援管理系統</span>
                <span className="px-2 py-0.5 rounded-md bg-emerald-500/20 border border-emerald-500/45 text-[11px] font-bold text-emerald-300">
                  民網外網版 v1.0.0
                </span>
              </div>
              <div className="text-[11px] text-slate-400">
                硬切割零機敏架構 · 雙層浮水印防護啟用中 · 操作者：{operator.displayName}（{operator.account}）
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={operator.account}
              onChange={(e) => {
                const found = DEMO_ROLES.find((r) => r.account === e.target.value);
                if (found) {
                  setOperator({ ...found, sessionId: Math.random().toString(16).slice(2, 10).toUpperCase() });
                  if (found.role === 'driver') setActiveTab('cold_chain');
                }
              }}
              className="rounded-xl bg-slate-950 border border-slate-700 px-3 py-1.5 text-xs text-white"
            >
              {DEMO_ROLES.map((r) => (
                <option key={r.account} value={r.account}>
                  切換身分：{r.displayName}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setOperator(null)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200"
            >
              <LogOut className="w-3.5 h-3.5" />
              登出
            </button>
          </div>
        </div>

        {/* 子頁籤 */}
        <div className="max-w-7xl mx-auto px-4 pb-2.5 flex flex-wrap gap-2">
          {!isDriverOnly && (
            <button
              type="button"
              onClick={() => setActiveTab('facilities')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold transition ${
                activeTab === 'facilities'
                  ? 'bg-emerald-600 text-white shadow'
                  : 'bg-slate-800/80 text-slate-300 hover:text-white'
              }`}
            >
              <Snowflake className="w-4 h-4" />
              殯儀館即時量能與視訊（{freezers.length}）
            </button>
          )}

          <button
            type="button"
            onClick={() => setActiveTab('cold_chain')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold transition ${
              activeTab === 'cold_chain'
                ? 'bg-emerald-600 text-white shadow'
                : 'bg-slate-800/80 text-slate-300 hover:text-white'
            }`}
          >
            <Truck className="w-4 h-4" />
            代號化冷鏈點交（{cases.length}）
          </button>

          {!isDriverOnly && (
            <>
              <button
                type="button"
                onClick={() => setActiveTab('sync')}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold transition ${
                  activeTab === 'sync'
                    ? 'bg-sky-600 text-white shadow'
                    : 'bg-slate-800/80 text-slate-300 hover:text-white'
                }`}
              >
                <KeyRound className="w-4 h-4" />
                雙網加密差異同步（Air-Gap）
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('forensics')}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold transition ${
                  activeTab === 'forensics'
                    ? 'bg-amber-600 text-white shadow'
                    : 'bg-slate-800/80 text-slate-300 hover:text-white'
                }`}
              >
                <ShieldAlert className="w-4 h-4" />
                保防浮水印鑑識工具
              </button>
            </>
          )}
        </div>
      </header>

      <main className="max-w-7xl mx-auto p-4 sm:p-6 space-y-5 relative z-10">
        {/* 隔離紅線聲明 */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 rounded-xl bg-emerald-950/40 border border-emerald-500/35 text-xs text-emerald-200">
          <div className="flex items-center gap-2">
            <Lock className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>
              <strong>民網去識別化隔離區：</strong>本版完全不含部隊編制、年籍冊、裝備與明文姓名；所有案件皆已遮蔽姓名中間字與身分證中間四碼。
            </span>
          </div>
          <span className="font-mono text-[11px] text-emerald-300/80">
            {embedZeroWidthTag('防複製隱寫追蹤已啟用', `CIV|${operator.account}|${operator.sessionId}`)}
          </span>
        </div>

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

        {/* ==================== 分頁 1：殯儀館即時量能與視訊 ==================== */}
        {activeTab === 'facilities' && !isDriverOnly && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="rounded-2xl bg-slate-900 border border-slate-800 p-4">
                <div className="text-xs text-slate-400">監控公立園區</div>
                <div className="text-2xl font-bold text-sky-300 mt-1 tabular-nums">{freezers.length} 館</div>
              </div>
              <div className="rounded-2xl bg-slate-900 border border-slate-800 p-4">
                <div className="text-xs text-slate-400">總冷凍櫃數</div>
                <div className="text-2xl font-bold text-white mt-1 tabular-nums">{summary.total} 櫃</div>
              </div>
              <div className="rounded-2xl bg-slate-900 border border-slate-800 p-4">
                <div className="text-xs text-slate-400">目前剩餘空櫃</div>
                <div className="text-2xl font-bold text-emerald-400 mt-1 tabular-nums">{summary.available} 櫃</div>
              </div>
              <div className="rounded-2xl bg-slate-900 border border-slate-800 p-4">
                <div className="text-xs text-slate-400">合計火化爐基準</div>
                <div className="text-2xl font-bold text-amber-300 mt-1 tabular-nums">{summary.cremators} 座</div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 rounded-2xl bg-slate-900 border border-slate-800 text-xs">
              <div className="flex flex-wrap items-center gap-3 text-slate-300">
                <span className="font-semibold text-white">飽和度燈號：</span>
                <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-emerald-400" />正常 (&lt;70%)</span>
                <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-amber-400" />警戒 (70-85%)</span>
                <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-rose-400" />吃緊 (&gt;85%)</span>
                {freezerUpdatedAt && (
                  <span className="text-slate-400 tabular-nums">· 排程更新：{formatTwTime(freezerUpdatedAt)}</span>
                )}
              </div>
              <button
                type="button"
                disabled={freezerLoading}
                onClick={() => void loadFreezerStatus()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${freezerLoading ? 'animate-spin' : ''}`} />
                重新讀取
              </button>
            </div>

            {(freezerError || freezers.some((f) => f.status === 'error')) && (
              <div className="flex items-center gap-2 px-4 py-3 rounded-xl bg-rose-500/15 border border-rose-500/45 text-xs text-rose-200">
                <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                <span>來源連線異常：目前顯示最後一筆有效冷凍櫃統計紀錄。</span>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {freezers.map((f) => {
                const rate = Number(f.occupancy_rate) || 0;
                const light = getLightMeta(rate);
                return (
                  <div key={f.id} className="rounded-2xl bg-slate-900 border border-slate-800 p-5 space-y-4">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-base font-bold text-white flex items-center gap-2">
                          <Snowflake className="w-4 h-4 text-sky-400 shrink-0" />
                          {f.facility}
                        </div>
                        <div className="text-xs text-slate-400 mt-1">{f.region} · 零個資即時量能</div>
                      </div>
                      <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs font-semibold ${light.badge}`}>
                        <span className={`w-2 h-2 rounded-full ${light.dot}`} />
                        {light.label}
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-2.5 text-center">
                      <div className="rounded-xl bg-slate-950 border border-slate-800 p-3">
                        <div className="text-[11px] text-slate-400">總櫃數</div>
                        <div className="text-xl font-bold text-white tabular-nums mt-0.5">{f.total}</div>
                      </div>
                      <div className="rounded-xl bg-slate-950 border border-slate-800 p-3">
                        <div className="text-[11px] text-slate-400">已使用</div>
                        <div className={`text-xl font-bold tabular-nums mt-0.5 ${light.text}`}>{f.occupied}</div>
                      </div>
                      <div className="rounded-xl bg-slate-950 border border-slate-800 p-3">
                        <div className="text-[11px] text-slate-400">剩餘空櫃</div>
                        <div className="text-xl font-bold text-emerald-400 tabular-nums mt-0.5">{f.available}</div>
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex justify-between text-xs">
                        <span className="text-slate-400">冰櫃使用率</span>
                        <span className={`font-bold tabular-nums ${light.text}`}>{rate.toFixed(1)}%</span>
                      </div>
                      <div className="h-2.5 rounded-full bg-slate-800 overflow-hidden">
                        <div className={`h-full rounded-full ${light.bar}`} style={{ width: `${Math.min(100, rate)}%` }} />
                      </div>
                    </div>

                    {(f.cremator_count || f.daily_cremation_capacity) && (
                      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-500/25 text-xs">
                        <span className="inline-flex items-center gap-1.5 text-amber-200 font-semibold">
                          <Flame className="w-4 h-4 text-amber-400" />
                          火化能量基準
                        </span>
                        <span className="text-slate-200 tabular-nums">
                          火化爐 <strong className="text-amber-300">{f.cremator_count}</strong> 座 · 預估日量能 <strong className="text-amber-300">約 {f.daily_cremation_capacity} 具／日</strong>
                        </span>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => openVideo(f)}
                        className="flex-1 min-w-[160px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition"
                      >
                        <Video className="w-4 h-4" />
                        一鍵視訊通話（園區／聯絡小組）
                      </button>
                      {f.phone && (
                        <a
                          href={`tel:${f.phone.replace(/[^0-9+]/g, '')}`}
                          className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-sky-300 text-xs font-mono"
                        >
                          <Phone className="w-3.5 h-3.5" />
                          {f.phone}
                        </a>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* ==================== 分頁 2：代號化冷鏈點交 ==================== */}
        {activeTab === 'cold_chain' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-lg font-bold text-white">代號化冷鏈接駁與入櫃點交清單</h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  僅呈現已脫敏之案件代號與遮蔽識別資訊；填報冷鏈車溫控與入櫃編號後，請至「雙網加密同步」產出加密回執字串回傳軍網結案。
                </p>
              </div>
              {!isDriverOnly && (
                <button
                  type="button"
                  onClick={() => setActiveTab('sync')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold"
                >
                  <KeyRound className="w-4 h-4" />
                  匯入軍網同步碼／匯出回執
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {cases.map((c) => {
                const tempNum = Number(c.cabin_temp_c);
                const tempAlarm = c.cabin_temp_c !== '' && Number.isFinite(tempNum) && tempNum > -10;
                const isDone = Boolean(c.in_freezer_at);
                return (
                  <div
                    key={c.sync_uid}
                    className={`rounded-2xl bg-slate-900 border p-5 space-y-3 ${
                      isDone ? 'border-emerald-500/45' : 'border-slate-800'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="px-2.5 py-0.5 rounded-lg bg-sky-500/15 border border-sky-500/40 font-mono text-sm font-bold text-sky-300">
                            {c.case_code}
                          </span>
                          <span className="text-base font-bold text-white">{c.masked_name}</span>
                          <span className="font-mono text-xs text-slate-400">{c.masked_service_no}</span>
                        </div>
                        <div className="text-xs text-slate-400 mt-1">
                          唯一對應碼 <code className="text-slate-300">{c.sync_uid}</code> · 血型 {c.blood_type} · 件數 {c.piece_count} 件
                        </div>
                      </div>
                      <span
                        className={`px-2.5 py-1 rounded-full text-xs font-semibold border ${
                          isDone
                            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                            : c.handover_signed_at
                              ? 'bg-sky-500/15 text-sky-300 border-sky-500/40'
                              : 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                        }`}
                      >
                        {isDone ? '已入櫃簽收' : c.handover_signed_at ? '冷鏈後送中' : '待二線點交'}
                      </span>
                    </div>

                    <div className="rounded-xl bg-slate-950/80 border border-slate-800 p-3 text-xs space-y-1.5">
                      <div className="text-slate-300">
                        <strong className="text-white">二線交接點：</strong>
                        <span className="font-mono text-amber-300">{c.handover_point_code}</span> — {c.handover_point_desc || '依任務指示'}
                      </div>
                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-slate-300">
                        <span>冷鏈車牌：<strong className="font-mono text-white">{c.cold_chain_plate || '待派車'}</strong></span>
                        <span>司機代稱：<strong className="text-white">{c.driver_alias || '—'}</strong></span>
                        <span className={tempAlarm ? 'text-rose-300 font-bold' : ''}>
                          車廂溫度：{c.cabin_temp_c ? `${c.cabin_temp_c}°C` : '—'} {tempAlarm ? '⚠ 升溫警示' : ''}
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-slate-300">
                        <span>分流園區：<strong className="text-emerald-300">{c.target_facility_name || '未指定'}</strong></span>
                        <span>冰櫃號：<strong className="font-mono text-white">{c.freezer_slot_no || '—'}</strong></span>
                        <span>入櫃時間：{formatTwTime(c.in_freezer_at)}</span>
                      </div>
                    </div>

                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => setEditingCase({ ...c })}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
                      >
                        <Truck className="w-3.5 h-3.5" />
                        填報冷鏈簽收／入櫃回執
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* ==================== 分頁 3：雙網加密差異同步中心 ==================== */}
        {activeTab === 'sync' && !isDriverOnly && (
          <div className="space-y-5">
            <div className="rounded-2xl bg-slate-900 border border-slate-800 p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-bold text-white flex items-center gap-2">
                  <KeyRound className="w-5 h-5 text-sky-400" />
                  雙網 AES-256-GCM 共享同步金鑰（內外網須設定一致）
                </h2>
                <span className="text-[11px] font-mono text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 px-2.5 py-1 rounded-lg">
                  協定：S1SYNC:v1 (AES-256-GCM)
                </span>
              </div>
              <input
                type="text"
                value={syncKey}
                onChange={(e) => setSyncKey(e.target.value)}
                className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2 text-xs font-mono text-amber-300 focus:outline-none focus:border-sky-500"
              />
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              {/* 匯入軍網同步碼 */}
              <div className="rounded-2xl bg-slate-900 border border-sky-500/35 p-5 space-y-3">
                <h3 className="text-base font-bold text-sky-300 flex items-center gap-2">
                  <ArrowDownToLine className="w-4 h-4" />
                  ① 匯入「軍網 ➔ 民網」加密差異同步碼
                </h3>
                <p className="text-xs text-slate-400">
                  將軍網版產出之 <code className="text-sky-300">S1SYNC:v1:...</code> 字串貼於下方，系統自動解密並僅載入已遮蔽姓名／身分證之協作個案。
                </p>
                <textarea
                  rows={5}
                  value={importToken}
                  onChange={(e) => setImportToken(e.target.value)}
                  placeholder="貼上 S1SYNC:v1:... 加密同步字串"
                  className="w-full rounded-xl bg-slate-950 border border-slate-700 p-3 text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:border-sky-500"
                />
                <button
                  type="button"
                  disabled={!importToken.trim()}
                  onClick={() => void handleImportFromMil()}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-40 text-white text-xs font-semibold"
                >
                  <ArrowDownToLine className="w-4 h-4" />
                  驗證簽章並解密匯入外網清單
                </button>
              </div>

              {/* 匯出回執給軍網 */}
              <div className="rounded-2xl bg-slate-900 border border-emerald-500/35 p-5 space-y-3">
                <h3 className="text-base font-bold text-emerald-300 flex items-center gap-2">
                  <ArrowUpFromLine className="w-4 h-4" />
                  ② 產生「民網 ➔ 軍網」回執加密同步碼與 QR
                </h3>
                <p className="text-xs text-slate-400">
                  將外網填報之冷鏈簽收、溫控與殯儀館入櫃編號打包加密；回傳軍網時系統強制執行白名單合併，絕不覆蓋內網真實姓名與身分證。
                </p>
                <button
                  type="button"
                  onClick={() => void handleExportReturnToMil()}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
                >
                  <QrCode className="w-4 h-4" />
                  產生加密回執字串與同步 QR Code（{cases.length} 案）
                </button>

                {exportToken && (
                  <div className="space-y-3 pt-1">
                    <div className="relative">
                      <textarea
                        readOnly
                        rows={4}
                        value={exportToken}
                        className="w-full rounded-xl bg-slate-950 border border-emerald-500/40 p-3 text-[11px] font-mono text-emerald-200"
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          await navigator.clipboard.writeText(exportToken);
                          setCopiedSync(true);
                          setTimeout(() => setCopiedSync(false), 2000);
                        }}
                        className="absolute top-2 right-2 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-white"
                      >
                        {copiedSync ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                        {copiedSync ? '已複製' : '複製字串'}
                      </button>
                    </div>
                    {exportQrUrl && (
                      <div className="flex flex-col items-center p-3 rounded-xl bg-white">
                        <img src={exportQrUrl} alt="民網回執同步 QR Code" className="w-52 h-52" />
                        <span className="text-[11px] text-slate-700 font-semibold mt-1">
                          供軍網離線掃碼匯入回執（AES-256-GCM 加密）
                        </span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* ==================== 分頁 4：保防浮水印鑑識工具 ==================== */}
        {activeTab === 'forensics' && !isDriverOnly && <WatermarkInspectorPanel />}
      </main>

      {/* ==================== 彈窗：編輯冷鏈點交與入櫃回執 ==================== */}
      {editingCase && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setEditingCase(null)}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSaveCase(editingCase);
            }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-2xl bg-slate-900 border border-slate-700 overflow-hidden shadow-2xl"
          >
            <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
              <div className="font-bold text-white text-sm">
                更新冷鏈點交回執：{editingCase.case_code}（{editingCase.masked_name}）
              </div>
              <button type="button" onClick={() => setEditingCase(null)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-400 mb-1">合約冷鏈車牌</label>
                  <input
                    type="text"
                    value={editingCase.cold_chain_plate}
                    onChange={(e) => setEditingCase({ ...editingCase, cold_chain_plate: e.target.value })}
                    placeholder="例：KEA-8821"
                    className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-white font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">司機代稱</label>
                  <input
                    type="text"
                    value={editingCase.driver_alias}
                    onChange={(e) => setEditingCase({ ...editingCase, driver_alias: e.target.value })}
                    placeholder="例：冷鏈司機-A01"
                    className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-white"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-400 mb-1">車廂即時溫度 (°C)</label>
                  <input
                    type="text"
                    value={editingCase.cabin_temp_c}
                    onChange={(e) => setEditingCase({ ...editingCase, cabin_temp_c: e.target.value })}
                    placeholder="-18.5"
                    className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-white font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">分流目標殯儀館</label>
                  <select
                    value={editingCase.target_facility_id}
                    onChange={(e) => {
                      const f = freezers.find((x) => x.id === e.target.value);
                      setEditingCase({
                        ...editingCase,
                        target_facility_id: e.target.value,
                        target_facility_name: f?.facility || e.target.value,
                      });
                    }}
                    className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-white"
                  >
                    <option value="taoyuan-main">桃園市政府殯葬管理所－桃園館</option>
                    <option value="taoyuan-chungli">桃園市政府殯葬管理所－中壢館</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-400 mb-1">冰櫃編號</label>
                  <input
                    type="text"
                    value={editingCase.freezer_slot_no}
                    onChange={(e) => setEditingCase({ ...editingCase, freezer_slot_no: e.target.value })}
                    placeholder="例：B-042"
                    className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-white font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">聯絡小組確認人</label>
                  <input
                    type="text"
                    value={editingCase.liaison_confirmed_by}
                    onChange={(e) => setEditingCase({ ...editingCase, liaison_confirmed_by: e.target.value })}
                    placeholder="例：桃園館聯絡組長"
                    className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-white"
                  />
                </div>
              </div>
              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setEditingCase({ ...editingCase, handover_signed_at: new Date().toISOString() })}
                  className="px-3 py-1.5 rounded-lg bg-sky-600/25 border border-sky-500/40 text-sky-200 font-semibold"
                >
                  一鍵押上「二線簽收時間」
                </button>
                <button
                  type="button"
                  onClick={() => setEditingCase({ ...editingCase, in_freezer_at: new Date().toISOString() })}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600/25 border border-emerald-500/40 text-emerald-200 font-semibold"
                >
                  一鍵押上「入櫃完成時間」
                </button>
              </div>
            </div>
            <div className="px-5 py-3.5 border-t border-slate-800 flex justify-end gap-2 bg-slate-950/60">
              <button
                type="button"
                onClick={() => setEditingCase(null)}
                className="px-4 py-2 rounded-xl bg-slate-800 text-slate-200 text-xs"
              >
                取消
              </button>
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
              >
                <Save className="w-3.5 h-3.5" />
                儲存點交回執
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ==================== 彈窗：園區一鍵視訊通話 ==================== */}
      {videoFacility && (() => {
        const url = getVideoUrl(videoFacility);
        const embeddable = isEmbeddableJitsi(url);
        return (
          <div
            className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5"
            onClick={() => setVideoFacility(null)}
          >
            <div
              className="w-full max-w-5xl max-h-[92vh] flex flex-col rounded-2xl bg-slate-900 border border-slate-700 overflow-hidden shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="px-5 py-3.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="font-bold text-white flex items-center gap-2 text-sm sm:text-base">
                    <Video className="w-4 h-4 text-emerald-400" />
                    {videoFacility.facility} — 即時視訊通聯
                  </div>
                  <div className="flex flex-wrap items-center gap-2 mt-1 text-xs">
                    <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 font-semibold">
                      空櫃 {videoFacility.available} / {videoFacility.total} 櫃（{Number(videoFacility.occupancy_rate).toFixed(1)}%）
                    </span>
                    {videoFacility.cremator_count && (
                      <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-amber-300 font-semibold">
                        火化爐 {videoFacility.cremator_count} 座 · 日約 {videoFacility.daily_cremation_capacity} 具
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      await navigator.clipboard.writeText(url);
                      setCopiedLink(true);
                      setTimeout(() => setCopiedLink(false), 2000);
                    }}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-sky-600/20 border border-sky-500/40 text-sky-200 text-xs font-semibold"
                  >
                    {copiedLink ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedLink ? '已複製' : '複製現場小組加入連結'}
                  </button>
                  <a
                    href={url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-slate-800 text-slate-200 text-xs"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    新分頁開啟
                  </a>
                  <button type="button" onClick={() => setVideoFacility(null)} className="text-slate-400 hover:text-white">
                    <X className="w-5 h-5" />
                  </button>
                </div>
              </div>

              <div className="flex-1 bg-slate-950 min-h-[420px] flex flex-col">
                {embeddable ? (
                  <iframe
                    src={url}
                    title={videoFacility.facility}
                    allow="camera; microphone; fullscreen; display-capture; autoplay"
                    className="w-full flex-1 min-h-[420px] border-0"
                  />
                ) : (
                  <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-3">
                    <Video className="w-10 h-10 text-emerald-400" />
                    <div className="text-sm font-bold text-white">此自訂視訊連結請於新視窗開啟</div>
                    <a
                      href={url}
                      target="_blank"
                      rel="noreferrer"
                      className="px-4 py-2 rounded-xl bg-emerald-600 text-white text-xs font-semibold"
                    >
                      立即前往視訊會議室
                    </a>
                  </div>
                )}
              </div>

              <div className="px-5 py-3 border-t border-slate-800 flex flex-wrap items-center gap-2 text-xs">
                <span className="text-slate-400">專屬視訊網址：</span>
                <input
                  type="url"
                  value={editingVideoUrl}
                  onChange={(e) => setEditingVideoUrl(e.target.value)}
                  className="flex-1 min-w-[200px] rounded-lg bg-slate-950 border border-slate-700 px-3 py-1.5 text-white font-mono"
                />
                <button
                  type="button"
                  onClick={saveVideoUrl}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-sky-600 text-white font-semibold"
                >
                  <Save className="w-3.5 h-3.5" />
                  儲存連結
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
