"use strict";
/* 두다종합환경 서버 본체
   GET  /api/health  서버가 살아 있는지
   GET  /api/site    전화번호·카카오톡 주소·사업자 정보
   POST /api/events  전화·카카오톡 버튼을 누른 기록 { type, page }
   GET  /api/stats   누른 횟수 집계(관리자 암호가 있어야 볼 수 있음)
   그 밖의 GET/HEAD  홈페이지 파일 */
const http = require("node:http");
const crypto = require("node:crypto");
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
   브라우저가 붙이는 Origin 이 있으면, 그 주소가 우리 서버 주소와 같아야 합니다. */
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  let host;
  try {
    host = new URL(origin).host;
  } catch {
    return false;
  }
  return host === req.headers.host;
}

function createApp({ root, site, events, adminToken = "", trustProxy = false, rateLimit = { limit: 60, windowMs: 60000 }, log = () => {} }) {
  if (typeof root !== "string" || root === "") throw new TypeError("root 가 필요합니다");
  if (!site || !events) throw new TypeError("site 와 events 가 필요합니다");
  const limiter = createRateLimiter(rateLimit);

  const clientIp = (req) => {
    if (trustProxy) {
      const fwd = req.headers["x-forwarded-for"];
      if (typeof fwd === "string" && fwd.trim() !== "") return fwd.split(",")[0].trim();
    }
    return req.socket.remoteAddress || "unknown";
  };

  const api = {
    "/api/health": {
      GET: (req, res) => sendJson(res, 200, { status: "ok" }),
    },
    "/api/site": {
      GET: (req, res) => sendJson(res, 200, site),
    },
    "/api/events": {
      POST: async (req, res) => {
        if (!sameOrigin(req)) return sendError(res, 403, "허용되지 않은 출처입니다");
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
        const m = /^Bearer (.+)$/.exec(req.headers.authorization || "");
        if (!m || !tokenMatches(m[1], adminToken)) {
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

  /* 서버를 닫습니다: 새 연결을 받지 않고, 남은 기록을 파일에 저장합니다. */
  async function close() {
    await new Promise((resolve) => {
      server.close(() => resolve());
      server.closeIdleConnections();
    });
    await events.close();
  }

  return { server, handler, close };
}

module.exports = { createApp, readBody, sameOrigin, tokenMatches, SECURITY_HEADERS, MAX_BODY, MAX_URL };
