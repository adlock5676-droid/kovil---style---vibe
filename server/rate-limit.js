"use strict";
/* 같은 곳에서 짧은 시간에 너무 많이 보내는 요청을 막습니다(고정 시간 창 방식). */
function createRateLimiter({ limit, windowMs, now = Date.now, maxKeys = 10000 }) {
  if (!Number.isInteger(limit) || limit < 1) throw new TypeError("limit 은 1 이상의 정수여야 합니다");
  if (!Number.isInteger(windowMs) || windowMs < 1) throw new TypeError("windowMs 는 1 이상의 정수여야 합니다");
  const hits = new Map(); // key → { start, count }

  const prune = (t) => {
    for (const [key, slot] of hits) if (t - slot.start >= windowMs) hits.delete(key);
  };

  function check(key) {
    const t = now();
    let slot = hits.get(key);
    if (!slot || t - slot.start >= windowMs) {
      if (!slot && hits.size >= maxKeys) {
        prune(t);
        // 정리해도 자리가 없으면 가장 오래된 기록을 지우고 새 손님을 받습니다.
        // (기억 공간은 끝없이 늘지 않고, 누군가 주소를 잔뜩 만들어 채워도 새 손님이 막히지 않습니다.)
        if (hits.size >= maxKeys) hits.delete(hits.keys().next().value);
      }
      slot = { start: t, count: 0 };
      hits.delete(key); // 다시 넣어 "가장 최근" 자리로 옮깁니다.
      hits.set(key, slot);
    }
    if (slot.count >= limit) {
      return { allowed: false, retryAfter: Math.max(1, Math.ceil((slot.start + windowMs - t) / 1000)) };
    }
    slot.count += 1;
    return { allowed: true, retryAfter: 0 };
  }

  /* 횟수를 올리지 않고, 지금 막혀 있는지만 봅니다. */
  function peek(key) {
    const t = now();
    const slot = hits.get(key);
    if (!slot || t - slot.start >= windowMs || slot.count < limit) return { allowed: true, retryAfter: 0 };
    return { allowed: false, retryAfter: Math.max(1, Math.ceil((slot.start + windowMs - t) / 1000)) };
  }

  return { check, peek, size: () => hits.size };
}

module.exports = { createRateLimiter };
