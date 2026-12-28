"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { EventStore, emptyCounts, acquireLock, processAlive, LOCK_BEAT_MS, LOCK_STALE_MS } = require("../../server/events.js");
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

test("메모장 표시(BOM)가 붙은 파일도 그대로 읽는다", async (t) => {
  const file = fileIn(t);
  fs.writeFileSync(file, "\uFEFF" + JSON.stringify({ updatedAt: "2026-01-01T00:00:00.000Z", counts: { "index:call": 12 } }));
  const logs = [];
  const store = await new EventStore({ file, log: (e) => logs.push(e.message) }).load();
  assert.equal(store.snapshot().pages.index.call, 12);
  assert.deepEqual(logs, []);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["events.json"]);
});

test("모양이 틀린 파일(배열 등)은 따로 보관하고, 그 사실을 기록으로 알린다", async (t) => {
  for (const text of ['{"counts":[]}', "[]", '{"counts":null}', '{"counts":3}', "null", "", "{"]) {
    const file = fileIn(t);
    fs.writeFileSync(file, text);
    const logs = [];
    const store = await new EventStore({ file, now: () => 77, log: (e) => logs.push(e.message) }).load();
    assert.deepEqual(store.snapshot().total, { call: 0, kakao: 0 }, text);
    assert.equal(fs.readFileSync(`${file}.corrupt-77`, "utf8"), text, text);
    assert.equal(fs.existsSync(file), false);
    assert.equal(logs.length, 1);
    assert.ok(logs[0].includes("0 에서 다시 시작") && logs[0].includes("corrupt-77"), logs[0]);
  }
});

test("저장 실패는 처음 한 번만 알리고, 다시 되면 알린 뒤 조용해진다", async (t) => {
  let broken = true;
  const real = fs.promises;
  const fake = { writeFile: async (...a) => { if (broken) throw Object.assign(new Error("자리 없음"), { code: "ENOSPC" }); return real.writeFile(...a); }, rename: (...a) => real.rename(...a) };
  const logs = [];
  const file = fileIn(t);
  const store = new EventStore({ file, fs: fake, retryFlushMs: 60000, log: (e) => logs.push(`${e.code || ""}|${e.message}`) });
  for (let i = 0; i < 4; i += 1) {
    store.record({ type: "call", page: "index" });
    await store.flush();
  }
  assert.deepEqual(logs, ["ENOSPC|집계 파일 저장에 실패했습니다: 자리 없음"]);
  assert.equal(store.lastError.code, "ENOSPC");
  broken = false;
  await store.flush();
  assert.equal(store.lastError, null);
  assert.deepEqual(logs.slice(1), ["|집계 파일 저장이 다시 정상으로 돌아왔습니다."]);
  assert.equal(read(file).counts["index:call"], 4); // 실패하던 동안의 숫자도 빠지지 않습니다.
  store.record({ type: "call", page: "index" });
  await store.flush();
  assert.equal(logs.length, 2);
  await store.close();
});

test("저장에 실패하면 새로 누르지 않아도 잠시 뒤 스스로 다시 저장한다", async (t) => {
  let failures = 2;
  const real = fs.promises;
  const fake = { writeFile: async (...a) => { if (failures > 0) { failures -= 1; throw new Error("잠깐 실패"); } return real.writeFile(...a); }, rename: (...a) => real.rename(...a) };
  const file = fileIn(t);
  const store = new EventStore({ file, fs: fake, flushMs: 5, retryFlushMs: 20 });
  store.record({ type: "kakao", page: "about" });
  for (let i = 0; i < 100 && !fs.existsSync(file); i += 1) await wait(20);
  await store.chain;
  assert.equal(read(file).counts["about:kakao"], 1);
  assert.equal(store.lastError, null);
  await store.close();
});

test("닫은 뒤에는 저장에 실패해도 다시 예약하지 않는다", async (t) => {
  const store = new EventStore({ file: fileIn(t), fs: { writeFile: async () => { throw new Error("실패"); }, rename: async () => {} }, retryFlushMs: 1 });
  store.record({ type: "call", page: "index" });
  await store.close();
  assert.equal(store.timer, null);
  assert.equal(store.lastError.message, "실패");
});

test("임시 파일 이름은 프로세스마다 다르고, 디스크에 적힌 것을 확인한 뒤 이름을 바꾼다", async (t) => {
  const file = fileIn(t);
  const calls = [];
  const fake = { writeFile: async (...a) => { calls.push(["write", ...a]); }, rename: async (...a) => { calls.push(["rename", ...a]); } };
  const store = new EventStore({ file, fs: fake });
  assert.equal(store.tmp, `${file}.${process.pid}.tmp`);
  assert.equal(new EventStore({ file, tmpSuffix: "b.tmp" }).tmp, `${file}.b.tmp`);
  store.record({ type: "call", page: "index" });
  await store.flush();
  assert.equal(calls[0][1], store.tmp);
  assert.deepEqual(calls[0][3], { encoding: "utf8", flush: true });
  assert.deepEqual(calls[1], ["rename", store.tmp, file]);
});

test("잠금: 같은 집계 파일은 한 서버만 쓴다", (t) => {
  const file = fileIn(t);
  const lock = `${file}.lock`;
  const release = acquireLock(file);
  assert.equal(fs.readFileSync(lock, "utf8"), String(process.pid));
  assert.throws(() => acquireLock(file), (err) => err.code === "ELOCKED" && err.message.includes(String(process.pid)));
  assert.ok(fs.existsSync(lock)); // 실패한 쪽이 남의 표시를 지우면 안 됩니다.
  release();
  assert.equal(fs.existsSync(lock), false);
  const again = acquireLock(file);
  release(); // 이미 놓은 잠금을 또 놓아도 새 주인의 표시를 지우지 않습니다.
  assert.ok(fs.existsSync(lock));
  again();
  assert.equal(fs.existsSync(lock), false);
});

test("잠금: 비정상 종료로 남은 표시는 넘겨받는다", (t) => {
  const file = fileIn(t);
  const lock = `${file}.lock`;
  // 주인이 이미 없는 표시는 바로 넘겨받습니다.
  fs.writeFileSync(lock, "424242");
  const first = acquireLock(file, { pid: 99, isAlive: () => false });
  assert.equal(fs.readFileSync(lock, "utf8"), "99");
  first();
  // 내용이 비었거나 이상한 표시: 방금 만들어진 것이면 다른 서버가 막 켜지는 중일 수 있어 건드리지 않고,
  // 오래된 것이면 넘겨받습니다.
  for (const left of ["", "abc", "-5", "0", "1.5"]) {
    fs.writeFileSync(lock, left);
    assert.throws(() => acquireLock(file, { pid: 99, isAlive: () => false }), { code: "ELOCKED" }, left);
    assert.equal(fs.readFileSync(lock, "utf8"), left);
    const release = acquireLock(file, { pid: 99, isAlive: () => false, now: () => Date.now() + LOCK_STALE_MS + 1000 });
    assert.equal(fs.readFileSync(lock, "utf8"), "99", left);
    release();
  }
  fs.writeFileSync(lock, "424242");
  assert.throws(() => acquireLock(file, { isAlive: (pid) => pid === 424242 }), { code: "ELOCKED" });
  assert.equal(fs.readFileSync(lock, "utf8"), "424242");
});

test("잠금: 폴더가 없는 등 다른 오류는 그대로 알리고, 서로 가로채는 경우에도 끝없이 돌지 않는다", (t) => {
  assert.throws(() => acquireLock(path.join(tempDir(t), "none", "events.json")), { code: "ENOENT" });
  // 표시를 읽으려는 순간 지워졌고, 다시 만들려니 또 다른 서버가 먼저 만든 경우
  const exists = () => { throw Object.assign(new Error("있음"), { code: "EEXIST" }); };
  let removed = 0;
  const fake = { writeFileSync: exists, readFileSync: () => { throw new Error("사라짐"); }, rmSync: () => { removed += 1; } };
  assert.throws(() => acquireLock("x", { fs: fake }), { code: "EEXIST" });
  assert.equal(removed, 0); // 읽지 못한 표시는 지우지 않습니다.
});

test("프로세스가 살아 있는지 확인", () => {
  assert.equal(processAlive(process.pid), true);
  const asked = [];
  assert.equal(processAlive(123, (pid, signal) => { asked.push([pid, signal]); }), true);
  assert.deepEqual(asked, [[123, 0]]); // 신호 0 = 죽이지 않고 있는지만 확인
  assert.equal(processAlive(123, () => { throw Object.assign(new Error("없음"), { code: "ESRCH" }); }), false);
  assert.equal(processAlive(123, () => { throw Object.assign(new Error("권한"), { code: "EPERM" }); }), true);
});

test("두 서버가 한 파일을 쓰려 하면 뒤에 온 쪽은 켜지지 않아 숫자가 덮이지 않는다", async (t) => {
  const file = fileIn(t);
  const release = acquireLock(file);
  const a = await new EventStore({ file, tmpSuffix: "a.tmp" }).load();
  for (let i = 0; i < 5; i += 1) a.record({ type: "call", page: "index" });
  assert.throws(() => acquireLock(file), { code: "ELOCKED" });
  await a.close();
  release();
  const release2 = acquireLock(file);
  const b = await new EventStore({ file, tmpSuffix: "b.tmp" }).load();
  for (let i = 0; i < 3; i += 1) b.record({ type: "call", page: "index" });
  await b.close();
  release2();
  assert.equal(read(file).counts["index:call"], 8);
});

test("잠금: 자기 번호가 적힌 표시가 남아 있어도(도커처럼 번호가 늘 같은 환경) 켜진다", (t) => {
  const file = fileIn(t);
  const lock = `${file}.lock`;
  fs.writeFileSync(lock, String(process.pid)); // 지난번에 강제로 꺼지며 남은 표시
  const release = acquireLock(file);
  assert.equal(fs.readFileSync(lock, "utf8"), String(process.pid));
  assert.throws(() => acquireLock(file), { code: "ELOCKED" }); // 지금 쥐고 있는 동안에는 두 번 못 잡습니다.
  release();
  assert.equal(fs.existsSync(lock), false);
});

test("잠금: 번호가 살아 있어도 신호가 오래 끊긴 표시는 넘겨받는다(재부팅 뒤 같은 번호를 다른 프로그램이 쓰는 경우)", (t) => {
  const file = fileIn(t);
  const lock = `${file}.lock`;
  fs.writeFileSync(lock, "4321");
  const alive = () => true;
  assert.throws(() => acquireLock(file, { pid: 99, isAlive: alive }), (err) => err.code === "ELOCKED" && err.message.includes("4321"));
  assert.throws(() => acquireLock(file, { pid: 99, isAlive: alive, now: () => Date.now() + LOCK_STALE_MS - 2000 }), { code: "ELOCKED" });
  const release = acquireLock(file, { pid: 99, isAlive: alive, now: () => Date.now() + LOCK_STALE_MS + 2000 });
  assert.equal(fs.readFileSync(lock, "utf8"), "99");
  release();
  assert.ok(LOCK_BEAT_MS * 3 < LOCK_STALE_MS); // 신호를 몇 번 놓쳐도 살아 있는 서버의 표시가 넘어가지 않게
});

test("잠금: 쥐고 있는 동안 살아 있다는 신호(파일 시각)를 계속 새로 고친다", async (t) => {
  const file = fileIn(t);
  const lock = `${file}.lock`;
  let clock = Date.UTC(2031, 0, 1);
  const release = acquireLock(file, { beatMs: 10, now: () => clock });
  await wait(80);
  assert.equal(Math.round(fs.statSync(lock).mtimeMs / 1000), Math.round(clock / 1000));
  clock += 60000;
  await wait(80);
  assert.equal(Math.round(fs.statSync(lock).mtimeMs / 1000), Math.round(clock / 1000));
  release();
  await wait(40);
  assert.equal(fs.existsSync(lock), false); // 놓은 뒤에는 신호도 멈춥니다(표시가 다시 생기지 않음).
  // 신호를 보내다 오류가 나도 서버는 멈추지 않습니다.
  let tries = 0;
  const fake = { ...fs, utimesSync: () => { tries += 1; throw new Error("시각 변경 실패"); } };
  const release2 = acquireLock(file, { beatMs: 5, fs: fake });
  await wait(60);
  assert.ok(tries >= 1);
  release2();
});

test("잠금: 넘겨받으려는 순간 다른 서버가 먼저 넘겨받았으면 물러나고, 남의 표시는 지우지 않는다", (t) => {
  const file = fileIn(t);
  const lock = `${file}.lock`;
  fs.writeFileSync(lock, "111");
  let reads = 0;
  const racing = { ...fs, readFileSync: (...a) => { reads += 1; if (reads === 2) fs.writeFileSync(lock, "222"); return fs.readFileSync(...a); } };
  assert.throws(() => acquireLock(file, { pid: 99, isAlive: () => false, fs: racing }), (err) => err.code === "ELOCKED" && err.message.includes("222"));
  assert.equal(fs.readFileSync(lock, "utf8"), "222");
  // 확인하는 사이 표시가 사라졌으면 그냥 새로 만듭니다.
  fs.writeFileSync(lock, "111");
  reads = 0;
  const vanishing = { ...fs, readFileSync: (...a) => { reads += 1; if (reads === 2) fs.rmSync(lock); return fs.readFileSync(...a); } };
  const got = acquireLock(file, { pid: 99, isAlive: () => false, fs: vanishing });
  assert.equal(fs.readFileSync(lock, "utf8"), "99");
  // 내가 쥔 표시를 다른 서버가 넘겨받은 뒤라면, 놓을 때 남의 표시를 지우지 않습니다.
  fs.writeFileSync(lock, "333");
  got();
  assert.equal(fs.readFileSync(lock, "utf8"), "333");
  fs.rmSync(lock);
  const again = acquireLock(file, { pid: 99 });
  fs.rmSync(lock); // 누군가 표시를 지워 버린 경우에도 놓기는 오류 없이 끝납니다.
  again();
});

test("기록 함수가 고장 나도 저장 흐름은 끊기지 않고, 디스크가 돌아오면 다시 저장된다", async (t) => {
  let broken = true;
  const real = fs.promises;
  const fake = { writeFile: async (...a) => { if (broken) throw new Error("자리 없음"); return real.writeFile(...a); }, rename: (...a) => real.rename(...a) };
  const file = fileIn(t);
  const store = new EventStore({ file, fs: fake, retryFlushMs: 60000, log: () => { throw new Error("기록 고장"); } });
  store.record({ type: "call", page: "index" });
  await store.flush(); // 실패 + 기록 함수도 고장: 그래도 오류가 밖으로 새지 않습니다.
  assert.equal(store.lastError.message, "자리 없음");
  broken = false;
  await store.flush();
  assert.equal(read(file).counts["index:call"], 1);
  await store.close();
});

test("저장 단계에서 예상 못 한 오류가 나도 다음 저장은 계속된다", async (t) => {
  const file = fileIn(t);
  const logs = [];
  const store = new EventStore({ file, log: (e) => logs.push(e.message) });
  const realWrite = store.write.bind(store);
  store.write = () => Promise.reject(new Error("뜻밖의 오류"));
  store.record({ type: "call", page: "index" });
  await store.flush();
  assert.deepEqual(logs, ["뜻밖의 오류"]);
  store.write = realWrite;
  await store.flush();
  assert.equal(read(file).counts["index:call"], 1);
  await store.close();
});

test("닫을 때 마지막 저장에 실패하면 그 사실을 알린다", async (t) => {
  const logs = [];
  const store = new EventStore({ file: fileIn(t), fs: { writeFile: async () => { throw new Error("실패"); }, rename: async () => {} }, log: (e) => logs.push(e.message) });
  store.record({ type: "call", page: "index" });
  await store.close();
  assert.equal(logs.length, 2);
  assert.ok(logs[1].includes("닫는 중 집계를 저장하지 못했습니다"), logs[1]);
  const fine = [];
  const ok = new EventStore({ file: fileIn(t), log: (e) => fine.push(e.message) });
  ok.record({ type: "call", page: "index" });
  await ok.close();
  assert.deepEqual(fine, []);
});
