// ==========================================
// ⚡ 雷活動度 (気象庁 雷ナウキャスト) のイベント型
// ==========================================
// 📌 ハブの types.ts から分離 (判断記録 36 の種別)。封筒
// (A2sEventBase) は aegis-lib-core が正で、本ファイルは雷
// 固有の形だけを持つ
import type { A2sEventBase } from "aegis-lib-core";

// 📌 気象庁の高解像度降水ナウキャストと同基盤 (jmatile) で配信
// される雷ナウキャスト (要素 thns) のタイルを読み、色 → 活動度
// (1〜4) へ復号して都道府県単位へ集約する (判断記録 36)。
// 電文ストリームではないため作法は有効集合型: 都道府県を1件
// とし、健全に取得できた巡回で県内の活動が無くなれば解除
// として閉じる。取得・復号に失敗した巡回は「活動なし」と
// 誤読しない (前回状態を保持)。予報フレーム (10〜60分先) は
// 取り込まず、実況 (解析) フレームだけを対象とする

// ⚡ 雷の活動度 (気象庁雷ナウキャストの階級)。0 は活動なし
// (解除イベントでのみ使う)
export type LightningLevel = 0 | 1 | 2 | 3 | 4;

// 🏙️ 市区町村単位の内訳 (活動がある市区町村だけ)
export interface LightningMunicipality {
  // 🗾 市区町村コード (JIS X 0402 の5桁)
  code: string;
  // 🗾 市区町村名
  name: string;
  // ⚡ その市区町村の最大活動度 (1〜4)
  maxLevel: number;
  // 🔢 活動のある1kmメッシュの数 (メッシュ代表点の所在判定)
  meshCount: number;
}

export interface LightningEvent extends A2sEventBase {
  kind: "lightning";
  // 📍 都道府県コード (JIS X 0401 の2桁)
  prefCode: string;
  // 📍 都道府県名
  prefName: string;
  // ⚡ 県内の最大活動度 (1〜4。解除イベントでは 0)
  maxLevel: number;
  // ⚡ 最大活動度の表示名 (例「雷あり」。解除イベントでは「活動なし」)
  maxLevelName: string;
  // 🏙️ 活動のある市区町村 (最大活動度の降順・コード順)
  municipalities: LightningMunicipality[];
  // 🔢 県内の活動メッシュ総数 (1kmメッシュ、重複なし)
  meshCount: number;
  // 🔢 活動度ごとのメッシュ数 (キー "1"〜"4"。0件の階級は持たない)
  levelCounts: Record<string, number>;
  // 🕐 解析時刻 (ISO 8601。実況フレームでは baseTime と一致)
  baseTime: string;
  // 🕐 対象時刻 (ISO 8601)
  validTime: string;
  // 🔮 予報フレームかどうか (取り込みは実況のみのため常に false)
  forecast: boolean;
  // ⚡ 解除イベント (配信専用で保存されない) かどうか
  released: boolean;
  // 🕐 代表時刻 (= validTime)
  time: string;
  // 🌐 出典 (気象庁 雷活動度) の URL
  sourceUrl: string;
}

export type LightningDraft = Omit<LightningEvent, "id" | "source" | "sources" | "receivedAt" | "updatedAt">;
