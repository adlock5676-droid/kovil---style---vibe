"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { start, parsePort, parseOrigins, MIN_TOKEN } = require("../../server/index.js");
const { makeRoot } = require("./helpers.js");

test("포트 번호 해석", () => {
  assert.equal(parsePort(undefined), 3000);
  assert.equal(parsePort(""), 3000);
  assert.equal(parsePort("8080"), 8080);
  assert.equal(parsePort("0"), 0);
  assert.equal(parsePort("65535"), 65535);
  for (const bad of ["abc", "-1", "65536", "80.5", "8080a", " "]) assert.throws(() => parsePort(bad), /PORT 값이 올바르지 않습니다/, bad);
});

test("서버 켜기: 설정을 읽고 요청을 받는다", async (t) => {
  const root = makeRoot(t);
  const logs = [];
  const app = await start({ env: { PORT: "0", HOST: "127.0.0.1", ADMIN_TOKEN: "tok-0123456789abcdef", TRUST_PROXY: "1" }, root, log: (m) => logs.push(m) });
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.server.address().port}`;
  assert.match(logs[0], /서버가 켜졌습니다: http:\/\/localhost:\d+/);
  assert.equal((await (await fetch(`${base}/api/site`)).json()).phone, "010-1234-5678");
  assert.equal((await fetch(`${base}/api/stats`, { headers: { Authorization: "Bearer tok-0123456789abcdef" } })).status, 200);
  assert.equal((await fetch(`${base}/api/events`, { method: "POST", body: '{"type":"call","page":"index"}', headers: { "X-Forwarded-For": "3.3.3.3" } })).status, 204);
  assert.equal((await fetch(`${base}/`)).status, 200);
});

test("서버 켜기: 암호를 주지 않으면 집계는 닫혀 있다", async (t) => {
  const root = makeRoot(t);
  const app = await start({ env: { PORT: "0", HOST: "127.0.0.1" }, root, log: () => {} });
  t.after(() => app.close());
  assert.equal((await fetch(`http://127.0.0.1:${app.server.address().port}/api/stats`)).status, 404);
});

test("서버 켜기: 사이트 정보가 잘못되면 켜지지 않는다", async (t) => {
  const root = makeRoot(t);
  fs.writeFileSync(path.join(root, "data", "site.json"), JSON.stringify({ phone: "잘못된 번호" }));
  await assert.rejects(start({ env: { PORT: "0" }, root, log: () => {} }), /잘못된 값이 있습니다: phone/);
  await assert.rejects(start({ env: { PORT: "x" }, root, log: () => {} }), /PORT/);
});

test("서버 켜기: 이미 쓰는 포트면 오류", async (t) => {
  const root = makeRoot(t);
  const first = await start({ env: { PORT: "0", HOST: "127.0.0.1" }, root, log: () => {} });
  t.after(() => first.close());
  const port = String(first.server.address().port);
  const other = path.join(root, "second-events.json");
  await assert.rejects(start({ env: { PORT: port, HOST: "127.0.0.1", EVENTS_FILE: other }, root, log: () => {} }), { code: "EADDRINUSE" });
  assert.equal(fs.existsSync(`${other}.lock`), false); // 켜지 못했으면 "쓰는 중" 표시도 남기지 않습니다.
});

test("서버 켜기: 처리 중 오류는 기록 함수로 남긴다", async (t) => {
  const root = makeRoot(t);
  const logs = [];
  const app = await start({ env: { PORT: "0", HOST: "127.0.0.1" }, root, log: (m) => logs.push(m) });
  t.after(() => app.close());
  const res = { headersSent: true, setHeader() { throw new Error("고장"); }, destroy() {} };
  app.handler({ method: "GET", url: "/", headers: {}, socket: {} }, res);
  await new Promise((r) => setImmediate(r));
  assert.ok(logs.some((m) => m.startsWith("[오류] Error: 고장")));
  const noStack = { headersSent: true, setHeader() { throw "글자 오류"; }, destroy() {} };
  app.handler({ method: "GET", url: "/", headers: {}, socket: {} }, noStack);
  await new Promise((r) => setImmediate(r));
  assert.ok(logs.includes("[오류] 글자 오류"));
});

test("서버 켜기: 사이트 정보·집계 파일 위치를 따로 정할 수 있다", async (t) => {
  const root = makeRoot(t);
  const siteFile = path.join(root, "other-site.json");
  const eventsFile = path.join(root, "other-events.json");
  fs.writeFileSync(siteFile, JSON.stringify({ phone: "1588-1234" }));
  const app = await start({ env: { PORT: "0", HOST: "127.0.0.1", SITE_FILE: siteFile, EVENTS_FILE: eventsFile }, root, log: () => {} });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  assert.equal((await (await fetch(`${base}/api/site`)).json()).phone, "1588-1234");
  await fetch(`${base}/api/events`, { method: "POST", body: '{"type":"call","page":"index"}' });
  await app.close();
  assert.equal(JSON.parse(fs.readFileSync(eventsFile, "utf8")).counts["index:call"], 1);
  assert.equal(fs.existsSync(path.join(root, "data", "events.json")), false);
});

test("서버 켜기: 같은 집계 파일을 쓰는 서버가 이미 있으면 켜지지 않고, 꺼진 뒤에는 켜진다", async (t) => {
  const root = makeRoot(t);
  const env = { PORT: "0", HOST: "127.0.0.1" };
  const lock = path.join(root, "data", "events.json.lock");
  const first = await start({ env, root, log: () => {} });
  assert.equal(fs.readFileSync(lock, "utf8"), String(process.pid));
  await assert.rejects(start({ env, root, log: () => {} }), { code: "ELOCKED" });
  assert.ok(fs.existsSync(lock));
  await first.close();
  assert.equal(fs.existsSync(lock), false);
  const second = await start({ env, root, log: () => {} });
  await second.close();
  assert.equal(fs.existsSync(lock), false);
});

test("서버 켜기: 집계 암호는 영문·숫자·기호 16자 이상", async (t) => {
  const root = makeRoot(t);
  assert.equal(MIN_TOKEN, 16);
  for (const bad of ["tok", "a".repeat(15), "한글암호".repeat(5), "with space 0123456789", "tab\t0123456789abcdef"]) {
    await assert.rejects(start({ env: { PORT: "0", HOST: "127.0.0.1", ADMIN_TOKEN: bad }, root, log: () => {} }), /ADMIN_TOKEN 은 영문·숫자·기호로 16자 이상/, bad);
  }
  assert.equal(fs.existsSync(path.join(root, "data", "events.json.lock")), false);
  const app = await start({ env: { PORT: "0", HOST: "127.0.0.1", ADMIN_TOKEN: "a".repeat(16) }, root, log: () => {} });
  await app.close();
});

test("공개 주소 목록 해석", () => {
  assert.deepEqual(parseOrigins(undefined), []);
  assert.deepEqual(parseOrigins(""), []);
  assert.deepEqual(parseOrigins(" , "), []);
  assert.deepEqual(parseOrigins("https://duda.example"), ["https://duda.example"]);
  assert.deepEqual(parseOrigins(" https://Duda.Example/ , http://localhost:3000/path?x=1 "), ["https://duda.example", "http://localhost:3000"]);
  for (const bad of ["duda.example", "ftp://duda.example", "javascript:alert(1)", "https://"]) assert.throws(() => parseOrigins(bad), /PUBLIC_ORIGIN 값이 올바르지 않습니다/, bad);
});

test("서버 켜기: 공개 주소를 정하면 프록시 뒤에서도 버튼 기록을 받고, 프록시 뒤에서는 이 컴퓨터 안에서만 받는다", async (t) => {
  const root = makeRoot(t);
  await assert.rejects(start({ env: { PORT: "0", PUBLIC_ORIGIN: "nope" }, root, log: () => {} }), /PUBLIC_ORIGIN/);
  const app = await start({ env: { PORT: "0", TRUST_PROXY: "1", PUBLIC_ORIGIN: "https://duda.example" }, root, log: () => {} });
  t.after(() => app.close());
  assert.equal(app.server.address().address, "127.0.0.1");
  const { port } = app.server.address();
  const send = (origin) => fetch(`http://127.0.0.1:${port}/api/events`, { method: "POST", body: '{"type":"call","page":"index"}', headers: { Origin: origin } });
  assert.equal((await send("https://duda.example")).status, 204);
  assert.equal((await send("https://evil.example")).status, 403);
});

test("서버 켜기: 집계 저장 문제는 기록으로 남는다", async (t) => {
  const root = makeRoot(t);
  fs.writeFileSync(path.join(root, "data", "events.json"), "{깨짐");
  const logs = [];
  const app = await start({ env: { PORT: "0", HOST: "127.0.0.1" }, root, log: (m) => logs.push(m) });
  await app.close();
  assert.ok(logs.some((m) => m.startsWith("[오류]") && m.includes("0 에서 다시 시작")), logs.join("\n"));
});
