"use strict";
/* 실측 점검: 진짜 서버를 켜고 진짜 크롬으로 모든 페이지를 여러 화면 크기에서 열어 봅니다.
     npm run audit                 전체 점검
     npm run audit -- --quick      화면 크기 몇 개만 빠르게
   확인하는 것
     1) 가로로 넘치는 곳(옆으로 스크롤이 생기는 곳)이 있는지
     2) 글자가 잘려 보이지 않는 곳이 있는지
     3) 깨진 그림, 스크립트 오류, 보안 정책 위반, 실패한 요청이 있는지
     4) 화면의 전화번호·카카오톡 주소·사업자 정보가 서버가 준 값과 같은지 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { start } = require("../../server/index.js");
const rules = require("../../js/site-rules.js");

const ROOT = path.join(__dirname, "..", "..");
const QUICK = process.argv.includes("--quick");
const ONLY = (process.argv.find((a) => a.startsWith("--only=")) || "").slice(7).split(",").filter(Boolean).map(Number);
const PAGES_ONLY = (process.argv.find((a) => a.startsWith("--pages=")) || "").slice(8).split(",").filter(Boolean);
const WORKERS = 4;

const VIEWPORTS = [
  [240, 320, "아주 작은 화면"], [280, 653, "접는 폰 바깥 화면"], [320, 568, "작은 폰"], [344, 882, "접는 폰"], [360, 740, "보통 폰"],
  [375, 667, "아이폰 SE"], [390, 844, "아이폰"], [412, 915, "큰 안드로이드"], [430, 932, "큰 아이폰"], [480, 854, "넓은 폰"],
  [540, 720, "접는 폰 펼침"], [568, 320, "작은 폰 가로"], [600, 960, "작은 태블릿"], [667, 375, "폰 가로"], [768, 1024, "태블릿"],
  [820, 1180, "태블릿"], [844, 390, "폰 가로"], [900, 600, "경계 폭"], [901, 600, "경계 폭 +1"], [912, 1368, "큰 태블릿"],
  [1024, 600, "작은 노트북"], [1024, 768, "태블릿 가로"], [1280, 720, "노트북"], [1366, 768, "노트북"], [1440, 900, "노트북"],
  [1536, 864, "노트북"], [1920, 1080, "모니터"], [2560, 1440, "큰 모니터"], [3440, 1440, "와이드 모니터"], [3840, 2160, "4K 모니터"],
];
const QUICK_SET = new Set([280, 360, 390, 768, 1024, 1366, 1920]);

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ];
  return candidates.find((p) => p && fs.existsSync(p));
}

/* 크롬 조종 통로(CDP) */
class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map(); // sessionId → fn
    this.ws.addEventListener("message", (e) => {
      const msg = JSON.parse(e.data);
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`));
        else p.resolve(msg.result);
      } else if (msg.sessionId && this.listeners.has(msg.sessionId)) this.listeners.get(msg.sessionId)(msg);
    });
  }
  open() {
    return new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", () => reject(new Error("크롬에 연결하지 못했습니다")), { once: true });
    });
  }
  send(method, params = {}, sessionId) {
    const id = (this.id += 1);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }
}

/* 페이지 안에서 돌리는 측정 코드 */
const MEASURE = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  if (window.Duda && Duda.controller) await Duda.controller.ready;
  if (document.fonts && document.fonts.ready) await Promise.race([document.fonts.ready, sleep(3000)]);
  // 부드럽게 움직이는 스크롤은 끕니다. 켜 두면 스크롤이 끝나기 전에 재게 되어 결과가 흔들립니다.
  document.documentElement.style.scrollBehavior = "auto";
  // 아래로 끝까지 내려가며 늦게 읽는 그림을 모두 불러옵니다.
  const total = () => document.documentElement.scrollHeight;
  for (let y = 0; y < total(); y += Math.max(innerHeight * 0.8, 200)) { scrollTo(0, y); await sleep(40); }
  scrollTo(0, total()); await sleep(150);
  await Promise.race([Promise.all(Array.from(document.images).filter((i) => !i.complete).map((i) => new Promise((r) => { i.onload = i.onerror = r; }))), sleep(4000)]);
  scrollTo(0, 0); await sleep(100);

  const vw = document.documentElement.clientWidth;
  const name = (el) => {
    const parts = [];
    for (let n = el; n && n.nodeType === 1 && parts.length < 4; n = n.parentElement) {
      parts.unshift(n.tagName.toLowerCase() + (n.id ? "#" + n.id : "") + (typeof n.className === "string" && n.className.trim() ? "." + n.className.trim().split(/\\s+/).slice(0, 2).join(".") : ""));
    }
    return parts.join(" > ");
  };
  const clipsX = (el) => { const o = getComputedStyle(el).overflowX; return o === "hidden" || o === "clip" || o === "auto" || o === "scroll"; };
  const insideClipper = (el) => { for (let n = el.parentElement; n && n !== document.documentElement; n = n.parentElement) if (n !== document.body && clipsX(n)) return true; return false; };
  const visible = (el, r) => { const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none"; };

  const overflow = [];
  const clipped = [];
  const tiny = [];
  for (const el of document.querySelectorAll("body *")) {
    if (el.closest("svg") && el.tagName.toLowerCase() !== "svg") continue;
    const r = el.getBoundingClientRect();
    if (!visible(el, r)) continue;
    const cs = getComputedStyle(el);
    if ((r.right > vw + 1 || r.left < -1) && cs.position !== "fixed" && !insideClipper(el) && !el.closest("[aria-hidden='true']")) {
      if (overflow.length < 8) overflow.push({ el: name(el), left: Math.round(r.left), right: Math.round(r.right), vw });
    }
    const ownText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim());
    if (ownText) {
      // 글자가 상자보다 넓은데 잘리게 되어 있으면 손님 눈에 글자가 끊겨 보입니다.
      if (el.scrollWidth > el.clientWidth + 1 && (cs.overflowX === "hidden" || cs.overflowX === "clip") && cs.textOverflow !== "ellipsis" && !el.classList.contains("sr-only")) {
        if (r.width > 4 && clipped.length < 8) clipped.push({ el: name(el), text: el.textContent.trim().slice(0, 24), need: el.scrollWidth, has: el.clientWidth });
      }
      if (parseFloat(cs.fontSize) < 10 && r.width > 4 && r.height > 4 && tiny.length < 8) tiny.push({ el: name(el), size: cs.fontSize });
    }
  }
  // 버튼·링크 안의 글자나 그림이 버튼 밖으로 밀려 나갔는지(옆 버튼에 가려지거나 잘려 보임)
  const spill = [];
  for (const box of document.querySelectorAll("a, button")) {
    const br = box.getBoundingClientRect();
    if (!visible(box, br) || getComputedStyle(box).display === "inline") continue;
    for (const kid of box.querySelectorAll("*")) {
      const kr = kid.getBoundingClientRect();
      if (!visible(kid, kr) || getComputedStyle(kid).position === "absolute") continue;
      if (kr.right > br.right + 1.5 || kr.left < br.left - 1.5) {
        if (spill.length < 8) spill.push({ el: name(kid), text: kid.textContent.trim().slice(0, 16), over: Math.round(Math.max(kr.right - br.right, br.left - kr.left)) });
        break;
      }
    }
  }
  // 한 줄이어야 하는 전화번호가 두 줄로 꺾였는지: 글자가 놓인 줄의 수를 직접 셉니다.
  const wrapped = [];
  for (const el of document.querySelectorAll("[data-phone-text]")) {
    const r = el.getBoundingClientRect();
    if (!visible(el, r) || !el.textContent.trim()) continue;
    const range = document.createRange();
    range.selectNodeContents(el);
    const tops = new Set(Array.from(range.getClientRects()).filter((q) => q.width > 0).map((q) => Math.round(q.top)));
    if (tops.size > 1) wrapped.push({ el: name(el), lines: tops.size });
  }
  // 페이지가 화면보다 넓을 때: 무엇이 가장 멀리 삐져나갔는지(잘리는 상자 안쪽 포함)
  const widest = [];
  if (document.scrollingElement.scrollWidth - document.scrollingElement.clientWidth > 1) {
    const all = Array.from(document.querySelectorAll("body *")).map((el) => [el, el.getBoundingClientRect()]).filter(([el, q]) => q.width > 0 && q.right > vw + 1 && getComputedStyle(el).position !== "fixed" && !insideClipper(el));
    all.sort((x, y) => y[1].right - x[1].right);
    const seen = new Set();
    for (const [el, q] of all) {
      // 조상이 이미 목록에 있으면 건너뜁니다(가장 바깥 원인만).
      let dup = false;
      for (let n = el.parentElement; n; n = n.parentElement) if (seen.has(n)) dup = true;
      seen.add(el);
      if (!dup && widest.length < 4) widest.push({ el: name(el), right: Math.round(q.right), clipped: insideClipper(el) });
    }
  }
  // 스크립트가 막힌 상태를 볼 때는, 숨긴 내용을 다시 보여 주는 안전장치(3초)가 돌 때까지 기다립니다.
  if (!window.Duda) await sleep(3400);
  const ownTextOf = (el) => Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim());
  const header = document.querySelector(".header");
  const headerBottom = () => (header && getComputedStyle(header).position === "fixed" ? header.getBoundingClientRect().bottom : 0);
  const jump = async (y) => { scrollTo({ top: y, behavior: "instant" }); await sleep(60); };

  // 스크롤해도 끝내 나타나지 않는 내용(투명하게 숨겨진 채 남은 것)
  // 빠르게 훑느라 아직 안 나타난 것은 하나씩 화면 가운데로 데려와 나타날 시간을 준 뒤에 판단합니다.
  const hidden = [];
  const faint = (el) => parseFloat(getComputedStyle(el).opacity) < 0.05 && el.textContent.trim();
  const late = Array.from(document.querySelectorAll(".reveal")).filter(faint);
  // 세로로만 데려옵니다. 옆으로 넘기는 줄 안의 카드를 가운데로 끌어오면, 손님이 넘기기 전에는 안 보이는 문제를 놓칩니다.
  for (const el of late) { scrollTo(0, Math.max(0, el.getBoundingClientRect().top + scrollY - innerHeight / 2)); await sleep(150); }
  if (late.length) await sleep(900);
  for (const el of late) if (faint(el) && hidden.length < 4) hidden.push({ el: name(el), text: el.textContent.trim().slice(0, 20) });
  // 스크립트가 막힌 화면에서 흐리게(절반 미만) 남은 글자: "나타나기 전" 상태에 갇힌 것
  const dim = [];
  if (!window.Duda) {
    for (const el of document.querySelectorAll("main *")) {
      if (!ownTextOf(el) || el.closest("[aria-hidden='true']")) continue;
      const r = el.getBoundingClientRect();
      if (!visible(el, r)) continue;
      let alpha = 1;
      for (let n = el; n && n.nodeType === 1; n = n.parentElement) alpha *= parseFloat(getComputedStyle(n).opacity);
      if (alpha < 0.5 && alpha >= 0.05 && dim.length < 4) dim.push({ el: name(el), text: el.textContent.trim().slice(0, 16), alpha: Math.round(alpha * 100) });
    }
  }
  // 글자도 그림도 이름도 없는 빈 버튼·링크
  const empty = [];
  for (const el of document.querySelectorAll("a, button")) {
    const r = el.getBoundingClientRect();
    if (!visible(el, r) || el.closest("[aria-hidden='true']")) continue;
    if (!el.textContent.trim() && !el.getAttribute("aria-label") && !el.querySelector("img[alt]:not([alt='']), svg[aria-label]") && empty.length < 4) empty.push({ el: name(el) });
  }

  // 모바일 메뉴: 열었을 때 모든 항목에 손이 닿는지(화면 밖이거나 아래 상담 바에 가려지면 안 됨)
  const menu = [];
  const menuBtn = document.querySelector(".menu-btn");
  const nav = document.querySelector(".nav");
  if (window.Duda && menuBtn && nav && visible(menuBtn, menuBtn.getBoundingClientRect())) {
    menuBtn.click();
    await sleep(80);
    const bar = document.querySelector(".callbar");
    const barRect = bar ? bar.getBoundingClientRect() : null;
    const floor = barRect && visible(bar, barRect) ? barRect.top : innerHeight;
    const links = Array.from(nav.querySelectorAll("a"));
    if (!nav.classList.contains("is-open") || !links.length) menu.push({ what: "메뉴가 열리지 않음" });
    if (menuBtn.getAttribute("aria-expanded") !== "true") menu.push({ what: "열림 상태 표시(aria-expanded)가 바뀌지 않음" });
    for (const a of links) {
      a.scrollIntoView({ block: "nearest", behavior: "instant" });
      await sleep(20);
      const r = a.getBoundingClientRect();
      const hit = document.elementFromPoint(Math.min(Math.max(r.left + r.width / 2, 1), vw - 1), r.top + r.height / 2);
      if (r.top < headerBottom() - 1 || r.bottom > floor + 1 || !hit || !(hit === a || a.contains(hit))) menu.push({ what: "닿지 않는 메뉴 항목", text: a.textContent.trim().slice(0, 12), top: Math.round(r.top), bottom: Math.round(r.bottom), floor: Math.round(floor) });
    }
    menuBtn.click();
    await sleep(60);
    if (nav.classList.contains("is-open")) menu.push({ what: "메뉴가 닫히지 않음" });
    await jump(0);
  }

  // 페이지 안 이동(#contact 등): 도착했을 때 첫 글자가 고정 헤더에 가려지는지
  const anchors = [];
  const ids = Array.from(new Set(Array.from(document.querySelectorAll("a[href^='#']")).map((a) => a.getAttribute("href").slice(1)).filter(Boolean)));
  for (const id of ids) {
    const target = document.getElementById(id);
    if (!target) { anchors.push({ id, what: "도착할 곳이 없음" }); continue; }
    target.scrollIntoView({ block: "start", behavior: "instant" });
    await sleep(80);
    const first = [target, ...target.querySelectorAll("*")].find((el) => { const r = el.getBoundingClientRect(); return ownTextOf(el) && visible(el, r) && !el.closest("[aria-hidden='true']"); });
    if (!first) continue;
    const range = document.createRange();
    range.selectNodeContents(first);
    const rects = Array.from(range.getClientRects()).filter((q) => q.width > 0);
    const top = rects.length ? Math.min(...rects.map((q) => q.top)) : first.getBoundingClientRect().top;
    if (top < headerBottom() - 1) anchors.push({ id, what: "헤더에 가림", top: Math.round(top), header: Math.round(headerBottom()), text: first.textContent.trim().slice(0, 14) });
  }

  // 맨 아래까지 내렸을 때: 떠 있는 상담 버튼·상담 바가 푸터 글자를 덮는지
  const covered = [];
  await jump(total());
  const floats = Array.from(document.querySelectorAll(".dock__btn, .callbar")).map((el) => [el, el.getBoundingClientRect()]).filter(([el, r]) => visible(el, r));
  for (const el of document.querySelectorAll(".footer *")) {
    if (!ownTextOf(el)) continue;
    const range = document.createRange();
    range.selectNodeContents(el);
    for (const q of range.getClientRects()) {
      if (q.width <= 0) continue;
      const over = floats.find(([, r]) => q.left < r.right - 1 && q.right > r.left + 1 && q.top < r.bottom - 1 && q.bottom > r.top + 1);
      if (over && covered.length < 4) { covered.push({ el: name(el), text: el.textContent.trim().slice(0, 16), by: name(over[0]) }); break; }
    }
  }
  // 고정 헤더와 아래 상담 바가 화면을 얼마나 차지하는지
  const fixedShare = Math.round(((headerBottom() + floats.filter(([el]) => el.classList.contains("callbar")).reduce((sum, [, r]) => sum + r.height, 0)) / innerHeight) * 100);
  await jump(0);

  const root = document.scrollingElement;
  const footer = {};
  document.querySelectorAll(".footer dl > div").forEach((row) => { const dt = row.querySelector("dt"), dd = row.querySelector("dd"); if (dt && dd) footer[dt.textContent.trim()] = dd.textContent.trim(); });
  return {
    vw, pageOverflow: root.scrollWidth - root.clientWidth,
    overflow, clipped, tiny, wrapped, widest, spill, hidden, dim, empty, menu, anchors, covered, fixedShare, hasScript: Boolean(window.Duda),
    brokenImages: Array.from(document.images).filter((i) => i.complete && i.naturalWidth === 0 && i.getAttribute("src")).map((i) => i.getAttribute("src")),
    phoneTexts: Array.from(new Set(Array.from(document.querySelectorAll("[data-phone-text]")).map((e) => e.textContent.trim()))),
    telHrefs: Array.from(new Set(Array.from(document.querySelectorAll("a[data-phone]")).map((e) => e.getAttribute("href")))),
    kakaoHrefs: Array.from(new Set(Array.from(document.querySelectorAll("a[data-kakao]")).map((e) => e.getAttribute("href")))),
    footer, online: Boolean(window.Duda && Duda.controller && Duda.controller.state.online), siteErrors: window.Duda && Duda.controller ? Duda.controller.state.errors : ["스크립트 없음"],
    docHeight: total(),
  };
})()`;

async function main() {
  const chromePath = findChrome();
  if (!chromePath) {
    console.error("크롬을 찾지 못했습니다. CHROME_PATH 환경 변수에 크롬 위치를 넣어 주세요.");
    process.exit(2);
  }
  // --site=파일 : 다른 사이트 정보(예: 실제 번호와 긴 주소)를 넣은 상태로 점검합니다. 집계는 임시 파일에 씁니다.
  const siteArg = (process.argv.find((a) => a.startsWith("--site=")) || "").slice(7);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "duda-audit-data-"));
  const env = { PORT: "0", HOST: "127.0.0.1", EVENTS_FILE: path.join(scratch, "events.json") };
  if (siteArg) env.SITE_FILE = path.resolve(siteArg);
  const app = await start({ env, root: ROOT, log: () => {} });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const site = await (await fetch(`${base}/api/site`)).json();

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "duda-audit-"));
  const chrome = spawn(chromePath, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--mute-audio", "--autoplay-policy=no-user-gesture-required", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  const wsUrl = await new Promise((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => reject(new Error("크롬이 켜지지 않았습니다")), 20000);
    chrome.stderr.on("data", (d) => {
      buf += d;
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    chrome.on("exit", () => reject(new Error("크롬이 바로 꺼졌습니다")));
  });
  const cdp = new Cdp(wsUrl);
  await cdp.open();

  const viewports = VIEWPORTS.filter(([w]) => (ONLY.length ? ONLY.includes(w) : !QUICK || QUICK_SET.has(w)));
  const pages = rules.PAGES.filter((p) => !PAGES_ONLY.length || PAGES_ONLY.includes(p));
  const jobs = [];
  for (const page of pages) for (const vp of viewports) jobs.push({ page, vp });
  // main.js 가 막힌 상태(광고 차단, 통신 오류 등)에서도 내용이 보이는지: 휴대전화·PC 크기 하나씩
  if (!ONLY.length) for (const page of pages) for (const vp of [[390, 844], [1440, 900]]) jobs.push({ page, vp, nojs: true });
  const jobCount = jobs.length;
  const results = [];

  async function worker() {
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    let sink = null;
    let loaded = null;
    cdp.listeners.set(sessionId, (msg) => {
      if (msg.method === "Page.loadEventFired" && loaded) loaded();
      if (!sink) return;
      if (msg.method === "Runtime.exceptionThrown") sink.errors.push(`스크립트 오류: ${msg.params.exceptionDetails.exception ? msg.params.exceptionDetails.exception.description : msg.params.exceptionDetails.text}`.slice(0, 200));
      if (msg.method === "Log.entryAdded" && msg.params.entry.level === "error" && !/Failed to load resource/.test(msg.params.entry.text)) sink.errors.push(`콘솔 오류: ${msg.params.entry.text}`.slice(0, 200));
      if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") sink.errors.push(`콘솔 오류: ${msg.params.args.map((a) => a.value || a.description).join(" ")}`.slice(0, 200));
      if (msg.method === "Network.responseReceived" && msg.params.response.status >= 400) sink.failed.push(`${msg.params.response.status} ${msg.params.response.url.replace(base, "")}`);
      if (msg.method === "Network.loadingFailed" && !msg.params.canceled && msg.params.errorText !== "net::ERR_ABORTED" && msg.params.errorText !== "net::ERR_BLOCKED_BY_CLIENT") sink.failed.push(`${msg.params.errorText} (${msg.params.type})`);
    });
    for (const d of ["Page", "Runtime", "Network", "Log"]) await cdp.send(`${d}.enable`, {}, sessionId);
    while (jobs.length) {
      const job = jobs.shift();
      const [width, height] = job.vp;
      sink = { errors: [], failed: [] };
      await cdp.send("Network.setBlockedURLs", { urls: job.nojs ? ["*/js/main.js"] : [] }, sessionId);
      await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width <= 900 }, sessionId);
      const done = new Promise((r) => { loaded = r; });
      await cdp.send("Page.navigate", { url: `${base}/${job.page}.html` }, sessionId);
      await Promise.race([done, new Promise((r) => setTimeout(r, 20000))]);
      let data;
      try {
        const out = await cdp.send("Runtime.evaluate", { expression: MEASURE, awaitPromise: true, returnByValue: true }, sessionId);
        if (out.exceptionDetails) throw new Error(out.exceptionDetails.text);
        data = out.result.value;
      } catch (err) {
        data = { fatal: err.message };
      }
      results.push({ ...job, ...sink, data });
      process.stdout.write(`\r점검 ${results.length}/${jobCount}   `);
    }
    await cdp.send("Target.closeTarget", { targetId });
  }

  let exitCode = 0;
  try {
    await Promise.all(Array.from({ length: WORKERS }, worker));
    exitCode = report(results, site);
  } finally {
    chrome.kill();
    await app.close();
    await new Promise((r) => setTimeout(r, 300));
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
  }
  process.exit(exitCode);
}

function report(results, site) {
  const problems = [];
  const notes = new Map(); // 알려진 빈 자리(아직 넣지 않은 사진·영상)
  const add = (r, kind, detail) => problems.push({ page: r.page, vp: `${r.vp[0]}x${r.vp[1]}${r.nojs ? " (스크립트 막힘)" : ""}`, kind, detail });
  // 임시 번호(010-0000-0000)는 보이기만 하고 걸리지 않아야 합니다.
  const expectedTel = site.phone === "010-0000-0000" ? "#contact" : "tel:" + site.phone.replace(/[^0-9]/g, "");
  let worstShare = { share: 0 };
  const expectedKakao = site.kakao || "#contact";

  for (const r of results) {
    const d = r.data;
    if (d.fatal) { add(r, "측정 실패", d.fatal); continue; }
    if (d.pageOverflow > 1) add(r, "가로 넘침", `페이지가 화면보다 ${d.pageOverflow}px 넓음 ← ${d.widest.map((w) => `${w.el} (오른쪽 ${w.right}${w.clipped ? ", 잘리는 상자 안" : ""})`).join(" / ") || "원인 요소 못 찾음"}`);
    for (const o of d.overflow) add(r, "가로 넘침", `${o.el} (왼쪽 ${o.left}, 오른쪽 ${o.right}, 화면 ${o.vw})`);
    for (const c of d.clipped) add(r, "글자 잘림", `${c.el} "${c.text}" (필요 ${c.need}px, 자리 ${c.has}px)`);
    for (const x of d.spill) add(r, "버튼 밖으로 밀림", `${x.el} "${x.text}" (${x.over}px 벗어남)`);
    for (const w of d.wrapped) add(r, "전화번호 줄바꿈", `${w.el} (${w.lines}줄)`);
    for (const t of d.tiny) add(r, "너무 작은 글자", `${t.el} (${t.size})`);
    for (const src of d.brokenImages) add(r, "깨진 그림", src);
    for (const h of d.hidden) add(r, "숨은 채 남은 내용", `${h.el} "${h.text}"`);
    for (const x of d.dim) add(r, "흐리게 남은 글자", `${x.el} "${x.text}" (진하기 ${x.alpha}%)`);
    for (const e of d.empty) add(r, "빈 버튼", e.el);
    for (const m of d.menu) add(r, "모바일 메뉴", m.text ? `${m.what} "${m.text}" (위 ${m.top}, 아래 ${m.bottom}, 닿는 한계 ${m.floor})` : m.what);
    for (const a of d.anchors) add(r, "페이지 안 이동", a.top === undefined ? `#${a.id}: ${a.what}` : `#${a.id}: ${a.what} "${a.text}" (글자 위 ${a.top}, 헤더 아래 ${a.header})`);
    for (const c of d.covered) add(r, "떠 있는 버튼이 글자를 덮음", `${c.el} "${c.text}" ← ${c.by}`);
    if (d.fixedShare > worstShare.share) worstShare = { share: d.fixedShare, vp: `${r.vp[0]}x${r.vp[1]}`, page: r.page };
    if (r.nojs) {
      if (d.hasScript) add(r, "측정 실패", "스크립트를 막지 못함");
      continue; // 스크립트가 없으면 서버 값을 받을 수 없으므로 아래 비교는 하지 않습니다.
    }
    for (const e of r.errors) add(r, "오류", e);
    for (const f of r.failed) {
      if (/^404 \/images\//.test(f)) notes.set(f.replace(/^404 /, ""), (notes.get(f.replace(/^404 /, "")) || new Set()).add(r.page));
      else add(r, "요청 실패", f);
    }
    // 서버가 준 값과 화면 값 맞춰 보기
    if (!d.online) add(r, "서버 값 불일치", "화면이 서버 값을 받지 못함");
    if (d.siteErrors.length) add(r, "서버 값 불일치", `화면이 거절한 항목: ${d.siteErrors.join(", ")}`);
    if (d.phoneTexts.length !== 1 || d.phoneTexts[0] !== site.phone) add(r, "서버 값 불일치", `전화번호 글자 ${JSON.stringify(d.phoneTexts)} ≠ ${site.phone}`);
    if (d.telHrefs.length !== 1 || d.telHrefs[0] !== expectedTel) add(r, "서버 값 불일치", `전화 링크 ${JSON.stringify(d.telHrefs)} ≠ ${expectedTel}`);
    if (d.kakaoHrefs.length !== 1 || d.kakaoHrefs[0] !== expectedKakao) add(r, "서버 값 불일치", `카카오톡 링크 ${JSON.stringify(d.kakaoHrefs)} ≠ ${expectedKakao}`);
    for (const [label, key] of [["대표", "owner"], ["사업자등록번호", "bizNo"], ["주소", "address"]]) {
      const want = site.company[key] || "입력";
      if (d.footer[label] !== want) add(r, "서버 값 불일치", `아래쪽 ${label} "${d.footer[label]}" ≠ "${want}"`);
    }
    if (d.footer["전화"] !== site.phone) add(r, "서버 값 불일치", `아래쪽 전화 "${d.footer["전화"]}" ≠ "${site.phone}"`);
  }

  const pageCount = new Set(results.map((r) => r.page)).size;
  const blocked = results.filter((r) => r.nojs).length;
  console.log(`\n\n점검한 화면: ${results.length}개 (페이지 ${pageCount}개 × 화면 크기 ${(results.length - blocked) / pageCount}가지${blocked ? ` + 스크립트를 막은 상태 ${blocked}개` : ""})`);
  if (worstShare.vp) console.log(`고정 헤더·상담 바가 화면을 가장 많이 차지한 경우: ${worstShare.share}% (${worstShare.page}, ${worstShare.vp})`);
  console.log(`서버가 준 값: 전화 ${site.phone} / 카카오톡 ${site.kakao || "(없음)"} / 대표 ${site.company.owner || "(없음)"}`);
  if (notes.size) {
    console.log("\n아직 넣지 않은 사진·영상(알려진 빈 자리):");
    for (const [file, pages] of notes) console.log(`  ${file}  ← ${[...pages].join(", ")}`);
  }
  if (!problems.length) {
    console.log("\n문제 없음: 넘침·잘림·가림·오류·값 불일치가 하나도 없습니다.");
    return 0;
  }
  // 같은 문제를 화면 크기별로 묶어 보여 줍니다.
  const groups = new Map();
  for (const p of problems) {
    const key = `${p.kind} | ${p.page} | ${p.detail.replace(/\d+/g, "#")}`;
    if (!groups.has(key)) groups.set(key, { ...p, vps: [] });
    groups.get(key).vps.push(p.vp);
  }
  console.log(`\n문제 ${problems.length}건 (종류별 ${groups.size}묶음):`);
  for (const g of groups.values()) console.log(`  [${g.kind}] ${g.page}: ${g.detail}\n      화면: ${g.vps.join(", ")}`);
  return 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(2);
});
