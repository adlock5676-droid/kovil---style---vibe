/* 방문 분석(Google 애널리틱스 4)
   - 실제 사이트 주소에서만 켭니다. 내 컴퓨터에서 열어 보거나 점검 도구가 돌 때는 기록하지 않습니다.
   - 전화 버튼과 카카오톡 버튼을 누르면 어느 화면의 어느 버튼인지 함께 기록합니다.
   - 직접 운영하는 서버(server/)로 옮기면, 보안 정책(CSP)에 googletagmanager.com 을 허용해야 동작합니다. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else api.init(root);
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const TAG_ID = "GTM-WQ3TLTH2"; // Google 태그. 데이터는 GA4 속성 G-J3QXCQ5N2R 로 갑니다.
  const HOSTS = ["dudaclean.co.kr", "www.dudaclean.co.kr"];
  // 버튼이 놓인 자리. 앞에 적힌 것부터 찾습니다.
  const PLACES = [
    [".callbar", "하단 상담 바"],
    [".dock", "떠 있는 버튼"],
    [".header", "상단"],
    [".tally", "고객 수 아래"],
    [".cta", "상담 안내"],
    [".footer", "하단 정보"],
  ];

  function placeOf(link) {
    for (const [selector, name] of PLACES) if (link.closest(selector)) return name;
    return "본문";
  }

  /* 네이버 검색광고의 "자동 추적"은 클릭된 키워드를 n_keyword 로 붙여 줍니다(GA4 는 이 이름을 모릅니다).
     GA4 가 읽는 utm_term 등으로 옮겨 적어, 키워드별 방문과 전화 클릭을 볼 수 있게 합니다.
     링크에 이미 적힌 utm 값은 건드리지 않습니다. */
  function naverAdUrl(href) {
    let url;
    try {
      url = new URL(href);
    } catch {
      return null;
    }
    const q = url.searchParams;
    const keyword = q.get("n_keyword") || q.get("n_query");
    if (!keyword) return null;
    let changed = false;
    const fill = (name, value) => {
      if (q.get(name)) return;
      q.set(name, value);
      changed = true;
    };
    fill("utm_source", "naver");
    fill("utm_medium", "cpc");
    fill("utm_term", keyword);
    return changed ? url.toString() : null;
  }

  function init(win) {
    const doc = win.document;
    if (!HOSTS.includes(win.location.hostname) || win.__dudaAnalytics) return false;
    win.__dudaAnalytics = true;

    const adUrl = naverAdUrl(win.location.href);
    if (adUrl && win.history && win.history.replaceState) win.history.replaceState(win.history.state, "", adUrl);

    win.dataLayer = win.dataLayer || [];
    const gtag = function () {
      win.dataLayer.push(arguments);
    };
    win.gtag = gtag;
    gtag("js", new Date());

    const script = doc.createElement("script");
    script.async = true;
    script.src = "https://www.googletagmanager.com/gtm.js?id=" + TAG_ID;
    doc.head.appendChild(script);

    doc.addEventListener("click", (e) => {
      const link = e.target.closest ? e.target.closest("a[href]") : null;
      if (!link) return;
      const href = link.getAttribute("href");
      let name = "";
      if (href.startsWith("tel:")) name = "phone_click";
      else if (href.includes("open.kakao.com") || href.includes("pf.kakao.com")) name = "kakao_click";
      if (!name) return;
      gtag("event", name, { link_place: placeOf(link), page_path: win.location.pathname });
    });
    return true;
  }

  return { init, placeOf, naverAdUrl, TAG_ID, HOSTS };
});
