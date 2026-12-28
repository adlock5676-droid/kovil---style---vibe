"use strict";
/* 서버 시작: npm start
   환경 변수
     PORT          포트 번호 (기본 3000)
     HOST          받을 주소 (기본 0.0.0.0, TRUST_PROXY=1 이면 기본 127.0.0.1)
     ADMIN_TOKEN   /api/stats 를 볼 때 쓰는 암호, 16자 이상 (없으면 집계 화면을 닫아 둠)
     TRUST_PROXY   앞단에 프록시(nginx 등)가 있으면 1. 프록시만 이 서버에 닿을 수 있어야 합니다.
     PUBLIC_ORIGIN 손님이 보는 주소. 쉼표로 여러 개 (예: https://duda.example)
     SITE_FILE     사이트 정보 파일 위치 (기본 data/site.json)
     EVENTS_FILE   버튼 누름 집계 파일 위치 (기본 data/events.json) */
const path = require("node:path");
const { createApp } = require("./app.js");
const { loadSite } = require("./site-config.js");
const { EventStore, acquireLock } = require("./events.js");

const BACKLOG = 4096;
const MIN_TOKEN = 16;

function parsePort(value) {
  if (value === undefined || value === "") return 3000;
  const port = /^\d{1,5}$/.test(value) ? Number(value) : NaN;
  if (!Number.isInteger(port) || port > 65535) throw new Error(`PORT 값이 올바르지 않습니다: ${value}`);
  return port;
}

function parseOrigins(value) {
  return (value || "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "")
    .map((s) => {
      let url;
      try {
        url = new URL(s);
      } catch {
        url = null;
      }
      if (!url || !/^https?:$/.test(url.protocol)) throw new Error(`PUBLIC_ORIGIN 값이 올바르지 않습니다: ${s}`);
      return url.origin;
    });
}

async function start({ env = process.env, root = path.join(__dirname, ".."), log = console.log } = {}) {
  const port = parsePort(env.PORT);
  const adminToken = env.ADMIN_TOKEN || "";
  if (adminToken !== "" && (adminToken.length < MIN_TOKEN || !/^[\x21-\x7e]+$/.test(adminToken))) {
    throw new Error(`ADMIN_TOKEN 은 영문·숫자·기호로 ${MIN_TOKEN}자 이상이어야 합니다`);
  }
  const publicOrigins = parseOrigins(env.PUBLIC_ORIGIN);
  const trustProxy = env.TRUST_PROXY === "1";
  const site = loadSite(env.SITE_FILE || path.join(root, "data", "site.json"));
  const logError = (err) => log(`[오류] ${err.stack || err}`);
  const eventsFile = env.EVENTS_FILE || path.join(root, "data", "events.json");
  const release = acquireLock(eventsFile);
  let app;
  try {
    const events = await new EventStore({ file: eventsFile, log: logError }).load();
    app = createApp({ root, site, events, adminToken, trustProxy, publicOrigins, log: logError });
    await new Promise((resolve, reject) => {
      app.server.once("error", reject);
      // 한꺼번에 몰리는 접속을 놓치지 않도록 대기 줄을 넉넉히 잡습니다.
      // 프록시 뒤라면 바깥에서 프록시를 건너뛰고 직접 닿지 못하도록 이 컴퓨터 안에서만 받습니다.
      app.server.listen({ port, host: env.HOST || (trustProxy ? "127.0.0.1" : "0.0.0.0"), backlog: BACKLOG }, resolve);
    });
  } catch (err) {
    release();
    throw err;
  }
  const closeApp = app.close;
  app.close = () => closeApp().finally(release);
  log(`두다종합환경 서버가 켜졌습니다: http://localhost:${app.server.address().port}`);
  return app;
}

/* node:coverage disable */
if (require.main === module) {
  start()
    .then((app) => {
      const stop = () => {
        // 닫기가 어떤 이유로든 끝나지 않으면 10초 뒤에는 꺼집니다.
        setTimeout(() => process.exit(1), 10000).unref();
        app.close().then(() => process.exit(0), () => process.exit(1));
      };
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
    })
    .catch((err) => {
      console.error(err.message);
      process.exit(1);
    });
}
/* node:coverage enable */

module.exports = { start, parsePort, parseOrigins, BACKLOG, MIN_TOKEN };
