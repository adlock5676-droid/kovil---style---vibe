"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { Duda, ROOT, makeWindow, jsonResponse, PAGE, GOOD, layout, flush, fs, path } = require("./helpers.js");

const $ = (env, sel) => env.doc.querySelector(sel);
const $$ = (env, sel) => Array.from(env.doc.querySelectorAll(sel));
const start = (html = PAGE, opts = {}) => { const env = makeWindow(html, opts); env.ctl = Duda.init(env.win); return env; };

test("기본값: 실제 전화번호와 카카오톡 주소(서버 없이 볼 때 쓰는 값)", () => {
  assert.deepEqual(Duda.DEFAULT_SITE, { phone: "010-5966-5676", kakao: "https://open.kakao.com/o/scLM1p3i", company: { owner: "박주영", bizNo: "464-87-03916", address: "전남광주통합특별시 북구 금남로 75, 8층(유동, 제니스타워)" } });
});

test("상담 버튼: 헤더·아래 바·오른쪽 아래 묶음이 만들어진다", () => {
  const env = start();
  const head = $(env, ".header__call");
  assert.equal(head.getAttribute("aria-label"), "전화 상담");
  assert.equal(head.textContent.trim(), "010-5966-5676"); // "전화 상담" 글자는 번호로 바뀜
  assert.ok(head.querySelector("svg"));
  assert.equal(head.previousElementSibling.className, "header__kakao");
  assert.equal($(env, ".callbar .btn--call").textContent.trim(), "010-5966-5676");
  assert.equal($(env, ".callbar").lastElementChild.className, "btn btn--kakao");
  const dock = $(env, ".dock");
  assert.equal(dock.getAttribute("aria-label"), "상담 연결");
  assert.equal(dock.children.length, 2);
  assert.equal(dock.children[0].textContent, "카카오톡 상담");
  assert.equal(dock.children[1].textContent, "전화 상담 010-5966-5676");
  assert.equal(dock.parentElement, env.doc.body);
  assert.equal($$(env, "a[data-kakao]").length, 3);
});

test("상담 버튼: 두 번 불러도 겹쳐 만들지 않는다", () => {
  const env = start();
  Duda.init(env.win);
  assert.equal($$(env, ".dock").length, 1);
  assert.equal($$(env, ".header__kakao").length, 1);
  assert.equal($$(env, ".header__call b").length, 1);
  assert.equal($$(env, ".marquee__track li").length, 4);
  assert.equal($$(env, "#auto li").length, 9);
  assert.equal($$(env, "#v1 video").length, 0);
});

test("두 번 불러도 한 번만 준비한다: 같은 조종기를 돌려주고, 메뉴와 기록이 두 배로 돌지 않는다", async () => {
  const env = start(PAGE, { fetch: () => jsonResponse(GOOD) });
  const again = Duda.init(env.win);
  assert.equal(again, env.ctl);
  assert.equal(env.fetches.length, 1); // 서버에도 한 번만 묻습니다.
  await env.ctl.ready;
  const btn = $(env, ".menu-btn");
  btn.click(); // 두 번 준비됐다면 열렸다가 바로 닫혀 버립니다.
  assert.equal($(env, ".nav").classList.contains("is-open"), true);
  const link = $(env, ".cta__phone");
  link.addEventListener("click", (e) => e.preventDefault());
  link.click();
  assert.equal(env.beacons.length, 1);
});

test("상담 버튼: 헤더와 아래 바가 없는 화면에서도 오류 없이 묶음만 만든다", () => {
  const env = start("<!DOCTYPE html><body><p>본문</p></body>");
  assert.equal($$(env, ".dock").length, 1);
  assert.equal($$(env, "a[data-kakao]").length, 1);
  env.win.dispatchEvent(new env.win.Event("scroll")); // 헤더가 없어도 스크롤 처리에서 오류 없음
});

test("전화번호 채우기: 링크는 전화 걸기 주소로, 글자 자리는 번호로", () => {
  const env = start();
  env.ctl.applySite({ ...Duda.DEFAULT_SITE, phone: "0507-1234-5678" });
  for (const sel of [".header__call", ".cta__phone", ".tally__call", ".callbar .btn--call", ".dock__btn--tel", ".nolabel"]) {
    assert.equal($(env, sel).getAttribute("href"), "tel:050712345678", sel);
  }
  assert.equal($(env, ".cta__phone").textContent, "0507-1234-5678");
  assert.equal($(env, ".tally__call b").textContent, "0507-1234-5678");
  assert.equal($(env, ".plainphone").textContent, "0507-1234-5678");
  assert.equal($(env, ".plainphone").hasAttribute("href"), false); // 링크가 아니면 주소를 붙이지 않음
  assert.equal($(env, ".nolabel").textContent, "전화"); // 번호 자리가 없으면 글자는 그대로
  assert.equal($(env, ".footer dd[data-phone]").textContent, "0507-1234-5678");
});

test("임시 번호는 보이기만 하고 전화가 걸리지 않는다(서버 답을 받기 전·받지 못했을 때 포함)", async () => {
  assert.equal(Duda.canDial("010-0000-0000"), false);
  assert.equal(Duda.canDial(""), false);
  assert.equal(Duda.canDial(undefined), false);
  assert.equal(Duda.canDial("010-0000-0001"), true);
  let answer;
  const env = start(PAGE, { fetch: () => new Promise((resolve) => { answer = resolve; }) });
  const links = [".header__call", ".cta__phone", ".tally__call", ".callbar .btn--call", ".dock__btn--tel", ".nolabel"];
  // 서버 답을 기다리는 동안
  for (const sel of links) assert.equal($(env, sel).getAttribute("href"), "tel:01059665676", sel); // 눌러서 거는 곳은 기본 번호
  // 기다리는 동안에는 번호 자리에 "전화 상담" 글자를 둡니다(서버 값과 다른 번호가 잠깐 보였다 바뀌지 않게).
  assert.ok(!env.doc.body.textContent.includes("010-0000-0000"));
  for (const sel of [".header__call", ".cta__phone", ".tally__call b", ".callbar .btn--call", ".plainphone", ".footer dd[data-phone]"]) assert.equal($(env, sel).textContent.trim(), "전화 상담", sel);
  assert.equal($(env, ".dock__btn--tel").textContent.trim(), "전화 상담"); // 글자가 두 번 겹치지 않습니다.
  // 서버가 실제 번호를 주면 그때 걸 수 있게 됩니다.
  answer(await jsonResponse(GOOD));
  await env.ctl.ready;
  for (const sel of links) assert.equal($(env, sel).getAttribute("href"), "tel:0621234567", sel);
  // 임시 번호(010-0000-0000)가 들어오면 걸리지 않습니다.
  env.ctl.applySite({ ...Duda.DEFAULT_SITE, phone: "010-0000-0000" });
  assert.equal($$(env, 'a[href^="tel:"]').length, 0);
  for (const sel of links) assert.equal($(env, sel).getAttribute("href"), "#contact", sel);
  assert.equal($(env, ".cta__phone").textContent, "010-0000-0000");
  // 서버가 오류를 내면 기본 번호로 겁니다.
  const failed = start(PAGE, { fetch: () => jsonResponse(GOOD, { ok: false }) });
  await failed.ctl.ready;
  assert.equal($(failed, ".cta__phone").textContent, "010-5966-5676");
  for (const sel of links) assert.equal($(failed, sel).getAttribute("href"), "tel:01059665676", sel);
});

test("전화번호가 비어 있으면 안내 글자를 보여 주고 링크는 연락처 구간으로 둔다", () => {
  const env = start();
  env.ctl.applySite(GOOD);
  env.ctl.applySite({ phone: "", kakao: "", company: { owner: "", bizNo: "", address: "" } });
  assert.equal($(env, ".cta__phone").textContent, "전화번호 입력 필요");
  assert.equal($(env, ".cta__phone").getAttribute("href"), "#contact"); // 앞서 채운 번호가 남아 있으면 안 됩니다.
});

test("카카오톡 버튼: 주소가 없으면 연락처 구간으로, 있으면 새 창으로", () => {
  const env = start();
  const NONE = { ...Duda.DEFAULT_SITE, kakao: "" };
  for (const a of $$(env, "a[data-kakao]")) { // 기본값: 실제 오픈채팅 주소
    assert.equal(a.getAttribute("href"), "https://open.kakao.com/o/scLM1p3i");
    assert.equal(a.target, "_blank");
    assert.equal(a.rel, "noopener");
  }
  env.ctl.applySite(NONE);
  for (const a of $$(env, "a[data-kakao]")) {
    assert.equal(a.getAttribute("href"), "#contact");
    assert.equal(a.hasAttribute("target"), false);
  }
  env.ctl.applySite(GOOD);
  for (const a of $$(env, "a[data-kakao]")) {
    assert.equal(a.getAttribute("href"), "https://open.kakao.com/o/abc");
    assert.equal(a.target, "_blank");
    assert.equal(a.rel, "noopener");
  }
  env.ctl.applySite(NONE); // 다시 비우면 원래대로
  for (const a of $$(env, "a[data-kakao]")) {
    assert.equal(a.getAttribute("href"), "#contact");
    assert.equal(a.hasAttribute("target"), false);
    assert.equal(a.hasAttribute("rel"), false);
  }
});

test("사업자 정보: 값이 있는 칸만 바꾸고, 빈 값이 오면 앞서 채운 값을 그대로 둔다", () => {
  const env = start();
  const dd = () => $$(env, ".footer dl > div").map((row) => (row.querySelector("dd") ? row.querySelector("dd").textContent : null));
  assert.deepEqual(dd(), ["박주영", "464-87-03916", "전남광주통합특별시 북구 금남로 75, 8층(유동, 제니스타워)", "010-5966-5676", null]);
  env.ctl.applySite({ phone: "062-123-4567", kakao: "", company: { owner: "홍길동", bizNo: "", address: "광주 <b>북구</b>" } });
  assert.deepEqual(dd(), ["홍길동", "464-87-03916", "광주 <b>북구</b>", "062-123-4567", null]);
  assert.equal($$(env, ".footer dd b").length, 0); // 꺾쇠가 와도 글자로만 들어갑니다.
});

test("헤더: 스크롤하면 배경이 채워지고, data-solid 가 있으면 늘 채워져 있다", () => {
  const env = start();
  const header = $(env, ".header");
  assert.equal(header.classList.contains("is-solid"), false);
  env.win.scrollY = 25;
  env.win.dispatchEvent(new env.win.Event("scroll"));
  assert.equal(header.classList.contains("is-solid"), true);
  env.win.scrollY = 24;
  env.win.dispatchEvent(new env.win.Event("scroll"));
  assert.equal(header.classList.contains("is-solid"), false);
  const solid = start(PAGE.replace('<header class="header">', '<header class="header" data-solid>'));
  assert.equal($(solid, ".header").classList.contains("is-solid"), true);
});

test("모바일 메뉴: 열고 닫기, 링크를 누르면 닫힘, Esc 로 닫힘", () => {
  const env = start();
  const btn = $(env, ".menu-btn");
  const nav = $(env, ".nav");
  const header = $(env, ".header");
  btn.click();
  assert.equal(nav.classList.contains("is-open"), true);
  assert.equal(btn.getAttribute("aria-expanded"), "true");
  assert.equal(btn.getAttribute("aria-label"), "메뉴 닫기");
  assert.equal(header.classList.contains("is-solid"), true);
  btn.click();
  assert.equal(nav.classList.contains("is-open"), false);
  assert.equal(btn.getAttribute("aria-expanded"), "false");
  assert.equal(btn.getAttribute("aria-label"), "메뉴 열기");
  assert.equal(header.classList.contains("is-solid"), false);
  btn.click();
  $(env, ".nav .plain").click(); // 링크가 아닌 곳을 눌러서는 닫히지 않음
  assert.equal(nav.classList.contains("is-open"), true);
  $(env, ".nav a").addEventListener("click", (e) => e.preventDefault());
  $(env, ".nav a").dispatchEvent(new env.win.MouseEvent("click", { bubbles: true, cancelable: true }));
  assert.equal(nav.classList.contains("is-open"), false);
  btn.click();
  env.doc.dispatchEvent(new env.win.KeyboardEvent("keydown", { key: "a" }));
  assert.equal(nav.classList.contains("is-open"), true);
  env.doc.dispatchEvent(new env.win.KeyboardEvent("keydown", { key: "Escape" }));
  assert.equal(nav.classList.contains("is-open"), false);
  env.doc.dispatchEvent(new env.win.KeyboardEvent("keydown", { key: "Escape" })); // 닫힌 상태에서는 아무 일 없음
  assert.equal(btn.getAttribute("aria-expanded"), "false");
});

test("모바일 메뉴: 헤더 없이 메뉴만 있어도 동작하고, 버튼이나 메뉴가 없으면 건너뛴다", () => {
  const env = start('<!DOCTYPE html><body><nav class="nav"><a href="#a">a</a></nav><button class="menu-btn"></button></body>');
  $(env, ".menu-btn").click();
  assert.equal($(env, ".nav").classList.contains("is-open"), true);
  const only = start('<!DOCTYPE html><body><button class="menu-btn"></button></body>');
  $(only, ".menu-btn").click();
  assert.equal($(only, ".menu-btn").hasAttribute("aria-expanded"), false);
});

test("로고 띠: 목록을 한 벌 더 붙여 흐르게 한다", () => {
  const env = start();
  const items = $$(env, ".marquee__track li");
  assert.equal(items.length, 4);
  assert.deepEqual(items.map((li) => li.getAttribute("aria-hidden")), [null, null, "true", "true"]);
  assert.equal($(env, ".marquee__track").classList.contains("is-moving"), true);
});

test("사진 자리: 파일이 읽히면 배경으로 넣고, 설명이 있으면 그림으로 알려 준다", () => {
  const env = start();
  assert.equal(env.images.length, 2); // 주소가 빈 자리는 건너뜀
  assert.equal(env.images[0].src, "images/a.jpg");
  const a = $(env, "#img1");
  assert.equal(a.classList.contains("has-img"), false); // 아직 읽히기 전
  env.images[0].onload();
  assert.equal(a.classList.contains("has-img"), true);
  assert.equal(a.style.backgroundImage, 'url("images/a.jpg")');
  assert.equal(a.getAttribute("role"), "img");
  assert.equal(a.getAttribute("aria-label"), "설명");
  env.images[1].onload();
  assert.equal($(env, "#img2").hasAttribute("role"), false);
  assert.equal($(env, "#img3").classList.contains("has-img"), false);
});

test("사진 자리: 주소에 따옴표가 섞여 있어도 스타일이 깨지지 않는다", () => {
  const env = start('<!DOCTYPE html><body><div id="x" data-img=\'images/a".jpg\\\'></div></body>');
  env.images[0].onload();
  assert.equal($(env, "#x").style.backgroundImage, 'url("images/a.jpg")');
});

test("스크롤 등장: 화면에 들어온 것만 나타내고 한 번 나타낸 것은 더 지켜보지 않는다", () => {
  const env = start();
  const io = env.observers.find((o) => o.options && o.options.threshold === 0.12);
  assert.equal(io.targets.length, 2);
  const [r1, r2] = [$(env, "#r1"), $(env, "#r2")];
  io.fire([{ isIntersecting: false, target: r1 }, { isIntersecting: true, target: r2 }]);
  assert.equal(r1.classList.contains("is-in"), false);
  assert.equal(r2.classList.contains("is-in"), true);
  assert.deepEqual(io.targets, [r1]);
});

test("스크롤 등장: 지켜보는 기능이 없는 브라우저에서는 처음부터 다 보여 준다", () => {
  const env = start(PAGE, { noIO: true });
  assert.ok($$(env, ".reveal").every((el) => el.classList.contains("is-in")));
  assert.equal($(env, "#c1").textContent, "8,320"); // 숫자도 최종 값 그대로
  assert.equal($$(env, "#auto li").length, 9); // 자동 흐름은 그대로 동작
});

test("움직임 줄이기: 다 보여 주고, 영상은 멈추고, 흐르는 효과는 넣지 않는다", () => {
  const env = start(PAGE, { reduced: true });
  assert.ok($$(env, ".reveal").every((el) => el.classList.contains("is-in")));
  const video = $(env, ".banner__media video");
  assert.equal(video.hasAttribute("autoplay"), false);
  assert.equal(video.pausedByTest, true);
  assert.equal($$(env, ".marquee__track li").length, 2);
  assert.equal($$(env, "#auto li").length, 3);
  assert.equal($(env, "#auto").classList.contains("is-auto"), false);
  assert.equal($(env, "#c1").textContent, "8,320");
  assert.equal(env.observers.length, 0);
  assert.equal(env.frames.length, 0);
});

test("움직임 줄이기를 켜지 않았으면 배너 영상은 그대로 둔다", () => {
  const env = start();
  assert.equal($(env, ".banner__media video").hasAttribute("autoplay"), true);
});

test("matchMedia 가 없는 브라우저에서도 동작한다", () => {
  const env = start(PAGE, { noMatchMedia: true });
  assert.equal($$(env, ".dock").length, 1);
  assert.equal($$(env, "#auto li").length, 9);
});

test("카드 자동 흐름: 두 벌 더 붙이고 첫 카드를 가운데에 놓는다", () => {
  const env = makeWindow(PAGE);
  const list = $(env, "#auto");
  // 카드 폭 100, 사이 0, 화면 폭 250 → 한 바퀴 300
  const proto = env.win.HTMLElement.prototype;
  Object.defineProperty(proto, "offsetLeft", { configurable: true, get() { return this.parentElement && this.parentElement.id === "auto" ? Array.from(this.parentElement.children).indexOf(this) * 100 : 0; } });
  Object.defineProperty(proto, "offsetWidth", { configurable: true, get() { return 100; } });
  layout(list, { clientWidth: 250 });
  Duda.init(env.win);
  assert.equal(list.children.length, 9);
  assert.equal(list.classList.contains("is-auto"), true);
  assert.ok(Array.from(list.children).slice(3).every((li) => li.getAttribute("aria-hidden") === "true"));
  assert.equal(list.scrollLeft, 225); // 가운데(50) - 화면 절반(125) = -75 → 한 바퀴 더해 225
  assert.equal($(env, "#auto-empty").classList.contains("is-auto"), false); // 빈 목록은 건너뜀
});

function autoEnv(opts = {}) {
  const env = makeWindow(PAGE, opts);
  const proto = env.win.HTMLElement.prototype;
  env.cardWidth = 100;
  Object.defineProperty(proto, "offsetLeft", { configurable: true, get() { return this.parentElement && this.parentElement.id === "auto" ? Array.from(this.parentElement.children).indexOf(this) * env.cardWidth : 0; } });
  Object.defineProperty(proto, "offsetWidth", { configurable: true, get() { return env.cardWidth; } });
  const list = env.doc.querySelector("#auto");
  layout(list, { clientWidth: 100 });
  env.list = list;
  env.ctl = Duda.init(env.win);
  return env;
}

test("카드 자동 흐름: 시간이 흐른 만큼 움직이고 한 바퀴를 넘으면 처음으로 돌아온다", () => {
  const env = autoEnv();
  const { list } = env;
  assert.equal(list.scrollLeft, 0); // 가운데 정렬 값이 0
  env.frame(1000); // 첫 프레임: 기준 시각만 잡음
  assert.equal(list.scrollLeft, 0);
  env.frame(1050); // 0.05초 × 100px/초 = 5px
  assert.equal(list.scrollLeft, 5);
  env.frame(5000); // 한 번에 너무 긴 시간은 0.1초로 자름 → 10px
  assert.equal(list.scrollLeft, 15);
  env.frame(4000); // 시계가 뒤로 가도 뒤로 움직이지 않음
  assert.equal(list.scrollLeft, 15);
  for (let t = 4100; list.scrollLeft >= 15; t += 100) env.frame(t); // 계속 흘려 한 바퀴(300) 넘기기
  assert.ok(list.scrollLeft >= 0 && list.scrollLeft < 15);
});

test("카드 자동 흐름: 마우스·손가락·초점이 닿으면 멈추고, 떼면 다시 흐른다", (t) => {
  let clock = 100000;
  t.mock.method(Date, "now", () => clock);
  const env = autoEnv();
  const { list, win } = env;
  let keyboard = true;
  const realMatches = list.matches.bind(list);
  list.matches = (sel) => (sel === ":focus-visible" ? keyboard : realMatches(sel));
  const ev = (name) => list.dispatchEvent(new win.Event(name, { bubbles: true }));
  env.frame(1000);
  ev("mouseenter");
  env.frame(1100);
  assert.equal(list.scrollLeft, 300); // 멈춤(맨 앞에 멈췄을 때는 뒤로도 넘길 수 있게 한 바퀴 뒤 같은 모습 자리로 옮겨 둠)
  list.scrollLeft = 40; // 손으로 넘김
  ev("mouseleave");
  assert.equal(env.runTimers(0), 1);
  env.frame(1200);
  assert.equal(list.scrollLeft, 50); // 넘긴 자리에서 이어서 흐름
  ev("touchstart");
  env.frame(1300);
  assert.equal(list.scrollLeft, 50);
  ev("touchend");
  env.frame(1400);
  assert.equal(list.scrollLeft, 50); // 손을 떼고 2.5초 동안은 기다림
  ev("touchstart"); // 기다리는 중에 다시 만지면 예약 취소
  assert.equal(env.runTimers(2500), 0);
  ev("touchcancel");
  assert.equal(env.runTimers(2500), 1);
  env.frame(1500);
  assert.equal(list.scrollLeft, 60);
  clock += 5000; // 손으로 만진 지 한참 지난 뒤의 키보드 초점
  ev("focusin");
  env.frame(1600);
  assert.equal(list.scrollLeft, 60);
  ev("focusout");
  env.runTimers(0);
  env.frame(1700);
  assert.equal(list.scrollLeft, 70);
  keyboard = false; // 마우스로 눌러 생긴 초점은 멈추지 않습니다.
  ev("focusin");
  env.frame(1800);
  assert.equal(list.scrollLeft, 80);
  list.matches = () => { throw new Error("모르는 표시"); }; // 아주 오래된 브라우저: 예전처럼 멈춥니다.
  ev("focusin");
  env.frame(1900);
  assert.equal(list.scrollLeft, 80);
});

test("카드 자동 흐름: 휴대전화에서 한 번 톡 눌러도 멈춘 채 굳지 않는다", (t) => {
  let clock = 100000;
  t.mock.method(Date, "now", () => clock);
  const env = autoEnv();
  const { list, win } = env;
  const realMatches = list.matches.bind(list);
  list.matches = (sel) => (sel === ":focus-visible" ? false : realMatches(sel));
  const ev = (name) => list.dispatchEvent(new win.Event(name, { bubbles: true }));
  env.frame(1000);
  // 실제 휴대전화가 한 번 누를 때 보내는 순서 그대로
  for (const name of ["touchstart", "touchend", "mouseenter", "focusin", "click"]) { ev(name); clock += 10; }
  env.frame(1100);
  assert.equal(list.scrollLeft % 300, 0); // 손을 뗀 직후에는 잠깐 기다림(같은 모습 자리)
  assert.equal(env.runTimers(2500), 1);
  env.frame(1200);
  assert.equal(list.scrollLeft, 10); // 2.5초 뒤 다시 흐름
  // 다른 곳을 눌러 초점이 빠질 때(직후)에도 기다리는 시간이 사라지지 않습니다.
  ev("touchstart");
  ev("touchend");
  ev("focusout");
  assert.equal(env.runTimers(0), 0);
  assert.equal(env.runTimers(2500), 1);
  // 손으로 만진 지 1초가 넘은 뒤의 마우스 올림은 진짜 마우스이므로 멈춥니다.
  clock += 1001;
  env.frame(1300);
  const at = list.scrollLeft;
  ev("mouseenter");
  env.frame(1400);
  assert.equal(list.scrollLeft, at);
});

test("카드 자동 흐름: 화면 밖에 있으면 프레임 반복 자체를 멈추고, 다시 보이면 이어서 흐른다", () => {
  const env = autoEnv();
  const { list } = env;
  const io = env.observers.find((o) => o.targets.includes(list));
  assert.equal(env.frame(1000), 1);
  assert.equal(env.frame(1100), 1);
  assert.equal(list.scrollLeft, 10);
  io.fire([{ isIntersecting: false }]);
  assert.equal(env.frame(1200), 1); // 이미 예약된 한 번은 돌지만 아무것도 하지 않고 끝냅니다.
  assert.equal(list.scrollLeft, 10);
  assert.equal(env.frame(1300), 0); // 더는 돌지 않습니다.
  assert.equal(env.frames.length, 0);
  io.fire([{ isIntersecting: true }, { isIntersecting: false }]); // 여러 소식이 한꺼번에 오면 마지막 것이 지금 상태
  assert.equal(env.frames.length, 0);
  io.fire([{ isIntersecting: false }, { isIntersecting: true }]);
  io.fire([{ isIntersecting: true }]); // 이미 돌고 있으면 또 시작하지 않습니다.
  assert.equal(env.frames.length, 1);
  env.frame(90000); // 쉬는 동안 흐른 시간은 치지 않습니다(다시 기준 시각만 잡음).
  assert.equal(list.scrollLeft, 10);
  env.frame(90100);
  assert.equal(list.scrollLeft, 20);
});

test("카드 자동 흐름: 멈춘 채 한 바퀴를 넘겨 넘기면 자리를 되돌린다", () => {
  const env = autoEnv();
  const { list, win } = env;
  env.frame(1000);
  list.dispatchEvent(new win.Event("touchstart"));
  list.scrollLeft = 320; // 멈춘 동안 손으로 한 바퀴(300) 넘게 넘김
  env.frame(1100);
  assert.equal(list.scrollLeft, 20);
  list.scrollLeft = 120; // 한 바퀴 안쪽이면 그대로
  env.frame(1200);
  assert.equal(list.scrollLeft, 120);
});

test("카드 자동 흐름: 카드 폭을 알 수 없으면(숨겨진 상태) 움직이지 않고, 보이면 흐르기 시작한다", () => {
  const env = autoEnv();
  env.cardWidth = 0;
  env.list.scrollLeft = 0;
  env.frame(1000);
  env.frame(1100);
  assert.equal(env.list.scrollLeft, 0);
  env.cardWidth = 100;
  env.frame(1200);
  assert.equal(env.list.scrollLeft, 10);
});

test("카드 자동 흐름: 처음부터 폭이 0 이면 위치를 0 으로 두고, 속도 값이 이상하면 기본 속도(40)", () => {
  const env = makeWindow(PAGE.replace('data-speed="100"', 'data-speed="-3"'));
  Duda.init(env.win); // jsdom 은 모든 폭이 0
  const list = $(env, "#auto");
  assert.equal(list.scrollLeft, 0);
  assert.ok(!Number.isNaN(list.scrollLeft));
  const proto = env.win.HTMLElement.prototype;
  Object.defineProperty(proto, "offsetLeft", { configurable: true, get() { return this.parentElement && this.parentElement.id === "auto" ? Array.from(this.parentElement.children).indexOf(this) * 100 : 0; } });
  env.frame(1000);
  env.frame(1100);
  assert.equal(list.scrollLeft, 4);
});

test("카드 자동 흐름: 지켜보는 기능이나 프레임 기능이 없어도 흐른다", () => {
  const env = autoEnv({ noIO: true, noRaf: true });
  assert.equal(env.frames.length, 0);
  const before = env.timers.filter((t) => t.ms === 16).length;
  assert.ok(before >= 1); // 프레임 기능 대신 16밀리초 타이머로 돌림
  env.runTimers(16);
  assert.ok(env.timers.filter((t) => t.ms === 16 && !t.cleared).length >= 1);
});

test("영상 자리: 읽히면 맨 앞에 넣고 재생한다(자동 재생이 막혀도 오류 없음)", async () => {
  const env = start();
  const slot = $(env, "#v1");
  assert.equal(slot.querySelector("video"), null); // 읽히기 전에는 넣지 않음
  assert.equal($(env, "#v2").classList.contains("has-video"), false);
  // 만들어 둔 영상 요소 찾기: loadeddata 를 받을 요소는 아직 화면 밖에 있으므로 createElement 를 가로챕니다.
  const env2 = makeWindow(PAGE);
  const made = [];
  const orig = env2.doc.createElement.bind(env2.doc);
  env2.doc.createElement = (tag) => { const el = orig(tag); if (tag === "video") made.push(el); return el; };
  Duda.init(env2.win);
  assert.equal(made.length, 1); // 주소가 빈 자리는 만들지 않음
  const video = made[0];
  assert.equal(video.muted, true);
  assert.equal(video.loop, true);
  assert.equal(video.hasAttribute("playsinline"), true);
  assert.equal(video.getAttribute("aria-hidden"), "true");
  assert.equal(video.getAttribute("src"), "images/v.mp4");
  video.dispatchEvent(new env2.win.Event("loadeddata"));
  const slot2 = env2.doc.querySelector("#v1");
  assert.equal(slot2.firstElementChild, video);
  assert.equal(slot2.classList.contains("has-video"), true);
  assert.equal(video.playedByTest, true);
  await flush(); // 재생 거절이 처리되지 않은 오류로 남지 않는지
  video.dispatchEvent(new env2.win.Event("loadeddata")); // 두 번 와도 한 번만
  assert.equal(slot2.querySelectorAll("video").length, 1);
});

test("영상 자리: 움직임 줄이기면 넣기만 하고 재생하지 않는다 / 오래된 브라우저(play 가 약속을 안 줌)도 괜찮다", () => {
  for (const opts of [{ reduced: true }, { play() { this.playedByTest = true; return undefined; } }]) {
    const env = makeWindow(PAGE, opts);
    const made = [];
    const orig = env.doc.createElement.bind(env.doc);
    env.doc.createElement = (tag) => { const el = orig(tag); if (tag === "video") made.push(el); return el; };
    Duda.init(env.win);
    made[0].dispatchEvent(new env.win.Event("loadeddata"));
    assert.equal(env.doc.querySelector("#v1").classList.contains("has-video"), true);
    assert.equal(Boolean(made[0].playedByTest), !opts.reduced);
  }
});

test("숫자 올라가기: 화면에 들어오면 0 에서 최종 값까지 오른다", () => {
  const env = start();
  const c1 = $(env, "#c1");
  assert.equal(c1.textContent, "0");
  assert.equal($(env, "#c2").textContent, "글자"); // 숫자가 아닌 값은 건드리지 않음
  assert.equal($(env, "#c3").textContent, "빈칸");
  assert.equal($(env, "#c4").textContent, "-5");
  const io = env.observers.find((o) => o.options && o.options.threshold === 1);
  assert.deepEqual(io.targets, [c1]);
  io.fire([{ isIntersecting: false, target: c1 }]);
  assert.equal(env.runTimers(500), 0);
  io.fire([{ isIntersecting: true, target: c1 }]);
  assert.deepEqual(io.targets, []);
  env.frames.length = 0; // 다른 효과의 프레임은 비워 두고 숫자만 봅니다.
  assert.equal(env.runTimers(500), 1);
  env.frame(10000);
  assert.equal(c1.textContent, "0");
  env.frame(12000);
  const mid = Number(c1.textContent.replace(/,/g, ""));
  assert.ok(mid > 0 && mid < 8320, c1.textContent);
  env.frame(9000); // 시계가 뒤로 가도 음수가 되지 않음
  assert.equal(c1.textContent, "0");
  env.frame(14000);
  assert.equal(c1.textContent, "8,320");
  assert.equal(env.frame(20000), 0); // 끝난 뒤에는 더 돌지 않음
  assert.equal(c1.textContent, "8,320");
});

test("서버 없이 파일로 열면 서버에 묻지 않는다", async () => {
  let called = 0;
  const env = start(PAGE, { url: "file:///C:/site/index.html", fetch: () => { called += 1; return jsonResponse(GOOD); } });
  const state = await env.ctl.ready;
  assert.equal(called, 0);
  assert.equal(state.online, false);
  assert.equal($(env, ".cta__phone").textContent, "010-5966-5676");
});

test("fetch 가 없는 브라우저에서도 기본값으로 동작한다", async () => {
  const env = start(PAGE, { fetch: null });
  assert.equal((await env.ctl.ready).online, false);
});

test("서버 값 받기: 올바른 값이면 화면 전체에 반영한다", async () => {
  const env = start(PAGE, { fetch: () => jsonResponse(GOOD) });
  const state = await env.ctl.ready;
  assert.equal(env.fetches.length, 1);
  assert.equal(env.fetches[0][0], "api/site"); // 하위 폴더에 올려도 되도록 상대 주소
  assert.equal(env.fetches[0][1].cache, "no-store");
  assert.ok(env.fetches[0][1].signal);
  assert.equal(state.online, true);
  assert.deepEqual(state.errors, []);
  assert.deepEqual(state.site, GOOD);
  for (const sel of [".header__call", ".cta__phone", ".tally__call", ".callbar .btn--call", ".dock__btn--tel"]) {
    assert.equal($(env, sel).getAttribute("href"), "tel:0621234567", sel);
  }
  assert.equal($(env, ".header__call").textContent.trim(), "062-123-4567");
  assert.equal($(env, ".footer dd[data-phone]").textContent, "062-123-4567");
  assert.equal($(env, ".header__kakao").getAttribute("href"), "https://open.kakao.com/o/abc");
  assert.deepEqual($$(env, ".footer dd").slice(0, 3).map((d) => d.textContent), ["홍길동", "123-45-67890", "광주광역시 북구"]);
  const timer = env.timers.find((t) => t.ms === 4000);
  assert.equal(timer.cleared, true); // 시간 제한 타이머는 정리
});

test("서버 값 받기: 규칙에 맞지 않는 항목은 버리고 기본값을 지킨다", async () => {
  const bad = { phone: "<img src=x onerror=alert(1)>", kakao: "javascript:alert(1)", company: { owner: "<script>", bizNo: "abc", address: "정상 주소" } };
  const env = start(PAGE, { fetch: () => jsonResponse(bad) });
  const state = await env.ctl.ready;
  assert.deepEqual(state.errors, ["phone", "kakao", "company.owner", "company.bizNo"]);
  assert.equal(state.online, true);
  assert.equal($(env, ".cta__phone").textContent, "010-5966-5676");
  assert.equal($(env, ".cta__phone").getAttribute("href"), "tel:01059665676");
  assert.equal($(env, ".header__kakao").getAttribute("href"), "https://open.kakao.com/o/scLM1p3i");
  assert.deepEqual($$(env, ".footer dd").slice(0, 3).map((d) => d.textContent), ["박주영", "464-87-03916", "정상 주소"]);
  assert.equal(env.doc.querySelectorAll("img, script").length, 0);
});

test("서버 값 받기: 여러 가지 이상한 답에도 화면은 기본값 그대로", async () => {
  const answers = [
    () => jsonResponse(null), () => jsonResponse([]), () => jsonResponse("text"), () => jsonResponse(42), () => jsonResponse({}),
    () => jsonResponse({ phone: 1012345678 }), () => jsonResponse({ phone: "010-1234-5678", company: "x" }),
    () => jsonResponse(GOOD, { ok: false }), () => jsonResponse(GOOD, { type: "text/html" }), () => jsonResponse(GOOD, { type: null }),
    () => jsonResponse(new SyntaxError("JSON 아님")), () => Promise.reject(new TypeError("연결 실패")), () => { throw new Error("바로 실패"); },
  ];
  for (const [i, answer] of answers.entries()) {
    const env = start(PAGE, { fetch: answer });
    const state = await env.ctl.ready;
    const phone = $(env, ".cta__phone").textContent;
    if (i === 6) { // 전화번호는 맞고 company 만 틀림 → 번호는 쓰고 사업자 정보는 기본값
      assert.equal(phone, "010-1234-5678");
      assert.deepEqual(state.errors, ["company"]);
      assert.deepEqual($$(env, ".footer dd").slice(0, 3).map((d) => d.textContent), ["박주영", "464-87-03916", "전남광주통합특별시 북구 금남로 75, 8층(유동, 제니스타워)"]);
    } else assert.equal(phone, "010-5966-5676", `답 ${i}`);
    assert.equal(state.online, i === 4 || i === 5 || i === 6, `답 ${i}`);
    assert.equal(env.timers.find((t) => t.ms === 4000).cleared, true);
  }
});

test("서버 값 받기: fetch 가 바로 오류를 던져도 화면 준비는 끝난다", async () => {
  const env = start(PAGE, { fetch: () => { throw new Error("바로 실패"); } });
  assert.ok(env.ctl && typeof env.ctl.applySite === "function");
  assert.equal(env.win.__dudaController, env.ctl);
  const state = await env.ctl.ready;
  assert.equal(state.online, false);
  assert.equal($$(env, ".dock").length, 1);
  assert.equal(env.timers.find((t) => t.ms === 4000).cleared, true);
});

test("서버 값 받기: 4초 안에 답이 없으면 요청을 끊고 기본값으로 둔다", async () => {
  let signal;
  const env = start(PAGE, { fetch: (url, o) => { signal = o.signal; return new Promise((res, rej) => o.signal.addEventListener("abort", () => rej(new Error("끊음")))); } });
  assert.equal(signal.aborted, false);
  env.runTimers(4000);
  assert.equal(signal.aborted, true);
  const state = await env.ctl.ready;
  assert.equal(state.online, false);
  assert.equal($(env, ".cta__phone").textContent, "010-5966-5676");
});

test("서버 값 받기: 요청 끊기 기능이 없는 브라우저에서도 동작한다", async () => {
  const env = makeWindow(PAGE, { fetch: () => jsonResponse(GOOD) });
  env.win.AbortController = undefined;
  const ctl = Duda.init(env.win);
  env.runTimers(4000); // 끊을 수 없어도 오류 없음
  const state = await ctl.ready;
  assert.equal(env.fetches[0][1].signal, undefined);
  assert.equal(state.site.phone, "062-123-4567");
});

test("값 합치기 함수", () => {
  const base = Duda.DEFAULT_SITE;
  assert.deepEqual(Duda.mergeSite(base, GOOD), { site: GOOD, errors: [] });
  assert.deepEqual(Duda.mergeSite(base, null), { site: base, errors: ["site"] });
  const custom = { phone: "02-111-2222", kakao: "https://pf.kakao.com/_x", company: { owner: "가", bizNo: "111-11-11111", address: "나" } };
  assert.deepEqual(Duda.mergeSite(custom, { phone: "x", kakao: "y", company: 3 }), { site: custom, errors: ["phone", "kakao", "company"] });
  assert.deepEqual(Duda.mergeSite(custom, { phone: "010-1234-5678" }).site, { phone: "010-1234-5678", kakao: "", company: { owner: "", bizNo: "", address: "" } });
});

const click = (env, sel) => { const el = env.doc.querySelector(sel); el.addEventListener("click", (e) => e.preventDefault()); el.dispatchEvent(new env.win.MouseEvent("click", { bubbles: true, cancelable: true })); };

test("버튼 누름 알리기: 서버와 연결됐을 때만 페이지 이름과 종류를 보낸다", async () => {
  const env = start(PAGE, { url: "http://localhost:3000/trash-house.html", fetch: () => jsonResponse(GOOD) });
  click(env, ".cta__phone"); // 서버 답을 받기 전에는 보내지 않음
  assert.equal(env.beacons.length, 0);
  await env.ctl.ready;
  click(env, ".cta__phone");
  click(env, ".tally__call i"); // 버튼 안쪽 그림을 눌러도
  click(env, ".header__kakao");
  click(env, ".dock__btn--tel b");
  assert.deepEqual(env.beacons, [
    ["api/events", '{"type":"call","page":"trash-house"}'],
    ["api/events", '{"type":"call","page":"trash-house"}'],
    ["api/events", '{"type":"kakao","page":"trash-house"}'],
    ["api/events", '{"type":"call","page":"trash-house"}'],
  ]);
  click(env, ".nav a"); // 상담 버튼이 아닌 링크
  click(env, ".plainphone"); // 링크가 아닌 번호 글자
  click(env, "#r1");
  assert.equal(env.beacons.length, 4);
});

test("버튼 누름 알리기: 연결할 곳이 없는 버튼은 세지 않는다", async () => {
  const env = start(PAGE, { fetch: () => jsonResponse({ phone: "062-123-4567" }) });
  await env.ctl.ready;
  click(env, ".header__kakao"); // 카카오톡 주소가 아직 없음
  assert.equal(env.beacons.length, 0);
  $(env, ".nolabel").setAttribute("href", "#contact"); // 전화 주소가 아닌 링크
  click(env, ".nolabel");
  $(env, ".nolabel").removeAttribute("href");
  click(env, ".nolabel");
  assert.equal(env.beacons.length, 0);
  click(env, ".cta__phone");
  assert.equal(env.beacons.length, 1);
});

test("버튼 누름 알리기: 모르는 주소의 페이지에서는 보내지 않고, 주소 끝이 빗금이면 첫 화면으로 본다", async () => {
  const unknown = start(PAGE, { url: "http://localhost:3000/secret-page.html", fetch: () => jsonResponse(GOOD) });
  await unknown.ctl.ready;
  click(unknown, ".cta__phone");
  assert.equal(unknown.beacons.length, 0);
  const home = start(PAGE, { url: "https://example.com/duda/", fetch: () => jsonResponse(GOOD) });
  await home.ctl.ready;
  click(home, ".cta__phone");
  assert.deepEqual(home.beacons, [["api/events", '{"type":"call","page":"index"}']]);
});

test("버튼 누름 알리기: 서버에 연결되지 않았으면(파일로 열었거나 답이 이상하면) 보내지 않는다", async () => {
  for (const opts of [{ url: "file:///C:/site/index.html" }, { fetch: () => jsonResponse(null) }, { fetch: () => Promise.reject(new Error("x")) }]) {
    const env = start(PAGE, opts);
    await env.ctl.ready;
    click(env, ".cta__phone");
    assert.equal(env.beacons.length, 0);
  }
});

test("버튼 누름 알리기: sendBeacon 이 없으면 fetch 로 보내고, 실패해도 조용히 넘어간다", async () => {
  const sent = [];
  const env = start(PAGE, { beacon: null, fetch: (url, o) => { if (url === "api/site") return jsonResponse(GOOD); sent.push([url, o]); return Promise.reject(new Error("전송 실패")); } });
  Object.defineProperty(env.win.navigator, "sendBeacon", { configurable: true, value: undefined });
  await env.ctl.ready;
  click(env, ".cta__phone");
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], "api/events");
  assert.deepEqual({ method: sent[0][1].method, body: sent[0][1].body, keepalive: sent[0][1].keepalive }, { method: "POST", body: '{"type":"call","page":"index"}', keepalive: true });
  await flush();
});

test("버튼 누름 알리기: 보내는 기능이 오류를 던져도 누른 동작은 막지 않는다", async () => {
  const env = start(PAGE, { beacon: () => { throw new Error("막힘"); }, fetch: () => jsonResponse(GOOD) });
  await env.ctl.ready;
  click(env, ".cta__phone"); // 오류가 밖으로 나오지 않아야 함
  const noNav = start(PAGE, { fetch: (url) => (url === "api/site" ? jsonResponse(GOOD) : Promise.resolve({})) });
  await noNav.ctl.ready;
  Object.defineProperty(noNav.win, "navigator", { configurable: true, value: undefined });
  click(noNav, ".cta__phone");
  assert.equal(noNav.fetches.length, 2);
});

test("버튼 누름 알리기: 글자 마디처럼 closest 가 없는 대상에서 온 누름은 무시한다", async () => {
  const env = start(PAGE, { fetch: () => jsonResponse(GOOD) });
  await env.ctl.ready;
  const ev = new env.win.Event("click");
  env.doc.dispatchEvent(ev); // 대상이 document 자체
  assert.equal(env.beacons.length, 0);
});

test("브라우저에서 불러오면 스스로 시작하고 전역 Duda 로 올라간다", () => {
  const env = makeWindow(PAGE, { url: "file:///C:/site/index.html" });
  const rulesSrc = fs.readFileSync(path.join(ROOT, "js", "site-rules.js"), "utf8");
  const mainSrc = fs.readFileSync(path.join(ROOT, "js", "main.js"), "utf8");
  const self = env.win;
  new Function("self", "module", rulesSrc)(self, undefined);
  new Function("self", "module", mainSrc)(self, undefined);
  assert.equal(typeof self.Duda.init, "function");
  assert.equal(typeof self.Duda.controller.applySite, "function");
  assert.equal(env.doc.querySelectorAll(".dock").length, 1);
});

test("규칙 파일을 못 읽었어도(스크립트 하나가 빠져도) 화면은 기본값으로 동작한다", async () => {
  const env = makeWindow(PAGE, { fetch: () => jsonResponse(GOOD) });
  const mainSrc = fs.readFileSync(path.join(ROOT, "js", "main.js"), "utf8");
  new Function("self", "module", mainSrc)(env.win, undefined);
  const state = await env.win.Duda.controller.ready;
  assert.equal(env.fetches.length, 0);
  assert.equal(state.online, false);
  assert.equal(env.doc.querySelector(".cta__phone").textContent, "010-5966-5676");
  click(env, ".cta__phone");
  assert.equal(env.beacons.length, 0);
});

/* boot.js: 가장 먼저 도는 짧은 스크립트 */
function runBoot(setup) {
  const { JSDOM } = require("jsdom");
  const dom = new JSDOM("<!DOCTYPE html><html><head></head><body></body></html>", { runScripts: "outside-only" });
  const timers = [];
  dom.window.setTimeout = (fn, ms) => { timers.push({ fn, ms }); return timers.length; };
  if (setup) setup(dom.window);
  dom.window.eval(fs.readFileSync(path.join(ROOT, "js", "boot.js"), "utf8"));
  return { root: dom.window.document.documentElement, timers, win: dom.window };
}

test("boot.js: js 표시를 붙이고, main.js 가 3초 안에 돌지 않으면 표시를 떼어 내용을 그대로 보여 준다", () => {
  const blocked = runBoot();
  assert.equal(blocked.root.classList.contains("js"), true);
  assert.deepEqual(blocked.timers.map((t) => t.ms), [3000]);
  blocked.timers[0].fn();
  assert.equal(blocked.root.classList.contains("js"), false); // main.js 가 막힘 → 숨기지 않음

  const half = runBoot();
  half.win.Duda = {}; // 읽히긴 했지만 준비 도중 오류로 멈춘 경우
  half.timers[0].fn();
  assert.equal(half.root.classList.contains("js"), false);

  const fine = runBoot();
  fine.win.Duda = { controller: {} };
  fine.timers[0].fn();
  assert.equal(fine.root.classList.contains("js"), true); // 정상: 효과 유지
});

test("모든 페이지: boot.js 는 머리에서, 규칙·본 스크립트는 맨 끝에서 읽고, 숨김 효과는 js 표시가 있을 때만 건다", () => {
  const css = fs.readFileSync(path.join(ROOT, "css", "style.css"), "utf8");
  // js 표시 없이 .reveal 을 숨기는 규칙이 다시 생기면 스크립트가 막힌 손님에게 내용이 보이지 않습니다.
  const hiding = css.split("}").filter((rule) => /(^|[\s,{])\.reveal\b[^{]*\{[^}]*opacity:\s*0\b/.test(rule));
  assert.ok(hiding.length >= 1);
  for (const rule of hiding) assert.ok(/\.js \.reveal/.test(rule), rule.trim().slice(0, 80));
  for (const page of require("../../js/site-rules.js").PAGES) {
    const html = fs.readFileSync(path.join(ROOT, page + ".html"), "utf8");
    const head = html.slice(0, html.indexOf("</head>"));
    assert.ok(head.includes('<script src="js/boot.js"></script>'), page);
    assert.equal(html.split("js/boot.js").length, 2, page);
    assert.ok(!/<script(?![^>]*\bsrc=)(?![^>]*type="application\/ld\+json")[^>]*>/.test(html), page + ": 페이지 안에 직접 쓴 스크립트는 보안 정책(CSP)에 막힙니다");
    // 스크립트가 돌지 않아도 전화 버튼이 빈 상자로 남지 않습니다.
    for (const m of html.matchAll(/<a\b[^>]*data-phone data-phone-text[^>]*>([^<]*)<\/a>/g)) assert.equal(m[1], "전화 상담", page);
    assert.ok(!html.includes('href="#" data-phone'), page);
  }
});

test("카드 자동 흐름: 멈춘 채 처음 쪽으로 넘겨도 벽에 닿지 않는다(한 바퀴 뒤 같은 자리로 옮김)", () => {
  const env = autoEnv();
  const { list, win } = env;
  env.frame(1000);
  env.frame(1500); // 흐르는 중: 10px
  assert.equal(list.scrollLeft, 10);
  list.dispatchEvent(new win.Event("touchstart"));
  list.scrollLeft = 0; // 손으로 맨 앞까지 되넘김
  env.frame(1600);
  assert.equal(list.scrollLeft, 300); // 더 넘길 자리가 생김
  list.scrollLeft = 250;
  env.frame(1700);
  assert.equal(list.scrollLeft, 250); // 중간에서는 건드리지 않음
  // 흐르는 중(멈추지 않은 상태)에는 0 이어도 옮기지 않습니다.
  const flowing = autoEnv();
  flowing.frame(1000);
  assert.equal(flowing.list.scrollLeft, 0);
});

test("서버 답을 기다리는 동안: 지난번에 받은 값이 있으면 그것을 먼저 보여 주고, 답이 오면 새 값으로 바꾼다", async () => {
  const first = start(PAGE, { fetch: () => jsonResponse(GOOD) });
  await first.ctl.ready;
  const saved = first.win.localStorage.getItem("duda.site");
  assert.deepEqual(JSON.parse(saved), GOOD);

  let answer;
  const env = makeWindow(PAGE, { fetch: () => new Promise((resolve) => { answer = resolve; }) });
  env.win.localStorage.setItem("duda.site", saved);
  env.ctl = Duda.init(env.win);
  assert.equal($(env, ".cta__phone").textContent, "062-123-4567"); // 답이 오기 전인데도 실제 번호
  assert.equal($(env, ".cta__phone").getAttribute("href"), "tel:0621234567");
  answer(await jsonResponse({ ...GOOD, phone: "062-999-0000" }));
  await env.ctl.ready;
  assert.equal($(env, ".cta__phone").textContent, "062-999-0000");
  assert.equal(JSON.parse(env.win.localStorage.getItem("duda.site")).phone, "062-999-0000");

  // 서버가 끝내 답하지 않아도 지난번 값이 남습니다.
  const slow = makeWindow(PAGE, { fetch: () => Promise.reject(new Error("끊김")) });
  slow.win.localStorage.setItem("duda.site", saved);
  slow.ctl = Duda.init(slow.win);
  await slow.ctl.ready;
  assert.equal($(slow, ".cta__phone").textContent, "062-123-4567");
  assert.equal($(slow, ".cta__phone").getAttribute("href"), "tel:0621234567");
  assert.equal(slow.ctl.state.online, false);
});

test("적어 둔 값이 이상하면(손댄 값·깨진 값) 쓰지 않는다", async () => {
  const bad = ["{깨짐", "null", "[]", JSON.stringify({ phone: "<img onerror=x>" }), JSON.stringify({ ...GOOD, kakao: "javascript:alert(1)" }), JSON.stringify({ ...GOOD, company: { owner: "<script>" } })];
  for (const text of bad) {
    const env = makeWindow(PAGE, { fetch: () => new Promise(() => {}) });
    env.win.localStorage.setItem("duda.site", text);
    Duda.init(env.win);
    assert.equal($(env, ".cta__phone").textContent, "전화 상담", text);
    assert.equal($(env, ".cta__phone").getAttribute("href"), "tel:01059665676", text); // 적어 둔 값이 아니라 기본값
    assert.equal($(env, ".header__kakao").getAttribute("href"), "https://open.kakao.com/o/scLM1p3i", text);
    assert.equal(env.doc.querySelectorAll("img, script").length, 0);
  }
});

test("저장소를 쓸 수 없는 브라우저에서도 그대로 동작하고, 틀린 항목이 있는 답은 적어 두지 않는다", async () => {
  const env = makeWindow(PAGE, { fetch: () => jsonResponse(GOOD) });
  Object.defineProperty(env.win, "localStorage", { configurable: true, get() { throw new Error("막힘"); } });
  const ctl = Duda.init(env.win);
  assert.equal($(env, ".cta__phone").textContent, "전화 상담");
  await ctl.ready;
  assert.equal($(env, ".cta__phone").textContent, "062-123-4567");

  const none = makeWindow(PAGE, { fetch: () => jsonResponse(GOOD) });
  Object.defineProperty(none.win, "localStorage", { configurable: true, value: undefined });
  await Duda.init(none.win).ready;
  assert.equal($(none, ".cta__phone").textContent, "062-123-4567");

  const full = makeWindow(PAGE, { fetch: () => jsonResponse(GOOD) });
  full.win.Storage.prototype.setItem = () => { throw new Error("가득 참"); };
  await Duda.init(full.win).ready;
  assert.equal($(full, ".cta__phone").textContent, "062-123-4567");

  const partial = start(PAGE, { fetch: () => jsonResponse({ ...GOOD, kakao: "javascript:alert(1)" }) });
  await partial.ctl.ready;
  assert.equal(partial.win.localStorage.getItem("duda.site"), null);
});

test("서버가 임시 번호를 그대로 주면: 글자는 보이지만 눌러도 전화·기록이 나가지 않는다", async () => {
  const env = start(PAGE, { fetch: () => jsonResponse({ ...GOOD, phone: "010-0000-0000" }) });
  await env.ctl.ready;
  const link = $(env, ".cta__phone");
  assert.equal(link.textContent, "010-0000-0000");
  assert.equal(link.getAttribute("href"), "#contact");
  link.addEventListener("click", (e) => e.preventDefault());
  link.click();
  assert.equal(env.beacons.length, 0);
});

test("모든 페이지: 번호 자리가 있는 링크에는 스크립트 없이도 보이는 글자가 있다", () => {
  let found = 0;
  for (const page of require("../../js/site-rules.js").PAGES) {
    const html = fs.readFileSync(path.join(ROOT, page + ".html"), "utf8");
    for (const m of html.matchAll(/<a\b[^>]*\bdata-phone\b[^>]*>([\s\S]*?)<\/a>/g)) {
      found += 1;
      const text = m[1].replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, "").trim();
      assert.ok(text.length > 0, `${page}: ${m[0].slice(0, 80)}`);
    }
    assert.ok(html.includes('id="contact"'), page); // 번호를 받기 전 링크가 향하는 곳
  }
  assert.ok(found >= 16, String(found)); // 페이지마다 적어도 헤더·아래 바 두 곳
});

test("사진 자리: 자동으로 흐르는 줄의 복제 카드에도 같은 사진이 들어가고, 복제본에는 설명을 달지 않는다", () => {
  const env = start('<!DOCTYPE html><body><ul data-auto><li><div class="bg" data-img="images/a.jpg" data-alt="현장"></div></li></ul><div id="o" data-img="images/b.jpg"></div></body>');
  const boxes = Array.from(env.doc.querySelectorAll('[data-img="images/a.jpg"]'));
  assert.equal(boxes.length, 3);
  env.images[0].onload();
  boxes.forEach((box) => assert.equal(box.classList.contains("has-img"), true));
  assert.equal(boxes[0].getAttribute("aria-label"), "현장");
  assert.equal(boxes[1].hasAttribute("aria-label"), false);
  assert.equal($(env, "#o").classList.contains("has-img"), false);
});

test("모바일 메뉴: 메뉴 바깥을 누르면 닫히고, 닫혀 있을 때는 아무 일도 없다", () => {
  const env = start('<!DOCTYPE html><body><nav class="nav"><a href="#a">a</a><span id="in">x</span></nav><button class="menu-btn"></button><p id="out">밖</p></body>');
  const nav = $(env, ".nav");
  $(env, "#out").click();
  assert.equal(nav.classList.contains("is-open"), false);
  $(env, ".menu-btn").click();
  assert.equal(nav.classList.contains("is-open"), true);
  $(env, "#in").click();
  assert.equal(nav.classList.contains("is-open"), true);
  $(env, "#out").click();
  assert.equal(nav.classList.contains("is-open"), false);
});

test("모바일 메뉴: 키보드로 열면 첫 링크로 초점이 가고, 초점이 메뉴 밖으로 나가면 닫힌다", () => {
  const env = start('<!DOCTYPE html><body><nav class="nav"><a id="a1" href="#a">a</a><a id="a2" href="#b">b</a></nav><button class="menu-btn"></button><a id="out" href="#c">밖</a></body>');
  const nav = $(env, ".nav");
  const btn = $(env, ".menu-btn");
  const focusout = (to) => nav.dispatchEvent(new env.win.FocusEvent("focusout", { bubbles: true, relatedTarget: to }));
  focusout($(env, "#out")); // 닫혀 있을 때는 아무 일 없음
  assert.equal(btn.getAttribute("aria-expanded"), null);
  btn.dispatchEvent(new env.win.MouseEvent("click", { bubbles: true, detail: 1 })); // 마우스·손가락으로 열면 초점은 그대로
  assert.equal(nav.classList.contains("is-open"), true);
  assert.notEqual(env.doc.activeElement, $(env, "#a1"));
  btn.dispatchEvent(new env.win.MouseEvent("click", { bubbles: true, detail: 1 }));
  btn.dispatchEvent(new env.win.MouseEvent("click", { bubbles: true, detail: 0 })); // 키보드로 열기
  assert.equal(env.doc.activeElement, $(env, "#a1"));
  focusout($(env, "#a2")); // 메뉴 안에서 이동
  focusout(btn); // 버튼으로 이동
  focusout(null); // 창 밖으로 이동
  assert.equal(nav.classList.contains("is-open"), true);
  focusout($(env, "#out"));
  assert.equal(nav.classList.contains("is-open"), false);
});

test("모바일 메뉴: 링크가 없는 메뉴를 키보드로 열어도 오류가 없다", () => {
  const env = start('<!DOCTYPE html><body><nav class="nav"><span>x</span></nav><button class="menu-btn"></button></body>');
  $(env, ".menu-btn").click();
  assert.equal($(env, ".nav").classList.contains("is-open"), true);
});
