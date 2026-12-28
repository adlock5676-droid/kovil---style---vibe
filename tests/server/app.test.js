"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const crypto = require("node:crypto");
const { EventEmitter } = require("node:events");
const { createApp, readBody, sameOrigin, ipKey, tokenMatches, SECURITY_HEADERS, MAX_BODY, MAX_URL } = require("../../server/app.js");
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
  assert.deepEqual(await res.json(), { status: "ok", storage: "ok" });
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
  // 아주 큰 본문: 413 을 받거나, 서버가 먼저 끊어 보내던 쪽에서 연결 오류가 납니다. 다른 결과는 없어야 합니다.
  const huge = await rawRequest(port, { method: "POST", path: "/api/events", body: "x".repeat(200000) }).catch((err) => ({ err }));
  assert.ok(huge.status === 413 || ["ECONNRESET", "EPIPE", "ECONNABORTED"].includes(huge.err && huge.err.code), JSON.stringify([huge.status, huge.err && huge.err.code]));
  assert.equal((await fetch(`${base}/api/health`)).status, 200);
  // 글자 수가 아니라 바이트로 셉니다(한글은 3바이트).
  const korean = await rawRequest(port, { method: "POST", path: "/api/events", body: JSON.stringify({ type: "call", page: "index", pad: "가".repeat(400) }) });
  assert.equal(korean.status, 413);
});

test("버튼 기록: 보내다 끊긴 요청은 조용히 버린다", async (t) => {
  const { port, events, base } = await startApp(t);
  const res = await rawRequest(port, { method: "POST", path: "/api/events", headers: { "Content-Length": "500" }, body: '{"type":"call","page":"index"}', abortAfterWrite: true }); // 내용은 멀쩡하지만 다 보내기 전에 끊김
  assert.equal(res.aborted, true);
  await new Promise((r) => setTimeout(r, 200));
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
  for (const odd of ["ftp://a.com", "file://a.com", "chrome-extension://a.com", "null"]) assert.equal(sameOrigin({ headers: { host: "a.com", origin: odd } }), false, odd);
  // 프록시가 Host 를 바꿔 넘기는 경우: 미리 정한 공개 주소, 또는 프록시가 알려 준 원래 주소로 판단합니다.
  const proxied = { headers: { host: "127.0.0.1:3000", origin: "https://duda.example" } };
  assert.equal(sameOrigin(proxied), false);
  assert.equal(sameOrigin(proxied, { allowed: ["https://duda.example"] }), true);
  assert.equal(sameOrigin(proxied, { allowed: ["http://duda.example"] }), false); // http 와 https 는 다른 주소
  assert.equal(sameOrigin(proxied, { allowed: ["https://other.example"] }), false);
  const fwd = { headers: { ...proxied.headers, "x-forwarded-host": "duda.example" } };
  assert.equal(sameOrigin(fwd), false); // 프록시를 믿는다고 켜지 않으면 보지 않습니다.
  assert.equal(sameOrigin(fwd, { trustProxy: true }), true);
  assert.equal(sameOrigin({ headers: { ...proxied.headers, "x-forwarded-host": "duda.example, evil.example" } }, { trustProxy: true }), false);
  assert.equal(sameOrigin({ headers: { ...proxied.headers, "x-forwarded-host": "evil.example, duda.example" } }, { trustProxy: true }), true);
  assert.equal(sameOrigin(proxied, { trustProxy: true }), false);
  assert.equal(sameOrigin({ headers: { ...proxied.headers, "x-forwarded-host": ["duda.example"] } }, { trustProxy: true }), false);
});

test("접속 주소 이름표: IPv4 는 그대로, IPv6 는 앞 64비트로 묶는다", () => {
  assert.equal(ipKey("1.2.3.4"), "1.2.3.4");
  assert.equal(ipKey(" 1.2.3.4 "), "1.2.3.4");
  assert.equal(ipKey("::ffff:1.2.3.4"), "1.2.3.4");
  assert.equal(ipKey("::FFFF:1.2.3.4"), "1.2.3.4");
  assert.equal(ipKey("2001:db8:1:2:3:4:5:6"), "2001:db8:1:2::/64");
  assert.equal(ipKey("2001:0DB8:0001:0002:ffff:ffff:ffff:ffff"), "2001:db8:1:2::/64");
  assert.equal(ipKey("2001:db8::1"), "2001:db8:0:0::/64");
  assert.equal(ipKey("::1"), "0:0:0:0::/64");
  assert.equal(ipKey("::"), "0:0:0:0::/64");
  assert.equal(ipKey("fe80::1%eth0"), "fe80:0:0:0::/64");
  assert.equal(ipKey("2001:db8:1:2::"), "2001:db8:1:2::/64");
  assert.equal(ipKey("64:ff9b::1.2.3.4"), "64:ff9b:0:0::/64");
  assert.equal(ipKey("1:2:3:4:5:6:1.2.3.4"), "1:2:3:4::/64");
  for (const bad of [undefined, null, 7, "", "spoof1", "1.2.3", "1.2.3.4.5", "999.1.1.1", "x".repeat(20000), "1.2.3.4, 5.6.7.8", "<script>"]) assert.equal(ipKey(bad), null, String(bad).slice(0, 20));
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
  // 맨 끝 값(우리 프록시가 붙인 값)만 봅니다. 앞쪽 값은 보내는 쪽이 지어낼 수 있습니다.
  assert.equal((await post(on.base, ev, { "X-Forwarded-For": "9.9.9.9, 1.1.1.1" })).status, 204);
  assert.equal((await post(on.base, ev, { "X-Forwarded-For": "1.1.1.1" })).status, 429);
  for (let i = 0; i < 20; i += 1) assert.equal((await post(on.base, ev, { "X-Forwarded-For": `spoof${i}, 7.7.7.${i}, 1.1.1.1` })).status, 429, "앞쪽 값을 바꿔도 한도를 피할 수 없다");
  assert.equal((await post(on.base, ev, { "X-Forwarded-For": "2.2.2.2" })).status, 204);
  // 같은 IPv6 회선(/64)은 한 손님으로 봅니다.
  assert.equal((await post(on.base, ev, { "X-Forwarded-For": "2001:db8:1:2::1" })).status, 204);
  assert.equal((await post(on.base, ev, { "X-Forwarded-For": "2001:db8:1:2:aaaa:bbbb:cccc:dddd" })).status, 429);
  assert.equal((await post(on.base, ev, { "X-Forwarded-For": "2001:db8:1:3::1" })).status, 204);
  // 주소가 아닌 값·빈 값이면 실제 연결 주소로 구분합니다(이름표가 끝없이 늘지 않습니다).
  assert.equal((await post(on.base, ev, { "X-Forwarded-For": "  " })).status, 204);
  assert.equal((await post(on.base, ev)).status, 429);
  assert.equal((await post(on.base, ev, { "X-Forwarded-For": "x".repeat(5000) })).status, 429);
  assert.equal((await post(on.base, ev, { "X-Forwarded-For": "1.1.1.1, garbage" })).status, 429);
  const off = await startApp(t, { rateLimit: { limit: 1, windowMs: 60000 } });
  assert.equal((await post(off.base, ev, { "X-Forwarded-For": "1.1.1.1" })).status, 204);
  assert.equal((await post(off.base, ev, { "X-Forwarded-For": "2.2.2.2" })).status, 429); // 믿지 않으면 머리말로 속일 수 없습니다.
});

test("연결 주소를 알 수 없을 때도 동작한다", async (t) => {
  const root = makeRoot(t);
  let recorded = 0;
  const app = createApp({ root, site: SITE, events: { record: () => { recorded += 1; return true; }, snapshot: () => ({}), flush: async () => {}, close: async () => {} } });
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
  const { port } = await startApp(t, { adminToken: "s3cret-Token_42", authLimit: { limit: 1000, windowMs: 60000 } });
  const ask = (auth) => rawRequest(port, { path: "/api/stats", headers: auth === undefined ? {} : { Authorization: auth } });
  // 먼저 맞는 암호가 통하는 것을 확인해야, 아래의 "틀린 경우"가 정말 암호 때문에 막힌 것임을 알 수 있습니다.
  assert.equal((await ask("Bearer s3cret-Token_42")).status, 200);
  for (const auth of [undefined, "", "Bearer", "Bearer ", "Bearer wrong", "bearer s3cret-Token_42", "BEARER s3cret-Token_42", "Basic s3cret-Token_42", "Bearer  s3cret-Token_42", "Bearer s3cret-Token_42x", "Bearer s3cret-Token_4", "Bearer S3CRET-TOKEN_42", "s3cret-Token_42", "Bearer s3cret-Token_42, Bearer x"]) {
    const res = await ask(auth);
    assert.equal(res.status, 401, String(auth));
    assert.equal(res.headers["www-authenticate"], 'Bearer realm="stats"');
    assert.ok(!res.body.toString().includes("pages"));
  }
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
  const events = { record: () => { throw new Error("내부 고장"); }, snapshot: () => { throw new Error("집계 고장"); }, flush: async () => {}, close: async () => {} };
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
  const app = createApp({ root: makeRoot(t), site: SITE, events: { record: () => true, snapshot: () => ({}), flush: async () => {}, close: async () => {} } });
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
  assert.match(await send("GET * HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n"), /^HTTP\/1\.1 404/);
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

test("집계: 암호를 여러 번 틀리면 그 시간 동안은 맞는 암호도 받지 않는다(맞았는지 알려 주지 않음)", async (t) => {
  const { base } = await startApp(t, { adminToken: "right-token-123456", authLimit: { limit: 3, windowMs: 60000 } });
  const ask = (token) => fetch(`${base}/api/stats`, { headers: token === undefined ? {} : { Authorization: `Bearer ${token}` } });
  assert.equal((await ask("right-token-123456")).status, 200);
  for (let i = 0; i < 3; i += 1) assert.equal((await ask(`guess${i}`)).status, 401);
  for (const token of ["guess-more", "right-token-123456", undefined]) {
    const blocked = await ask(token);
    assert.equal(blocked.status, 429, String(token)); // 맞는 암호와 틀린 암호의 답이 같아야 추측에 쓸 수 없습니다.
    assert.equal(blocked.headers.get("retry-after"), "60");
    assert.ok(!(await blocked.text()).includes("pages"));
  }
  assert.equal((await post(base, { type: "call", page: "index" })).status, 204); // 버튼 기록 한도와는 따로 셉니다.
  // 맞는 암호만 쓰는 동안에는 아무리 많이 봐도 막히지 않습니다.
  const calm = await startApp(t, { adminToken: "right-token-123456", authLimit: { limit: 3, windowMs: 60000 } });
  for (let i = 0; i < 10; i += 1) assert.equal((await fetch(`${calm.base}/api/stats`, { headers: { Authorization: "Bearer right-token-123456" } })).status, 200);
});

test("집계: 시간이 지나면 다시 받는다", async (t) => {
  let now = 0;
  const { base } = await startApp(t, { adminToken: "right-token-123456", authLimit: { limit: 1, windowMs: 1000, now: () => now } });
  const ask = (token) => fetch(`${base}/api/stats`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal((await ask("wrong")).status, 401);
  assert.equal((await ask("right-token-123456")).status, 429);
  now = 1000;
  assert.equal((await ask("right-token-123456")).status, 200);
});

test("건강 확인: 집계 저장이 실패하고 있으면 storage 가 error 로 보인다", async (t) => {
  const { base, events } = await startApp(t);
  events.lastError = new Error("디스크 고장");
  const body = await (await fetch(`${base}/api/health`)).json();
  assert.deepEqual(body, { status: "ok", storage: "error" });
  assert.ok(!JSON.stringify(body).includes("디스크")); // 속사정은 내보내지 않습니다.
  events.lastError = null;
});

test("프록시가 Host 를 바꿔 넘겨도 공개 주소를 정해 두면 버튼 기록을 받는다", async (t) => {
  const { port } = await startApp(t, { publicOrigins: ["https://duda.example"] });
  const send = (origin) => rawRequest(port, { method: "POST", path: "/api/events", headers: { Origin: origin, Host: "127.0.0.1:3000" }, body: '{"type":"call","page":"index"}' });
  assert.equal((await send("https://duda.example")).status, 204);
  assert.equal((await send("https://evil.example")).status, 403);
  const viaProxy = await startApp(t, { trustProxy: true });
  const res = await rawRequest(viaProxy.port, { method: "POST", path: "/api/events", headers: { Origin: "https://duda.example", Host: "127.0.0.1:3000", "X-Forwarded-Host": "duda.example", "X-Forwarded-For": "8.8.8.8" }, body: '{"type":"call","page":"index"}' });
  assert.equal(res.status, 204);
});

/* 큰 파일을 달라고 해 놓고 받지 않는 연결을 만듭니다. */
function stalledClients(port, count, file) {
  return Promise.all(Array.from({ length: count }, () => new Promise((resolve) => {
    const sock = net.connect(port, "127.0.0.1", () => {
      sock.write(`GET /images/${file} HTTP/1.1\r\nHost: x\r\n\r\n`);
      sock.pause(); // 받지 않고 멈춰 있습니다.
      setTimeout(() => resolve(sock), 150);
    });
    sock.on("error", () => {});
  })));
}
const waitClosed = (sock, ms) => new Promise((resolve) => {
  if (sock.destroyed) return resolve(true);
  const timer = setTimeout(() => resolve(false), ms);
  sock.once("close", () => { clearTimeout(timer); resolve(true); });
  sock.resume(); // 끊겼는지 알려면 다시 읽어야 합니다.
  return undefined;
});

test("받다가 멈춘 연결이 있어도 서버 닫기는 정해 둔 시간 안에 끝나고 기록은 저장된다", async (t) => {
  const root = makeRoot(t);
  fs.writeFileSync(path.join(root, "images", "big.mp4"), Buffer.alloc(40 * 1024 * 1024, 1));
  const { base, port, close } = await startApp(t, { root, closeGraceMs: 300 });
  const socks = await stalledClients(port, 20, "big.mp4");
  t.after(() => socks.forEach((s) => s.destroy()));
  assert.equal((await post(base, { type: "kakao", page: "about" })).status, 204);
  const began = Date.now();
  const first = close();
  await first;
  assert.ok(Date.now() - began < 5000, `닫는 데 ${Date.now() - began}ms`);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, "data", "events.json"), "utf8")).counts["about:kakao"], 1);
  await assert.rejects(fetch(`${base}/api/health`));
});

test("서버 닫기를 두 번 불러도 한 번만 닫는다", async (t) => {
  const { app } = await startApp(t);
  const a = app.close();
  const b = app.close();
  assert.equal(a, b);
  await a;
  assert.equal(app.close(), a);
});

test("받지도 보내지도 않고 멈춘 연결은 서버가 끊는다", async (t) => {
  const root = makeRoot(t);
  fs.writeFileSync(path.join(root, "images", "big.mp4"), Buffer.alloc(40 * 1024 * 1024, 1));
  const { base, port, app: app0 } = await startApp(t, { root, socketTimeoutMs: 300 });
  const server0 = app0.server;
  const socks = await stalledClients(port, 5, "big.mp4");
  t.after(() => socks.forEach((s) => s.destroy()));
  const idle = await new Promise((resolve) => { const s = net.connect(port, "127.0.0.1", () => resolve(s)); }); // 아무것도 보내지 않는 연결
  t.after(() => idle.destroy());
  await new Promise((r) => setTimeout(r, 1500));
  // 서버 쪽에서 세어 봅니다: 멈춘 내려받기 5개와 말 없는 연결 1개가 모두 끊겨 있어야 합니다.
  const remaining = await new Promise((resolve) => server0.getConnections((err, n) => resolve(n)));
  assert.equal(remaining, 0);
  assert.equal(await waitClosed(idle, 2000), true);
  assert.equal((await fetch(`${base}/api/health`)).status, 200);
  const server = (await startApp(t, { root })).app.server;
  assert.equal(server.timeout, 60000); // 기본값
  assert.equal(server.maxConnections, 1000);
});

test("동시에 받는 연결 수에 한도가 있다", async (t) => {
  const { port, app } = await startApp(t, { maxConnections: 3 });
  assert.equal(app.server.maxConnections, 3);
  const open = () => new Promise((resolve) => {
    const s = net.connect(port, "127.0.0.1");
    let closed = false;
    s.on("close", () => { closed = true; });
    s.on("error", () => {});
    setTimeout(() => resolve({ s, closed: () => closed }), 250);
  });
  const conns = [];
  for (let i = 0; i < 6; i += 1) conns.push(await open());
  t.after(() => conns.forEach((c) => c.s.destroy()));
  assert.equal(conns.filter((c) => !c.closed()).length, 3);
});

test("서버 닫기: 집계 저장이 멈춰 있어도(먹통 디스크) 정해 둔 시간 안에 끝나고 그 사실을 알린다", async (t) => {
  const logs = [];
  const never = new Promise(() => {});
  const events = { record: () => true, snapshot: () => ({}), lastError: null, flush: () => never, close: () => never };
  const { app } = await startApp(t, { events, closeGraceMs: 200, log: (e) => logs.push(e.message) });
  const began = Date.now();
  await app.close();
  assert.ok(Date.now() - began < 3000, `닫는 데 ${Date.now() - began}ms`);
  assert.equal(logs.length, 1);
  assert.ok(logs[0].includes("집계 저장이 끝나지 않았습니다"), logs[0]);
});

test("서버 닫기: 집계 저장이 오류를 내도 닫기는 끝나고 오류는 기록된다", async (t) => {
  const logs = [];
  const events = { record: () => true, snapshot: () => ({}), lastError: null, flush: () => Promise.reject(new Error("저장 고장")), close: () => Promise.reject(new Error("닫기 고장")) };
  const { app, base } = await startApp(t, { events, log: (e) => logs.push(e.message) });
  await app.close();
  assert.deepEqual(logs, ["저장 고장", "닫기 고장"]);
  await assert.rejects(fetch(`${base}/api/health`));
});

test("서버 닫기: 처리 중이던 버튼 기록은 빠지지도 두 번 세지도 않는다", async (t) => {
  const { base, root, close } = await startApp(t, { rateLimit: { limit: 100000, windowMs: 60000 } });
  const sent = [];
  for (let i = 0; i < 10; i += 1) sent.push(Promise.resolve((await post(base, { type: "call", page: "index" })).status)); // 닫기 전에 끝난 것
  for (let i = 0; i < 60; i += 1) sent.push(post(base, { type: "call", page: "index" }).then((r) => r.status, () => "끊김"));
  await new Promise((r) => setTimeout(r, 5));
  await close();
  const results = await Promise.all(sent);
  const accepted = results.filter((s) => s === 204).length;
  assert.ok(results.every((s) => s === 204 || s === "끊김" || s === 422), JSON.stringify([...new Set(results)]));
  const saved = JSON.parse(fs.readFileSync(path.join(root, "data", "events.json"), "utf8"));
  assert.ok(accepted >= 10);
  assert.equal(saved.counts["index:call"], accepted); // 받았다고 답한 것만큼만 파일에 있습니다.
});

test("프록시를 믿도록 켰는데 손님 주소가 오지 않으면 한 번만 알린다", async (t) => {
  const logs = [];
  const { base } = await startApp(t, { trustProxy: true, log: (e) => logs.push(e.message) });
  for (let i = 0; i < 3; i += 1) assert.equal((await post(base, { type: "call", page: "index" })).status, 204);
  assert.equal((await post(base, { type: "call", page: "index" }, { "X-Forwarded-For": "not-an-ip" })).status, 204);
  assert.equal(logs.length, 1);
  assert.ok(logs[0].includes("X-Forwarded-For"), logs[0]);
  const fine = [];
  const ok = await startApp(t, { trustProxy: true, log: (e) => fine.push(e.message) });
  await post(ok.base, { type: "call", page: "index" }, { "X-Forwarded-For": "8.8.8.8" });
  assert.deepEqual(fine, []);
});
