"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createRateLimiter } = require("../../server/rate-limit.js");

test("한도까지 허용하고 넘으면 막는다", () => {
  let t = 1000;
  const rl = createRateLimiter({ limit: 3, windowMs: 1000, now: () => t });
  for (let i = 0; i < 3; i += 1) assert.deepEqual(rl.check("a"), { allowed: true, retryAfter: 0 });
  assert.deepEqual(rl.check("a"), { allowed: false, retryAfter: 1 });
  t = 1400;
  assert.deepEqual(rl.check("a"), { allowed: false, retryAfter: 1 });
  assert.equal(rl.check("b").allowed, true); // 다른 곳은 따로 셉니다.
  t = 2000;
  assert.equal(rl.check("a").allowed, true); // 시간이 지나면 다시 허용
});

test("남은 시간은 초 단위로 올림", () => {
  let t = 0;
  const rl = createRateLimiter({ limit: 1, windowMs: 5000, now: () => t });
  rl.check("a");
  t = 100;
  assert.equal(rl.check("a").retryAfter, 5);
  t = 4999;
  assert.equal(rl.check("a").retryAfter, 1);
});

test("기억하는 곳이 한도를 넘으면 지난 것을 지우고, 그래도 넘으면 새 곳은 막는다", () => {
  let t = 0;
  const rl = createRateLimiter({ limit: 5, windowMs: 1000, now: () => t, maxKeys: 2 });
  assert.equal(rl.check("a").allowed, true);
  assert.equal(rl.check("b").allowed, true);
  assert.deepEqual(rl.check("c"), { allowed: false, retryAfter: 1 });
  assert.equal(rl.size(), 2);
  assert.equal(rl.check("a").allowed, true); // 이미 아는 곳은 계속 받습니다.
  t = 1000;
  assert.equal(rl.check("c").allowed, true); // 지난 기록을 지우고 받습니다.
  assert.equal(rl.size(), 1);
});

test("기본값: 현재 시각과 넉넉한 기억 공간", () => {
  const rl = createRateLimiter({ limit: 1, windowMs: 60000 });
  assert.equal(rl.check("x").allowed, true);
  assert.equal(rl.check("x").allowed, false);
});

test("잘못된 설정은 오류", () => {
  for (const o of [{ limit: 0, windowMs: 1 }, { limit: 1.5, windowMs: 1 }, { limit: "3", windowMs: 1 }, { limit: 1, windowMs: 0 }, { limit: 1, windowMs: NaN }, { limit: 1 }]) {
    assert.throws(() => createRateLimiter(o), TypeError);
  }
});
