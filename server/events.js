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
    // 기록 함수가 고장 나도 저장 흐름이 끊기지 않게 감쌉니다.
    this.log = (err) => {
      try {
        log(err);
      } catch {
        /* 알릴 방법이 없으면 넘어갑니다. */
      }
    };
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
    // 한 번의 실패가 뒤따르는 저장까지 모두 막지 않도록, 줄은 늘 "성공" 상태로 이어 갑니다.
    this.chain = this.chain.then(() => this.write()).catch((err) => this.log(err));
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
    if (this.dirty) this.log(new Error("서버를 닫는 중 집계를 저장하지 못했습니다. 마지막 기록 일부가 빠졌을 수 있습니다."));
  }
}

/* 같은 집계 파일을 두 서버가 함께 쓰면 서로의 숫자를 덮어씁니다.
   그래서 서버를 켤 때 "쓰는 중" 표시 파일을 만들고, 이미 다른 서버가 쓰고 있으면 켜지 않습니다.
   - 표시 파일에는 주인 프로세스 번호를 적고, 주인은 몇 초마다 파일 시각을 새로 고칩니다(살아 있다는 신호).
   - 신호가 끊긴 지 오래된 표시, 주인이 이미 없는 표시는 비정상 종료로 남은 것으로 보고 넘겨받습니다.
     (프로세스 번호만 믿으면, 재부팅 뒤 같은 번호를 다른 프로그램이 쓰거나 도커처럼 번호가 늘 같을 때 영영 켜지지 않습니다.)
   돌려주는 함수를 부르면 표시를 지웁니다. */
const HELD = new Set(); // 이 프로세스가 지금 쥐고 있는 표시 파일
const LOCK_BEAT_MS = 5000;
const LOCK_STALE_MS = 20000;

function acquireLock(file, { pid = process.pid, isAlive = (p) => processAlive(p), fs = nodeFs, now = Date.now, beatMs = LOCK_BEAT_MS, staleMs = LOCK_STALE_MS } = {}) {
  const lock = `${file}.lock`;
  const mine = String(pid);
  const locked = (owner) => Object.assign(new Error(`집계 파일을 다른 서버(프로세스 ${owner})가 쓰고 있습니다: ${file}`), { code: "ELOCKED" });
  if (HELD.has(lock)) throw locked(pid);
  const read = () => {
    try {
      return { text: fs.readFileSync(lock, "utf8"), age: now() - fs.statSync(lock).mtimeMs };
    } catch {
      return null; // 읽는 사이 지워짐
    }
  };
  for (let attempt = 0; ; attempt += 1) {
    try {
      fs.writeFileSync(lock, mine, { flag: "wx" });
      break;
    } catch (err) {
      if (err.code !== "EEXIST" || attempt >= 1) throw err;
      const seen = read();
      if (seen) {
        const owner = Number(seen.text);
        const fresh = seen.age < staleMs;
        // 살아 있는 다른 프로세스가 최근까지 신호를 보냈으면 진짜로 쓰는 중입니다.
        // 내용이 비어 있거나 이상해도 방금 만들어진 것이면(다른 서버가 막 켜지는 중) 건드리지 않습니다.
        const valid = Number.isInteger(owner) && owner > 0;
        if (fresh && (valid ? owner !== pid && isAlive(owner) : true)) throw locked(valid ? owner : "?");
        // 넘겨받기 직전에 한 번 더 확인합니다: 그 사이 다른 서버가 먼저 넘겨받았다면 물러납니다.
        const again = read();
        if (again && again.text !== seen.text) throw locked(again.text || "?");
        fs.rmSync(lock, { force: true });
      }
    }
  }
  HELD.add(lock);
  const beat = setInterval(() => {
    try {
      const t = new Date(now());
      fs.utimesSync(lock, t, t);
    } catch {
      /* 다음 번에 다시 시도합니다. */
    }
  }, beatMs);
  beat.unref();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    clearInterval(beat);
    HELD.delete(lock);
    // 그 사이 다른 서버가 넘겨받았다면(내 표시가 아니면) 남의 표시를 지우지 않습니다.
    const seen = read();
    if (seen && seen.text === mine) fs.rmSync(lock, { force: true });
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

module.exports = { EventStore, emptyCounts, acquireLock, processAlive, LOCK_BEAT_MS, LOCK_STALE_MS };
