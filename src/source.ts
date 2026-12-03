// ==========================================
// ⚡ 雷活動度 (気象庁 雷ナウキャスト) の取り込み
// ==========================================
// 📌 気象庁の雷ナウキャスト (要素 thns) の実況フレームを
// 巡回し、タイルを復号・集約して都道府県単位の下書きを
// 作る (判断記録 36)。変換と集約は convert/lightning.ts が
// 担い、本ファイルは巡回と失敗分離を行う。
// 📌 作法は有効集合型 (停電情報・通信障害情報と同じ):
// - スコープは全国を1つ ("jma-nowcast") とする。タイル群は
//   1フレームを一体として読むため、部分的な取得・復号の
//   失敗を「その地域だけ活動なし」とは読まず、巡回全体を
//   失敗として fetchedScopes から外す (ストア側が前回状態
//   を保持し、活動の消失と誤読しない)
// - 健全に読めた巡回で活動が無い県は、下書きが無いこと
//   自体が「活動なし」の確定情報になり、ストア側が解除
//   として閉じる
// 📌 フレームは10分ごとに更新される。対象時刻一覧で前回と
// 同じ実況フレームなら、タイルの再取得をせず前回の下書き
// をそのまま返す (気象庁への負荷と、自前回線の輻輳回避)
import { USER_AGENT } from "aegis-lib-core";
import {
  LIGHTNING_TARGET_TIMES_URL,
  aggregateLightningTiles,
  decodeLightningTile,
  lightningTileCoords,
  lightningTileUrl,
  loadLightningGeoIndex,
  parseLightningTargetTimes,
  toLightningDrafts,
  type DecodedLightningTile,
  type LightningGeoIndex,
} from "./convert.js";
import type { LightningDraft } from "./types.js";

// ⚡ スコープ (全国を1つ。store の applyLightningSnapshot と対応)
export const LIGHTNING_SCOPE = "jma-nowcast";

// 🌐 取得の既定実装 (User-Agent + 15秒タイムアウト)
async function fetchTextDefault(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`気象庁が ${res.status} を返しました (${url})`);
  return res.text();
}

async function fetchBinaryDefault(url: string): Promise<Buffer> {
  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`気象庁が ${res.status} を返しました (${url})`);
  return Buffer.from(await res.arrayBuffer());
}

export interface LightningFetchOptions {
  fetchText?: (url: string) => Promise<string>;
  fetchBinary?: (url: string) => Promise<Buffer>;
  // 🗾 地理索引の差し替え (テスト用。未指定ならマスター
  // データから遅延生成して使い回す)
  geoIndex?: LightningGeoIndex;
  // 🔄 タイル取得の同時実行数
  concurrency?: number;
}

// ⚠️ スコープ単位の失敗 (ストアは前回状態を保持する)
export interface LightningFailure {
  scope: string;
  message: string;
}

export interface LightningSnapshots {
  drafts: LightningDraft[];
  fetchedScopes: string[];
  failures: LightningFailure[];
}

export class LightningSource {
  private readonly fetchText: (url: string) => Promise<string>;
  private readonly fetchBinary: (url: string) => Promise<Buffer>;
  private readonly concurrency: number;
  private geoIndex: LightningGeoIndex | null;
  // 🕐 前回処理した実況フレームと、その下書き (同じフレーム
  // の再巡回ではタイルを取り直さない)
  private lastValidTime: string | null = null;
  private lastDrafts: LightningDraft[] = [];

  constructor(options: LightningFetchOptions = {}) {
    this.fetchText = options.fetchText ?? fetchTextDefault;
    this.fetchBinary = options.fetchBinary ?? fetchBinaryDefault;
    this.concurrency = options.concurrency ?? 12;
    this.geoIndex = options.geoIndex ?? null;
  }

  // 🔄 対象時刻一覧 → 実況フレームのタイル群 → 集約、の
  // 1巡回分。失敗はスコープ全体の失敗として分離する
  async fetchSnapshots(): Promise<LightningSnapshots> {
    try {
      const drafts = await this.fetchDrafts();
      return { drafts, fetchedScopes: [LIGHTNING_SCOPE], failures: [] };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        drafts: [],
        fetchedScopes: [],
        failures: [{ scope: LIGHTNING_SCOPE, message }],
      };
    }
  }

  private async fetchDrafts(): Promise<LightningDraft[]> {
    const text = await this.fetchText(LIGHTNING_TARGET_TIMES_URL);
    const parsed = parseLightningTargetTimes(text);
    if (!parsed.ok) throw new Error(`雷活動度の対象時刻一覧を解釈できませんでした: ${parsed.reason}`);
    const frame = parsed.value;
    // 🕐 同じ実況フレームなら前回の下書きを使い回す
    if (frame.validTime === this.lastValidTime) return this.lastDrafts;
    const geo = (this.geoIndex ??= loadLightningGeoIndex());
    const coords = lightningTileCoords();
    const tiles: DecodedLightningTile[] = [];
    let cursor = 0;
    const workers = Array.from(
      { length: Math.min(this.concurrency, coords.length) },
      async (): Promise<void> => {
        while (cursor < coords.length) {
          const coord = coords[cursor++];
          const url = lightningTileUrl(frame.baseTime, frame.validTime, coord.x, coord.y);
          const buf = await this.fetchBinary(url);
          const decoded = decodeLightningTile(buf, coord.x, coord.y);
          if (!decoded.ok) {
            throw new Error(
              `雷活動度のタイル (${coord.x}/${coord.y}) を復号できませんでした: ${decoded.reason}`,
            );
          }
          tiles.push(decoded.value);
        }
      },
    );
    await Promise.all(workers);
    const drafts = toLightningDrafts(aggregateLightningTiles(tiles, geo), frame);
    this.lastValidTime = frame.validTime;
    this.lastDrafts = drafts;
    return drafts;
  }
}

// ⚡ 既定インスタンスでの取得 (ハブの既定取得関数)
let defaultSource: LightningSource | null = null;
export function fetchLightningSnapshots(): Promise<LightningSnapshots> {
  defaultSource ??= new LightningSource();
  return defaultSource.fetchSnapshots();
}
