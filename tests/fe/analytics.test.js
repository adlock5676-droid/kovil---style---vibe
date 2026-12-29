"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const analytics = require("../../js/analytics.js");

const PAGE = '<!DOCTYPE html><head></head><body><header class="header"><a id="h" href="tel:01059665676"><b id="hb">전화</b></a></header>' +
  '<div class="callbar"><a id="c" href="https://open.kakao.com/o/x">카톡</a></div><div class="dock"><a id="d" href="tel:1"></a></div>' +
  '<div class="tally"><a id="t" href="tel:1"></a></div><div class="cta"><a id="ct" href="https://pf.kakao.com/x"></a></div>' +
  '<footer class="footer"><a id="f" href="tel:1"></a></footer><p><a id="b" href="tel:1"></a><a id="n" href="about.html">소개</a><span id="s">글</span></p></body>';
const open = (url) => new JSDOM(PAGE, { url }).window;
const events = (win) => Array.from(win.dataLayer).map((a) => Array.from(a)).filter((a) => a[0] === "event");

test("방문 분석: 실제 사이트 주소가 아니면 아무것도 읽지 않고 기록하지 않는다", () => {
  for (const url of ["http://localhost:3000/", "https://adlock5676-droid.github.io/x/", "https://dudaclean.co.kr.evil.example/"]) {
    const win = open(url);
    assert.equal(analytics.init(win), false, url);
    assert.equal(win.dataLayer, undefined);
    assert.equal(win.document.querySelector("script"), null);
  }
});

test("방문 분석: 실제 주소에서는 태그를 한 번만 읽고, 두 번 불러도 겹치지 않는다", () => {
  for (const host of analytics.HOSTS) {
    const win = open("https://" + host + "/trash-house.html");
    assert.equal(analytics.init(win), true);
    assert.equal(analytics.init(win), false);
    const scripts = win.document.querySelectorAll("head script");
    assert.equal(scripts.length, 1);
    assert.equal(scripts[0].src, "https://www.googletagmanager.com/gtm.js?id=" + analytics.TAG_ID);
    assert.equal(scripts[0].async, true);
    assert.equal(Array.from(win.dataLayer[0])[0], "js");
    assert.equal(typeof win.gtag, "function");
  }
});

test("방문 분석: 전화·카카오톡 버튼을 누르면 자리와 화면을 함께 기록하고, 다른 곳은 기록하지 않는다", () => {
  const win = open("https://dudaclean.co.kr/trash-house.html");
  win.dataLayer = [["먼저 있던 값"]];
  analytics.init(win);
  const click = (id) => {
    const el = win.document.getElementById(id);
    el.addEventListener("click", (e) => e.preventDefault());
    el.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true }));
  };
  ["hb", "c", "d", "t", "ct", "f", "b", "n", "s"].forEach(click);
  win.document.dispatchEvent(new win.MouseEvent("click", { bubbles: true })); // 문서 자체를 누른 경우
  assert.deepEqual(Array.from(win.dataLayer[0]), ["먼저 있던 값"]);
  assert.deepEqual(events(win).map((e) => [e[1], e[2].link_place]), [
    ["phone_click", "상단"], ["kakao_click", "하단 상담 바"], ["phone_click", "떠 있는 버튼"], ["phone_click", "고객 수 아래"],
    ["kakao_click", "상담 안내"], ["phone_click", "하단 정보"], ["phone_click", "본문"],
  ]);
  assert.equal(events(win)[0][2].page_path, "/trash-house.html");
});

test("방문 분석: 브라우저에서 읽히면 스스로 시작한다", () => {
  const win = open("https://dudaclean.co.kr/");
  const code = require("node:fs").readFileSync(require.resolve("../../js/analytics.js"), "utf8");
  new win.Function("self", "module", code).call(win, win, undefined);
  assert.equal(win.__dudaAnalytics, true);
});

test("모든 페이지: 방문 분석 스크립트를 본 스크립트 뒤에 한 번만 읽는다", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const root = path.join(__dirname, "..", "..");
  for (const page of require("../../js/site-rules.js").PAGES) {
    const html = fs.readFileSync(path.join(root, page + ".html"), "utf8");
    assert.equal(html.split("js/analytics.js").length, 2, page);
    assert.ok(html.indexOf("js/main.js") < html.indexOf("js/analytics.js"), page);
  }
});

test("네이버 검색광고: 자동 추적이 붙인 키워드를 GA4 가 읽는 이름으로 옮기고, 이미 적힌 값은 그대로 둔다", () => {
  const params = (href) => Object.fromEntries(new URL(analytics.naverAdUrl(href)).searchParams);
  assert.deepEqual(params("https://dudaclean.co.kr/trash-house.html?n_media=27758&n_keyword=%EA%B4%91%EC%A3%BC+%EC%93%B0%EB%A0%88%EA%B8%B0%EC%A7%91&n_query=x"), {
    n_media: "27758", n_keyword: "광주 쓰레기집", n_query: "x", utm_source: "naver", utm_medium: "cpc", utm_term: "광주 쓰레기집",
  });
  assert.equal(params("https://dudaclean.co.kr/?n_query=abc").utm_term, "abc"); // 키워드가 없으면 검색어를 씀
  const kept = params("https://dudaclean.co.kr/?utm_source=naver&utm_medium=cpc&utm_campaign=trash-house&n_keyword=k");
  assert.equal(kept.utm_campaign, "trash-house");
  assert.equal(kept.utm_term, "k");
  assert.equal(analytics.naverAdUrl("https://dudaclean.co.kr/?utm_source=a&utm_medium=b&utm_term=c&n_keyword=k"), null); // 바꿀 것 없음
  assert.equal(analytics.naverAdUrl("https://dudaclean.co.kr/?utm_source=blog"), null); // 광고 유입 아님
  assert.equal(analytics.naverAdUrl("주소 아님"), null);
});

test("네이버 검색광고: 태그를 읽기 전에 주소를 고쳐 쓰고, 주소를 고칠 수 없는 브라우저에서도 멈추지 않는다", () => {
  const win = open("https://dudaclean.co.kr/trash-house.html?n_keyword=abc#contact");
  analytics.init(win);
  assert.equal(win.location.href, "https://dudaclean.co.kr/trash-house.html?n_keyword=abc&utm_source=naver&utm_medium=cpc&utm_term=abc#contact");
  const plain = open("https://dudaclean.co.kr/?x=1");
  analytics.init(plain);
  assert.equal(plain.location.href, "https://dudaclean.co.kr/?x=1");
  const old = open("https://dudaclean.co.kr/?n_keyword=abc");
  Object.defineProperty(old, "history", { configurable: true, value: undefined });
  assert.equal(analytics.init(old), true);
  const older = open("https://dudaclean.co.kr/?n_keyword=abc");
  Object.defineProperty(older, "history", { configurable: true, value: {} });
  assert.equal(analytics.init(older), true);
});
