import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import QRCode from 'qrcode';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  CheckCircle2,
  ClipboardList,
  Copy,
  Database,
  ExternalLink,
  Flame,
  KeyRound,
  Lock,
  LogIn,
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
import { isSupabaseConfigured, supabase } from './supabase';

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

interface CivSyncLog {
  id: number;
  actor: string;
  action: string;
  packet_id: string;
  detail: string;
  created_at: string;
}

interface CivOperator {
  id: string;
  account: string;
  displayName: string;
  role: 'admin' | 'coordinator' | 'driver';
  unitLabel: string;
  isActive: boolean;
  sessionId: string;
}

type CivTab = 'facilities' | 'cold_chain' | 'sync' | 'forensics';

const VIDEO_URLS_KEY = 's1_dual_civ_video_urls_v1';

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
  const [authLoading, setAuthLoading] = useState(true);
  const [operator, setOperator] = useState<CivOperator | null>(null);
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState('');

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

  // 真實 Supabase 雲端脫敏案件與稽核紀錄
  const [cases, setCases] = useState<CivSyncedCase[]>([]);
  const [syncLogs, setSyncLogs] = useState<CivSyncLog[]>([]);
  const [dbLoading, setDbLoading] = useState(false);
  const [savingCase, setSavingCase] = useState(false);
  const [editingCase, setEditingCase] = useState<CivSyncedCase | null>(null);

  // 雙網加密差異同步
  const [syncKey, setSyncKey] = useState(DEFAULT_DEMO_SYNC_KEY);
  const [importToken, setImportToken] = useState('');
  const [exportToken, setExportToken] = useState('');
  const [exportQrUrl, setExportQrUrl] = useState('');
  const [copiedSync, setCopiedSync] = useState(false);

  const loadOperatorProfile = useCallback(async (userId: string, email: string) => {
    const sid = Math.random().toString(16).slice(2, 10).toUpperCase();
    if (!supabase) return;
    const { data } = await supabase
      .from('user_profiles')
      .select('id, email, display_name, title, role, is_active, is_civil_carrier')
      .eq('id', userId)
      .maybeSingle();

    if (data) {
      const role: CivOperator['role'] = data.is_civil_carrier
        ? 'driver'
        : data.role === 'admin'
          ? 'admin'
          : 'coordinator';
      setOperator({
        id: data.id,
        account: data.email || email,
        displayName: data.display_name || email,
        role,
        unitLabel: data.title || (role === 'driver' ? '合約冷鏈車隊（隔離帳號）' : '民網去識別化協作端'),
        isActive: Boolean(data.is_active),
        sessionId: sid,
      });
      if (role === 'driver') setActiveTab('cold_chain');
    } else {
      setOperator({
        id: userId,
        account: email,
        displayName: email,
        role: 'coordinator',
        unitLabel: '民網去識別化協作端',
        isActive: true,
        sessionId: sid,
      });
    }
  }, []);

  // 初始化檢查 Supabase 真實登入工作階段
  useEffect(() => {
    if (!supabase) {
      setAuthLoading(false);
      return;
    }
    let mounted = true;
    supabase.auth.getSession().then(async ({ data }) => {
      if (!mounted) return;
      if (data.session?.user) {
        await loadOperatorProfile(data.session.user.id, data.session.user.email || '');
      }
      if (mounted) setAuthLoading(false);
    });

    const { data: listener } = supabase.auth.onAuthStateChange(async (_evt, session) => {
      if (!mounted) return;
      if (session?.user) {
        await loadOperatorProfile(session.user.id, session.user.email || '');
      } else {
        setOperator(null);
        setCases([]);
        setSyncLogs([]);
      }
    });

    return () => {
      mounted = false;
      listener.subscription.unsubscribe();
    };
  }, [loadOperatorProfile]);

  const loadCloudData = useCallback(async () => {
    if (!supabase || !operator?.isActive) return;
    setDbLoading(true);
    try {
      const [casesRes, logsRes] = await Promise.all([
        supabase
          .from('civ_synced_cases')
          .select('*')
          .order('updated_at', { ascending: false }),
        supabase
          .from('civ_sync_logs')
          .select('*')
          .order('id', { ascending: false })
          .limit(30),
      ]);
      if (casesRes.error) throw casesRes.error;
      setCases((casesRes.data ?? []) as CivSyncedCase[]);
      if (!logsRes.error) setSyncLogs((logsRes.data ?? []) as CivSyncLog[]);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: `讀取雲端資料庫失敗：${err instanceof Error ? err.message : '未知錯誤'}`,
      });
    } finally {
      setDbLoading(false);
    }
  }, [operator?.isActive]);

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
    if (operator?.isActive) {
      void loadFreezerStatus();
      void loadCloudData();
    }
  }, [operator?.isActive, loadFreezerStatus, loadCloudData]);

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    if (!supabase) {
      setLoginError('尚未設定 Supabase 連線環境變數，無法執行雲端驗證。');
      return;
    }
    setLoginBusy(true);
    setLoginError('');
    try {
      const { error } = await supabase.auth.signInWithPassword({
        email: emailInput.trim(),
        password: passwordInput,
      });
      if (error) throw error;
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : '帳號或密碼錯誤');
    } finally {
      setLoginBusy(false);
    }
  }

  async function handleSignOut() {
    if (supabase) await supabase.auth.signOut();
    setOperator(null);
  }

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

  async function handleSaveCase(updated: CivSyncedCase) {
    if (!supabase || !operator) return;
    setSavingCase(true);
    setFeedback(null);
    try {
      const now = new Date().toISOString();
      const row = {
        ...updated,
        updated_by: `${operator.displayName} (${operator.account})`,
        updated_at: now,
      };
      const { error } = await supabase
        .from('civ_synced_cases')
        .upsert(row, { onConflict: 'sync_uid' });
      if (error) throw error;

      await supabase.from('civ_sync_logs').insert({
        actor: `${operator.displayName} (${operator.account})`,
        action: '更新冷鏈入櫃回執',
        packet_id: updated.case_code,
        detail: `冷鏈車:${updated.cold_chain_plate || '—'} / 溫度:${updated.cabin_temp_c || '—'}°C / 冰櫃:${updated.freezer_slot_no || '—'}`,
      });

      setEditingCase(null);
      setFeedback({
        type: 'ok',
        text: `✅ 已即時寫入 Supabase 雲端資料庫：代號案件「${updated.case_code}」（${updated.masked_name}）已更新。`,
      });
      await loadCloudData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: `寫入雲端資料庫失敗：${err instanceof Error ? err.message : '未知錯誤'}`,
      });
    } finally {
      setSavingCase(false);
    }
  }

  async function handleImportFromMil() {
    if (!supabase || !operator) return;
    setFeedback(null);
    try {
      const packet = await decryptSyncPacket(importToken, syncKey);
      const existingMap = new Map(cases.map((c) => [c.sync_uid, c]));
      const now = new Date().toISOString();
      const rows = packet.cases.map((incoming) => {
        const old = existingMap.get(incoming.sync_uid);
        return {
          sync_uid: incoming.sync_uid,
          case_code: incoming.case_code,
          masked_name: incoming.masked_name,
          masked_service_no: incoming.masked_service_no,
          blood_type: incoming.blood_type,
          status: incoming.status,
          handover_point_code: incoming.handover_point_code,
          handover_point_desc: incoming.handover_point_desc,
          piece_count: incoming.piece_count || 1,
          cold_chain_plate: incoming.cold_chain_plate || old?.cold_chain_plate || '',
          driver_alias: incoming.driver_alias || old?.driver_alias || '',
          cabin_temp_c: incoming.cabin_temp_c || old?.cabin_temp_c || '-18.5',
          handover_signed_at: incoming.handover_signed_at || old?.handover_signed_at || '',
          target_facility_id: incoming.target_facility_id || old?.target_facility_id || '',
          target_facility_name: incoming.target_facility_name || old?.target_facility_name || '',
          freezer_slot_no: incoming.freezer_slot_no || old?.freezer_slot_no || '',
          in_freezer_at: incoming.in_freezer_at || old?.in_freezer_at || '',
          liaison_confirmed_by: incoming.liaison_confirmed_by || old?.liaison_confirmed_by || '',
          civ_notes: incoming.civ_notes || old?.civ_notes || '',
          updated_by: `${operator.displayName} (同步匯入)`,
          updated_at: now,
        };
      });

      const { error } = await supabase
        .from('civ_synced_cases')
        .upsert(rows, { onConflict: 'sync_uid' });
      if (error) throw error;

      await supabase.from('civ_sync_logs').insert({
        actor: `${operator.displayName} (${operator.account})`,
        action: '匯入軍網加密同步碼',
        packet_id: packet.packet_id,
        detail: `成功解密並同步 ${rows.length} 筆脫敏協作個案至雲端資料庫`,
      });

      setImportToken('');
      setFeedback({
        type: 'ok',
        text: `✅ 已驗證 AES-256 簽章並將軍網封包 ${packet.packet_id}（${rows.length} 筆脫敏個案）寫入 Supabase 雲端資料庫！`,
      });
      await loadCloudData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : '同步碼解密或寫入失敗',
      });
    }
  }

  async function handleExportReturnToMil() {
    if (!operator) return;
    setFeedback(null);
    try {
      const packet: SyncDeltaPacket = {
        schema_version: 1,
        direction: 'civ_to_mil',
        packet_id: `CIV-${Math.random().toString(16).slice(2, 10).toUpperCase()}`,
        exported_at: new Date().toISOString(),
        exported_by: `${operator.displayName} (${operator.account})`,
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
      if (supabase) {
        await supabase.from('civ_sync_logs').insert({
          actor: `${operator.displayName} (${operator.account})`,
          action: '產生回執加密同步碼',
          packet_id: packet.packet_id,
          detail: `打包 ${cases.length} 筆冷鏈入櫃回執供軍網內網白名單回寫`,
        });
        await loadCloudData();
      }
      setFeedback({
        type: 'ok',
        text: `已產生外網回執 AES-256 加密同步碼（封包 ${packet.packet_id}，含 ${cases.length} 筆雲端案件）。`,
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

  if (authLoading) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center text-sm text-slate-400">
        正在驗證 Supabase 雲端工作階段...
      </div>
    );
  }

  if (!operator) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center p-4">
        <form
          onSubmit={(e) => void handleLogin(e)}
          className="w-full max-w-md rounded-2xl bg-slate-900 border border-emerald-500/30 p-6 space-y-5 shadow-2xl"
        >
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-emerald-500/15 border border-emerald-500/40 flex items-center justify-center text-emerald-400">
              <Shield className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-lg font-bold text-white">勤務支援管理系統（民網外網版）</h1>
              <p className="text-xs text-emerald-300">
                Supabase 真實雲端驗證 · 硬切割零機敏協作端
              </p>
            </div>
          </div>

          {!isSupabaseConfigured && (
            <div className="px-3.5 py-2.5 rounded-xl bg-amber-500/15 border border-amber-500/40 text-xs text-amber-200">
              偵測到尚未注入 Supabase 環境變數（VITE_SUPABASE_URL / ANON_KEY）。
            </div>
          )}

          {loginError && (
            <div className="px-3.5 py-2.5 rounded-xl bg-rose-500/15 border border-rose-500/40 text-xs text-rose-200 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
              <span>{loginError}</span>
            </div>
          )}

          <div className="space-y-3 text-xs">
            <div>
              <label className="block text-slate-400 mb-1">電子郵件帳號（沿用系統 Supabase 帳號）</label>
              <input
                type="email"
                required
                autoComplete="email"
                value={emailInput}
                onChange={(e) => setEmailInput(e.target.value)}
                placeholder="例如：cis81256@gmail.com"
                className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">登入密碼</label>
              <input
                type="password"
                required
                autoComplete="current-password"
                value={passwordInput}
                onChange={(e) => setPasswordInput(e.target.value)}
                placeholder="請輸入密碼"
                className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={loginBusy || !isSupabaseConfigured}
            className="w-full inline-flex items-center justify-center gap-2 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-sm font-bold transition"
          >
            <LogIn className="w-4 h-4" />
            {loginBusy ? '驗證登入中...' : '登入民網去識別化協作系統'}
          </button>

          <div className="rounded-xl bg-slate-950/80 border border-slate-800 p-3 text-[11px] text-slate-400 space-y-1">
            <div className="text-emerald-300 font-semibold flex items-center gap-1.5">
              <Database className="w-3.5 h-3.5" />
              真實資料庫保護（RLS 隔離）
            </div>
            <div>
              本端僅存取去識別化資料表 <code className="text-slate-300">civ_synced_cases</code>，全程嚴禁存放明文姓名、身分證與部隊戰力編現；登入後全面啟用雙層防截圖浮水印。
            </div>
          </div>
        </form>
      </div>
    );
  }

  if (!operator.isActive) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center p-4">
        <div className="max-w-md w-full rounded-2xl bg-slate-900 border border-amber-500/40 p-6 text-center space-y-4">
          <AlertTriangle className="w-10 h-10 text-amber-400 mx-auto" />
          <h2 className="text-base font-bold text-white">帳號尚待管理員審核開通</h2>
          <p className="text-xs text-slate-400">
            您的帳號 <span className="font-mono text-white">{operator.account}</span> 目前為停用或待審狀態，請聯繫旅人事科管理員啟用後再登入。
          </p>
          <button
            type="button"
            onClick={() => void handleSignOut()}
            className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-white font-semibold"
          >
            返回登入頁
          </button>
        </div>
      </div>
    );
  }

  const isDriverOnly = operator.role === 'driver';

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 relative">
      {/* 全站雙層防截圖外流浮水印（可視防刪 + 不可視 AI-WM + 全站複製零寬字元隱寫） */}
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
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-base font-bold text-white">勤務支援管理系統</span>
                <span className="px-2 py-0.5 rounded-md bg-emerald-500/20 border border-emerald-500/45 text-[11px] font-bold text-emerald-300">
                  民網外網版 v1.1.0
                </span>
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-sky-500/15 border border-sky-500/35 text-[11px] font-semibold text-sky-300">
                  <Database className="w-3 h-3" />
                  Supabase 雲端同步
                </span>
              </div>
              <div className="text-[11px] text-slate-400">
                真實帳號驗證 · {operator.displayName}（{operator.account}）· {operator.unitLabel}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={dbLoading}
              onClick={() => {
                void loadCloudData();
                void loadFreezerStatus();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${dbLoading ? 'animate-spin' : ''}`} />
              同步雲端
            </button>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-rose-600/90 text-xs text-slate-200 hover:text-white transition"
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
            雲端代號冷鏈點交（{cases.length}）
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
              <strong>民網去識別化隔離區（真實雲端資料庫）：</strong>僅存遮蔽後之協作個案，嚴禁存放明文姓名、身分證與部隊編制。
            </span>
          </div>
          <span className="font-mono text-[11px] text-emerald-300/80">
            {embedZeroWidthTag('全站防複製隱寫追蹤已啟用', `CIV|${operator.account}|${operator.sessionId}`)}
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

        {/* ==================== 分頁 2：雲端代號冷鏈點交 ==================== */}
        {activeTab === 'cold_chain' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-lg font-bold text-white">雲端代號化冷鏈接駁與入櫃點交清單</h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  直接與 Supabase 雲端資料表 <code className="text-emerald-300">civ_synced_cases</code> 即時同步；填報入櫃後請至「雙網加密同步」產出回執碼回傳軍網結案。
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

            {cases.length === 0 ? (
              <div className="rounded-2xl bg-slate-900 border border-slate-800 p-8 text-center text-sm text-slate-400">
                {dbLoading ? '正在從 Supabase 雲端資料庫載入案件...' : '目前雲端尚無待協作之脫敏案件，請由軍網匯入同步碼。'}
              </div>
            ) : (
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
                          填報冷鏈簽收／入櫃回執（寫入雲端）
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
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
              <div className="rounded-2xl bg-slate-900 border border-sky-500/35 p-5 space-y-3">
                <h3 className="text-base font-bold text-sky-300 flex items-center gap-2">
                  <ArrowDownToLine className="w-4 h-4" />
                  ① 匯入「軍網 ➔ 民網」加密差異同步碼（寫入雲端）
                </h3>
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
                  驗證簽章並寫入 Supabase 雲端資料庫
                </button>
              </div>

              <div className="rounded-2xl bg-slate-900 border border-emerald-500/35 p-5 space-y-3">
                <h3 className="text-base font-bold text-emerald-300 flex items-center gap-2">
                  <ArrowUpFromLine className="w-4 h-4" />
                  ② 產生「民網 ➔ 軍網」回執加密同步碼與 QR
                </h3>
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

            {/* 雲端同步稽核紀錄 */}
            {syncLogs.length > 0 && (
              <div className="rounded-2xl bg-slate-900 border border-slate-800 p-4 space-y-2 text-xs">
                <div className="font-bold text-white flex items-center gap-1.5">
                  <ClipboardList className="w-4 h-4 text-sky-400" />
                  雲端同步與點交稽核紀錄（最新 30 筆）
                </div>
                <div className="max-h-48 overflow-y-auto divide-y divide-slate-800">
                  {syncLogs.map((l) => (
                    <div key={l.id} className="py-1.5 flex flex-wrap justify-between gap-2">
                      <div>
                        <span className="text-sky-300 font-semibold">{l.action}</span> ·{' '}
                        <span className="font-mono text-amber-300">{l.packet_id}</span> ·{' '}
                        <span className="text-slate-300">{l.detail}</span>
                      </div>
                      <span className="text-slate-500 font-mono text-[11px]">
                        {l.actor} · {formatTwTime(l.created_at)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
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
              void handleSaveCase(editingCase);
            }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-2xl bg-slate-900 border border-slate-700 overflow-hidden shadow-2xl"
          >
            <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
              <div className="font-bold text-white text-sm">
                更新雲端點交回執：{editingCase.case_code}（{editingCase.masked_name}）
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
                disabled={savingCase}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold"
              >
                <Save className="w-3.5 h-3.5" />
                {savingCase ? '寫入雲端中...' : '儲存並同步雲端'}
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
