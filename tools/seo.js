// 검색·공유 정보를 모든 페이지에 넣고, sitemap.xml 과 robots.txt 를 만듭니다.
// 주소(도메인)가 바뀌면 새 주소로 다시 실행하면 됩니다.
//   node tools/seo.js https://새주소
// 주소를 생략하면 지금 쓰는 주소를 그대로 씁니다. 여러 번 실행해도 결과는 같습니다.
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const DEFAULT_BASE = "https://dudaclean.co.kr";
const base = (process.argv[2] || DEFAULT_BASE).replace(/\/+$/, "");
if (!/^https:\/\/[^\s"<>]+$/.test(base)) {
  console.error("주소는 https:// 로 시작해야 합니다: " + base);
  process.exit(1);
}

// about.html 은 index.html 과 내용이 같아, 검색엔진에는 첫 화면 하나로 알립니다.
const PAGES = ["index", "about", "trash-house", "special-cleaning", "estate-cleanup", "commercial-cleaning", "waste-disposal", "disinfection"];
const urlOf = (page) => (page === "index" || page === "about" ? base + "/" : `${base}/${page}.html`);
const site = JSON.parse(fs.readFileSync(path.join(root, "data", "site.json"), "utf8"));
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// 검색엔진이 "사이트 주인이 맞는지" 확인할 때 쓰는 코드. 첫 화면에만 넣습니다.
const VERIFY = {
  "naver-site-verification": "588fe56c8b28d86da24b86d61ccf7c13ba600cc8",
  "google-site-verification": "OgLXNS043nElxLWMmvHo8L0JocQreVkZx5i1YWdm10Y",
};

const START = "  <!-- 검색·공유 정보: tools/seo.js 가 만듭니다. 직접 고치지 마세요. -->";
const END = "  <!-- /검색·공유 정보 -->";

for (const page of PAGES) {
  const file = path.join(root, page + ".html");
  let html = fs.readFileSync(file, "utf8");
  const nl = html.includes("\r\n") ? "\r\n" : "\n";
  const title = /<title>([^<]*)<\/title>/.exec(html)[1];
  const desc = /<meta name="description" content="([^"]*)">/.exec(html)[1];
  const lines = [
    START,
    `  <link rel="canonical" href="${urlOf(page)}">`,
    `  <meta property="og:type" content="website">`,
    `  <meta property="og:locale" content="ko_KR">`,
    `  <meta property="og:site_name" content="두다종합환경">`,
    `  <meta property="og:title" content="${title}">`,
    `  <meta property="og:description" content="${desc}">`,
    `  <meta property="og:url" content="${urlOf(page)}">`,
    `  <meta property="og:image" content="${base}/images/og.jpg">`,
    `  <meta property="og:image:width" content="1200">`,
    `  <meta property="og:image:height" content="630">`,
    `  <meta property="og:image:alt" content="두다종합환경 조끼를 입은 직원이 창틀을 닦는 모습">`,
    `  <meta name="twitter:card" content="summary_large_image">`,
  ];
  if (page === "index") {
    // 검색엔진의 사이트 소유 확인 코드
    for (const [name, code] of Object.entries(VERIFY)) lines.push(`  <meta name="${name}" content="${code}">`);
    const data = {
      "@context": "https://schema.org",
      "@type": "LocalBusiness",
      name: "두다종합환경",
      url: base + "/",
      image: base + "/images/og.jpg",
      telephone: site.phone,
      address: { "@type": "PostalAddress", streetAddress: site.company.address, addressCountry: "KR" },
    };
    lines.push(`  <script type="application/ld+json">${JSON.stringify(data).replace(/</g, "\\u003c")}</script>`);
  }
  lines.push(END);
  const block = lines.join(nl) + nl;
  const from = html.indexOf(START);
  if (from !== -1) {
    const to = html.indexOf(END, from) + END.length;
    html = html.slice(0, from) + html.slice(html.indexOf(nl, to) + nl.length);
  }
  const anchor = '  <link rel="preconnect" href="https://cdn.jsdelivr.net">';
  if (!html.includes(anchor)) throw new Error(page + ".html: 넣을 자리를 찾지 못했습니다");
  html = html.replace(anchor, () => block + anchor);
  fs.writeFileSync(file, html);
}

const listed = PAGES.filter((p) => p !== "about");
fs.writeFileSync(
  path.join(root, "sitemap.xml"),
  '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    listed.map((p) => `  <url><loc>${esc(urlOf(p))}</loc></url>`).join("\n") +
    "\n</urlset>\n"
);
fs.writeFileSync(path.join(root, "robots.txt"), `User-agent: *\nAllow: /\n\nSitemap: ${base}/sitemap.xml\n`);
console.log(`${PAGES.length}개 페이지에 검색·공유 정보를 넣었습니다. 주소: ${base}`);
