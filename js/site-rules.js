/* 두다종합환경 — 사이트 정보 검증 규칙
   서버(server/site-config.js)와 브라우저(js/main.js)가 같은 규칙을 씁니다.
   서버가 잘못된 값을 보내더라도 화면에는 올바른 값만 들어가도록 양쪽에서 한 번씩 확인합니다. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.DudaRules = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // 국내 전화번호: 010-1234-5678, 02-123-4567, 062-123-4567, 0507-1234-5678, 1588-1234
  const PHONE_RE = /^(?:0\d{1,3}-\d{3,4}-\d{4}|1\d{3}-\d{4})$/;
  // 사업자등록번호: 123-45-67890
  const BIZNO_RE = /^\d{3}-\d{2}-\d{5}$/;
  // 카카오톡 상담 주소로 허용하는 곳
  const KAKAO_HOSTS = ["open.kakao.com", "pf.kakao.com"];
  const LIMITS = { owner: 30, address: 120, kakao: 200 };
  const PAGES = ["index", "about", "trash-house", "special-cleaning", "estate-cleanup", "commercial-cleaning", "waste-disposal", "disinfection"];
  const EVENT_TYPES = ["call", "kakao"];

  const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  // 제어 문자와 꺾쇠가 들어간 글은 받지 않습니다.
  const isCleanText = (v, max) => typeof v === "string" && v.length <= max && !/[\u0000-\u001f\u007f<>]/.test(v);

  function isPhone(v) {
    return typeof v === "string" && PHONE_RE.test(v);
  }

  function isKakaoUrl(v) {
    if (typeof v !== "string" || v.length > LIMITS.kakao || /\s/.test(v)) return false;
    const m = /^https:\/\/([a-z0-9.-]+)(\/[\w\-./?=&%#]*)?$/.exec(v);
    return m !== null && KAKAO_HOSTS.indexOf(m[1]) !== -1;
  }

  // 전화 걸기 주소에 넣을 숫자만 남깁니다.
  function telHref(phone) {
    return "tel:" + phone.replace(/[^0-9]/g, "");
  }

  /* 받은 값을 검사해 { ok, value, errors } 로 돌려줍니다.
     value 에는 규칙을 통과한 항목만 담기고, 통과하지 못한 항목은 errors 에 이름이 적힙니다. */
  function validateSite(raw) {
    const errors = [];
    const value = { phone: "", kakao: "", company: { owner: "", bizNo: "", address: "" } };
    if (!isPlainObject(raw)) return { ok: false, value: value, errors: ["site"] };

    if (isPhone(raw.phone)) value.phone = raw.phone;
    else errors.push("phone");

    if (raw.kakao === undefined || raw.kakao === "") value.kakao = "";
    else if (isKakaoUrl(raw.kakao)) value.kakao = raw.kakao;
    else errors.push("kakao");

    const company = raw.company === undefined ? {} : raw.company;
    if (!isPlainObject(company)) errors.push("company");
    else {
      if (company.owner === undefined || company.owner === "") value.company.owner = "";
      else if (isCleanText(company.owner, LIMITS.owner) && company.owner.trim() !== "") value.company.owner = company.owner.trim();
      else errors.push("company.owner");

      if (company.bizNo === undefined || company.bizNo === "") value.company.bizNo = "";
      else if (typeof company.bizNo === "string" && BIZNO_RE.test(company.bizNo)) value.company.bizNo = company.bizNo;
      else errors.push("company.bizNo");

      if (company.address === undefined || company.address === "") value.company.address = "";
      else if (isCleanText(company.address, LIMITS.address) && company.address.trim() !== "") value.company.address = company.address.trim();
      else errors.push("company.address");
    }
    return { ok: errors.length === 0, value: value, errors: errors };
  }

  // 방문 기록(전화·카톡 버튼 누름)에 쓸 값 검사
  function validateEvent(raw) {
    if (!isPlainObject(raw)) return null;
    if (EVENT_TYPES.indexOf(raw.type) === -1 || PAGES.indexOf(raw.page) === -1) return null;
    return { type: raw.type, page: raw.page };
  }

  // 주소창 경로에서 페이지 이름을 얻습니다. 모르는 경로는 빈 글자.
  function pageFromPath(pathname) {
    if (typeof pathname !== "string") return "";
    const last = pathname.split("/").pop().replace(/\.html$/i, "");
    const name = last === "" ? "index" : last;
    return PAGES.indexOf(name) === -1 ? "" : name;
  }

  return {
    PAGES: PAGES,
    EVENT_TYPES: EVENT_TYPES,
    LIMITS: LIMITS,
    isPhone: isPhone,
    isKakaoUrl: isKakaoUrl,
    telHref: telHref,
    validateSite: validateSite,
    validateEvent: validateEvent,
    pageFromPath: pageFromPath,
  };
});
