# aegis-lib-lightning

雷活動度 (気象庁 雷ナウキャスト) の取り込みライブラリ。
Aegis ハブ (aegis-alert-system) の `src/sources/lightning.ts` /
`src/convert/lightning.ts` から分離した種別ライブラリ (判断記録 36 の種別)。

- 変換 (`convert`): 対象時刻一覧 (targetTimes_N3.json) から thns の
  最新実況フレームを選び、PNG タイルを手書きデコーダ (Node 標準の
  zlib のみ) で復号して色 → 活動度 (1〜4) へ変換する。パレットの
  未知色・想定外の形式は解釈健全性の失敗として返す。復号したタイル群は
  市区町村ポリゴン (同梱のマスターデータ `data/master/`) へ突き合わせて
  都道府県単位へ集約する
- 巡回 (`source`): `LightningSource#fetchSnapshots()` が都道府県単位の
  下書き (LightningDraft) を返す。スコープは全国1つ ("jma-nowcast")
  で、タイルの取得・復号が1枚でも失敗すれば巡回全体を失敗として
  分離する (部分的な失敗を「その地域だけ活動なし」と誤読しない)。
  同じ実況フレームの再巡回ではタイルを取り直さない
- 型 (`types`): `LightningEvent` / `LightningDraft` / `LightningLevel` /
  `LightningMunicipality` (封筒 `A2sEventBase` は aegis-lib-core が正)
- 同梱マスター (`data/master/`): 市区町村の代表点・境界ポリゴンと
  都道府県界ポリゴン (市区町村 1,898 件・都道府県 47 件)。典拠は
  国土数値情報 (行政区域データ) N03-2024 (国土交通省、国土数値情報
  ダウンロードサービス https://nlftp.mlit.go.jp/ksj/) であり、
  「国土数値情報（行政区域データ）N03-2024」（国土交通省）をもとに
  加工して作成したもの (市区町村ポリゴンの Douglas-Peucker 簡略化
  等を含む。生成手順は Aegis ハブ aegis-alert-system の
  `scripts/generate-municipalities.mjs` 等が正)

依存: `aegis-lib-core` (User-Agent)

Python 版: 兄弟リポジトリ `aegis-lib-lightning-py` (同じフィクスチャを
契約として、出力の一致を契約テストで固定している。二言語方針は
`https://github.com/aegis-app/aegis-lib-core/blob/main/SPLIT-PLAN.md` 参照)

## 使い方

```ts
import { LightningSource } from "aegis-lib-lightning";

const snapshots = await new LightningSource().fetchSnapshots();
for (const draft of snapshots.drafts) {
  console.log(draft.prefName, draft.maxLevelName, draft.meshCount);
}
```

```python
# Python 版 (aegis-lib-lightning-py)
from aegis_lib_lightning import LightningSource

snapshots = LightningSource().fetch_snapshots()
for draft in snapshots.drafts:
    print(draft.pref_name, draft.max_level_name, draft.mesh_count)
```

## テスト

```sh
npm test   # tsc ビルド + node --test (16件、実フィクスチャ使用)
```
