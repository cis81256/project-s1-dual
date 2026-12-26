/**
 * 純離線軍用方格座標換算引擎（WGS84 ↔ UTM ↔ MGRS / UTM 6・8・10 碼）
 * 依據 NGA / DMA TM 8358.2 標準演算法，零外部套件相依，支援純軍網離線運作。
 */

const WGS84_A = 6378137.0;
const WGS84_F = 1 / 298.257223563;
const WGS84_E2 = 2 * WGS84_F - WGS84_F * WGS84_F;
const WGS84_EP2 = WGS84_E2 / (1 - WGS84_E2);
const UTM_K0 = 0.9996;

const LAT_BANDS = 'CDEFGHJKLMNPQRSTUVWX';
const COL_LETTERS = ['ABCDEFGH', 'JKLMNPQR', 'STUVWXYZ'];
const ROW_LETTERS_ODD = 'ABCDEFGHJKLMNPQRSTUV';
const ROW_LETTERS_EVEN = 'FGHJKLMNPQRSTUVABCDE';

export const TAIWAN_GRID_SQUARES: { code: string; label: string }[] = [
  { code: '51RUQ', label: '51RUQ（北臺灣：桃園／雙北／新竹）' },
  { code: '51RTQ', label: '51RTQ（中臺灣：苗栗／臺中／彰化）' },
  { code: '51RTP', label: '51RTP（中南臺灣：雲林／嘉義）' },
  { code: '51RTH', label: '51RTH（南臺灣：臺南／高雄／屏東）' },
  { code: '51RUH', label: '51RUH（東臺灣：花蓮／臺東）' },
  { code: '50RQP', label: '50RQP（外島／澎湖西側 50R 帶）' },
];

export interface MilitaryGridResult {
  full10: string;
  full8: string;
  full6: string;
  grid8: string;
  grid6: string;
  zoneSquare: string;
  utmZone: string;
  easting: number;
  northing: number;
}

function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

function radToDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}

function getLatBand(lat: number): string {
  if (lat < -80 || lat > 84) return 'R';
  if (lat >= 72) return 'X';
  const idx = Math.floor((lat + 80) / 8);
  return LAT_BANDS[Math.max(0, Math.min(LAT_BANDS.length - 1, idx))];
}

export function latLngToUtm(
  lat: number,
  lng: number
): { zone: number; band: string; easting: number; northing: number } {
  const zone = Math.floor((lng + 180) / 6) + 1;
  const lon0 = degToRad((zone - 1) * 6 - 180 + 3);
  const phi = degToRad(lat);
  const lam = degToRad(lng);

  const sinPhi = Math.sin(phi);
  const cosPhi = Math.cos(phi);
  const tanPhi = Math.tan(phi);

  const N = WGS84_A / Math.sqrt(1 - WGS84_E2 * sinPhi * sinPhi);
  const T = tanPhi * tanPhi;
  const C = WGS84_EP2 * cosPhi * cosPhi;
  const A = cosPhi * (lam - lon0);

  const e2 = WGS84_E2;
  const e4 = e2 * e2;
  const e6 = e4 * e2;
  const M =
    WGS84_A *
    ((1 - e2 / 4 - (3 * e4) / 64 - (5 * e6) / 256) * phi -
      ((3 * e2) / 8 + (3 * e4) / 32 + (45 * e6) / 1024) * Math.sin(2 * phi) +
      ((15 * e4) / 256 + (45 * e6) / 1024) * Math.sin(4 * phi) -
      ((35 * e6) / 3072) * Math.sin(6 * phi));

  const easting =
    UTM_K0 *
      N *
      (A +
        ((1 - T + C) * A ** 3) / 6 +
        ((5 - 18 * T + T * T + 72 * C - 58 * WGS84_EP2) * A ** 5) / 120) +
    500000.0;

  let northing =
    UTM_K0 *
    (M +
      N *
        tanPhi *
        ((A * A) / 2 +
          ((5 - T + 9 * C + 4 * C * C) * A ** 4) / 24 +
          ((61 - 58 * T + T * T + 600 * C - 330 * WGS84_EP2) * A ** 6) / 720));

  if (lat < 0) northing += 10000000.0;
  return { zone, band: getLatBand(lat), easting, northing };
}

export function utmToLatLng(
  zone: number,
  easting: number,
  northing: number,
  northern = true
): { lat: number; lng: number } {
  const x = easting - 500000.0;
  const y = northern ? northing : northing - 10000000.0;

  const e2 = WGS84_E2;
  const e4 = e2 * e2;
  const e6 = e4 * e2;
  const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));

  const M = y / UTM_K0;
  const mu = M / (WGS84_A * (1 - e2 / 4 - (3 * e4) / 64 - (5 * e6) / 256));

  const phi1 =
    mu +
    ((3 * e1) / 2 - (27 * e1 ** 3) / 32) * Math.sin(2 * mu) +
    ((21 * e1 ** 2) / 16 - (55 * e1 ** 4) / 32) * Math.sin(4 * mu) +
    ((151 * e1 ** 3) / 96) * Math.sin(6 * mu) +
    ((1097 * e1 ** 4) / 512) * Math.sin(8 * mu);

  const sin1 = Math.sin(phi1);
  const cos1 = Math.cos(phi1);
  const tan1 = Math.tan(phi1);

  const N1 = WGS84_A / Math.sqrt(1 - e2 * sin1 * sin1);
  const T1 = tan1 * tan1;
  const C1 = WGS84_EP2 * cos1 * cos1;
  const R1 = (WGS84_A * (1 - e2)) / Math.pow(1 - e2 * sin1 * sin1, 1.5);
  const D = x / (N1 * UTM_K0);

  const latRad =
    phi1 -
    ((N1 * tan1) / R1) *
      ((D * D) / 2 -
        ((5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * WGS84_EP2) * D ** 4) / 24 +
        ((61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * WGS84_EP2 - 3 * C1 * C1) * D ** 6) /
          720);

  const lon0 = degToRad((zone - 1) * 6 - 180 + 3);
  const lonRad =
    lon0 +
    (D -
      ((1 + 2 * T1 + C1) * D ** 3) / 6 +
      ((5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * WGS84_EP2 + 24 * T1 * T1) * D ** 5) / 120) /
      cos1;

  return {
    lat: Number(radToDeg(latRad).toFixed(6)),
    lng: Number(radToDeg(lonRad).toFixed(6)),
  };
}

export function latLngToMilitaryGrid(lat: number, lng: number): MilitaryGridResult | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -80 || lat > 84 || lng < -180 || lng > 180) {
    return null;
  }
  const { zone, band, easting, northing } = latLngToUtm(lat, lng);
  const colSet = COL_LETTERS[(zone - 1) % 3];
  const colIdx = Math.floor(easting / 100000) - 1;
  const colLetter = colSet[Math.max(0, Math.min(colSet.length - 1, colIdx))];

  const rowSet = zone % 2 === 1 ? ROW_LETTERS_ODD : ROW_LETTERS_EVEN;
  const rowIdx = Math.floor(northing / 100000) % 20;
  const rowLetter = rowSet[rowIdx];

  const e5 = String(Math.floor(easting % 100000)).padStart(5, '0');
  const n5 = String(Math.floor(northing % 100000)).padStart(5, '0');
  const zoneSquare = `${zone}${band}${colLetter}${rowLetter}`;

  return {
    full10: `${zoneSquare} ${e5} ${n5}`,
    full8: `${zoneSquare} ${e5.slice(0, 4)} ${n5.slice(0, 4)}`,
    full6: `${zoneSquare} ${e5.slice(0, 3)} ${n5.slice(0, 3)}`,
    grid8: `${e5.slice(0, 4)} ${n5.slice(0, 4)}`,
    grid6: `${e5.slice(0, 3)} ${n5.slice(0, 3)}`,
    zoneSquare,
    utmZone: `${zone}${lat >= 0 ? 'N' : 'S'}`,
    easting: Math.round(easting),
    northing: Math.round(northing),
  };
}

function getBandMinNorthing(band: string): number {
  const idx = LAT_BANDS.indexOf(band);
  if (idx < 0) return 0;
  const minLat = -80 + idx * 8;
  return latLngToUtm(minLat, 121).northing;
}

export function parseMilitaryGridToLatLng(
  rawInput: string,
  defaultZoneSquare = '51RUQ'
): { lat: number; lng: number; grid: MilitaryGridResult; digits: number } | null {
  const cleaned = rawInput.trim().toUpperCase().replace(/\s+/g, '');
  if (!cleaned) return null;

  let zoneStr = '';
  let band = '';
  let colLetter = '';
  let rowLetter = '';
  let numPart = '';

  const fullMatch = cleaned.match(/^(\d{1,2})([C-HJ-NP-X])([A-HJ-NP-Z])([A-HJ-NP-V])(\d{4,10})$/);
  if (fullMatch) {
    [, zoneStr, band, colLetter, rowLetter, numPart] = fullMatch;
  } else if (/^\d{4,10}$/.test(cleaned)) {
    const defMatch = defaultZoneSquare
      .trim()
      .toUpperCase()
      .match(/^(\d{1,2})([C-HJ-NP-X])([A-HJ-NP-Z])([A-HJ-NP-V])$/);
    if (!defMatch) return null;
    [, zoneStr, band, colLetter, rowLetter] = defMatch;
    numPart = cleaned;
  } else {
    return null;
  }

  if (numPart.length % 2 !== 0) return null;
  const half = numPart.length / 2;
  const scale = Math.pow(10, 5 - half);
  const centerOffset = half < 5 ? scale / 2 : 0;

  const zone = Number(zoneStr);
  if (zone < 1 || zone > 60) return null;

  const colSet = COL_LETTERS[(zone - 1) % 3];
  const colIdx = colSet.indexOf(colLetter);
  if (colIdx < 0) return null;

  const rowSet = zone % 2 === 1 ? ROW_LETTERS_ODD : ROW_LETTERS_EVEN;
  const rowIdx = rowSet.indexOf(rowLetter);
  if (rowIdx < 0) return null;

  const eLocal = Number(numPart.slice(0, half)) * scale + centerOffset;
  const nLocal = Number(numPart.slice(half)) * scale + centerOffset;

  const easting = (colIdx + 1) * 100000 + eLocal;
  const minBandNorthing = getBandMinNorthing(band);
  let northing = rowIdx * 100000 + nLocal;
  while (northing < minBandNorthing - 50000) northing += 2000000;

  const northern = band >= 'N';
  const { lat, lng } = utmToLatLng(zone, easting, northing, northern);
  const grid = latLngToMilitaryGrid(lat, lng);
  if (!grid) return null;

  return { lat, lng, grid, digits: numPart.length };
}
