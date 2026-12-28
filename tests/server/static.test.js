"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { Writable } = require("node:stream");
const { resolvePublicPath, parseRange, etagFor, etagMatches, serveStatic, MIME } = require("../../server/static.js");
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
  assert.equal(parseRange("bytes=50-10", 100), false);
  assert.equal(parseRange("bytes=0-0", 0), false);
  assert.equal(parseRange("bytes=99999999999999999999-", 100), false);
  assert.equal(parseRange("bytes=0-99999999999999999999999", 100).end, 99);
});

test("ETag 만들기와 비교", () => {
  const tag = etagFor({ size: 255, mtimeMs: 4096.7 });
  assert.equal(tag, 'W/"ff-1000"');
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
  assert.match(etag, /^W\/"[0-9a-f]+-[0-9a-f]+"$/);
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
  for (const range of ["bytes=20-", "bytes=30-40", "bytes=5-2", "bytes=-0"]) {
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
  const origDestroy = res.destroy.bind(res);
  res.destroy = (...a) => { destroyed = true; return origDestroy(...a); };
  res.on("error", () => {});
  const done = await serveStatic({ method: "GET", headers: {} }, res, root, "/images/a.mp4");
  assert.equal(done, true);
  assert.equal(destroyed, true);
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
  const { base } = await startApp(t, { root, events: { record: () => true, snapshot: () => ({}), close: async () => {} } });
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
