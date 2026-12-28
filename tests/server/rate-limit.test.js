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

test("기억하는 곳이 한도를 넘으면 지난 것을 지우고, 그래도 넘으면 가장 오래된 곳을 지워 새 곳을 받는다", () => {
  let t = 0;
  const rl = createRateLimiter({ limit: 1, windowMs: 1000, now: () => t, maxKeys: 2 });
  assert.equal(rl.check("a").allowed, true);
  t = 10;
  assert.equal(rl.check("b").allowed, true);
  t = 20;
  assert.equal(rl.check("c").allowed, true); // 자리가 없어도 새 손님은 막지 않습니다(가장 오래된 a 를 지움).
  assert.equal(rl.size(), 2); // 기억 공간은 한도를 넘지 않습니다.
  assert.equal(rl.check("b").allowed, false); // 남아 있는 곳의 한도는 그대로
  assert.equal(rl.check("c").allowed, false);
  assert.equal(rl.check("a").allowed, true); // 지워진 곳은 새로 셉니다(이번에는 b 가 지워짐).
  assert.equal(rl.size(), 2);
  t = 1500;
  assert.equal(rl.check("d").allowed, true); // 시간이 지난 기록은 한꺼번에 정리
  assert.equal(rl.size(), 1);
  // 주소를 아무리 많이 만들어 보내도 기억 공간은 늘지 않고, 새 손님은 계속 받습니다.
  const big = createRateLimiter({ limit: 2, windowMs: 60000, now: () => 0, maxKeys: 50 });
  for (let i = 0; i < 5000; i += 1) assert.equal(big.check(`ip${i}`).allowed, true);
  assert.equal(big.size(), 50);
});

test("시간이 지나 새로 세기 시작한 곳은 '가장 최근' 자리로 옮겨져 먼저 지워지지 않는다", () => {
  let t = 0;
  const rl = createRateLimiter({ limit: 1, windowMs: 100, now: () => t, maxKeys: 2 });
  rl.check("a");
  rl.check("b");
  t = 50;
  rl.check("b");
  t = 120; // a 와 b 모두 지난 기록
  assert.equal(rl.check("a").allowed, true); // a 를 새로 셈 → 가장 최근
  t = 130;
  assert.equal(rl.check("b").allowed, true);
  assert.equal(rl.check("c").allowed, true); // 가장 오래된 a 가 지워짐
  assert.equal(rl.check("b").allowed, false);
});

test("미리 보기(peek): 횟수를 올리지 않고 막혔는지만 본다", () => {
  let t = 0;
  const rl = createRateLimiter({ limit: 2, windowMs: 1000, now: () => t });
  assert.deepEqual(rl.peek("a"), { allowed: true, retryAfter: 0 }); // 모르는 곳
  assert.equal(rl.size(), 0); // 보기만 해서는 기억하지 않습니다.
  rl.check("a");
  for (let i = 0; i < 10; i += 1) assert.equal(rl.peek("a").allowed, true);
  rl.check("a");
  t = 400;
  assert.deepEqual(rl.peek("a"), { allowed: false, retryAfter: 1 });
  t = 999;
  assert.deepEqual(rl.peek("a"), { allowed: false, retryAfter: 1 });
  t = 1000;
  assert.deepEqual(rl.peek("a"), { allowed: true, retryAfter: 0 }); // 시간이 지나면 풀림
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
