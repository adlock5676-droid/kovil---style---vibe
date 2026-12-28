"use strict";
/* 서버 시작: npm start
   환경 변수
     PORT          포트 번호 (기본 3000)
     HOST          받을 주소 (기본 0.0.0.0)
     ADMIN_TOKEN   /api/stats 를 볼 때 쓰는 암호 (없으면 집계 화면을 닫아 둠)
     TRUST_PROXY   앞단에 프록시가 있으면 1
     SITE_FILE     사이트 정보 파일 위치 (기본 data/site.json)
     EVENTS_FILE   버튼 누름 집계 파일 위치 (기본 data/events.json) */
const path = require("node:path");
const { createApp } = require("./app.js");
const { loadSite } = require("./site-config.js");
const { EventStore } = require("./events.js");

const BACKLOG = 4096;

function parsePort(value) {
  if (value === undefined || value === "") return 3000;
  const port = /^\d{1,5}$/.test(value) ? Number(value) : NaN;
  if (!Number.isInteger(port) || port > 65535) throw new Error(`PORT 값이 올바르지 않습니다: ${value}`);
  return port;
}

async function start({ env = process.env, root = path.join(__dirname, ".."), log = console.log } = {}) {
  const port = parsePort(env.PORT);
  const site = loadSite(env.SITE_FILE || path.join(root, "data", "site.json"));
  const events = await new EventStore({ file: env.EVENTS_FILE || path.join(root, "data", "events.json") }).load();
  const app = createApp({
    root,
    site,
    events,
    adminToken: env.ADMIN_TOKEN || "",
    trustProxy: env.TRUST_PROXY === "1",
    log: (err) => log(`[오류] ${err.stack || err}`),
  });
  await new Promise((resolve, reject) => {
    app.server.once("error", reject);
    // 한꺼번에 몰리는 접속을 놓치지 않도록 대기 줄을 넉넉히 잡습니다.
    app.server.listen({ port, host: env.HOST || "0.0.0.0", backlog: BACKLOG }, resolve);
  });
  log(`두다종합환경 서버가 켜졌습니다: http://localhost:${app.server.address().port}`);
  return app;
}

/* node:coverage disable */
if (require.main === module) {
  start()
    .then((app) => {
      const stop = () => app.close().then(() => process.exit(0));
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
    })
    .catch((err) => {
      console.error(err.message);
      process.exit(1);
    });
}
/* node:coverage enable */

module.exports = { start, parsePort, BACKLOG };
