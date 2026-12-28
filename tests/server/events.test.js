"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { EventStore, emptyCounts } = require("../../server/events.js");
const { tempDir } = require("./helpers.js");

const fileIn = (t) => path.join(tempDir(t), "events.json");
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("빈 집계표: 페이지 8개 × 종류 2개", () => {
  const counts = emptyCounts();
  assert.equal(Object.keys(counts).length, 16);
  assert.ok(Object.values(counts).every((n) => n === 0));
});

test("파일이 없으면 0 에서 시작", async (t) => {
  const store = await new EventStore({ file: fileIn(t) }).load();
  assert.deepEqual(store.snapshot().total, { call: 0, kakao: 0 });
  assert.equal(store.snapshot().updatedAt, null);
  await store.close();
});

test("기록하면 숫자가 오르고 파일에 저장된다", async (t) => {
  const file = fileIn(t);
  const store = await new EventStore({ file, now: () => Date.UTC(2026, 0, 2, 3, 4, 5) }).load();
  assert.equal(store.record({ type: "call", page: "index" }), true);
  assert.equal(store.record({ type: "call", page: "index" }), true);
  assert.equal(store.record({ type: "kakao", page: "trash-house" }), true);
  const snap = store.snapshot();
  assert.deepEqual(snap.total, { call: 2, kakao: 1 });
  assert.deepEqual(snap.pages.index, { call: 2, kakao: 0 });
  assert.deepEqual(snap.pages["trash-house"], { call: 0, kakao: 1 });
  assert.equal(snap.updatedAt, "2026-01-02T03:04:05.000Z");
  await store.flush();
  const saved = read(file);
  assert.equal(saved.counts["index:call"], 2);
  assert.equal(saved.counts["trash-house:kakao"], 1);
  assert.equal(saved.updatedAt, "2026-01-02T03:04:05.000Z");
  assert.equal(fs.existsSync(file + ".tmp"), false);
  await store.close();
});

test("받을 수 없는 값은 기록하지 않는다", async (t) => {
  const store = await new EventStore({ file: fileIn(t) }).load();
  for (const bad of [null, {}, { type: "x", page: "index" }, { type: "call", page: "nope" }, "call"]) assert.equal(store.record(bad), false);
  assert.deepEqual(store.snapshot().total, { call: 0, kakao: 0 });
  assert.equal(store.dirty, false);
  await store.close();
});

test("저장해 둔 파일을 다시 읽어 이어서 센다", async (t) => {
  const file = fileIn(t);
  const a = await new EventStore({ file }).load();
  a.record({ type: "call", page: "about" });
  await a.close();
  const b = await new EventStore({ file }).load();
  assert.equal(b.snapshot().pages.about.call, 1);
  assert.equal(typeof b.snapshot().updatedAt, "string");
  b.record({ type: "call", page: "about" });
  await b.close();
  assert.equal(read(file).counts["about:call"], 2);
});

test("파일 속 이상한 숫자와 모르는 항목은 버린다", async (t) => {
  const file = fileIn(t);
  fs.writeFileSync(file, JSON.stringify({ updatedAt: 5, counts: { "index:call": 7, "index:kakao": -1, "about:call": 1.5, "about:kakao": "9", "hack:call": 99, "trash-house:call": Number.MAX_SAFE_INTEGER + 2 } }));
  const store = await new EventStore({ file }).load();
  const snap = store.snapshot();
  assert.deepEqual(snap.pages.index, { call: 7, kakao: 0 });
  assert.deepEqual(snap.pages.about, { call: 0, kakao: 0 });
  assert.equal(snap.pages["trash-house"].call, 0);
  assert.equal(snap.updatedAt, null);
  assert.equal(Object.keys(store.counts).length, 16);
  await store.close();
});

test("깨진 파일은 따로 보관하고 0 에서 시작", async (t) => {
  for (const text of ["{ not json", "null", "[1,2]", '"text"', '{"counts":null}', '{"counts":"x"}', "{}"]) {
    const file = fileIn(t);
    fs.writeFileSync(file, text);
    const store = await new EventStore({ file, now: () => 42 }).load();
    assert.deepEqual(store.snapshot().total, { call: 0, kakao: 0 }, text);
    assert.equal(fs.existsSync(file), false, text);
    assert.equal(fs.readFileSync(`${file}.corrupt-42`, "utf8"), text);
    await store.close();
  }
});

test("읽기 오류(없는 파일 말고)는 그대로 알린다", async () => {
  const fake = { readFile: async () => { throw Object.assign(new Error("거부"), { code: "EACCES" }); } };
  await assert.rejects(new EventStore({ file: "x", fs: fake }).load(), /거부/);
});

test("정해 둔 시간이 지나면 스스로 저장한다(여러 번 눌러도 예약은 한 번)", async (t) => {
  const file = fileIn(t);
  const store = await new EventStore({ file, flushMs: 10 }).load();
  store.record({ type: "call", page: "index" });
  const timer = store.timer;
  store.record({ type: "call", page: "index" });
  assert.equal(store.timer, timer);
  await wait(60);
  await store.chain;
  assert.equal(read(file).counts["index:call"], 2);
  assert.equal(store.timer, null);
  await store.close();
});

test("바뀐 것이 없으면 파일을 쓰지 않는다", async (t) => {
  let writes = 0;
  const fake = { writeFile: async () => { writes += 1; }, rename: async () => {} };
  const store = new EventStore({ file: fileIn(t), fs: fake });
  await store.flush();
  assert.equal(writes, 0);
  store.record({ type: "call", page: "index" });
  await Promise.all([store.flush(), store.flush(), store.flush()]);
  assert.equal(writes, 1);
  await store.close();
});

test("이름 바꾸기가 잠깐 막히면 다시 시도해 저장한다", async (t) => {
  for (const code of ["EPERM", "EBUSY", "EACCES"]) {
    let attempts = 0;
    const fake = {
      writeFile: async () => {},
      rename: async () => { attempts += 1; if (attempts < 3) throw Object.assign(new Error(code), { code }); },
    };
    const store = new EventStore({ file: fileIn(t), fs: fake, retryMs: 1 });
    store.record({ type: "call", page: "index" });
    await store.flush();
    assert.equal(attempts, 3, code);
    assert.equal(store.lastError, null);
    assert.equal(store.dirty, false);
    await store.close();
  }
});

test("계속 막히면 포기하되 숫자는 남겨 두고 다음에 다시 저장한다", async (t) => {
  const file = fileIn(t);
  let blocked = true;
  let attempts = 0;
  const real = fs.promises;
  const fake = {
    writeFile: (...a) => real.writeFile(...a),
    rename: async (...a) => { attempts += 1; if (blocked) throw Object.assign(new Error("잠김"), { code: "EBUSY" }); return real.rename(...a); },
  };
  const store = new EventStore({ file, fs: fake, retries: 2, retryMs: 1 });
  store.record({ type: "kakao", page: "about" });
  await store.flush();
  assert.equal(attempts, 3); // 처음 1번 + 다시 2번
  assert.equal(store.lastError.code, "EBUSY");
  assert.equal(store.dirty, true);
  assert.equal(store.snapshot().total.kakao, 1);
  blocked = false;
  await store.flush();
  assert.equal(store.lastError, null);
  assert.equal(read(file).counts["about:kakao"], 1);
  await store.close();
});

test("다시 시도할 수 없는 오류와 쓰기 오류도 서버를 멈추지 않는다", async (t) => {
  const store1 = new EventStore({ file: fileIn(t), fs: { writeFile: async () => {}, rename: async () => { throw Object.assign(new Error("공간 없음"), { code: "ENOSPC" }); } } });
  store1.record({ type: "call", page: "index" });
  await store1.flush();
  assert.equal(store1.lastError.code, "ENOSPC");
  const store2 = new EventStore({ file: fileIn(t), fs: { writeFile: async () => { throw new Error("쓰기 실패"); }, rename: async () => assert.fail() } });
  store2.record({ type: "call", page: "index" });
  await store2.flush();
  assert.equal(store2.lastError.message, "쓰기 실패");
  assert.equal(store2.dirty, true);
});

test("닫으면 남은 기록을 저장하고 더 받지 않는다", async (t) => {
  const file = fileIn(t);
  const store = await new EventStore({ file, flushMs: 60000 }).load();
  store.record({ type: "call", page: "index" });
  assert.notEqual(store.timer, null);
  await store.close();
  assert.equal(store.timer, null);
  assert.equal(read(file).counts["index:call"], 1);
  assert.equal(store.record({ type: "call", page: "index" }), false);
  await store.close(); // 두 번 닫아도 문제없음
  assert.equal(read(file).counts["index:call"], 1);
});

test("셀 수 있는 가장 큰 수에서는 더 올리지 않는다", async (t) => {
  const store = new EventStore({ file: fileIn(t) });
  store.counts["index:call"] = Number.MAX_SAFE_INTEGER;
  assert.equal(store.record({ type: "call", page: "index" }), false);
  assert.equal(store.counts["index:call"], Number.MAX_SAFE_INTEGER);
});

test("동시성: 기록과 저장이 뒤섞여도 하나도 빠지지 않는다", async (t) => {
  const file = fileIn(t);
  const store = await new EventStore({ file, flushMs: 1 }).load();
  const pages = ["index", "about", "trash-house", "disinfection"];
  const N = 20000;
  const jobs = [];
  for (let i = 0; i < N; i += 1) {
    jobs.push((async () => {
      if (i % 7 === 0) await new Promise((r) => setImmediate(r));
      if (i % 13 === 0) await wait(i % 5);
      assert.equal(store.record({ type: i % 2 ? "call" : "kakao", page: pages[i % 4] }), true);
      if (i % 97 === 0) await store.flush();
    })());
  }
  await Promise.all(jobs);
  await store.close();
  const saved = read(file);
  const sum = Object.values(saved.counts).reduce((a, b) => a + b, 0);
  assert.equal(sum, N);
  assert.equal(saved.counts["index:kakao"], N / 4);
  assert.equal(saved.counts["about:call"], N / 4);
  assert.deepEqual(store.snapshot().total, { call: N / 2, kakao: N / 2 });
  assert.equal(fs.existsSync(file + ".tmp"), false);
});

test("동시성: 저장 도중 읽어도 파일은 언제나 온전한 JSON 이다", async (t) => {
  const file = fileIn(t);
  const store = await new EventStore({ file, flushMs: 1 }).load();
  store.record({ type: "call", page: "index" });
  await store.flush();
  let reads = 0;
  let stop = false;
  const reader = (async () => {
    while (!stop) {
      let text;
      try { text = await fs.promises.readFile(file, "utf8"); } catch (err) { if (["EPERM", "EBUSY", "EACCES"].includes(err.code)) continue; throw err; }
      const parsed = JSON.parse(text); // 반쯤 쓰인 파일이면 여기서 오류
      assert.ok(parsed.counts["index:call"] >= 1);
      reads += 1;
    }
  })();
  for (let i = 0; i < 300; i += 1) {
    store.record({ type: "call", page: "index" });
    await store.flush();
  }
  stop = true;
  await reader;
  await store.close();
  assert.ok(reads > 0);
  assert.equal(read(file).counts["index:call"], 301);
});
