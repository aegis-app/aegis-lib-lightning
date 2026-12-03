// ==========================================
// 🧪 テスト: 雷活動度ソース (巡回・失敗分離・フレーム再利用)
// ==========================================
// 📌 取得関数は URL → 応答のスタブに差し替え、実フィクスチャ
// (2026-12-03 06:20 JST の実況フレーム) で作法を検証する:
// - 活動のある巡回: 実タイル3枚 + 残りは活動なしタイルで、
//   5県の下書きが立つ (期待値は convert の集約テストと同一)
// - 静穏な巡回: 全タイル活動なしでもスコープは健全 (下書き
//   ゼロが「活動なし」の確定情報)
// - 失敗分離: 対象時刻・タイルのいずれが壊れてもスコープ
//   全体を落とし、前回状態を保持させる (活動の消失と誤読
//   させない)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { LIGHTNING_TARGET_TIMES_URL, loadLightningGeoIndex } from "../src/convert.js";
import { LightningSource } from "../src/source.js";

function fixtureText(name: string): string {
  return readFileSync(new URL(`../../tests/fixtures/lightning/${name}`, import.meta.url), "utf-8");
}
function fixtureBuf(name: string): Buffer {
  return readFileSync(new URL(`../../tests/fixtures/lightning/${name}`, import.meta.url));
}

const ACTIVE_TILES = new Map<string, string>([
  ["219/101", "lightning-tile-219-101.png"],
  ["221/102", "lightning-tile-221-102.png"],
  ["222/102", "lightning-tile-222-102.png"],
]);

interface StubState {
  targetTimes: string | Error;
  tileError: Error | null;
  tileOverride: Map<string, Buffer>;
  // 🌤️ 実タイルの活動を出すかどうか (false は全国静穏の巡回)
  active: boolean;
  binaryCalls: number;
}

function makeSource(state: StubState): LightningSource {
  return new LightningSource({
    geoIndex: loadLightningGeoIndex(),
    fetchText: async (url: string): Promise<string> => {
      assert.equal(url, LIGHTNING_TARGET_TIMES_URL);
      if (state.targetTimes instanceof Error) throw state.targetTimes;
      return state.targetTimes;
    },
    fetchBinary: async (url: string): Promise<Buffer> => {
      state.binaryCalls++;
      if (state.tileError) throw state.tileError;
      const m = /\/thns\/8\/(\d+)\/(\d+)\.png$/.exec(url);
      assert.ok(m, `unexpected tile url: ${url}`);
      const key = `${m[1]}/${m[2]}`;
      const override = state.tileOverride.get(key);
      if (override) return override;
      const fixture = state.active ? ACTIVE_TILES.get(key) : undefined;
      return fixtureBuf(fixture ?? "lightning-tile-empty.png");
    },
  });
}

function baseState(): StubState {
  return {
    targetTimes: fixtureText("lightning-targettimes-n3.json"),
    tileError: null,
    tileOverride: new Map(),
    active: true,
    binaryCalls: 0,
  };
}

test("活動のある巡回: 5県の下書きとスコープが返る", async () => {
  const state = baseState();
  const snap = await makeSource(state).fetchSnapshots();
  assert.deepEqual(snap.fetchedScopes, ["jma-nowcast"]);
  assert.deepEqual(snap.failures, []);
  assert.deepEqual(
    snap.drafts.map((d) => d.prefCode),
    ["34", "35", "38", "42", "44"],
  );
  const yamaguchi = snap.drafts.find((d) => d.prefCode === "35")!;
  assert.equal(yamaguchi.key, "lightning:35");
  assert.equal(yamaguchi.maxLevel, 1);
  assert.equal(yamaguchi.meshCount, 19);
  assert.equal(yamaguchi.validTime, "2026-12-02T21:20:00.000Z");
  assert.ok(state.binaryCalls > 200); // 対象タイル全域 (245枚) を読む
});

test("静穏な巡回: 下書きゼロでもスコープは健全", async () => {
  const state = baseState();
  state.active = false;
  const snap = await makeSource(state).fetchSnapshots();
  assert.deepEqual(snap.fetchedScopes, ["jma-nowcast"]);
  assert.deepEqual(snap.failures, []);
  assert.deepEqual(snap.drafts, []);
});

test("対象時刻が壊れていればスコープ全体を落とす", async () => {
  const state = baseState();
  state.targetTimes = "not json";
  const snap = await makeSource(state).fetchSnapshots();
  assert.deepEqual(snap.fetchedScopes, []);
  assert.equal(snap.failures.length, 1);
  assert.equal(snap.failures[0].scope, "jma-nowcast");
  assert.deepEqual(snap.drafts, []);
});

test("タイルの取得失敗はスコープ全体を落とす (部分的な活動なしと読まない)", async () => {
  const state = baseState();
  state.tileError = new Error("network down");
  const snap = await makeSource(state).fetchSnapshots();
  assert.deepEqual(snap.fetchedScopes, []);
  assert.equal(snap.failures.length, 1);
  assert.deepEqual(snap.drafts, []);
});

test("未知の色のタイルはスコープ全体を落とす (形式変更の番人)", async () => {
  const state = baseState();
  const patched = Buffer.from(fixtureBuf("lightning-tile-219-101.png"));
  const plteAt = patched.indexOf("PLTE");
  patched[plteAt + 4 + 6] = 1;
  patched[plteAt + 4 + 7] = 2;
  patched[plteAt + 4 + 8] = 3;
  state.tileOverride.set("219/101", patched);
  const snap = await makeSource(state).fetchSnapshots();
  assert.deepEqual(snap.fetchedScopes, []);
  assert.equal(snap.failures.length, 1);
});

test("同じ実況フレームの再巡回ではタイルを取り直さない", async () => {
  const state = baseState();
  const source = makeSource(state);
  const first = await source.fetchSnapshots();
  const callsAfterFirst = state.binaryCalls;
  assert.ok(callsAfterFirst > 0);
  const second = await source.fetchSnapshots();
  assert.equal(state.binaryCalls, callsAfterFirst);
  assert.deepEqual(second.drafts, first.drafts);
  assert.deepEqual(second.fetchedScopes, ["jma-nowcast"]);
});
