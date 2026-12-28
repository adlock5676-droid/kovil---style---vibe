"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadSite } = require("../../server/site-config.js");
const { tempDir } = require("./helpers.js");

const write = (t, text) => {
  const file = path.join(tempDir(t), "site.json");
  fs.writeFileSync(file, text);
  return file;
};

test("올바른 파일을 읽어 고칠 수 없는 값으로 돌려준다", (t) => {
  const site = loadSite(write(t, JSON.stringify({ phone: "062-123-4567", kakao: "", company: { owner: "홍길동" } })));
  assert.deepEqual(site, { phone: "062-123-4567", kakao: "", company: { owner: "홍길동", bizNo: "", address: "" } });
  assert.ok(Object.isFrozen(site) && Object.isFrozen(site.company));
});

test("메모장이 붙인 BOM 이 있어도 읽는다", (t) => {
  assert.equal(loadSite(write(t, "\uFEFF" + JSON.stringify({ phone: "010-1234-5678" }))).phone, "010-1234-5678");
});

test("파일이 없으면 오류", (t) => {
  assert.throws(() => loadSite(path.join(tempDir(t), "none.json")), /읽을 수 없습니다.*ENOENT/);
});

test("JSON 이 아니면 오류", (t) => {
  assert.throws(() => loadSite(write(t, "{ phone: ")), /올바른 JSON 이 아닙니다/);
  assert.throws(() => loadSite(write(t, "")), /올바른 JSON 이 아닙니다/);
});

test("규칙에 맞지 않는 값이 있으면 어느 항목인지 알려 주며 오류", (t) => {
  assert.throws(() => loadSite(write(t, JSON.stringify({ phone: "12345", kakao: "http://x" }))), /잘못된 값이 있습니다: phone, kakao/);
  assert.throws(() => loadSite(write(t, "[]")), /잘못된 값이 있습니다: site/);
});

test("실제 data/site.json 도 규칙을 통과한다", () => {
  const site = loadSite(path.join(__dirname, "..", "..", "data", "site.json"));
  assert.match(site.phone, /^\d/);
});
