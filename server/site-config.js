"use strict";
/* data/site.json 읽기: 전화번호, 카카오톡 주소, 사업자 정보 */
const fs = require("node:fs");
const rules = require("../js/site-rules.js");

/* 파일을 읽어 검사한 뒤 화면에 내보낼 값을 돌려줍니다.
   파일이 없거나, JSON 이 아니거나, 규칙에 맞지 않는 값이 있으면 오류를 던져 서버가 뜨지 않게 합니다.
   (잘못된 전화번호를 손님에게 보여 주는 것보다 뜨지 않는 편이 낫습니다.) */
function loadSite(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    throw new Error(`사이트 정보 파일을 읽을 수 없습니다: ${file} (${err.code})`);
  }
  let raw;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, "")); // 메모장이 붙이는 BOM 은 떼고 읽습니다.
  } catch {
    throw new Error(`사이트 정보 파일이 올바른 JSON 이 아닙니다: ${file}`);
  }
  const result = rules.validateSite(raw);
  if (!result.ok) throw new Error(`사이트 정보에 잘못된 값이 있습니다: ${result.errors.join(", ")}`);
  return Object.freeze({ ...result.value, company: Object.freeze(result.value.company) });
}

module.exports = { loadSite };
