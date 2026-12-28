"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const crypto = require("node:crypto");
const { EventEmitter } = require("node:events");
const { createApp, readBody, sameOrigin, tokenMatches, SECURITY_HEADERS, MAX_BODY, MAX_URL } = require("../../server/app.js");
const { EventStore } = require("../../server/events.js");
const { SITE, startApp, rawRequest, makeRoot, pool } = require("./helpers.js");

const post = (base, body, headers = {}) => fetch(`${base}/api/events`, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers });

test("필수 설정이 빠지면 오류", () => {
  assert.throws(() => createApp({ site: SITE, events: {} }), /root/);
  assert.throws(() => createApp({ root: "", site: SITE, events: {} }), /root/);
  assert.throws(() => createApp({ root: "x", events: {} }), /site/);
  assert.throws(() => createApp({ root: "x", site: SITE }), /events/);
});

test("건강 확인", async (t) => {
  const { base } = await startApp(t);
  const res = await fetch(`${base}/api/health`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/json; charset=utf-8");
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(await res.json(), { status: "ok" });
  assert.equal((await fetch(`${base}/api/health/`)).status, 200); // 끝의 빗금은 눈감아 줍니다.
  assert.equal((await fetch(`${base}/api/health?x=1`)).status, 200);
});

test("사이트 정보: 설정한 값이 그대로 나온다", async (t) => {
  const { base, port } = await startApp(t);
  const res = await fetch(`${base}/api/site`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), SITE);
  const head = await rawRequest(port, { method: "HEAD", path: "/api/site" });
  assert.equal(head.status, 200);
  assert.equal(head.body.length, 0);
  assert.equal(head.headers["content-length"], String(Buffer.byteLength(JSON.stringify(SITE))));
});

test("모든 응답에 보안 머리말이 붙는다", async (t) => {
  const { base } = await startApp(t);
  for (const url of ["/", "/api/health", "/none", "/api/none", "/css/style.css"]) {
    const res = await fetch(base + url);
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) assert.equal(res.headers.get(name), value, `${url} ${name}`);
  }
  assert.match(SECURITY_HEADERS["Content-Security-Policy"], /script-src 'self'/);
  assert.match(SECURITY_HEADERS["Content-Security-Policy"], /frame-ancestors 'none'/);
});

test("모르는 API 주소는 404, 방식이 틀리면 405", async (t) => {
  const { base } = await startApp(t);
  for (const url of ["/api", "/api/", "/api/none", "/api/site/extra", "/api/stats/x", "/api/__proto__", "/api/constructor"]) {
    const res = await fetch(base + url);
    assert.equal(res.status, 404, url);
    assert.deepEqual(await res.json(), { error: "찾을 수 없습니다" });
  }
  const cases = [
    ["POST", "/api/health", "GET, HEAD"], ["DELETE", "/api/site", "GET, HEAD"], ["GET", "/api/events", "POST"], ["HEAD", "/api/events", "POST"],
    ["PUT", "/api/events", "POST"], ["POST", "/api/stats", "GET, HEAD"], ["POST", "/", "GET, HEAD"], ["DELETE", "/index.html", "GET, HEAD"], ["PUT", "/css/style.css", "GET, HEAD"],
  ];
  for (const [method, url, allow] of cases) {
    const res = await fetch(base + url, { method });
    assert.equal(res.status, 405, `${method} ${url}`);
    assert.equal(res.headers.get("allow"), allow);
  }
});

test("너무 긴 주소는 414", async (t) => {
  const { port } = await startApp(t);
  const ok = await rawRequest(port, { path: "/" + "a".repeat(MAX_URL - 1) });
  assert.equal(ok.status, 404);
  const res = await rawRequest(port, { path: "/" + "a".repeat(MAX_URL) });
  assert.equal(res.status, 414);
  assert.deepEqual(JSON.parse(res.body), { error: "주소가 너무 깁니다" });
});

test("버튼 기록: 올바른 값은 204 로 받고 집계에 반영", async (t) => {
  const { base, events } = await startApp(t, { adminToken: "secret" });
  const a = await post(base, { type: "call", page: "index" });
  assert.equal(a.status, 204);
  assert.equal(await a.text(), "");
  assert.equal((await post(base, { type: "kakao", page: "disinfection" }, { "Content-Type": "text/plain;charset=UTF-8" })).status, 204); // sendBeacon 은 글자로 보냅니다.
  assert.deepEqual(events.snapshot().total, { call: 1, kakao: 1 });
  const stats = await (await fetch(`${base}/api/stats`, { headers: { Authorization: "Bearer secret" } })).json();
  assert.deepEqual(stats.total, { call: 1, kakao: 1 });
  assert.deepEqual(stats.pages.disinfection, { call: 0, kakao: 1 });
});

test("버튼 기록: 잘못된 요청", async (t) => {
  const { base, events } = await startApp(t);
  for (const body of ["", "{", "call", "undefined", '{"type":"call","page":"index"'] ) {
    const res = await post(base, body);
    assert.equal(res.status, 400, body);
    assert.deepEqual(await res.json(), { error: "JSON 형식이 아닙니다" });
  }
  for (const body of ["null", "1", "[]", "{}", '"x"', '{"type":"sms","page":"index"}', '{"type":"call","page":"../etc"}', '{"type":"call","page":"__proto__"}', '{"__proto__":{"type":"call","page":"index"}}']) {
    const res = await post(base, body);
    assert.equal(res.status, 422, body);
  }
  assert.deepEqual(events.snapshot().total, { call: 0, kakao: 0 });
  assert.equal({}.type, undefined); // 원형 오염 없음
});

test("버튼 기록: 본문 크기 한도", async (t) => {
  const { base, port } = await startApp(t);
  const pad = (n) => JSON.stringify({ type: "call", page: "index", pad: "" }).length + n;
  const exact = JSON.stringify({ type: "call", page: "index", pad: "x".repeat(MAX_BODY - pad(0)) });
  assert.equal(Buffer.byteLength(exact), MAX_BODY);
  assert.equal((await post(base, exact)).status, 204);
  const over = await rawRequest(port, { method: "POST", path: "/api/events", body: exact + " " });
  assert.equal(over.status, 413);
  assert.equal(over.headers.connection, "close");
  const huge = await rawRequest(port, { method: "POST", path: "/api/events", body: "x".repeat(200000) }).catch((err) => ({ status: 413, err }));
  assert.equal(huge.status, 413);
  // 글자 수가 아니라 바이트로 셉니다(한글은 3바이트).
  const korean = await rawRequest(port, { method: "POST", path: "/api/events", body: JSON.stringify({ type: "call", page: "index", pad: "가".repeat(400) }) });
  assert.equal(korean.status, 413);
});

test("버튼 기록: 보내다 끊긴 요청은 조용히 버린다", async (t) => {
  const { port, events, base } = await startApp(t);
  const res = await rawRequest(port, { method: "POST", path: "/api/events", headers: { "Content-Length": "500" }, body: '{"type":"call"', abortAfterWrite: true });
  assert.equal(res.aborted, true);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(events.snapshot().total, { call: 0, kakao: 0 });
  assert.equal((await fetch(`${base}/api/health`)).status, 200); // 서버는 멀쩡
});

test("버튼 기록: 다른 사이트에서 보낸 요청은 403", async (t) => {
  const { port, events } = await startApp(t);
  const body = JSON.stringify({ type: "call", page: "index" });
  const host = `127.0.0.1:${port}`;
  assert.equal((await rawRequest(port, { method: "POST", path: "/api/events", headers: { Origin: `http://${host}` }, body })).status, 204);
  for (const origin of ["https://evil.example", "http://127.0.0.1:1", "null", "not a url", ""]) {
    const res = await rawRequest(port, { method: "POST", path: "/api/events", headers: { Origin: origin }, body });
    assert.equal(res.status, 403, origin);
  }
  assert.equal(events.snapshot().total.call, 1);
});

test("출처 비교 함수", () => {
  assert.equal(sameOrigin({ headers: { host: "a.com" } }), true);
  assert.equal(sameOrigin({ headers: { host: "a.com", origin: "https://a.com" } }), true);
  assert.equal(sameOrigin({ headers: { host: "a.com:3000", origin: "http://a.com:3000" } }), true);
  assert.equal(sameOrigin({ headers: { host: "a.com", origin: "https://a.com.evil.com" } }), false);
  assert.equal(sameOrigin({ headers: { host: "a.com", origin: "garbage" } }), false);
  assert.equal(sameOrigin({ headers: { origin: "https://a.com" } }), false);
});

test("버튼 기록: 같은 곳에서 너무 많이 보내면 429", async (t) => {
  const { base, events } = await startApp(t, { rateLimit: { limit: 3, windowMs: 60000 } });
  for (let i = 0; i < 3; i += 1) assert.equal((await post(base, { type: "call", page: "index" })).status, 204);
  const res = await post(base, { type: "call", page: "index" });
  assert.equal(res.status, 429);
  assert.equal(res.headers.get("retry-after"), "60");
  assert.deepEqual(await res.json(), { error: "요청이 너무 많습니다" });
  assert.equal((await post(base, "{")).status, 429); // 잘못된 요청도 횟수에 들어갑니다.
  assert.equal(events.snapshot().total.call, 3);
  assert.equal((await fetch(`${base}/api/site`)).status, 200); // 읽기는 막지 않습니다.
});

test("프록시 뒤에서는 전달받은 주소로 손님을 구분한다", async (t) => {
  const on = await startApp(t, { trustProxy: true, rateLimit: { limit: 1, windowMs: 60000 } });
  const ev = { type: "call", page: "index" };
  assert.equal((await post(on.base, ev, { "X-Forwarded-For": "1.1.1.1, 9.9.9.9" })).status, 204);
  assert.equal((await post(on.base, ev, { "X-Forwarded-For": "1.1.1.1" })).status, 429);
  assert.equal((await post(on.base, ev, { "X-Forwarded-For": "2.2.2.2" })).status, 204);
  assert.equal((await post(on.base, ev, { "X-Forwarded-For": "  " })).status, 204); // 비어 있으면 실제 연결 주소
  assert.equal((await post(on.base, ev)).status, 429);
  const off = await startApp(t, { rateLimit: { limit: 1, windowMs: 60000 } });
  assert.equal((await post(off.base, ev, { "X-Forwarded-For": "1.1.1.1" })).status, 204);
  assert.equal((await post(off.base, ev, { "X-Forwarded-For": "2.2.2.2" })).status, 429); // 믿지 않으면 머리말로 속일 수 없습니다.
});

test("연결 주소를 알 수 없을 때도 동작한다", async (t) => {
  const root = makeRoot(t);
  let recorded = 0;
  const app = createApp({ root, site: SITE, events: { record: () => { recorded += 1; return true; }, snapshot: () => ({}), close: async () => {} } });
  const req = Object.assign(new EventEmitter(), { method: "POST", url: "/api/events", headers: {}, socket: {} });
  const res = Object.assign(new EventEmitter(), { req, headers: {}, headersSent: false, setHeader() {}, writeHead(s) { this.status = s; this.headersSent = true; }, end() { this.emit("done"); } });
  const done = new Promise((r) => res.once("done", r));
  app.handler(req, res);
  req.emit("data", Buffer.from('{"type":"call","page":"index"}'));
  req.emit("end");
  await done;
  assert.equal(res.status, 204);
  assert.equal(recorded, 1);
});

test("집계: 암호를 정하지 않으면 없는 주소처럼 보인다", async (t) => {
  const { base } = await startApp(t);
  const res = await fetch(`${base}/api/stats`, { headers: { Authorization: "Bearer anything" } });
  assert.equal(res.status, 404);
});

test("집계: 암호가 맞아야 볼 수 있다", async (t) => {
  const { base, port } = await startApp(t, { adminToken: "s3cret-토큰" });
  for (const auth of [undefined, "", "Bearer", "Bearer ", "Bearer wrong", "bearer s3cret-토큰", "Basic s3cret-토큰", "Bearer s3cret-토큰 ", "Bearer s3cret"]) {
    const res = await rawRequest(port, { path: "/api/stats", headers: auth === undefined ? {} : { Authorization: Buffer.from(auth, "utf8").toString("latin1") } });
    assert.equal(res.status, 401, String(auth));
    assert.equal(res.headers["www-authenticate"], 'Bearer realm="stats"');
    assert.ok(!res.body.toString().includes("pages"));
  }
  const ok = await rawRequest(port, { path: "/api/stats", headers: { Authorization: Buffer.from("Bearer s3cret-토큰", "utf8").toString("latin1") } });
  assert.equal(ok.status, 401); // 머리말은 라틴 글자로만 오므로 한글 암호는 맞지 않습니다 → 영문 암호를 쓰세요.
  const ascii = await startApp(t, { adminToken: "abc123" });
  const good = await fetch(`${ascii.base}/api/stats`, { headers: { Authorization: "Bearer abc123" } });
  assert.equal(good.status, 200);
  const body = await good.json();
  assert.deepEqual(Object.keys(body), ["updatedAt", "total", "pages"]);
  assert.equal(Object.keys(body.pages).length, 8);
});

test("암호 비교 함수", () => {
  assert.equal(tokenMatches("abc", "abc"), true);
  assert.equal(tokenMatches("abc", "abd"), false);
  assert.equal(tokenMatches("", "abc"), false);
  assert.equal(tokenMatches("abc".repeat(1000), "abc"), false);
  assert.equal(tokenMatches(undefined, "undefined"), true); // 글자로 바꿔 비교(실제로는 Bearer 뒤의 글자만 들어옵니다)
});

test("본문 읽기: 한도·끊김·오류", async () => {
  const make = () => new EventEmitter();
  let req = make();
  let p = readBody(req, 5);
  req.emit("data", Buffer.from("abc"));
  req.emit("data", Buffer.from("de"));
  req.emit("end");
  req.emit("close");
  assert.equal(await p, "abcde");

  req = make();
  p = readBody(req, 5);
  req.emit("data", Buffer.from("abcdef"));
  req.emit("data", Buffer.from("more")); // 거절한 뒤 들어오는 것은 모으지 않습니다.
  req.emit("end");
  await assert.rejects(p, { code: "TOO_LARGE" });

  req = make();
  p = readBody(req, 5);
  req.emit("data", Buffer.from("ab"));
  req.emit("close");
  await assert.rejects(p, { code: "ABORTED" });

  req = make();
  p = readBody(req, 5);
  req.emit("error", new Error("소켓 오류"));
  req.emit("close");
  await assert.rejects(p, { code: "ABORTED", message: "소켓 오류" });
});

test("처리 중 예외가 나면 500 을 주고 기록을 남기며 서버는 계속 돈다", async (t) => {
  const logged = [];
  const events = { record: () => { throw new Error("내부 고장"); }, snapshot: () => { throw new Error("집계 고장"); }, close: async () => {} };
  const { base } = await startApp(t, { events, adminToken: "tok", log: (err) => logged.push(err.message) });
  const res = await post(base, { type: "call", page: "index" });
  assert.equal(res.status, 500);
  const body = await res.json();
  assert.deepEqual(body, { error: "서버 오류가 발생했습니다" });
  assert.ok(!JSON.stringify(body).includes("내부 고장")); // 속사정은 밖으로 내보내지 않습니다.
  assert.equal((await fetch(`${base}/api/stats`, { headers: { Authorization: "Bearer tok" } })).status, 500);
  assert.deepEqual(logged, ["내부 고장", "집계 고장"]);
  assert.equal((await fetch(`${base}/api/health`)).status, 200);
});

test("이미 머리말을 보낸 뒤 예외가 나면 연결을 끊는다(기록 함수가 없어도 됨)", async (t) => {
  const app = createApp({ root: makeRoot(t), site: SITE, events: { record: () => true, snapshot: () => ({}), close: async () => {} } });
  let destroyed = false;
  const res = { headersSent: true, setHeader() { throw new Error("이미 보냄"); }, destroy() { destroyed = true; } };
  app.handler({ method: "GET", url: "/", headers: {}, socket: {} }, res);
  await new Promise((r) => setImmediate(r));
  assert.equal(destroyed, true);
});

test("서버를 닫으면 남은 기록이 파일에 저장된다", async (t) => {
  const { base, root, close } = await startApp(t);
  await post(base, { type: "call", page: "about" });
  await close();
  const saved = JSON.parse(fs.readFileSync(path.join(root, "data", "events.json"), "utf8"));
  assert.equal(saved.counts["about:call"], 1);
  await assert.rejects(fetch(`${base}/api/health`));
});

test("깨진 HTTP 요청에도 서버가 죽지 않는다", async (t) => {
  const { port, base } = await startApp(t);
  const send = (text) => new Promise((resolve) => {
    const sock = net.connect(port, "127.0.0.1", () => sock.write(text));
    let data = "";
    sock.on("data", (c) => { data += c; });
    sock.on("close", () => resolve(data));
    sock.on("error", () => resolve(data));
    setTimeout(() => sock.destroy(), 300);
  });
  assert.match(await send("NOT HTTP\r\n\r\n"), /^HTTP\/1\.1 400/);
  assert.match(await send("GET /\x00 HTTP/1.1\r\nHost: x\r\n\r\n"), /^HTTP\/1\.1 400/);
  assert.match(await send("GET http://other.example/index.html HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n"), /^HTTP\/1\.1 404/);
  assert.match(await send("GET * HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n"), /^HTTP\/1\.1 (400|404)/);
  assert.equal((await fetch(`${base}/api/health`)).status, 200);
});

test("동시성: 한꺼번에 몰려든 버튼 기록이 하나도 빠지지 않고 파일까지 맞는다", async (t) => {
  const { base, root, events, close } = await startApp(t, { adminToken: "tok", rateLimit: { limit: 100000, windowMs: 60000 } });
  const pages = require("../../js/site-rules.js").PAGES;
  const N = 3000;
  const expected = { call: 0, kakao: 0 };
  const perPage = Object.fromEntries(pages.map((p) => [p, { call: 0, kakao: 0 }]));
  const jobs = [];
  let seen = 0;
  for (let i = 0; i < N; i += 1) {
    const type = i % 3 === 0 ? "kakao" : "call";
    const page = pages[i % pages.length];
    expected[type] += 1;
    perPage[page][type] += 1;
    jobs.push(() => post(base, { type, page }).then((r) => { assert.equal(r.status, 204); return r.arrayBuffer(); }));
    // 기록하는 사이사이에 읽기 요청도 섞습니다.
    if (i % 10 === 0) jobs.push(() => fetch(`${base}/api/stats`, { headers: { Authorization: "Bearer tok" } }).then(async (r) => {
      const s = await r.json();
      const sum = s.total.call + s.total.kakao;
      assert.ok(sum >= 0 && sum <= N); // 중간 값은 언제나 0 과 전체 사이
      const bySum = Object.values(s.pages).reduce((a, p) => a + p.call + p.kakao, 0);
      assert.equal(bySum, sum); // 합계와 페이지별 숫자가 어긋나지 않습니다.
      seen += 1;
    }));
    if (i % 25 === 0) jobs.push(() => post(base, "{bad").then((r) => { assert.equal(r.status, 400); return r.arrayBuffer(); }));
    if (i % 40 === 0) jobs.push(() => fetch(`${base}/api/site`).then(async (r) => assert.deepEqual(await r.json(), SITE)));
  }
  await pool(jobs, 150);
  assert.ok(seen > 0);
  assert.deepEqual(events.snapshot().total, expected);
  assert.deepEqual(events.snapshot().pages, perPage);
  await close();
  const saved = JSON.parse(fs.readFileSync(path.join(root, "data", "events.json"), "utf8"));
  assert.equal(Object.values(saved.counts).reduce((a, b) => a + b, 0), N);
  for (const p of pages) for (const type of ["call", "kakao"]) assert.equal(saved.counts[`${p}:${type}`], perPage[p][type]);
});

test("동시성: 요청 제한은 동시에 몰려도 정확히 한도만큼만 통과시킨다", async (t) => {
  const { base, events } = await startApp(t, { rateLimit: { limit: 50, windowMs: 60000 } });
  const results = await pool(Array.from({ length: 300 }, () => () => post(base, { type: "call", page: "index" }).then(async (r) => { await r.arrayBuffer(); return r.status; })), 150);
  assert.equal(results.filter((s) => s === 204).length, 50);
  assert.equal(results.filter((s) => s === 429).length, 250);
  assert.equal(events.snapshot().total.call, 50);
});

test("동시성: 같은 파일을 여럿이 동시에(전체·일부) 받아도 내용이 같다", async (t) => {
  const root = makeRoot(t);
  const big = crypto.randomBytes(3 * 1024 * 1024);
  fs.writeFileSync(path.join(root, "images", "big.mp4"), big);
  const { base } = await startApp(t, { root });
  const hash = (b) => crypto.createHash("sha256").update(b).digest("hex");
  const want = hash(big);
  const jobs = [];
  for (let i = 0; i < 40; i += 1) {
    jobs.push(fetch(`${base}/images/big.mp4`).then(async (r) => assert.equal(hash(Buffer.from(await r.arrayBuffer())), want)));
    const start = (i * 70001) % (big.length - 5000);
    const end = start + 4999;
    jobs.push(fetch(`${base}/images/big.mp4`, { headers: { Range: `bytes=${start}-${end}` } }).then(async (r) => {
      assert.equal(r.status, 206);
      assert.ok(Buffer.from(await r.arrayBuffer()).equals(big.subarray(start, end + 1)));
    }));
    jobs.push(fetch(`${base}/`).then(async (r) => assert.equal(await r.text(), "<!DOCTYPE html><title>home</title>")));
  }
  await Promise.all(jobs);
});

test("동시성: 받다가 끊는 손님이 많아도 다른 손님은 영향을 받지 않는다", async (t) => {
  const root = makeRoot(t);
  fs.writeFileSync(path.join(root, "images", "big.mp4"), crypto.randomBytes(4 * 1024 * 1024));
  const { base, port } = await startApp(t, { root });
  const quitters = Array.from({ length: 30 }, () => new Promise((resolve) => {
    const sock = net.connect(port, "127.0.0.1", () => sock.write("GET /images/big.mp4 HTTP/1.1\r\nHost: x\r\n\r\n"));
    sock.once("data", () => { sock.destroy(); resolve(); });
    sock.on("error", () => resolve());
  }));
  const normal = Array.from({ length: 30 }, () => fetch(`${base}/api/health`).then((r) => r.json()));
  const [, healthy] = await Promise.all([Promise.all(quitters), Promise.all(normal)]);
  assert.ok(healthy.every((h) => h.status === "ok"));
  assert.equal((await fetch(`${base}/images/big.mp4`, { headers: { Range: "bytes=0-9" } })).status, 206);
});

test("동시성: 서버 두 번 켰다 꺼도 기록이 이어진다(재시작)", async (t) => {
  const root = makeRoot(t);
  const file = path.join(root, "data", "events.json");
  for (let round = 1; round <= 3; round += 1) {
    const events = await new EventStore({ file, flushMs: 5 }).load();
    const { base, close } = await startApp(t, { root, events, rateLimit: { limit: 100000, windowMs: 60000 } });
    await Promise.all(Array.from({ length: 100 }, () => post(base, { type: "call", page: "index" }).then((r) => r.arrayBuffer())));
    await close();
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).counts["index:call"], round * 100);
  }
});
