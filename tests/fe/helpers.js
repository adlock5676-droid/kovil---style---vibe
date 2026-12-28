"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const Duda = require("../../js/main.js");

const ROOT = path.join(__dirname, "..", "..");

/* 화면 흉내: 필요한 브라우저 기능을 손으로 조작할 수 있게 만들어 줍니다. */
function makeWindow(html, opts = {}) {
  const dom = new JSDOM(html, { url: opts.url || "http://localhost:3000/index.html", pretendToBeVisual: false });
  const win = dom.window;
  const env = { win, doc: win.document, observers: [], frames: [], timers: [], images: [], beacons: [], fetches: [] };

  win.matchMedia = opts.noMatchMedia ? undefined : (q) => ({ matches: Boolean(opts.reduced) && q.includes("reduce"), media: q });

  if (!opts.noIO) {
    win.IntersectionObserver = class {
      constructor(cb, options) { this.cb = cb; this.options = options; this.targets = []; env.observers.push(this); }
      observe(el) { this.targets.push(el); }
      unobserve(el) { this.targets = this.targets.filter((t) => t !== el); }
      fire(entries) { this.cb(entries, this); }
    };
  } else delete win.IntersectionObserver;

  if (opts.noRaf) win.requestAnimationFrame = undefined;
  else win.requestAnimationFrame = (fn) => { env.frames.push(fn); return env.frames.length; };
  env.frame = (now) => { const fns = env.frames.splice(0); fns.forEach((fn) => fn(now)); return fns.length; };

  win.setTimeout = (fn, ms) => { const t = { fn, ms, cleared: false }; env.timers.push(t); return t; };
  win.clearTimeout = (t) => { if (t) t.cleared = true; };
  env.runTimers = (ms) => { const due = env.timers.filter((t) => !t.cleared && (ms === undefined || t.ms === ms)); due.forEach((t) => { t.cleared = true; t.fn(); }); return due.length; };

  win.Image = class { constructor() { env.images.push(this); } };
  win.HTMLMediaElement.prototype.pause = function () { this.pausedByTest = true; };
  win.HTMLMediaElement.prototype.play = opts.play || function () { this.playedByTest = true; return Promise.reject(new Error("자동 재생 막힘")); };

  if (opts.fetch !== undefined) win.fetch = opts.fetch === null ? undefined : (...a) => { env.fetches.push(a); return opts.fetch(...a); };
  if (opts.beacon !== null) {
    Object.defineProperty(win.navigator, "sendBeacon", { configurable: true, value: opts.beacon || ((url, body) => { env.beacons.push([url, body]); return true; }) });
  }
  return env;
}

const jsonResponse = (body, { ok = true, type = "application/json; charset=utf-8" } = {}) =>
  Promise.resolve({ ok, headers: { get: (n) => (n.toLowerCase() === "content-type" ? type : null) }, json: () => (body instanceof Error ? Promise.reject(body) : Promise.resolve(body)) });

const PAGE = `<!DOCTYPE html><html><body>
<header class="header"><div><nav class="nav" id="nav"><a href="about.html">소개</a><span class="plain">글자</span></nav>
<a class="header__call" href="#contact" data-phone><svg></svg>
 전화 상담
</a><button class="menu-btn" aria-expanded="false"></button></div></header>
<main>
<a class="cta__phone" href="#contact" data-phone data-phone-text></a>
<a class="tally__call" href="#" data-phone><i></i><b data-phone-text></b></a>
<span class="plainphone" data-phone data-phone-text></span>
<a class="nolabel" href="#x" data-phone>전화</a>
<ul class="marquee__track"><li>a</li><li>b</li></ul>
<div class="slot" id="img1" data-img="images/a.jpg" data-alt="설명"></div>
<div class="slot" id="img2" data-img="images/b.jpg"></div>
<div class="slot" id="img3" data-img=""></div>
<p class="reveal" id="r1"></p><p class="reveal" id="r2"></p>
<div class="banner__media"><video autoplay></video></div>
<ul id="auto" data-auto data-speed="100"><li>1</li><li>2</li><li>3</li></ul>
<ul id="auto-empty" data-auto></ul>
<div id="v1" data-video="images/v.mp4"><span class="slot__label">영상 자리</span></div>
<div id="v2" data-video=""></div>
<span id="c1" data-count="8320">8,320</span><span id="c2" data-count="abc">글자</span><span id="c3" data-count="">빈칸</span><span id="c4" data-count="-5">-5</span>
</main>
<footer class="footer"><dl>
<div><dt>대표</dt><dd><span class="todo">입력</span></dd></div>
<div><dt>사업자등록번호</dt><dd><span class="todo">입력</span></dd></div>
<div><dt> 주소 </dt><dd><span class="todo">입력</span></dd></div>
<div><dt>전화</dt><dd data-phone data-phone-text></dd></div>
<div><dt>빈줄</dt></div>
</dl></footer>
<div class="callbar"><a class="btn btn--call" href="#contact" data-phone><svg></svg>전화 상담하기</a></div>
</body></html>`;

const GOOD = { phone: "062-123-4567", kakao: "https://open.kakao.com/o/abc", company: { owner: "홍길동", bizNo: "123-45-67890", address: "광주광역시 북구" } };

/* 자리 잡기 값(화면 크기)을 원하는 대로 정합니다. */
function layout(el, props) {
  for (const [k, v] of Object.entries(props)) Object.defineProperty(el, k, { configurable: true, get: typeof v === "function" ? v : () => v });
}

const flush = async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setImmediate(r)); };

module.exports = { Duda, ROOT, makeWindow, jsonResponse, PAGE, GOOD, layout, flush, fs, path, JSDOM };
