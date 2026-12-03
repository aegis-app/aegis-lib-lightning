// ==========================================
// 🧪 テスト: 雷活動度の変換 (対象時刻・PNG復号・集約)
// ==========================================
// 📌 フィクスチャは 2026-12-03 06:20 JST の実況フレーム
// (basetime 20261202212000 UTC) の実物:
// - lightning-targettimes-n3.json: 対象時刻一覧そのまま
// - lightning-tile-*.png: 実タイル (219-101 は活動度1・2、
//   229-99 は活動度1〜3、empty は活動なしタイルの RGBA 形式)
// 集約の期待値は、同じ実タイル群を独立実装 (Python) で集約
// した結果と一致させてある
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  aggregateLightningTiles,
  decodeLightningTile,
  loadLightningGeoIndex,
  meshCodeOf,
  parseLightningTargetTimes,
  toLightningDrafts,
  type DecodedLightningTile,
} from "../src/convert.js";

function fixtureText(name: string): string {
  return readFileSync(new URL(`../../tests/fixtures/lightning/${name}`, import.meta.url), "utf-8");
}
function fixtureBuf(name: string): Buffer {
  return readFileSync(new URL(`../../tests/fixtures/lightning/${name}`, import.meta.url));
}

test("対象時刻: 実フィクスチャから thns の最新実況フレームを選ぶ", () => {
  const parsed = parseLightningTargetTimes(fixtureText("lightning-targettimes-n3.json"));
  assert.ok(parsed.ok);
  assert.equal(parsed.value.baseTime, "20261202212000");
  assert.equal(parsed.value.validTime, "20261202212000");
  assert.equal(parsed.value.validTimeIso, "2026-12-02T21:20:00.000Z");
});

test("対象時刻: 形が壊れていれば解釈健全性の失敗にする", () => {
  assert.equal(parseLightningTargetTimes("not json").ok, false);
  assert.equal(parseLightningTargetTimes("{}").ok, false);
  assert.equal(parseLightningTargetTimes("[]").ok, false);
  // thns を含まない一覧 (降水系 N1 の形) は実況フレームなしとして失敗
  const noThns = JSON.stringify([
    { basetime: "20261202212000", validtime: "20261202212000", elements: ["hrpns", "hrpns_nd"] },
  ]);
  assert.equal(parseLightningTargetTimes(noThns).ok, false);
  // 項目の形が違うものは黙って読み飛ばさない
  const broken = JSON.stringify([{ basetime: "20261202212000", validtime: "20261202212000" }]);
  assert.equal(parseLightningTargetTimes(broken).ok, false);
  // 予報フレームだけでは実況にならない
  const forecastOnly = JSON.stringify([
    { basetime: "20261202212000", validtime: "20261202213000", elements: ["thns"] },
  ]);
  assert.equal(parseLightningTargetTimes(forecastOnly).ok, false);
});

test("PNG復号: 実タイル (パレット形式) の色が活動度になる", () => {
  const t219 = decodeLightningTile(fixtureBuf("lightning-tile-219-101.png"), 219, 101);
  assert.ok(t219.ok);
  const counts = new Map<number, number>();
  for (const lv of t219.value.levels) counts.set(lv, (counts.get(lv) ?? 0) + 1);
  assert.equal(counts.get(1), 38968);
  assert.equal(counts.get(2), 2767);
  assert.equal(counts.get(3) ?? 0, 0);
  assert.equal(counts.get(4) ?? 0, 0);

  const t229 = decodeLightningTile(fixtureBuf("lightning-tile-229-99.png"), 229, 99);
  assert.ok(t229.ok);
  const counts229 = new Map<number, number>();
  for (const lv of t229.value.levels) counts229.set(lv, (counts229.get(lv) ?? 0) + 1);
  assert.equal(counts229.get(1), 18321);
  assert.equal(counts229.get(2), 1872);
  assert.equal(counts229.get(3), 199);
});

test("PNG復号: 活動なしタイル (RGBA 全透明) は全て 0", () => {
  const empty = decodeLightningTile(fixtureBuf("lightning-tile-empty.png"), 231, 107);
  assert.ok(empty.ok);
  assert.ok(empty.value.levels.every((lv) => lv === 0));
});

test("PNG復号: 未知の色・壊れたデータは解釈健全性の失敗にする", () => {
  // パレットの1色 (活動度1の黄) を未知の色へ差し替えた実タイル
  const patched = Buffer.from(fixtureBuf("lightning-tile-219-101.png"));
  const plteAt = patched.indexOf("PLTE");
  assert.ok(plteAt > 0);
  // PLTE の3色目 (index 2 = 活動度1) を (1,2,3) に変える
  patched[plteAt + 4 + 6] = 1;
  patched[plteAt + 4 + 7] = 2;
  patched[plteAt + 4 + 8] = 3;
  const decoded = decodeLightningTile(patched, 219, 101);
  assert.equal(decoded.ok, false);
  // PNG でないデータ
  assert.equal(decodeLightningTile(Buffer.from("not a png"), 0, 0).ok, false);
  assert.equal(decodeLightningTile(Buffer.alloc(0), 0, 0).ok, false);
});

test("メッシュコード: 東京駅の三次メッシュは 53394611", () => {
  assert.equal(meshCodeOf(35.6812, 139.7671), "53394611");
});

test("集約: 実タイル3枚から都道府県単位の活動が立つ", () => {
  const geo = loadLightningGeoIndex();
  const tiles: DecodedLightningTile[] = [];
  for (const [name, x, y] of [
    ["lightning-tile-219-101.png", 219, 101],
    ["lightning-tile-221-102.png", 221, 102],
    ["lightning-tile-222-102.png", 222, 102],
  ] as const) {
    const d = decodeLightningTile(fixtureBuf(name), x, y);
    assert.ok(d.ok);
    tiles.push(d.value);
  }
  const acts = aggregateLightningTiles(tiles, geo);
  const byPref = new Map(acts.map((a) => [a.prefCode, a]));
  assert.deepEqual([...byPref.keys()].sort(), ["34", "35", "38", "42", "44"]);

  const yamaguchi = byPref.get("35")!;
  assert.equal(yamaguchi.prefName, "山口県");
  assert.equal(yamaguchi.maxLevel, 1);
  assert.equal(yamaguchi.meshCount, 19);
  assert.deepEqual(yamaguchi.levelCounts, { "1": 19 });
  const yamaguchiMunis = new Map(yamaguchi.municipalities.map((m) => [m.name, m.meshCount]));
  assert.equal(yamaguchiMunis.get("宇部市"), 16);
  assert.equal(yamaguchiMunis.get("山口市"), 2);
  assert.equal(yamaguchiMunis.get("山陽小野田市"), 2);

  const oita = byPref.get("44")!;
  assert.equal(oita.meshCount, 14);
  const hiroshima = byPref.get("34")!;
  assert.equal(hiroshima.meshCount, 17);
  assert.equal(hiroshima.municipalities[0].name, "呉市");
  const ehime = byPref.get("38")!;
  assert.equal(ehime.meshCount, 2);
  assert.equal(ehime.municipalities[0].name, "松山市");
  const nagasaki = byPref.get("42")!;
  assert.equal(nagasaki.meshCount, 1);
  assert.equal(nagasaki.municipalities[0].name, "対馬市");
});

test("集約: 合成タイルの活動度4ブロックが市区町村の最大活動度になる", () => {
  const geo = loadLightningGeoIndex();
  // 松山市の中心 (33.839, 132.765) を含むタイルは (222, 102)。
  // そのピクセル付近に活動度4のブロックを置く
  const levels = new Uint8Array(256 * 256);
  for (let row = 100; row < 110; row++) {
    for (let col = 105; col < 115; col++) levels[row * 256 + col] = 4;
  }
  const acts = aggregateLightningTiles(
    [{ x: 222, y: 102, width: 256, height: 256, levels }],
    geo,
  );
  assert.equal(acts.length, 1);
  assert.equal(acts[0].prefCode, "38");
  assert.equal(acts[0].maxLevel, 4);
  assert.equal(acts[0].municipalities[0].name, "松山市");
  assert.equal(acts[0].municipalities[0].maxLevel, 4);
  assert.ok(acts[0].meshCount > 0);
  assert.deepEqual(Object.keys(acts[0].levelCounts), ["4"]);
});

test("集約: 活動のないタイル群は空 (静穏は健全な空)", () => {
  const geo = loadLightningGeoIndex();
  const empty = decodeLightningTile(fixtureBuf("lightning-tile-empty.png"), 231, 107);
  assert.ok(empty.ok);
  assert.deepEqual(aggregateLightningTiles([empty.value], geo), []);
});

test("下書き: キー・活動度名・時刻がフレームから決まる", () => {
  const frame = {
    baseTime: "20261202212000",
    validTime: "20261202212000",
    baseTimeIso: "2026-12-02T21:20:00.000Z",
    validTimeIso: "2026-12-02T21:20:00.000Z",
  };
  const drafts = toLightningDrafts(
    [
      {
        prefCode: "35",
        prefName: "山口県",
        maxLevel: 2,
        municipalities: [{ code: "35202", name: "宇部市", maxLevel: 2, meshCount: 3 }],
        meshCount: 3,
        levelCounts: { "2": 3 },
      },
    ],
    frame,
  );
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].kind, "lightning");
  assert.equal(drafts[0].key, "lightning:35");
  assert.equal(drafts[0].maxLevelName, "雷あり");
  assert.equal(drafts[0].validTime, "2026-12-02T21:20:00.000Z");
  assert.equal(drafts[0].time, "2026-12-02T21:20:00.000Z");
  assert.equal(drafts[0].forecast, false);
  assert.equal(drafts[0].released, false);
});
