"use strict";
/* 두다종합환경 서버 본체
   GET  /api/health  서버가 살아 있는지
   GET  /api/site    전화번호·카카오톡 주소·사업자 정보
   POST /api/events  전화·카카오톡 버튼을 누른 기록 { type, page }
   GET  /api/stats   누른 횟수 집계(관리자 암호가 있어야 볼 수 있음)
   그 밖의 GET/HEAD  홈페이지 파일 */
const http = require("node:http");
const crypto = require("node:crypto");
const net = require("node:net");
const { serveStatic } = require("./static.js");
const { createRateLimiter } = require("./rate-limit.js");

const MAX_URL = 2048;
const MAX_BODY = 1024;

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Content-Security-Policy": [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://fonts.googleapis.com",
    "font-src 'self' data: https://cdn.jsdelivr.net https://fonts.gstatic.com",
    "img-src 'self' data:",
    "media-src 'self'",
    "connect-src 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; "),
};

function sendJson(res, status, body, extra = {}) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(text),
    "Cache-Control": "no-store",
    ...extra,
  });
  res.end(res.req.method === "HEAD" ? undefined : text);
}

const sendError = (res, status, message, extra) => sendJson(res, status, { error: message }, extra);

/* 요청 본문을 읽습니다. 너무 크면 "TOO_LARGE", 도중에 끊기면 "ABORTED" 오류. */
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    const finish = (fn, arg) => {
      if (done) return;
      done = true;
      fn(arg);
    };
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        chunks.length = 0;
        finish(reject, Object.assign(new Error("본문이 너무 큽니다"), { code: "TOO_LARGE" }));
      } else if (!done) chunks.push(chunk);
    });
    req.on("end", () => finish(resolve, Buffer.concat(chunks).toString("utf8")));
    req.on("error", (err) => finish(reject, Object.assign(err, { code: "ABORTED" })));
    req.on("close", () => finish(reject, Object.assign(new Error("연결이 끊겼습니다"), { code: "ABORTED" })));
  });
}

function tokenMatches(given, expected) {
  const a = crypto.createHash("sha256").update(String(given)).digest();
  const b = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

/* 다른 사이트에서 몰래 보내는 기록 요청을 막습니다.
   브라우저가 붙이는 Origin 이 있으면, 그 주소가 우리 서버 주소와 같아야 합니다.
   - allowed: 미리 정해 둔 공개 주소 목록(예: https://duda.example)
   - trustProxy: 앞단 프록시가 알려 주는 원래 주소(X-Forwarded-Host)도 인정 */
function sameOrigin(req, { allowed = [], trustProxy = false } = {}) {
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  let url;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (!/^https?:$/.test(url.protocol)) return false;
  if (url.host === req.headers.host) return true;
  if (allowed.includes(url.origin)) return true;
  if (trustProxy) {
    const fwd = req.headers["x-forwarded-host"];
    if (typeof fwd === "string" && fwd.split(",").pop().trim() === url.host) return true;
  }
  return false;
}

/* 접속 주소를 요청 제한용 이름표로 바꿉니다.
   IPv4 는 그대로, IPv6 는 앞 64비트(한 집·한 회선 단위)로 묶습니다. 주소가 아니면 null. */
function ipKey(value) {
  if (typeof value !== "string") return null;
  let addr = value.trim().replace(/%.*$/, "");
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(addr);
  if (mapped) addr = mapped[1];
  const kind = net.isIP(addr);
  if (kind === 4) return addr;
  if (kind !== 6) return null;
  const groups = (part) => (part === "" ? [] : part.replace(/\d+\.\d+\.\d+\.\d+$/, "0:0").split(":"));
  const [head, tail] = addr.split("::");
  const front = groups(head);
  const back = tail === undefined ? [] : groups(tail);
  const full = [...front, ...new Array(8 - front.length - back.length).fill("0"), ...back];
  return `${full.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(":")}::/64`;
}

function createApp({
  root,
  site,
  events,
  adminToken = "",
  trustProxy = false,
  publicOrigins = [],
  rateLimit = { limit: 60, windowMs: 60000 },
  authLimit = { limit: 10, windowMs: 60000 },
  socketTimeoutMs = 60000,
  maxConnections = 1000,
  closeGraceMs = 5000,
  log = () => {},
}) {
  if (typeof root !== "string" || root === "") throw new TypeError("root 가 필요합니다");
  if (!site || !events) throw new TypeError("site 와 events 가 필요합니다");
  const limiter = createRateLimiter(rateLimit);
  const authLimiter = createRateLimiter(authLimit); // 집계 암호를 틀린 횟수만 셉니다.

  /* 손님을 구분하는 주소.
     프록시 뒤에서는 X-Forwarded-For 의 "맨 끝" 값만 믿습니다. 맨 끝은 우리 프록시가 직접 붙인 값이고,
     그 앞의 값들은 보내는 쪽이 마음대로 적을 수 있기 때문입니다. */
  let warnedNoForward = false;
  const clientIp = (req) => {
    if (trustProxy) {
      const fwd = req.headers["x-forwarded-for"];
      const key = typeof fwd === "string" ? ipKey(fwd.split(",").pop()) : null;
      if (key) return key;
      // 프록시가 손님 주소를 알려 주지 않으면 모든 손님이 한 사람(프록시)으로 보여 한도를 같이 씁니다. 한 번만 알립니다.
      if (!warnedNoForward) {
        warnedNoForward = true;
        log(new Error("TRUST_PROXY 가 켜져 있는데 X-Forwarded-For 가 오지 않았습니다. 프록시 설정에 proxy_set_header X-Forwarded-For 를 넣어 주세요."));
      }
    }
    return ipKey(req.socket.remoteAddress) || "unknown";
  };

  const api = {
    "/api/health": {
      // storage: 버튼 누름 집계를 파일에 저장하는 데 문제가 없는지
      GET: (req, res) => sendJson(res, 200, { status: "ok", storage: events.lastError ? "error" : "ok" }),
    },
    "/api/site": {
      GET: (req, res) => sendJson(res, 200, site),
    },
    "/api/events": {
      POST: async (req, res) => {
        if (!sameOrigin(req, { allowed: publicOrigins, trustProxy })) return sendError(res, 403, "허용되지 않은 출처입니다");
        const gate = limiter.check(clientIp(req));
        if (!gate.allowed) return sendError(res, 429, "요청이 너무 많습니다", { "Retry-After": String(gate.retryAfter) });
        let text;
        try {
          text = await readBody(req, MAX_BODY);
        } catch (err) {
          if (err.code === "TOO_LARGE") return sendError(res, 413, "본문이 너무 큽니다", { Connection: "close" });
          return res.destroy(); // 보내다 끊긴 요청: 답할 곳이 없습니다.
        }
        let body;
        try {
          body = JSON.parse(text);
        } catch {
          return sendError(res, 400, "JSON 형식이 아닙니다");
        }
        if (!events.record(body)) return sendError(res, 422, "받을 수 없는 값입니다");
        res.writeHead(204, { "Cache-Control": "no-store" });
        return res.end();
      },
    },
    "/api/stats": {
      GET: (req, res) => {
        if (adminToken === "") return sendError(res, 404, "찾을 수 없습니다");
        // 암호를 마구 넣어 보는 시도를 막습니다: 같은 곳에서 틀린 횟수가 한도를 넘으면,
        // 그 시간 동안은 맞는 암호도 받지 않습니다(맞았는지 틀렸는지조차 알려 주지 않기 위해서입니다).
        const ip = clientIp(req);
        const gate = authLimiter.peek(ip);
        if (!gate.allowed) return sendError(res, 429, "요청이 너무 많습니다", { "Retry-After": String(gate.retryAfter) });
        const m = /^Bearer (.+)$/.exec(req.headers.authorization || "");
        if (!m || !tokenMatches(m[1], adminToken)) {
          authLimiter.check(ip);
          return sendError(res, 401, "암호가 필요합니다", { "WWW-Authenticate": 'Bearer realm="stats"' });
        }
        return sendJson(res, 200, events.snapshot());
      },
    },
  };

  async function route(req, res) {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
    if (req.url.length > MAX_URL) return sendError(res, 414, "주소가 너무 깁니다");
    const pathname = req.url.split(/[?#]/, 1)[0];

    if (pathname === "/api" || pathname.startsWith("/api/")) {
      const methods = api[pathname.replace(/\/$/, "")];
      if (!methods) return sendError(res, 404, "찾을 수 없습니다");
      const method = req.method === "HEAD" && methods.GET ? "GET" : req.method;
      if (!Object.hasOwn(methods, method)) {
        const allow = Object.keys(methods).flatMap((m) => (m === "GET" ? ["GET", "HEAD"] : [m]));
        return sendError(res, 405, "허용되지 않은 방식입니다", { Allow: allow.join(", ") });
      }
      return methods[method](req, res);
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      return sendError(res, 405, "허용되지 않은 방식입니다", { Allow: "GET, HEAD" });
    }
    if (await serveStatic(req, res, root, pathname)) return undefined;
    // 없는 페이지: 화면으로 보는 사람에게는 짧은 안내를 보여 줍니다.
    const text = "<!DOCTYPE html><html lang=\"ko\"><meta charset=\"UTF-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>페이지를 찾을 수 없습니다 | 두다종합환경</title><body style=\"font-family:sans-serif;text-align:center;padding:15vh 20px\"><h1 style=\"font-size:22px\">페이지를 찾을 수 없습니다</h1><p><a href=\"/\">처음 화면으로 가기</a></p></body></html>";
    res.writeHead(404, { "Content-Type": "text/html; charset=utf-8", "Content-Length": Buffer.byteLength(text), "Cache-Control": "no-store" });
    return res.end(req.method === "HEAD" ? undefined : text);
  }

  function handler(req, res) {
    route(req, res).catch((err) => {
      log(err);
      if (res.headersSent) res.destroy();
      else sendError(res, 500, "서버 오류가 발생했습니다");
    });
  }

  const server = http.createServer(handler);
  server.requestTimeout = 30000;
  server.headersTimeout = 15000;
  server.keepAliveTimeout = 5000;
  // 받지도 보내지도 않고 멈춰 있는 연결은 끊습니다(영상을 받다 멈춘 채 자리만 차지하는 연결 등).
  server.setTimeout(socketTimeoutMs);
  server.maxConnections = maxConnections;

  /* 서버를 닫습니다: 새 연결을 받지 않고, 남은 기록을 파일에 저장합니다.
     처리 중인 요청은 closeGraceMs 만큼만 기다리고, 그래도 남아 있는 연결은 끊습니다. */
  let closing = null;
  function close() {
    closing ??= (async () => {
      const drained = new Promise((resolve) => server.close(() => resolve()));
      server.closeIdleConnections();
      // 정해 둔 시간이 지나면 남은 연결을 끊습니다. 저장이 멈춰 있어도(먹통이 된 디스크 등) 닫기는 끝나야 합니다.
      let timer;
      const grace = new Promise((resolve) => {
        timer = setTimeout(() => {
          server.closeAllConnections();
          resolve("timeout");
        }, closeGraceMs);
      });
      const quietly = (p) => Promise.resolve(p).catch((err) => log(err));
      await Promise.race([quietly(events.flush()), grace]); // 기다리는 동안 강제로 꺼지더라도 지금까지의 기록은 남도록 먼저 저장
      await Promise.race([drained, grace]);
      const saved = await Promise.race([quietly(events.close()), grace]);
      clearTimeout(timer);
      if (saved === "timeout") log(new Error("서버를 닫는 동안 집계 저장이 끝나지 않았습니다. 마지막 기록 일부가 빠졌을 수 있습니다."));
    })();
    return closing;
  }

  return { server, handler, close };
}

module.exports = { createApp, readBody, sameOrigin, ipKey, tokenMatches, SECURITY_HEADERS, MAX_BODY, MAX_URL };
