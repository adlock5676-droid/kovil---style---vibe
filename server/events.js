"use strict";
/* 전화·카카오톡 버튼을 누른 횟수 기록
   - 누가 눌렀는지는 남기지 않고, "어느 페이지에서 어떤 버튼이 몇 번" 만 셉니다.
   - 숫자는 메모리에서 바로 올리고(한 번에 하나씩 처리되므로 동시에 눌러도 빠지지 않습니다),
     파일 저장은 한 줄로 세워 차례대로 합니다. 저장은 임시 파일에 쓴 뒤 이름을 바꾸는 방식이라
     쓰는 도중 꺼져도 기존 파일이 깨지지 않습니다. */
const nodeFs = require("node:fs");
const fsp = nodeFs.promises;
const rules = require("../js/site-rules.js");

const RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function emptyCounts() {
  const counts = {};
  for (const page of rules.PAGES) for (const type of rules.EVENT_TYPES) counts[`${page}:${type}`] = 0;
  return counts;
}

class EventStore {
  constructor({ file, flushMs = 250, fs = fsp, now = Date.now, retries = 5, retryMs = 20, retryFlushMs = 5000, log = () => {}, tmpSuffix = `${process.pid}.tmp` }) {
    this.file = file;
    this.flushMs = flushMs;
    this.fs = fs;
    this.now = now;
    this.retries = retries;
    this.retryMs = retryMs;
    this.retryFlushMs = retryFlushMs;
    this.log = log;
    this.tmp = `${file}.${tmpSuffix}`; // 프로세스마다 다른 임시 파일 이름
    this.counts = emptyCounts();
    this.updatedAt = null;
    this.dirty = false;
    this.timer = null;
    this.chain = Promise.resolve();
    this.lastError = null;
    this.closed = false;
  }

  /* 저장된 파일을 읽습니다. 파일이 없으면 0 에서 시작하고,
     내용이 깨져 있으면 옆에 따로 보관한 뒤 0 에서 시작합니다. */
  async load() {
    let text;
    try {
      text = await this.fs.readFile(this.file, "utf8");
    } catch (err) {
      if (err.code === "ENOENT") return this;
      throw err;
    }
    let raw;
    try {
      raw = JSON.parse(text.replace(/^\uFEFF/, "")); // 메모장으로 고쳐 저장하면 붙는 표시(BOM)는 떼고 읽습니다.
    } catch {
      raw = null;
    }
    const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
    if (!isObject(raw) || !isObject(raw.counts)) {
      const kept = `${this.file}.corrupt-${this.now()}`;
      await this.fs.rename(this.file, kept);
      this.log(new Error(`집계 파일을 읽을 수 없어 0 에서 다시 시작합니다. 원래 파일은 ${kept} 에 보관했습니다.`));
      return this;
    }
    for (const key of Object.keys(this.counts)) {
      const n = raw.counts[key];
      if (Number.isSafeInteger(n) && n >= 0) this.counts[key] = n;
    }
    if (typeof raw.updatedAt === "string") this.updatedAt = raw.updatedAt;
    return this;
  }

  /* 한 번 누른 것을 기록합니다. 받을 수 없는 값이면 false. */
  record(input) {
    const event = rules.validateEvent(input);
    if (!event || this.closed) return false;
    const key = `${event.page}:${event.type}`;
    if (this.counts[key] >= Number.MAX_SAFE_INTEGER) return false;
    this.counts[key] += 1;
    this.updatedAt = new Date(this.now()).toISOString();
    this.dirty = true;
    this.schedule();
    return true;
  }

  schedule(delay = this.flushMs) {
    if (this.timer !== null || this.closed) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, delay);
    this.timer.unref();
  }

  snapshot() {
    const total = { call: 0, kakao: 0 };
    const pages = {};
    for (const page of rules.PAGES) {
      pages[page] = {};
      for (const type of rules.EVENT_TYPES) {
        const n = this.counts[`${page}:${type}`];
        pages[page][type] = n;
        total[type] += n;
      }
    }
    return { updatedAt: this.updatedAt, total, pages };
  }

  /* 지금까지의 숫자를 파일에 씁니다. 여러 번 불러도 한 번에 하나씩만 씁니다. */
  flush() {
    this.chain = this.chain.then(() => this.write());
    return this.chain;
  }

  async write() {
    if (!this.dirty) return;
    this.dirty = false;
    const body = JSON.stringify({ updatedAt: this.updatedAt, counts: this.counts }, null, 2);
    const tmp = this.tmp;
    try {
      // flush: 디스크에 실제로 적힌 것을 확인한 뒤 이름을 바꿉니다(정전에도 빈 파일이 남지 않게).
      await this.fs.writeFile(tmp, body, { encoding: "utf8", flush: true });
      // 윈도우에서는 백신 등이 파일을 잠깐 잡고 있어 이름 바꾸기가 실패할 수 있어 몇 번 다시 시도합니다.
      for (let attempt = 0; ; attempt += 1) {
        try {
          await this.fs.rename(tmp, this.file);
          break;
        } catch (err) {
          if (!RETRY_CODES.has(err.code) || attempt >= this.retries) throw err;
          await sleep(this.retryMs);
        }
      }
      if (this.lastError) this.log(new Error("집계 파일 저장이 다시 정상으로 돌아왔습니다."));
      this.lastError = null;
    } catch (err) {
      // 저장에 실패해도 서버는 계속 돌고, 잠시 뒤 다시 저장을 시도합니다.
      // 같은 문제로 기록이 넘치지 않도록 처음 실패했을 때만 알립니다.
      if (!this.lastError) this.log(Object.assign(new Error(`집계 파일 저장에 실패했습니다: ${err.message}`), { code: err.code }));
      this.lastError = err;
      this.dirty = true;
      this.schedule(this.retryFlushMs);
    }
  }

  /* 남은 기록을 저장하고 더 받지 않습니다. */
  async close() {
    this.closed = true;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    await this.flush();
  }
}

/* 같은 집계 파일을 두 서버가 함께 쓰면 서로의 숫자를 덮어씁니다.
   그래서 서버를 켤 때 "쓰는 중" 표시 파일을 만들고, 이미 다른 서버가 쓰고 있으면 켜지 않습니다.
   돌려주는 함수를 부르면 표시를 지웁니다. 비정상 종료로 남은 표시(주인이 이미 없는 표시)는 넘겨받습니다. */
function acquireLock(file, { pid = process.pid, isAlive = (p) => processAlive(p), fs = nodeFs } = {}) {
  const lock = `${file}.lock`;
  for (let attempt = 0; ; attempt += 1) {
    try {
      fs.writeFileSync(lock, String(pid), { flag: "wx" });
      break;
    } catch (err) {
      if (err.code !== "EEXIST" || attempt >= 1) throw err;
      let owner = NaN;
      try {
        owner = Number(fs.readFileSync(lock, "utf8"));
      } catch {
        // 읽는 사이 지워졌으면 다시 만들어 봅니다.
      }
      if (Number.isInteger(owner) && owner > 0 && isAlive(owner)) {
        throw Object.assign(new Error(`집계 파일을 다른 서버(프로세스 ${owner})가 쓰고 있습니다: ${file}`), { code: "ELOCKED" });
      }
      fs.rmSync(lock, { force: true });
    }
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    fs.rmSync(lock, { force: true });
  };
}

function processAlive(pid, kill = process.kill) {
  try {
    kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM"; // 권한이 없어 확인만 못 한 것이면 살아 있는 것입니다.
  }
}

module.exports = { EventStore, emptyCounts, acquireLock, processAlive };
