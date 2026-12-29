// Ограничение частоты заявок — порт BOOKING_LIMITS из Code.gs, но с IP вместо CacheService.
// Окно — один час; хранится в памяти процесса (для одного инстанса этого достаточно).
const crypto = require("node:crypto");

const LIMITS = {
  globalPerHour: 12,
  phonePerHour: 2
};

const buckets = new Map(); // key -> { count, resetAt }

function hourBucket(now) {
  return Math.floor(now / 3600000);
}

function hashPhone(phone) {
  return crypto.createHash("sha256").update(String(phone || "").replace(/[^\d]/g, "")).digest("hex").slice(0, 24);
}

function limitKeys(phone, now) {
  now = now || Date.now();
  const bucket = hourBucket(now);
  const resetAt = (bucket + 1) * 3600000;
  return {
    globalKey: "g:" + bucket,
    phoneKey: "p:" + hashPhone(phone) + ":" + bucket,
    resetAt
  };
}

function bump(key, resetAt, now) {
  const cur = buckets.get(key);
  const next = cur && cur.resetAt > now ? { count: cur.count + 1, resetAt: cur.resetAt } : { count: 1, resetAt };
  buckets.set(key, next);
  return next;
}

function cleanup(now) {
  for (const [k, v] of buckets) {
    if (v.resetAt <= now) buckets.delete(k);
  }
}

// Возвращает текст причины, если лимит превышен, иначе пустую строку.
function bookingRateLimitReason(phone, now) {
  now = now || Date.now();
  const keys = limitKeys(phone, now);
  const g = buckets.get(keys.globalKey);
  if (g && g.count >= LIMITS.globalPerHour) return "rate_limited";
  const p = buckets.get(keys.phoneKey);
  if (p && p.count >= LIMITS.phonePerHour) return "rate_limited";
  return "";
}

// Фиксирует успешную заявку (вызывается после вставки в БД).
function bookingRateLimitCommit(phone, now) {
  now = now || Date.now();
  cleanup(now);
  const keys = limitKeys(phone, now);
  bump(keys.globalKey, keys.resetAt, now);
  bump(keys.phoneKey, keys.resetAt, now);
}

module.exports = { LIMITS, limitKeys, bookingRateLimitReason, bookingRateLimitCommit };
