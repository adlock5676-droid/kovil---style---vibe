"use strict";
/* 정적 파일 내보내기
   - 공개 대상: 맨 위 폴더의 .html, 그리고 css / js / images 폴더 안의 파일
   - 그 밖의 경로(server, tests, resources, data, 숨김 파일 등)는 모두 404 */
const fs = require("node:fs");
const path = require("node:path");
const { pipeline } = require("node:stream");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".woff2": "font/woff2",
};
const PUBLIC_DIRS = new Set(["css", "js", "images"]);
// 검색엔진이 맨 위 폴더에서 찾는 파일. 이 이름만 예외로 내보냅니다.
const ROOT_FILES = { "sitemap.xml": "application/xml; charset=utf-8", "robots.txt": "text/plain; charset=utf-8", "favicon.ico": "image/x-icon" };
// 폴더·파일 이름에 허용하는 글자. 점으로 시작하거나 끝나는 이름, 콜론·역슬래시가 든 이름은 받지 않습니다.
const SEGMENT_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
// 윈도우가 장치 이름으로 쓰는 이름(CON, NUL, COM1 …)은 확장자가 붙어도 파일로 다루지 않습니다.
const RESERVED_RE = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i;

/* 주소의 경로를 실제 파일 위치로 바꿉니다. 공개 대상이 아니면 null. */
function resolvePublicPath(root, urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (!decoded.startsWith("/")) return null;
  if (decoded === "/") decoded = "/index.html";
  const segs = decoded.slice(1).split("/");
  if (segs.some((s) => !SEGMENT_RE.test(s) || s.endsWith(".") || RESERVED_RE.test(s))) return null;
  let ext = path.posix.extname(segs[segs.length - 1]).toLowerCase();
  if (segs.length === 1 && Object.hasOwn(ROOT_FILES, segs[0])) return { file: path.join(root, segs[0]), ext, type: ROOT_FILES[segs[0]] };
  if (segs.length === 1) {
    // 맨 위 폴더: /about 처럼 확장자가 없으면 .html 을 붙이고, .html 만 내보냅니다.
    if (ext === "") {
      segs[0] += ".html";
      ext = ".html";
    }
    if (ext !== ".html") return null;
  } else if (!PUBLIC_DIRS.has(segs[0])) {
    return null;
  }
  if (!Object.hasOwn(MIME, ext)) return null;
  return { file: path.join(root, ...segs), ext };
}

/* Range 머리말 해석. 돌려주는 값:
   null → 범위 요청 아님(전체 전송), false → 만족할 수 없는 범위(416), { start, end } → 부분 전송 */
function parseRange(header, size) {
  if (typeof header !== "string") return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return null; // 여러 구간이나 모르는 형식은 무시하고 전체를 보냅니다.
  const [, a, b] = m;
  if (a === "" && b === "") return null;
  let start;
  let end;
  if (a === "") {
    const n = Number(b);
    if (n === 0) return false;
    start = Math.max(size - n, 0);
    end = size - 1;
  } else {
    start = Number(a);
    if (b !== "" && Number(b) < start) return null; // 끝이 시작보다 앞선 범위는 잘못 쓴 것이므로 무시하고 전체를 보냅니다.
    end = b === "" ? size - 1 : Math.min(Number(b), size - 1);
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) return false;
  return { start, end };
}

function etagFor(stat) {
  return `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
}

function etagMatches(header, etag) {
  if (typeof header !== "string") return false;
  if (header.trim() === "*") return true;
  const bare = etag.replace(/^W\//, "");
  return header.split(",").some((t) => t.trim().replace(/^W\//, "") === bare);
}

const HTTP_DATE_RE = /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/;

function notModifiedSince(header, stat, now = Date.now()) {
  // 정해진 날짜 모양만 받고, 앞날의 날짜는 믿지 않습니다.
  if (typeof header !== "string" || !HTTP_DATE_RE.test(header.trim())) return false;
  const since = Date.parse(header);
  return !Number.isNaN(since) && since <= now && Math.floor(stat.mtimeMs / 1000) * 1000 <= since;
}

/* 파일 하나를 응답으로 내보냅니다. 파일이 없으면 false 를 돌려주고 아무것도 보내지 않습니다. */
async function serveStatic(req, res, root, urlPath) {
  const target = resolvePublicPath(root, urlPath);
  if (!target) return false;
  let stat;
  try {
    stat = await fs.promises.stat(target.file);
  } catch {
    return false;
  }
  if (!stat.isFile()) return false;

  const etag = etagFor(stat);
  const headers = {
    "Content-Type": target.type || MIME[target.ext],
    "Cache-Control": target.ext === ".html" ? "no-cache" : "public, max-age=3600",
    ETag: etag,
    "Last-Modified": stat.mtime.toUTCString(),
    "Accept-Ranges": "bytes",
  };

  // 바뀌지 않았으면 내용 없이 304. If-None-Match 가 있으면 그것만 보고, 없을 때만 날짜를 봅니다.
  const inm = req.headers["if-none-match"];
  const notModified = inm !== undefined ? etagMatches(inm, etag) : notModifiedSince(req.headers["if-modified-since"], stat);
  if (notModified) {
    res.writeHead(304, headers);
    res.end();
    return true;
  }

  // If-Range: 이어받기 도중 파일이 바뀌었으면 일부가 아니라 전체를 새로 보냅니다(옛 조각과 새 조각이 섞이지 않게).
  const ifRange = req.headers["if-range"];
  const rangeHeader = ifRange === undefined || ifRange === etag || ifRange === headers["Last-Modified"] ? req.headers.range : undefined;
  const range = parseRange(rangeHeader, stat.size);
  if (range === false) {
    const text = "Range Not Satisfiable";
    res.writeHead(416, { "Content-Range": `bytes */${stat.size}`, "Content-Type": "text/plain; charset=utf-8", "Content-Length": Buffer.byteLength(text), "Cache-Control": "no-store" });
    res.end(req.method === "HEAD" ? undefined : text);
    return true;
  }

  let status = 200;
  let start = 0;
  let end = stat.size - 1;
  if (range) {
    status = 206;
    start = range.start;
    end = range.end;
    headers["Content-Range"] = `bytes ${start}-${end}/${stat.size}`;
  }
  headers["Content-Length"] = stat.size === 0 ? 0 : end - start + 1;
  res.writeHead(status, headers);

  if (req.method === "HEAD" || stat.size === 0) {
    res.end();
    return true;
  }
  await new Promise((resolve) => {
    const promised = end - start + 1;
    let sent = 0;
    // 연결은 요청 쪽에서 잡아 둡니다. 응답 쪽(res.socket)은 앞선 응답을 기다리는 동안이나 끝난 뒤에는 비어 있습니다.
    const socket = req.socket;
    const file = fs.createReadStream(target.file, { start, end });
    file.on("data", (chunk) => {
      sent += chunk.length;
    });
    // 전송 도중 끊기거나 파일을 읽다 오류가 나면 연결을 닫고 끝냅니다(이미 머리말을 보냈으므로).
    // 보내는 사이 파일이 줄어 약속한 크기를 못 채운 경우도 마찬가지입니다(받는 쪽이 하염없이 기다리지 않게).
    pipeline(file, res, (err) => {
      if (err || sent < promised) {
        res.destroy();
        if (socket) socket.destroy();
      }
      resolve();
    });
  });
  return true;
}

module.exports = { MIME, resolvePublicPath, parseRange, etagFor, etagMatches, notModifiedSince, serveStatic };
