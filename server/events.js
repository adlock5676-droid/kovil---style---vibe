"use strict";
/* 전화·카카오톡 버튼을 누른 횟수 기록
   - 누가 눌렀는지는 남기지 않고, "어느 페이지에서 어떤 버튼이 몇 번" 만 셉니다.
   - 숫자는 메모리에서 바로 올리고(한 번에 하나씩 처리되므로 동시에 눌러도 빠지지 않습니다),
     파일 저장은 한 줄로 세워 차례대로 합니다. 저장은 임시 파일에 쓴 뒤 이름을 바꾸는 방식이라
     쓰는 도중 꺼져도 기존 파일이 깨지지 않습니다. */
const fsp = require("node:fs").promises;
const rules = require("../js/site-rules.js");

const RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function emptyCounts() {
  const counts = {};
  for (const page of rules.PAGES) for (const type of rules.EVENT_TYPES) counts[`${page}:${type}`] = 0;
  return counts;
}

class EventStore {
  constructor({ file, flushMs = 250, fs = fsp, now = Date.now, retries = 5, retryMs = 20 }) {
    this.file = file;
    this.flushMs = flushMs;
    this.fs = fs;
    this.now = now;
    this.retries = retries;
    this.retryMs = retryMs;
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
      raw = JSON.parse(text);
    } catch {
      raw = null;
    }
    if (raw === null || typeof raw !== "object" || raw.counts === null || typeof raw.counts !== "object") {
      await this.fs.rename(this.file, `${this.file}.corrupt-${this.now()}`);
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

  schedule() {
    if (this.timer !== null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, this.flushMs);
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
    const tmp = `${this.file}.tmp`;
    try {
      await this.fs.writeFile(tmp, body, "utf8");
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
      this.lastError = null;
    } catch (err) {
      // 저장에 실패해도 서버는 계속 돌고, 다음 기록 때 다시 저장을 시도합니다.
      this.lastError = err;
      this.dirty = true;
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

module.exports = { EventStore, emptyCounts };
