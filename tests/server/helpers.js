"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { createApp } = require("../../server/app.js");
const { EventStore } = require("../../server/events.js");

const SITE = Object.freeze({ phone: "010-1234-5678", kakao: "https://open.kakao.com/o/abc", company: { owner: "홍길동", bizNo: "123-45-67890", address: "광주광역시" } });

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "duda-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/* 작은 홈페이지 폴더를 만들어 줍니다. */
function makeRoot(t) {
  const root = tempDir(t);
  for (const d of ["css", "js", "images", "server", "data", "images/sub"]) fs.mkdirSync(path.join(root, d), { recursive: true });
  fs.writeFileSync(path.join(root, "index.html"), "<!DOCTYPE html><title>home</title>");
  fs.writeFileSync(path.join(root, "about.html"), "<!DOCTYPE html><title>about</title>");
  fs.writeFileSync(path.join(root, "package.json"), "{}");
  fs.writeFileSync(path.join(root, "css", "style.css"), "body{margin:0}");
  fs.writeFileSync(path.join(root, "js", "main.js"), "console.log(1)");
  fs.writeFileSync(path.join(root, "images", "a.mp4"), Buffer.from("0123456789abcdefghij"));
  fs.writeFileSync(path.join(root, "images", "empty.png"), "");
  fs.writeFileSync(path.join(root, "images", "note.txt"), "secret");
  fs.writeFileSync(path.join(root, "images", "sub", "deep.svg"), "<svg/>");
  fs.writeFileSync(path.join(root, "server", "app.js"), "secret");
  fs.writeFileSync(path.join(root, "data", "site.json"), JSON.stringify(SITE));
  fs.writeFileSync(path.join(root, ".env"), "SECRET=1");
  return root;
}

async function startApp(t, options = {}) {
  const root = options.root || makeRoot(t);
  const events = options.events || (await new EventStore({ file: path.join(root, "data", "events.json"), flushMs: 5 }).load());
  const app = createApp({ root, site: SITE, events, ...options, events });
  await new Promise((r) => app.server.listen({ port: 0, host: "127.0.0.1", backlog: 4096 }, r));
  const { port } = app.server.address();
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await app.close();
  };
  t.after(close);
  return { app, root, events, port, base: `http://127.0.0.1:${port}`, close };
}

/* 머리말·주소를 그대로 보내야 하는 요청용 */
function rawRequest(port, { method = "GET", path: p = "/", headers = {}, body, abortAfterWrite = false }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: p, headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on("error", reject);
    });
    req.on("error", (err) => (abortAfterWrite ? resolve({ aborted: true, err }) : reject(err)));
    if (abortAfterWrite) {
      req.write(body);
      setTimeout(() => req.destroy(), 30);
    } else req.end(body);
  });
}

/* 일을 한꺼번에 width 개씩 동시에 돌립니다.
   (윈도우 PC 는 한순간에 받아 줄 수 있는 새 연결 수가 200개 안팎이라, 그 안쪽에서 계속 몰아칩니다.) */
async function pool(tasks, width = 120) {
  const results = new Array(tasks.length);
  let next = 0;
  const worker = async () => {
    while (next < tasks.length) {
      const i = next;
      next += 1;
      results[i] = await tasks[i]();
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, tasks.length) }, worker));
  return results;
}

module.exports = { SITE, tempDir, makeRoot, startApp, rawRequest, pool };
