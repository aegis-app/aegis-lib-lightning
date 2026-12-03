// ==========================================
// ⚡ 雷活動度 (気象庁 雷ナウキャスト) の変換
// ==========================================
// 📌 気象庁の高解像度降水ナウキャストと同基盤 (jmatile) で
// 配信される雷ナウキャスト (要素 thns) を取り込む (判断記録
// 35)。対象時刻一覧は targetTimes_N3.json (雷・竜巻系の
// セット) で、実況フレーム (basetime == validtime) が10分
// ごとに並ぶ。タイルは
// nowc/{basetime}/none/{validtime}/surf/thns/{z}/{x}/{y}.png。
// 📌 活動度そのものは数値データとしては配信されず、タイルの
// 色で符号化されている。色 → 活動度の対応は気象庁の凡例
// (雷ナウキャストの見方) が正で、タイルのパレットは
// 昇順にその4色ちょうどを持つ (2026-12-03 の実タイルで確認):
// - 黄 (250,245,0)   = 活動度1「雷可能性あり」
// - 橙 (255,170,0)   = 活動度2「雷あり」
// - 赤 (255,40,0)    = 活動度3「やや激しい雷」
// - 紫 (200,0,255)   = 活動度4「激しい雷」
// 📌 解釈健全性 (parse-health) が要: パレットに未知の色が
// 混ざる・PNG の形式が想定外・対象時刻一覧の形が変わる等は
// ok: false / 例外で失敗させ、呼び出し側はその巡回の更新を
// 見送る。「全国的に静穏」は、一覧とタイル群が健全に読めた
// うえで活動ピクセルが無い場合にだけ成立する (静穏と解釈
// 失敗を取り違えない)。
// 📌 集約: ズーム8 (1ピクセル約0.5km) のタイルを読み、
// 活動ピクセルの行ランごとに代表点 (ラン中央) の緯度経度を
// 市区町村ポリゴン (マスターデータ) へ突き合わせて市区町村
// 単位に集め、都道府県単位の下書き材料にする。1kmメッシュ
// (三次メッシュ) コードは代表点から数え、重複を除く。
// ポリゴンは外形リングのみで判定する (飛地・穴の近似は
// 集計用途では許容する。判断記録 36)
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import type { LightningDraft, LightningMunicipality } from "./types.js";

// ✅ パース結果 (ok: false は解釈健全性の失敗。理由はログ用)
export type LightningParse<T> = { ok: true; value: T } | { ok: false; reason: string };

function fail<T>(reason: string): LightningParse<T> {
  return { ok: false, reason };
}

// 🌐 対象時刻一覧 (雷・竜巻系)。N1 は降水専用、N3 が雷 (thns)
// と竜巻 (trns) を含む (2026-12-03 に実物で確認)
export const LIGHTNING_TARGET_TIMES_URL =
  "https://www.jma.go.jp/bosai/jmatile/data/nowc/targetTimes_N3.json";
// 🌐 タイルの基底 URL (要素 thns = 雷活動度)
export const LIGHTNING_TILE_BASE = "https://www.jma.go.jp/bosai/jmatile/data/nowc";
// 🌐 出典ページ (気象庁 雨雲の動き・雷活動度・竜巻発生確度)
export const LIGHTNING_SOURCE_URL = "https://www.jma.go.jp/bosai/nowc/#elements:thns";
// 🔍 集約に使うズーム (1ピクセル約0.5km。出典の1kmメッシュを
// 2×2ピクセルで受ける粒度)
export const LIGHTNING_TILE_ZOOM = 8;
// 🖼️ タイルの辺のピクセル数 (気象庁タイルの固定値)
export const LIGHTNING_TILE_SIZE = 256;

// ⚡ 活動度の表示名 (気象庁の区分名)。0 は解除イベント用
export const LIGHTNING_LEVEL_NAMES: Readonly<Record<number, string>> = {
  0: "活動なし",
  1: "雷可能性あり",
  2: "雷あり",
  3: "やや激しい雷",
  4: "激しい雷",
};

// 🎨 色 (RGB の数値キー) → 活動度。気象庁の凡例どおりの4色
// ちょうどを正とし、これ以外の不透明色は形式変更として失敗
// させる (黙って読み飛ばさない)
const LIGHTNING_COLOR_LEVELS: ReadonlyMap<number, number> = new Map([
  [(250 << 16) | (245 << 8) | 0, 1],
  [(255 << 16) | (170 << 8) | 0, 2],
  [(255 << 16) | (40 << 8) | 0, 3],
  [(200 << 16) | (0 << 8) | 255, 4],
]);

// 🗾 集約対象のタイル範囲 (ズーム8)。本州・九州・四国・北海道
// の主要部 (x 219〜232 × y 99〜114) と、南西諸島 (奄美・沖縄、
// x 215〜221 × y 115〜117)。範囲外の離島 (小笠原・大東島等)
// は雷ナウキャストのレーダー範囲でも縁辺であり、対象に
// 含めない (判断記録 36)
export function lightningTileCoords(): { x: number; y: number }[] {
  const coords: { x: number; y: number }[] = [];
  for (let x = 219; x <= 232; x++) {
    for (let y = 99; y <= 114; y++) coords.push({ x, y });
  }
  for (let x = 215; x <= 221; x++) {
    for (let y = 115; y <= 117; y++) coords.push({ x, y });
  }
  return coords;
}

// 🌐 タイル URL を組み立てる
export function lightningTileUrl(baseTime: string, validTime: string, x: number, y: number): string {
  return `${LIGHTNING_TILE_BASE}/${baseTime}/none/${validTime}/surf/thns/${LIGHTNING_TILE_ZOOM}/${x}/${y}.png`;
}

// ==========================================
// 🕐 対象時刻一覧 (targetTimes_N3.json)
// ==========================================

// 🕐 フレーム時刻 (basetime / validtime は UTC の14桁表記)
export interface LightningFrame {
  baseTime: string;
  validTime: string;
  baseTimeIso: string;
  validTimeIso: string;
}

// 🕐 14桁表記 (UTC) を ISO 8601 へ。実在しない日時は null
export function nowcastTimeToIso(t: string): string | null {
  if (!/^\d{14}$/.test(t)) return null;
  const iso = `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}T${t.slice(8, 10)}:${t.slice(10, 12)}:${t.slice(12, 14)}.000Z`;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// ⚡ 対象時刻一覧から thns の最新の実況フレーム (basetime ==
// validtime) を選ぶ。予報フレームは取り込まない。形が想定と
// 違う・thns の実況が無い場合は解釈健全性の失敗とする
export function parseLightningTargetTimes(jsonText: string): LightningParse<LightningFrame> {
  let root: unknown;
  try {
    root = JSON.parse(jsonText);
  } catch {
    return fail("対象時刻一覧 (targetTimes_N3) の JSON を解釈できませんでした");
  }
  if (!Array.isArray(root) || root.length === 0) {
    return fail("対象時刻一覧 (targetTimes_N3) が配列ではありません");
  }
  let best: LightningFrame | null = null;
  for (const entry of root) {
    const e = entry as { basetime?: unknown; validtime?: unknown; elements?: unknown };
    if (typeof e?.basetime !== "string" || typeof e?.validtime !== "string" || !Array.isArray(e?.elements)) {
      return fail("対象時刻一覧の項目に basetime / validtime / elements がありません");
    }
    if (!e.elements.every((el) => typeof el === "string")) {
      return fail("対象時刻一覧の elements に文字列でない要素があります");
    }
    if (!e.elements.includes("thns")) continue;
    if (e.basetime !== e.validtime) continue; // 予報フレームは対象外
    const baseTimeIso = nowcastTimeToIso(e.basetime);
    const validTimeIso = nowcastTimeToIso(e.validtime);
    if (!baseTimeIso || !validTimeIso) {
      return fail(`対象時刻一覧の時刻が解釈できません: ${e.basetime}`);
    }
    if (!best || e.validtime > best.validTime) {
      best = { baseTime: e.basetime, validTime: e.validtime, baseTimeIso, validTimeIso };
    }
  }
  if (!best) return fail("対象時刻一覧に thns の実況フレームがありません");
  return { ok: true, value: best };
}

// ==========================================
// 🖼️ PNG タイルの復号 (色 → 活動度)
// ==========================================
// 📌 依存追加を避け、Node 標準の zlib だけで読む。気象庁の
// thns タイルの実形式は2通り (2026-12-03 の実タイルで確認):
// - 活動のあるタイル: パレット PNG (色深度 1/2/4/8)。
//   パレットは透明2色 + 活動度4色の最大6色
// - 活動の無いタイル: RGBA PNG (全ピクセル透明)
// これ以外の形式 (インターレース・グレースケール・未知の
// 不透明色・部分透明) は形式変更として失敗させる

// 🖼️ 復号済みタイル (levels は行優先で 0 = 活動なし、1〜4 = 活動度)
export interface DecodedLightningTile {
  x: number;
  y: number;
  width: number;
  height: number;
  levels: Uint8Array;
}

interface PngImage {
  width: number;
  height: number;
  // 🎨 ピクセルごとの RGBA (4バイト/ピクセル)
  rgba: Uint8Array;
}

// 🖼️ PNG を RGBA へ復号する (対応形式のみ。失敗は理由文字列)
function decodePngRgba(buf: Buffer): LightningParse<PngImage> {
  const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (buf.length < 8 || !SIGNATURE.every((b, i) => buf[i] === b)) {
    return fail("PNG のシグネチャがありません");
  }
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = -1;
  let interlace = 0;
  let palette: number[][] = [];
  let trns: Buffer | null = null;
  const idatParts: Buffer[] = [];
  let pos = 8;
  let sawIend = false;
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString("ascii", pos + 4, pos + 8);
    const dataStart = pos + 8;
    if (dataStart + len > buf.length) return fail("PNG のチャンク長が不正です");
    const data = buf.subarray(dataStart, dataStart + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === "PLTE") {
      palette = [];
      for (let i = 0; i + 2 < data.length; i += 3) palette.push([data[i], data[i + 1], data[i + 2]]);
    } else if (type === "tRNS") {
      trns = Buffer.from(data);
    } else if (type === "IDAT") {
      idatParts.push(Buffer.from(data));
    } else if (type === "IEND") {
      sawIend = true;
      break;
    }
    pos = dataStart + len + 4;
  }
  if (!sawIend || width === 0 || height === 0 || colorType < 0) {
    return fail("PNG の構成が不完全です (IHDR / IDAT / IEND がそろいません)");
  }
  if (interlace !== 0) return fail("インターレース PNG は未対応です");
  const isPalette = colorType === 3 && [1, 2, 4, 8].includes(bitDepth);
  const isRgba = colorType === 6 && bitDepth === 8;
  if (!isPalette && !isRgba) {
    return fail(`未対応の PNG 形式です (colorType ${colorType} / bitDepth ${bitDepth})`);
  }
  if (isPalette && palette.length === 0) return fail("パレット PNG に PLTE がありません");
  // 🧮 行バイト数とフィルタ復元 (パレットは bpp=1、RGBA は bpp=4)
  const bpp = isPalette ? 1 : 4;
  const rowBytes = isPalette ? Math.ceil((width * bitDepth) / 8) : width * 4;
  let raw: Buffer;
  try {
    raw = inflateSync(Buffer.concat(idatParts));
  } catch {
    return fail("PNG の IDAT を展開できませんでした");
  }
  if (raw.length < height * (1 + rowBytes)) return fail("PNG の画素データが不足しています");
  const rows: Buffer[] = [];
  let prev = Buffer.alloc(rowBytes);
  let p = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[p];
    p += 1;
    const line = Buffer.from(raw.subarray(p, p + rowBytes));
    p += rowBytes;
    if (filter === 1) {
      for (let i = bpp; i < rowBytes; i++) line[i] = (line[i] + line[i - bpp]) & 0xff;
    } else if (filter === 2) {
      for (let i = 0; i < rowBytes; i++) line[i] = (line[i] + prev[i]) & 0xff;
    } else if (filter === 3) {
      for (let i = 0; i < rowBytes; i++) {
        const a = i >= bpp ? line[i - bpp] : 0;
        line[i] = (line[i] + ((a + prev[i]) >> 1)) & 0xff;
      }
    } else if (filter === 4) {
      for (let i = 0; i < rowBytes; i++) {
        const a = i >= bpp ? line[i - bpp] : 0;
        const b = prev[i];
        const c = i >= bpp ? prev[i - bpp] : 0;
        const pa = Math.abs(b - c);
        const pb = Math.abs(a - c);
        const pc = Math.abs(a + b - 2 * c);
        const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        line[i] = (line[i] + pr) & 0xff;
      }
    } else if (filter !== 0) {
      return fail(`未対応の PNG フィルタです (${filter})`);
    }
    rows.push(line);
    prev = line;
  }
  // 🎨 RGBA へ展開する
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const line = rows[y];
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      if (isRgba) {
        rgba[o] = line[x * 4];
        rgba[o + 1] = line[x * 4 + 1];
        rgba[o + 2] = line[x * 4 + 2];
        rgba[o + 3] = line[x * 4 + 3];
      } else {
        let idx: number;
        if (bitDepth === 8) {
          idx = line[x];
        } else {
          const perByte = 8 / bitDepth;
          const byte = line[Math.floor(x / perByte)];
          const shift = 8 - bitDepth - (x % perByte) * bitDepth;
          idx = (byte >> shift) & ((1 << bitDepth) - 1);
        }
        const rgb = palette[idx];
        if (!rgb) return fail(`パレット範囲外の画素があります (index ${idx})`);
        rgba[o] = rgb[0];
        rgba[o + 1] = rgb[1];
        rgba[o + 2] = rgb[2];
        rgba[o + 3] = trns && idx < trns.length ? trns[idx] : 255;
      }
    }
  }
  return { ok: true, value: { width, height, rgba } };
}

// ⚡ タイル PNG を活動度の格子へ復号する。透明ピクセルは 0、
// 既知の4色は活動度、未知の不透明色・部分透明は形式変更と
// して失敗させる
export function decodeLightningTile(
  buf: Buffer,
  x: number,
  y: number,
): LightningParse<DecodedLightningTile> {
  const png = decodePngRgba(buf);
  if (!png.ok) return png;
  const { width, height, rgba } = png.value;
  if (width !== LIGHTNING_TILE_SIZE || height !== LIGHTNING_TILE_SIZE) {
    return fail(`タイルの寸法が想定と違います (${width}x${height})`);
  }
  const levels = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const a = rgba[i * 4 + 3];
    if (a === 0) continue;
    if (a !== 255) return fail("部分透明のピクセルがあります (想定外のタイル形式です)");
    const key = (rgba[i * 4] << 16) | (rgba[i * 4 + 1] << 8) | rgba[i * 4 + 2];
    const level = LIGHTNING_COLOR_LEVELS.get(key);
    if (level === undefined) {
      return fail(
        `未知の色のピクセルがあります (rgb ${rgba[i * 4]},${rgba[i * 4 + 1]},${rgba[i * 4 + 2]})`,
      );
    }
    levels[i] = level;
  }
  return { ok: true, value: { x, y, width, height, levels } };
}

// ==========================================
// 🗾 地理索引 (都道府県・市区町村ポリゴン)
// ==========================================

// 🗾 ポリゴンの外形リング ([lon, lat] の列) と外接矩形
interface GeoRing {
  ring: number[][];
  bbox: [number, number, number, number];
}

interface PrefShape {
  code: string;
  name: string;
  rings: GeoRing[];
  bbox: [number, number, number, number];
}

interface MuniShape {
  code: string;
  name: string;
  prefCode: string;
  prefName: string;
  rings: GeoRing[];
  bbox: [number, number, number, number];
}

// 🗾 点がリング内にあるか (レイキャスティング。外形のみ)
function pointInRing(lon: number, lat: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % ring.length];
    if (y1 > lat !== y2 > lat) {
      const xin = x1 + ((lat - y1) * (x2 - x1)) / (y2 - y1);
      if (lon < xin) inside = !inside;
    }
  }
  return inside;
}

function ringOf(polygon: number[][][]): GeoRing | null {
  const outer = polygon[0];
  if (!Array.isArray(outer) || outer.length < 3) return null;
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  for (const [lon, lat] of outer) {
    if (lon < minLon) minLon = lon;
    if (lat < minLat) minLat = lat;
    if (lon > maxLon) maxLon = lon;
    if (lat > maxLat) maxLat = lat;
  }
  return { ring: outer, bbox: [minLon, minLat, maxLon, maxLat] };
}

function inBbox(lon: number, lat: number, bbox: [number, number, number, number], pad = 0.02): boolean {
  return lon >= bbox[0] - pad && lon <= bbox[2] + pad && lat >= bbox[1] - pad && lat <= bbox[3] + pad;
}

// 🗾 所在判定の結果 (市区町村まで決まれば市区町村、決まら
// なければ都道府県だけ。どちらでもなければ null = 海上等)
export interface GeoLocation {
  prefCode: string;
  prefName: string;
  muniCode: string | null;
  muniName: string | null;
}

// 🗾 マスターデータの境界ポリゴンから作る所在判定の索引。
// 市区町村は 0.5 度格子のバケットで候補を絞り、都道府県は
// 47件の線形走査で受ける
export class LightningGeoIndex {
  private readonly prefs: PrefShape[] = [];
  private readonly muniBuckets = new Map<string, MuniShape[]>();

  private constructor() {}

  // 📥 パース済みマスターデータ (3ファイル分) から索引を作る。
  // 形が想定と違えば例外 (呼び出し側が取得失敗として扱う)
  static fromData(data: {
    prefectures: unknown;
    municipalityPolygons: unknown;
    municipalities: unknown;
  }): LightningGeoIndex {
    const index = new LightningGeoIndex();
    // 🗾 都道府県 (GeoJSON features)
    const prefRoot = data.prefectures as {
      features?: { properties?: { code?: unknown; name?: unknown }; geometry?: { type?: string; coordinates?: unknown } }[];
    };
    if (!Array.isArray(prefRoot?.features) || prefRoot.features.length !== 47) {
      throw new Error("都道府県マスター (prefectures) の形が想定と違います");
    }
    const prefCodeByName = new Map<string, string>();
    for (const f of prefRoot.features) {
      const code = f.properties?.code;
      const name = f.properties?.name;
      const geom = f.geometry;
      if (typeof code !== "string" || typeof name !== "string" || !geom) {
        throw new Error("都道府県マスターの項目に code / name / geometry がありません");
      }
      const polys =
        geom.type === "Polygon"
          ? [geom.coordinates as number[][][]]
          : geom.type === "MultiPolygon"
            ? (geom.coordinates as number[][][][])
            : null;
      if (!polys) throw new Error(`都道府県マスターの geometry が想定と違います (${name})`);
      const rings = polys.map((p) => ringOf(p)).filter((r): r is GeoRing => r !== null);
      if (rings.length === 0) throw new Error(`都道府県マスターに有効なポリゴンがありません (${name})`);
      const bbox: [number, number, number, number] = [
        Math.min(...rings.map((r) => r.bbox[0])),
        Math.min(...rings.map((r) => r.bbox[1])),
        Math.max(...rings.map((r) => r.bbox[2])),
        Math.max(...rings.map((r) => r.bbox[3])),
      ];
      index.prefs.push({ code, name, rings, bbox });
      prefCodeByName.set(name, code);
    }
    // 🗾 市区町村コード → 都道府県コード (municipalities)
    const muniRoot = data.municipalities as {
      municipalities?: Record<string, { prefCode?: unknown }>;
    };
    if (!muniRoot?.municipalities || typeof muniRoot.municipalities !== "object") {
      throw new Error("市区町村マスター (municipalities) の形が想定と違います");
    }
    const prefCodeOfMuni = new Map<string, string>();
    for (const [code, m] of Object.entries(muniRoot.municipalities)) {
      if (typeof m?.prefCode === "string") prefCodeOfMuni.set(code, m.prefCode);
    }
    // 🏙️ 市区町村ポリゴン (municipality-polygons)
    const polyRoot = data.municipalityPolygons as {
      municipalities?: Record<string, { name?: unknown; pref?: unknown; polygons?: unknown }>;
    };
    if (!polyRoot?.municipalities || typeof polyRoot.municipalities !== "object") {
      throw new Error("市区町村ポリゴンマスター (municipality-polygons) の形が想定と違います");
    }
    let muniCount = 0;
    for (const [code, m] of Object.entries(polyRoot.municipalities)) {
      if (typeof m?.name !== "string" || typeof m?.pref !== "string" || !Array.isArray(m?.polygons)) {
        throw new Error(`市区町村ポリゴンの項目の形が想定と違います (${code})`);
      }
      const prefCode = prefCodeOfMuni.get(code) ?? prefCodeByName.get(m.pref);
      if (!prefCode) throw new Error(`市区町村の都道府県が決まりません (${code} ${m.name})`);
      const rings = (m.polygons as number[][][][])
        .map((p) => ringOf(p))
        .filter((r): r is GeoRing => r !== null);
      if (rings.length === 0) continue;
      const bbox: [number, number, number, number] = [
        Math.min(...rings.map((r) => r.bbox[0])),
        Math.min(...rings.map((r) => r.bbox[1])),
        Math.max(...rings.map((r) => r.bbox[2])),
        Math.max(...rings.map((r) => r.bbox[3])),
      ];
      const shape: MuniShape = {
        code,
        name: m.name,
        prefCode,
        prefName: m.pref,
        rings,
        bbox,
      };
      const gx0 = Math.floor(bbox[0] / 0.5);
      const gx1 = Math.floor(bbox[2] / 0.5);
      const gy0 = Math.floor(bbox[1] / 0.5);
      const gy1 = Math.floor(bbox[3] / 0.5);
      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gy = gy0; gy <= gy1; gy++) {
          const key = `${gx},${gy}`;
          const bucket = index.muniBuckets.get(key);
          if (bucket) bucket.push(shape);
          else index.muniBuckets.set(key, [shape]);
        }
      }
      muniCount++;
    }
    if (muniCount === 0) throw new Error("市区町村ポリゴンが1件も読めませんでした");
    return index;
  }

  // 📍 緯度経度の所在を引く (海上・範囲外は null)
  locate(lon: number, lat: number): GeoLocation | null {
    const bucket = this.muniBuckets.get(`${Math.floor(lon / 0.5)},${Math.floor(lat / 0.5)}`) ?? [];
    for (const m of bucket) {
      if (!inBbox(lon, lat, m.bbox)) continue;
      if (m.rings.some((r) => pointInRing(lon, lat, r.ring))) {
        return { prefCode: m.prefCode, prefName: m.prefName, muniCode: m.code, muniName: m.name };
      }
    }
    for (const p of this.prefs) {
      if (!inBbox(lon, lat, p.bbox)) continue;
      if (p.rings.some((r) => pointInRing(lon, lat, r.ring))) {
        return { prefCode: p.code, prefName: p.name, muniCode: null, muniName: null };
      }
    }
    return null;
  }
}

// 🗾 マスターデータの置き場所から地理索引を読み込む (既定は
// パッケージ同梱の data/master/。本ファイルは dist/src/ へ
// ビルドされるため、2階層上がパッケージルート)
export function loadLightningGeoIndex(dir?: string): LightningGeoIndex {
  const baseDir = dir ?? fileURLToPath(new URL("../../data/master", import.meta.url));
  const read = (file: string): unknown =>
    JSON.parse(readFileSync(join(baseDir, file), "utf-8")) as unknown;
  return LightningGeoIndex.fromData({
    prefectures: read("prefectures.json"),
    municipalityPolygons: read("municipality-polygons.json"),
    municipalities: read("municipalities.json"),
  });
}

// ==========================================
// 🗾 集約 (タイル群 → 都道府県単位)
// ==========================================

// 🔢 三次メッシュ (1km) コードを緯度経度から数える (標準
// 地域メッシュの定義式)
export function meshCodeOf(lat: number, lon: number): string {
  const p = Math.floor(lat * 1.5);
  const u = Math.floor(lon) - 100;
  const a = lat * 1.5 - p;
  const q = Math.floor(a * 8);
  const b = lon - Math.floor(lon);
  const v = Math.floor(b * 8);
  const r = Math.floor((a * 8 - q) * 10);
  const s = Math.floor((b * 8 - v) * 10);
  return `${String(p).padStart(2, "0")}${String(u).padStart(2, "0")}${q}${v}${r}${s}`;
}

// 🌍 タイル内ピクセルの中心緯度経度 (Web メルカトル)
function pixelLon(x: number, px: number): number {
  const n = 2 ** LIGHTNING_TILE_ZOOM;
  return ((x + (px + 0.5) / LIGHTNING_TILE_SIZE) / n) * 360 - 180;
}
function pixelLat(y: number, py: number): number {
  const n = 2 ** LIGHTNING_TILE_ZOOM;
  const t = Math.PI - (2 * Math.PI * (y + (py + 0.5) / LIGHTNING_TILE_SIZE)) / n;
  return (Math.atan(Math.sinh(t)) * 180) / Math.PI;
}

// ⚡ 都道府県単位の集約結果 (下書きの材料)
export interface LightningPrefectureActivity {
  prefCode: string;
  prefName: string;
  maxLevel: number;
  municipalities: LightningMunicipality[];
  meshCount: number;
  levelCounts: Record<string, number>;
}

interface MuniAcc {
  code: string;
  name: string;
  maxLevel: number;
  meshes: Map<string, number>;
}

interface PrefAcc {
  prefCode: string;
  prefName: string;
  maxLevel: number;
  meshes: Map<string, number>;
  munis: Map<string, MuniAcc>;
}

// ⚡ 復号済みタイル群を都道府県単位へ集約する。活動ピクセル
// の行ランごとに代表点 (ラン中央のピクセル中心) で所在を
// 引き、メッシュ単位の最大活動度を数える。所在が決まらない
// ラン (海上) は数えない
export function aggregateLightningTiles(
  tiles: readonly DecodedLightningTile[],
  geo: LightningGeoIndex,
): LightningPrefectureActivity[] {
  const prefs = new Map<string, PrefAcc>();
  const accFor = (loc: GeoLocation): PrefAcc => {
    let acc = prefs.get(loc.prefCode);
    if (!acc) {
      acc = { prefCode: loc.prefCode, prefName: loc.prefName, maxLevel: 0, meshes: new Map(), munis: new Map() };
      prefs.set(loc.prefCode, acc);
    }
    return acc;
  };
  for (const tile of tiles) {
    const { width, height, levels } = tile;
    for (let row = 0; row < height; row++) {
      const base = row * width;
      let runStart = 0;
      let current = levels[base];
      for (let col = 1; col <= width; col++) {
        const v = col < width ? levels[base + col] : -1;
        if (v === current) continue;
        if (current > 0) {
          const mid = (runStart + col - 1) / 2;
          const lon = pixelLon(tile.x, mid);
          const lat = pixelLat(tile.y, row);
          const loc = geo.locate(lon, lat);
          if (loc) {
            const acc = accFor(loc);
            const mesh = meshCodeOf(lat, lon);
            const prevMesh = acc.meshes.get(mesh) ?? 0;
            if (current > prevMesh) acc.meshes.set(mesh, current);
            if (current > acc.maxLevel) acc.maxLevel = current;
            if (loc.muniCode && loc.muniName) {
              let muni = acc.munis.get(loc.muniCode);
              if (!muni) {
                muni = { code: loc.muniCode, name: loc.muniName, maxLevel: 0, meshes: new Map() };
                acc.munis.set(loc.muniCode, muni);
              }
              const prevMuniMesh = muni.meshes.get(mesh) ?? 0;
              if (current > prevMuniMesh) muni.meshes.set(mesh, current);
              if (current > muni.maxLevel) muni.maxLevel = current;
            }
          }
        }
        runStart = col;
        current = v;
      }
    }
  }
  return [...prefs.values()]
    .sort((a, b) => (a.prefCode < b.prefCode ? -1 : 1))
    .map((acc) => {
      const levelCounts: Record<string, number> = {};
      for (const level of acc.meshes.values()) {
        const key = String(level);
        levelCounts[key] = (levelCounts[key] ?? 0) + 1;
      }
      return {
        prefCode: acc.prefCode,
        prefName: acc.prefName,
        maxLevel: acc.maxLevel,
        municipalities: [...acc.munis.values()]
          .sort((a, b) => b.maxLevel - a.maxLevel || (a.code < b.code ? -1 : 1))
          .map((m) => ({ code: m.code, name: m.name, maxLevel: m.maxLevel, meshCount: m.meshes.size })),
        meshCount: acc.meshes.size,
        levelCounts,
      };
    });
}

// ⚡ 集約結果とフレーム時刻から下書きを作る
export function toLightningDrafts(
  activities: readonly LightningPrefectureActivity[],
  frame: LightningFrame,
): LightningDraft[] {
  return activities.map((a) => ({
    kind: "lightning",
    key: `lightning:${a.prefCode}`,
    prefCode: a.prefCode,
    prefName: a.prefName,
    maxLevel: a.maxLevel,
    maxLevelName: LIGHTNING_LEVEL_NAMES[a.maxLevel] ?? "",
    municipalities: a.municipalities,
    meshCount: a.meshCount,
    levelCounts: a.levelCounts,
    baseTime: frame.baseTimeIso,
    validTime: frame.validTimeIso,
    forecast: false,
    released: false,
    time: frame.validTimeIso,
    sourceUrl: LIGHTNING_SOURCE_URL,
  }));
}
