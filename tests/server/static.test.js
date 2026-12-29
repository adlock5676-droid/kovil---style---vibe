"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { Writable } = require("node:stream");
const { resolvePublicPath, parseRange, etagFor, etagMatches, notModifiedSince, serveStatic, MIME } = require("../../server/static.js");
const { makeRoot, startApp, rawRequest } = require("./helpers.js");

const ROOT = path.resolve("/site");
const rel = (r) => (r ? path.relative(ROOT, r.file).split(path.sep).join("/") : null);

test("공개 경로: 맨 위의 html 과 css·js·images 폴더만", () => {
  assert.equal(rel(resolvePublicPath(ROOT, "/")), "index.html");
  assert.equal(rel(resolvePublicPath(ROOT, "/index.html")), "index.html");
  assert.equal(rel(resolvePublicPath(ROOT, "/about")), "about.html");
  assert.equal(rel(resolvePublicPath(ROOT, "/trash-house.html")), "trash-house.html");
  assert.equal(rel(resolvePublicPath(ROOT, "/css/style.css")), "css/style.css");
  assert.equal(rel(resolvePublicPath(ROOT, "/js/main.js")), "js/main.js");
  assert.equal(rel(resolvePublicPath(ROOT, "/images/badges/naver.png")), "images/badges/naver.png");
  assert.equal(rel(resolvePublicPath(ROOT, "/images/A.MP4")), "images/A.MP4");
  assert.equal(resolvePublicPath(ROOT, "/images/a.mp4").ext, ".mp4");
  assert.equal(rel(resolvePublicPath(ROOT, "/images/%61.png")), "images/a.png");
  // 확장자 없는 한 단어 주소는 같은 이름의 html 로 봅니다(파일이 없으면 404).
  assert.equal(rel(resolvePublicPath(ROOT, "/images")), "images.html");
  assert.equal(rel(resolvePublicPath(ROOT, "/console")), "console.html");
});

test("공개하지 않는 경로는 모두 거절", () => {
  const bad = [
    "", "index.html", "/package.json", "/package-lock.json", "/.env", "/.git/config", "/.gitignore", "/server/app.js", "/tests/x.js",
    "/data/site.json", "/data/events.json", "/resources/logo.png", "/node_modules/jsdom/package.json",
    "/../etc/passwd", "/images/../server/app.js", "/images/..%2f..%2fpackage.json", "/%2e%2e/%2e%2e/x.html", "/images/%2e%2e/x.png",
    "/images//a.png", "//images/a.png", "/images/", "/images/a.png/", "/images\\a.png", "/images/..\\..\\x.html",
    "/images/%00.png", "/images/a.png%00.html", "/images/a.png::$DATA", "/index.html::$DATA", "/c:/windows/win.ini", "/images/c:x.png",
    "/images/a.png.", "/images/a.png ", "/index.html.", "/images/.hidden.png", "/images/a.txt", "/images/a.exe", "/images/noext", "/a.css", "/main.js",
    "/%", "/%E0%A4%A", "/images/한글.png", "/about.htm", "/CON", "/con.html", "/NUL", "/images/nul.png", "/images/COM1.svg", "/lpt9", "/images/a b.png",
  ];
  for (const p of bad) assert.equal(resolvePublicPath(ROOT, p), null, JSON.stringify(p));
});

test("Range 해석", () => {
  assert.equal(parseRange(undefined, 100), null);
  assert.equal(parseRange("bytes=-", 100), null);
  assert.equal(parseRange("items=0-1", 100), null);
  assert.equal(parseRange("bytes=0-1,5-6", 100), null);
  assert.equal(parseRange("bytes=a-b", 100), null);
  assert.deepEqual(parseRange("bytes=0-9", 100), { start: 0, end: 9 });
  assert.deepEqual(parseRange(" bytes=10- ", 100), { start: 10, end: 99 });
  assert.deepEqual(parseRange("bytes=90-500", 100), { start: 90, end: 99 });
  assert.deepEqual(parseRange("bytes=-10", 100), { start: 90, end: 99 });
  assert.deepEqual(parseRange("bytes=-500", 100), { start: 0, end: 99 });
  assert.deepEqual(parseRange("bytes=99-99", 100), { start: 99, end: 99 });
  assert.equal(parseRange("bytes=-0", 100), false);
  assert.equal(parseRange("bytes=100-", 100), false);
  assert.equal(parseRange("bytes=50-10", 100), null); // 끝이 시작보다 앞서면 무시(전체 전송)
  assert.equal(parseRange("bytes=500-10", 100), null);
  assert.equal(parseRange("bytes=0-0", 0), false);
  assert.equal(parseRange("bytes=99999999999999999999-", 100), false);
  assert.equal(parseRange("bytes=0-99999999999999999999999", 100).end, 99);
});

test("ETag 만들기와 비교", () => {
  const tag = etagFor({ size: 255, mtimeMs: 4096.7 });
  assert.equal(tag, '"ff-1000"');
  assert.equal(etagMatches('W/"ff-1000"', tag), true); // 바뀌었는지 묻는 비교는 약한 표시(W/)도 같은 것으로 봅니다.
  assert.equal(etagMatches(tag, tag), true);
  assert.equal(etagMatches('"ff-1000"', tag), true);
  assert.equal(etagMatches('"x", W/"ff-1000" ', tag), true);
  assert.equal(etagMatches(" * ", tag), true);
  assert.equal(etagMatches('"other"', tag), false);
  assert.equal(etagMatches(undefined, tag), false);
});

test("파일 내보내기: 종류·캐시·길이", async (t) => {
  const { base } = await startApp(t);
  const cases = [
    ["/", "text/html; charset=utf-8", "no-cache", "<!DOCTYPE html><title>home</title>"],
    ["/about", "text/html; charset=utf-8", "no-cache", "<!DOCTYPE html><title>about</title>"],
    ["/about.html?x=1#y", "text/html; charset=utf-8", "no-cache", "<!DOCTYPE html><title>about</title>"],
    ["/css/style.css", "text/css; charset=utf-8", "public, max-age=3600", "body{margin:0}"],
    ["/js/main.js", "text/javascript; charset=utf-8", "public, max-age=3600", "console.log(1)"],
    ["/images/sub/deep.svg", "image/svg+xml", "public, max-age=3600", "<svg/>"],
  ];
  for (const [url, type, cache, body] of cases) {
    const res = await fetch(base + url);
    assert.equal(res.status, 200, url);
    assert.equal(res.headers.get("content-type"), type);
    assert.equal(res.headers.get("cache-control"), cache);
    assert.equal(res.headers.get("accept-ranges"), "bytes");
    assert.equal(res.headers.get("content-length"), String(Buffer.byteLength(body)));
    assert.ok(res.headers.get("last-modified"));
    assert.equal(await res.text(), body);
  }
});

test("파일 내보내기: 없는 파일·폴더·감춘 파일은 404", async (t) => {
  const { base, port } = await startApp(t);
  for (const url of ["/none.html", "/images/none.png", "/images/sub", "/package.json", "/server/app.js", "/data/site.json", "/.env", "/images/note.txt"]) {
    const res = await fetch(base + url);
    assert.equal(res.status, 404, url);
    assert.match(await res.text(), /페이지를 찾을 수 없습니다/);
    assert.equal(res.headers.get("cache-control"), "no-store");
  }
  for (const p of ["/../package.json", "/images/../server/app.js", "/images/..%2f..%2fpackage.json", "/%2e%2e/package.json", "/images/%00"]) {
    const res = await rawRequest(port, { path: p });
    assert.equal(res.status, 404, p);
    assert.ok(!res.body.toString().includes("secret"));
  }
  const head = await rawRequest(port, { method: "HEAD", path: "/none.html" });
  assert.equal(head.status, 404);
  assert.equal(head.body.length, 0);
});

test("파일 내보내기: HEAD 는 머리말만", async (t) => {
  const { port } = await startApp(t);
  const res = await rawRequest(port, { method: "HEAD", path: "/images/a.mp4" });
  assert.equal(res.status, 200);
  assert.equal(res.headers["content-length"], "20");
  assert.equal(res.headers["content-type"], "video/mp4");
  assert.equal(res.body.length, 0);
});

test("파일 내보내기: 바뀌지 않았으면 304", async (t) => {
  const { port } = await startApp(t);
  const first = await rawRequest(port, { path: "/css/style.css" });
  const etag = first.headers.etag;
  assert.match(etag, /^"[0-9a-f]+-[0-9a-f]+"$/);
  const again = await rawRequest(port, { path: "/css/style.css", headers: { "If-None-Match": etag } });
  assert.equal(again.status, 304);
  assert.equal(again.body.length, 0);
  assert.equal(again.headers.etag, etag);
  const other = await rawRequest(port, { path: "/css/style.css", headers: { "If-None-Match": '"zzz"' } });
  assert.equal(other.status, 200);
});

test("파일 내보내기: 영상 일부만 요청(Range)", async (t) => {
  const { port } = await startApp(t);
  const full = "0123456789abcdefghij";
  const cases = [
    ["bytes=0-4", 206, "01234", "bytes 0-4/20"],
    ["bytes=10-", 206, "abcdefghij", "bytes 10-19/20"],
    ["bytes=-3", 206, "hij", "bytes 17-19/20"],
    ["bytes=15-999", 206, "fghij", "bytes 15-19/20"],
    ["bytes=0-0", 206, "0", "bytes 0-0/20"],
    ["bytes=0-1,4-5", 200, full, undefined],
    ["lines=1-2", 200, full, undefined],
  ];
  for (const [range, status, body, contentRange] of cases) {
    const res = await rawRequest(port, { path: "/images/a.mp4", headers: { Range: range } });
    assert.equal(res.status, status, range);
    assert.equal(res.body.toString(), body, range);
    assert.equal(res.headers["content-range"], contentRange, range);
    assert.equal(res.headers["content-length"], String(body.length), range);
  }
  const backwards = await rawRequest(port, { path: "/images/a.mp4", headers: { Range: "bytes=5-2" } });
  assert.equal(backwards.status, 200);
  assert.equal(backwards.body.toString(), full);
  for (const range of ["bytes=20-", "bytes=30-40", "bytes=-0"]) {
    const res = await rawRequest(port, { path: "/images/a.mp4", headers: { Range: range } });
    assert.equal(res.status, 416, range);
    assert.equal(res.headers["content-range"], "bytes */20");
  }
  const head = await rawRequest(port, { method: "HEAD", path: "/images/a.mp4", headers: { Range: "bytes=0-4" } });
  assert.equal(head.status, 206);
  assert.equal(head.headers["content-length"], "5");
  assert.equal(head.body.length, 0);
});

test("파일 내보내기: 빈 파일", async (t) => {
  const { port } = await startApp(t);
  const res = await rawRequest(port, { path: "/images/empty.png" });
  assert.equal(res.status, 200);
  assert.equal(res.headers["content-length"], "0");
  assert.equal(res.body.length, 0);
  const ranged = await rawRequest(port, { path: "/images/empty.png", headers: { Range: "bytes=0-" } });
  assert.equal(ranged.status, 416);
});

test("파일 내보내기: 보내는 도중 오류가 나면 연결을 닫는다", async (t) => {
  const root = makeRoot(t);
  let destroyed = false;
  const res = new Writable({ write: (chunk, enc, cb) => cb(new Error("끊김")) });
  res.writeHead = () => {};
  let socketDestroyed = false;
  res.socket = { destroy: () => { socketDestroyed = true; } };
  const origDestroy = res.destroy.bind(res);
  res.destroy = (...a) => { destroyed = true; return origDestroy(...a); };
  res.on("error", () => {});
  const done = await serveStatic({ method: "GET", headers: {}, socket: res.socket }, res, root, "/images/a.mp4");
  assert.equal(done, true);
  assert.equal(destroyed, true);
  assert.equal(socketDestroyed, true);
  // 연결 정보가 아직 없는 요청(앞선 응답을 기다리는 중)이어도 오류 없이 끝납니다.
  const res2 = new Writable({ write: (chunk, enc, cb) => cb(new Error("끊김")) });
  res2.writeHead = () => {};
  res2.on("error", () => {});
  assert.equal(await serveStatic({ method: "GET", headers: {}, socket: null }, res2, root, "/images/a.mp4"), true);
  assert.equal(res2.destroyed, true);
});

test("파일 내보내기: 대상이 아니면 아무것도 보내지 않고 false", async (t) => {
  const root = makeRoot(t);
  const res = { writeHead: () => assert.fail("보내면 안 됨") };
  assert.equal(await serveStatic({ method: "GET", headers: {} }, res, root, "/server/app.js"), false);
  assert.equal(await serveStatic({ method: "GET", headers: {} }, res, root, "/missing.html"), false);
  assert.equal(await serveStatic({ method: "GET", headers: {} }, res, root, "/images/sub"), false);
});

test("실제 사이트: 여덟 페이지와 공통 파일이 모두 나온다", async (t) => {
  const root = path.join(__dirname, "..", "..");
  const { base } = await startApp(t, { root, events: { record: () => true, snapshot: () => ({}), flush: async () => {}, close: async () => {} } });
  for (const page of require("../../js/site-rules.js").PAGES) {
    const res = await fetch(`${base}/${page}.html`);
    assert.equal(res.status, 200, page);
    assert.ok(/<script src="js\/site-rules\.js"><\/script>\s*<script src="js\/main\.js"><\/script>/.test(await res.text()), page);
  }
  for (const url of ["/css/style.css", "/js/main.js", "/js/site-rules.js", "/images/logo.svg"]) {
    assert.equal((await fetch(base + url)).status, 200, url);
  }
  for (const url of ["/package.json", "/server/app.js", "/data/site.json", "/tests/server/static.test.js", "/.gitignore", "/resources/logo.png"]) {
    assert.equal((await fetch(base + url)).status, 404, url);
  }
  assert.ok(Object.keys(MIME).length > 5);
  assert.ok(fs.existsSync(path.join(root, "index.html")));
});

test("이어받기(If-Range): 파일이 그대로일 때만 일부를 보내고, 바뀌었으면 전체를 보낸다", async (t) => {
  const { port } = await startApp(t);
  const head = await rawRequest(port, { method: "HEAD", path: "/images/a.mp4" });
  const etag = head.headers.etag;
  const modified = head.headers["last-modified"];
  const get = (ifRange) => rawRequest(port, { path: "/images/a.mp4", headers: { Range: "bytes=0-9", ...(ifRange === undefined ? {} : { "If-Range": ifRange }) } });
  for (const same of [undefined, etag, modified]) {
    const res = await get(same);
    assert.equal(res.status, 206, String(same));
    assert.equal(res.body.toString(), "0123456789");
  }
  for (const stale of ['W/"1-1"', '"stale"', `W/${etag}`, "Mon, 01 Jan 2001 00:00:00 GMT", "", "garbage"]) {
    const res = await get(stale);
    assert.equal(res.status, 200, stale);
    assert.equal(res.body.toString(), "0123456789abcdefghij");
    assert.equal(res.headers["content-range"], undefined);
    assert.equal(res.headers["content-length"], "20");
  }
  // 만족할 수 없는 범위라도 파일이 바뀌었으면 416 이 아니라 전체를 보냅니다.
  const res = await rawRequest(port, { path: "/images/a.mp4", headers: { Range: "bytes=999-", "If-Range": '"stale"' } });
  assert.equal(res.status, 200);
});

test("날짜로 묻기(If-Modified-Since): 바뀌지 않았으면 304", async (t) => {
  const { port, root } = await startApp(t);
  const file = path.join(root, "css", "style.css");
  fs.utimesSync(file, new Date("2026-03-04T05:06:07.890Z"), new Date("2026-03-04T05:06:07.890Z"));
  const get = (headers) => rawRequest(port, { path: "/css/style.css", headers });
  const first = await get({});
  assert.equal(first.headers["last-modified"], "Wed, 04 Mar 2026 05:06:07 GMT");
  const same = await get({ "If-Modified-Since": first.headers["last-modified"] });
  assert.equal(same.status, 304);
  assert.equal(same.body.length, 0);
  assert.equal(same.headers.etag, first.headers.etag);
  assert.equal((await get({ "If-Modified-Since": "Wed, 04 Mar 2026 05:06:08 GMT" })).status, 304);
  assert.equal((await get({ "If-Modified-Since": "Wed, 04 Mar 2026 05:06:06 GMT" })).status, 200);
  assert.equal((await get({ "If-Modified-Since": "yesterday" })).status, 200);
  assert.equal((await get({ "If-Modified-Since": "99999" })).status, 200); // 날짜 모양이 아니면 무시
  assert.equal((await get({ "If-Modified-Since": "2026-03-04T05:06:07Z" })).status, 200);
  assert.equal((await get({ "If-Modified-Since": "Fri, 01 Jan 2100 00:00:00 GMT" })).status, 200); // 앞날의 날짜는 믿지 않음
  assert.equal(notModifiedSince("Thu, 01 Jan 1970 00:00:05 GMT", { mtimeMs: 1000 }, 4000), false);
  assert.equal(notModifiedSince("Thu, 01 Jan 1970 00:00:05 GMT", { mtimeMs: 1000 }, 5000), true);
  // If-None-Match 가 같이 오면 그것만 봅니다.
  assert.equal((await get({ "If-None-Match": '"other"', "If-Modified-Since": first.headers["last-modified"] })).status, 200);
  assert.equal((await get({ "If-None-Match": first.headers.etag, "If-Modified-Since": "Mon, 01 Jan 2001 00:00:00 GMT" })).status, 304);
  assert.equal(notModifiedSince(undefined, { mtimeMs: 0 }), false);
  assert.equal(notModifiedSince(["a"], { mtimeMs: 0 }), false);
  assert.equal(notModifiedSince("Thu, 01 Jan 1970 00:00:01 GMT", { mtimeMs: 1999 }), true);
  assert.equal(notModifiedSince("Thu, 01 Jan 1970 00:00:01 GMT", { mtimeMs: 2000 }), false);
});

test("416 응답에도 길이와 저장 금지 머리말이 붙는다", async (t) => {
  const { port } = await startApp(t);
  const res = await rawRequest(port, { path: "/images/a.mp4", headers: { Range: "bytes=50-60" } });
  assert.equal(res.status, 416);
  assert.equal(res.headers["content-range"], "bytes */20");
  assert.equal(res.headers["cache-control"], "no-store");
  assert.equal(res.headers["content-length"], String(res.body.length));
  const head = await rawRequest(port, { method: "HEAD", path: "/images/a.mp4", headers: { Range: "bytes=50-60" } });
  assert.equal(head.status, 416);
  assert.equal(head.body.length, 0);
});

test("보내는 사이 파일이 줄어들면 연결을 끊어 받는 쪽이 기다리지 않게 한다", async (t) => {
  const { port, root } = await startApp(t);
  const file = path.join(root, "images", "a.mp4");
  const realStat = fs.promises.stat;
  // 크기를 잰 직후 파일이 줄어든 상황: 잰 크기(약속한 크기)가 실제보다 큽니다.
  t.mock.method(fs.promises, "stat", async (p) => {
    const stat = await realStat(p);
    if (p === file) stat.size = 5000;
    return stat;
  });
  const began = Date.now();
  const outcome = await rawRequest(port, { path: "/images/a.mp4" }).then((res) => ({ res }), (err) => ({ err }));
  assert.ok(Date.now() - began < 3000);
  assert.ok(outcome.err, "약속한 크기를 못 채웠으므로 정상 완료로 끝나면 안 됩니다");
  t.mock.restoreAll();
  assert.equal((await rawRequest(port, { path: "/images/a.mp4" })).body.length, 20);
});

test("요청 두 개를 겹쳐 보내고(파이프라인) 받지 않은 채 끊어도 서버가 죽지 않는다", async (t) => {
  const net = require("node:net");
  const root = makeRoot(t);
  fs.writeFileSync(path.join(root, "images", "big.mp4"), Buffer.alloc(24 * 1024 * 1024, 7));
  const { port, base, app } = await startApp(t, { root });
  const crashes = [];
  const onCrash = (err) => crashes.push(err);
  process.on("uncaughtException", onCrash);
  t.after(() => process.off("uncaughtException", onCrash));
  for (const count of [2, 3, 5]) {
    await Promise.all(Array.from({ length: 6 }, () => new Promise((resolve) => {
      const sock = net.connect(port, "127.0.0.1", () => {
        sock.write("GET /images/big.mp4 HTTP/1.1\r\nHost: x\r\n\r\n".repeat(count));
        sock.pause();
        setTimeout(() => { sock.destroy(); resolve(); }, 150);
      });
      sock.on("error", () => resolve());
    })));
  }
  await new Promise((r) => setTimeout(r, 400));
  assert.deepEqual(crashes.map((e) => e.message), []);
  assert.equal((await fetch(`${base}/api/health`)).status, 200);
  const full = await rawRequest(port, { path: "/images/big.mp4" });
  assert.equal(full.body.length, 24 * 1024 * 1024);
  const open = await new Promise((resolve) => app.server.getConnections((err, n) => resolve(n)));
  assert.ok(open <= 2, `남은 연결 ${open}`);
});

test("검색엔진용 파일: 맨 위 폴더의 sitemap.xml 과 robots.txt 만 예외로 내보낸다", async () => {
  const root = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "duda-seo-"));
  fs.writeFileSync(path.join(root, "sitemap.xml"), "<urlset></urlset>");
  fs.writeFileSync(path.join(root, "robots.txt"), "User-agent: *");
  fs.writeFileSync(path.join(root, "other.xml"), "x");
  fs.writeFileSync(path.join(root, "notes.txt"), "x");
  assert.equal(resolvePublicPath(root, "/sitemap.xml").type, "application/xml; charset=utf-8");
  assert.equal(resolvePublicPath(root, "/robots.txt").type, "text/plain; charset=utf-8");
  assert.equal(resolvePublicPath(root, "/favicon.ico").type, "image/x-icon");
  for (const url of ["/other.xml", "/notes.txt", "/images/sitemap.xml", "/Sitemap.xml"]) assert.equal(resolvePublicPath(root, url), null, url);
  fs.rmSync(root, { recursive: true, force: true });
});
