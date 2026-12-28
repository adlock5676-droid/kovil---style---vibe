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
        // 정리해도 자리가 없으면 새 키는 받지 않습니다(기억 공간이 끝없이 늘지 않도록).
        if (hits.size >= maxKeys) return { allowed: false, retryAfter: Math.ceil(windowMs / 1000) };
      }
      slot = { start: t, count: 0 };
      hits.set(key, slot);
    }
    if (slot.count >= limit) {
      return { allowed: false, retryAfter: Math.max(1, Math.ceil((slot.start + windowMs - t) / 1000)) };
    }
    slot.count += 1;
    return { allowed: true, retryAfter: 0 };
  }

  return { check, size: () => hits.size };
}

module.exports = { createRateLimiter };
