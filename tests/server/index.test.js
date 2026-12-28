"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { start, parsePort } = require("../../server/index.js");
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
  const app = await start({ env: { PORT: "0", HOST: "127.0.0.1", ADMIN_TOKEN: "tok", TRUST_PROXY: "1" }, root, log: (m) => logs.push(m) });
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.server.address().port}`;
  assert.match(logs[0], /서버가 켜졌습니다: http:\/\/localhost:\d+/);
  assert.equal((await (await fetch(`${base}/api/site`)).json()).phone, "010-1234-5678");
  assert.equal((await fetch(`${base}/api/stats`, { headers: { Authorization: "Bearer tok" } })).status, 200);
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
  await assert.rejects(start({ env: { PORT: port, HOST: "127.0.0.1" }, root, log: () => {} }), { code: "EADDRINUSE" });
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
