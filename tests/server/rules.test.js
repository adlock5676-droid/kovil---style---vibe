"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const rules = require("../../js/site-rules.js");

test("전화번호: 국내 번호 형식만 통과", () => {
  for (const ok of ["010-1234-5678", "010-123-4567", "02-123-4567", "02-1234-5678", "062-123-4567", "0507-1234-5678", "1588-1234"]) {
    assert.equal(rules.isPhone(ok), true, ok);
  }
  for (const bad of ["", "01012345678", "010-1234-567", "010-12345-6789", "+82-10-1234-5678", "110-1234-5678", "010-1234-5678 ", " 010-1234-5678", "010-1234-5678\n", "abc", null, undefined, 1012345678, {}, ["010-1234-5678"]]) {
    assert.equal(rules.isPhone(bad), false, String(bad));
  }
});

test("카카오톡 주소: https 와 허용된 곳만 통과", () => {
  for (const ok of ["https://open.kakao.com/o/sAbC12", "https://pf.kakao.com/_xabc/chat", "https://open.kakao.com", "https://open.kakao.com/o/a?x=1&y=2#z"]) {
    assert.equal(rules.isKakaoUrl(ok), true, ok);
  }
  const bad = [
    "http://open.kakao.com/o/a", "https://evil.com/open.kakao.com", "https://open.kakao.com.evil.com/o/a", "https://open.kakao.com@evil.com/",
    "javascript:alert(1)", "https://open.kakao.com/o/a b", "https://open.kakao.com/\"onclick=", "https://OPEN.kakao.com/o/a", "//open.kakao.com/o/a",
    "https://open.kakao.com/" + "a".repeat(200), "", null, 5, {},
  ];
  for (const v of bad) assert.equal(rules.isKakaoUrl(v), false, String(v));
});

test("전화 걸기 주소는 숫자만 남긴다", () => {
  assert.equal(rules.telHref("010-1234-5678"), "tel:01012345678");
  assert.equal(rules.telHref("1588-1234"), "tel:15881234");
});

test("사이트 정보: 올바른 값은 그대로 통과", () => {
  const input = { phone: "010-1234-5678", kakao: "https://open.kakao.com/o/a", company: { owner: " 홍길동 ", bizNo: "123-45-67890", address: " 광주광역시 북구 1 " } };
  const r = rules.validateSite(input);
  assert.equal(r.ok, true);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.value, { phone: "010-1234-5678", kakao: "https://open.kakao.com/o/a", company: { owner: "홍길동", bizNo: "123-45-67890", address: "광주광역시 북구 1" } });
});

test("사이트 정보: 비워 둔 항목은 빈 글자로 통과", () => {
  for (const input of [{ phone: "010-1234-5678" }, { phone: "010-1234-5678", kakao: "", company: {} }, { phone: "010-1234-5678", company: { owner: "", bizNo: "", address: "" } }]) {
    const r = rules.validateSite(input);
    assert.equal(r.ok, true);
    assert.deepEqual(r.value, { phone: "010-1234-5678", kakao: "", company: { owner: "", bizNo: "", address: "" } });
  }
});

test("사이트 정보: 객체가 아니면 통째로 거절", () => {
  for (const input of [null, undefined, "x", 3, [], true]) {
    const r = rules.validateSite(input);
    assert.equal(r.ok, false);
    assert.deepEqual(r.errors, ["site"]);
    assert.equal(r.value.phone, "");
  }
});

test("사이트 정보: 잘못된 항목만 골라내고 나머지는 살린다", () => {
  const r = rules.validateSite({ phone: "<script>", kakao: "http://x", company: { owner: "<b>", bizNo: "1234567890", address: "a".repeat(121) } });
  assert.equal(r.ok, false);
  assert.deepEqual(r.errors, ["phone", "kakao", "company.owner", "company.bizNo", "company.address"]);
  assert.deepEqual(r.value, { phone: "", kakao: "", company: { owner: "", bizNo: "", address: "" } });

  const partial = rules.validateSite({ phone: "010-1234-5678", kakao: 3, company: { owner: "홍길동", bizNo: 1, address: "\u0007" } });
  assert.deepEqual(partial.errors, ["kakao", "company.bizNo", "company.address"]);
  assert.equal(partial.value.phone, "010-1234-5678");
  assert.equal(partial.value.company.owner, "홍길동");
});

test("사이트 정보: company 가 객체가 아니거나 글자가 아닌 값·공백뿐인 값", () => {
  for (const company of [null, "x", [], 3]) {
    assert.deepEqual(rules.validateSite({ phone: "010-1234-5678", company }).errors, ["company"]);
  }
  assert.deepEqual(rules.validateSite({ phone: "010-1234-5678", company: { owner: 3, address: ["a"] } }).errors, ["company.owner", "company.address"]);
  assert.deepEqual(rules.validateSite({ phone: "010-1234-5678", company: { owner: "   ", address: "  " } }).errors, ["company.owner", "company.address"]);
  assert.deepEqual(rules.validateSite({ phone: "010-1234-5678", company: { owner: "가".repeat(31) } }).errors, ["company.owner"]);
  assert.equal(rules.validateSite({ phone: "010-1234-5678", company: { owner: "가".repeat(30), address: "나".repeat(120) } }).ok, true);
});

test("버튼 기록: 아는 페이지와 종류만 통과하고 다른 값은 버린다", () => {
  assert.deepEqual(rules.validateEvent({ type: "call", page: "index", extra: "x" }), { type: "call", page: "index" });
  assert.deepEqual(rules.validateEvent({ type: "kakao", page: "trash-house" }), { type: "kakao", page: "trash-house" });
  for (const bad of [null, undefined, "x", 1, [], {}, { type: "call" }, { page: "index" }, { type: "sms", page: "index" }, { type: "call", page: "admin" }, { type: "call", page: "__proto__" }, { type: ["call"], page: "index" }, { type: "toString", page: "index" }]) {
    assert.equal(rules.validateEvent(bad), null, JSON.stringify(bad));
  }
});

test("경로에서 페이지 이름 얻기", () => {
  assert.equal(rules.pageFromPath("/"), "index");
  assert.equal(rules.pageFromPath("/index.html"), "index");
  assert.equal(rules.pageFromPath("/about"), "about");
  assert.equal(rules.pageFromPath("/trash-house.html"), "trash-house");
  assert.equal(rules.pageFromPath("/sub/dir/disinfection.HTML"), "disinfection");
  assert.equal(rules.pageFromPath("/C:/Users/x/site/waste-disposal.html"), "waste-disposal");
  assert.equal(rules.pageFromPath("/unknown.html"), "");
  assert.equal(rules.pageFromPath("/constructor"), "");
  assert.equal(rules.pageFromPath(undefined), "");
  assert.equal(rules.pageFromPath(""), "index");
});

test("목록과 한도 값", () => {
  assert.equal(rules.PAGES.length, 8);
  assert.deepEqual(rules.EVENT_TYPES, ["call", "kakao"]);
  assert.equal(rules.LIMITS.owner, 30);
});

test("브라우저에서는 전역 DudaRules 로 올라간다", () => {
  const src = require("node:fs").readFileSync(require.resolve("../../js/site-rules.js"), "utf8");
  const self = {};
  new Function("self", "module", src)(self, undefined);
  assert.equal(typeof self.DudaRules.validateSite, "function");
  const root = {};
  new Function("module", src).call(root, undefined);
  // self 가 없는 곳에서는 this 에 붙습니다(노드에는 self 가 없을 수 있음).
  assert.ok(typeof (root.DudaRules || globalThis.DudaRules).isPhone === "function");
  delete globalThis.DudaRules;
});
