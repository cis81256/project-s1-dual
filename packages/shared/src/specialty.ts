/**
 * 專長代碼維護引擎（支援 [AB01]裝甲兵指揮官 格式與 CSV 一鍵匯入）
 * 並聯動 28 欄年籍冊詞綴檢核。
 */

export interface SpecialtyCodeRecord {
  code: string; // 例：AB01
  name: string; // 例：裝甲兵指揮官
  formatted: string; // 例：[AB01]裝甲兵指揮官
  branch: string; // 例：裝甲兵
  is_active: boolean;
}

const AFFIX_RE = /^\[([A-Za-z0-9_-]{1,16})\](.+)$/;

export function parseSpecialtyFormatted(raw: string): {
  code: string;
  name: string;
  formatted: string;
} | null {
  const s = (raw || '').trim();
  const m = s.match(AFFIX_RE);
  if (!m) return null;
  const code = m[1].trim().toUpperCase();
  const name = m[2].trim();
  if (!code || !name) return null;
  return { code, name, formatted: `[${code}]${name}` };
}

/** 簡單 CSV 列切分（支援雙引號欄位） */
function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuote = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuote && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuote = !inQuote;
      }
    } else if (ch === ',' && !inQuote) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

/**
 * 解析專長 CSV 內容：
 * 支援兩種常見部隊格式：
 * 1) 單欄含詞綴："[AB01]裝甲兵指揮官"
 * 2) 多欄："[AB01]裝甲兵指揮官,AB01,裝甲兵指揮官,裝甲兵" 或 "AB01,裝甲兵指揮官,裝甲兵"
 */
export function parseSpecialtyCsv(csvText: string): {
  records: SpecialtyCodeRecord[];
  skippedLines: number;
} {
  const cleaned = csvText.replace(/^\uFEFF/, '');
  const lines = cleaned.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const byCode = new Map<string, SpecialtyCodeRecord>();
  let skippedLines = 0;

  for (let i = 0; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i]);
    if (cols.length === 0) continue;

    // 略過中文或英文標題列
    const first = cols[0];
    if (
      i === 0 &&
      (first.includes('專長') || first.includes('代碼') || first.toLowerCase().includes('code'))
    ) {
      continue;
    }

    const fromAffix = parseSpecialtyFormatted(first);
    if (fromAffix) {
      const branch = cols[3] || (cols[1] && !/^[A-Za-z0-9_-]+$/.test(cols[1]) ? cols[1] : '') || '通用';
      byCode.set(fromAffix.code, {
        ...fromAffix,
        branch,
        is_active: true,
      });
      continue;
    }

    // 嘗試 2 欄以上格式：code, name, [branch]
    if (cols.length >= 2 && /^[A-Za-z0-9_-]{1,16}$/.test(cols[0]) && cols[1]) {
      const code = cols[0].toUpperCase();
      const name = cols[1].trim();
      const branch = cols[2]?.trim() || '通用';
      byCode.set(code, {
        code,
        name,
        formatted: `[${code}]${name}`,
        branch,
        is_active: true,
      });
      continue;
    }

    skippedLines++;
  }

  return {
    records: Array.from(byCode.values()),
    skippedLines,
  };
}

/** 偵測並解碼上傳之 CSV 檔案位元組（自動相容 UTF-8 與台灣 Big5） */
export function decodeCsvBytes(buffer: ArrayBuffer): string {
  try {
    const utf8 = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    return utf8;
  } catch {
    try {
      return new TextDecoder('big5').decode(buffer);
    } catch {
      return new TextDecoder('utf-8').decode(buffer);
    }
  }
}

export function validateSpecialtyAgainstMaster(
  value: string,
  masterCodes: Set<string>
): { valid: boolean; reason?: string } {
  const parsed = parseSpecialtyFormatted(value);
  if (!parsed) {
    return { valid: false, reason: '缺少 [代碼]名稱 詞綴格式（例：[AB01]裝甲兵指揮官）' };
  }
  if (masterCodes.size > 0 && !masterCodes.has(parsed.code)) {
    return { valid: false, reason: `代碼 [${parsed.code}] 不存在於現行專長代碼主檔` };
  }
  return { valid: true };
}
