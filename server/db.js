// Схема и доступ к данным. SQLite через встроенный node:sqlite (Node >= 22.5).
const { DatabaseSync } = require("node:sqlite");
const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");
const { DEFAULT_SETTINGS, LIMITS } = require("./defaults");

function openDb(dataDir) {
  const dir = dataDir || process.env.DATA_DIR || path.join(__dirname, "data");
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, "prokatun.db"));

  db.exec(`
    CREATE TABLE IF NOT EXISTS bookings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      date TEXT NOT NULL,
      time TEXT NOT NULL,
      tariff TEXT DEFAULT '',
      phone TEXT NOT NULL,
      comment TEXT DEFAULT '',
      email TEXT DEFAULT '',
      reminder_sent_at TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_bookings_slot ON bookings(date, time);
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  seedSettings(db);
  return db;
}

function seedSettings(db) {
  const has = db.prepare("SELECT value FROM settings WHERE key = 'site'").get();
  if (!has) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('site', ?)").run(JSON.stringify(DEFAULT_SETTINGS));
  }
}

function getSettings(db) {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'site'").get();
  if (!row) return JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  try {
    return JSON.parse(row.value);
  } catch {
    return JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  }
}

function saveSettings(db, input) {
  const result = validateSettings(input);
  if (!result.ok) return result;
  db.prepare("INSERT INTO settings (key, value) VALUES ('site', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(JSON.stringify(result.settings));
  return { ok: true, settings: result.settings };
}

// ── Валидация настроек (порт validate* из Code.gs) ───────────
function clean(value, maxLength) {
  if (value == null) return "";
  return String(value).replace(/\s+/g, " ").trim().slice(0, maxLength || 500);
}

function isValidClock(v) {
  if (!/^\d{2}:\d{2}$/.test(v)) return false;
  const [h, m] = v.split(":").map(Number);
  return h >= 0 && h <= 23 && m >= 0 && m <= 59;
}

function normalizeTime(value) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(value || "").trim());
  if (!m) return "";
  return String(m[1]).padStart(2, "0") + ":" + m[2];
}

function isSafeImageUrl(url) {
  return /^https?:\/\/[^\s]+$/i.test(url) || /^img\/[A-Za-z0-9._\-\/]+$/.test(url);
}

function validatePrices(input) {
  if (!Array.isArray(input) || !input.length || input.length > LIMITS.prices) return { ok: false, error: "invalid_prices" };
  const out = [];
  const seen = {};
  for (const item of input) {
    const name = clean(item.name, LIMITS.name);
    const duration = clean(item.duration, LIMITS.duration);
    const unit = clean(item.unit, LIMITS.unit) || "за человека";
    const price = Number(item.price);
    if (!name || !duration || !isFinite(price) || price < 0 || price > 1000000) return { ok: false, error: "invalid_prices" };
    const key = name.toLowerCase() + "|" + duration.toLowerCase();
    if (seen[key]) return { ok: false, error: "duplicate_price" };
    seen[key] = true;
    const features = [];
    if (Array.isArray(item.features)) {
      for (const f of item.features) {
        if (features.length >= LIMITS.features) break;
        const feature = clean(f, LIMITS.feature);
        if (feature) features.push(feature);
      }
    }
    out.push({
      name, duration, price: Math.round(price), unit,
      description: clean(item.description, LIMITS.description),
      features, featured: Boolean(item.featured)
    });
  }
  return { ok: true, value: out };
}

function validateTimeSlots(input) {
  if (!Array.isArray(input) || !input.length || input.length > LIMITS.slots) return { ok: false, error: "invalid_slots" };
  const out = [];
  const seen = {};
  for (const item of input) {
    const value = normalizeTime(item.value);
    if (!isValidClock(value)) return { ok: false, error: "invalid_slots" };
    if (seen[value]) return { ok: false, error: "duplicate_slot" };
    seen[value] = true;
    out.push({ value, label: clean(item.label, LIMITS.label) || value });
  }
  out.sort((a, b) => (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
  return { ok: true, value: out };
}

function validateReviews(input) {
  if (!Array.isArray(input) || input.length > LIMITS.reviews) return { ok: false, error: "invalid_reviews" };
  const out = [];
  for (const item of input) {
    const name = clean(item.name, LIMITS.reviewName);
    const text = clean(item.text, LIMITS.reviewText);
    if (!name || !text) return { ok: false, error: "invalid_reviews" };
    out.push({ name, route: clean(item.route, LIMITS.reviewRoute), text });
  }
  return { ok: true, value: out };
}

function validateGallery(input) {
  if (!Array.isArray(input) || input.length > LIMITS.gallery) return { ok: false, error: "invalid_gallery" };
  const out = [];
  for (const item of input) {
    const src = String(item.src == null ? "" : item.src).trim().slice(0, LIMITS.url);
    if (!isSafeImageUrl(src)) return { ok: false, error: "invalid_gallery" };
    out.push({
      src,
      alt: clean(item.alt, LIMITS.alt) || "Фото прогулки",
      caption: clean(item.caption, LIMITS.caption)
    });
  }
  return { ok: true, value: out };
}

function validateSettings(input) {
  if (!input || typeof input !== "object") return { ok: false, error: "invalid_settings" };
  const prices = validatePrices(input.prices);
  if (!prices.ok) return prices;
  const timeSlots = validateTimeSlots(input.timeSlots);
  if (!timeSlots.ok) return timeSlots;
  const gallery = validateGallery(input.gallery);
  if (!gallery.ok) return gallery;
  const reviews = Array.isArray(input.reviews)
    ? validateReviews(input.reviews)
    : { ok: true, value: JSON.parse(JSON.stringify(DEFAULT_SETTINGS.reviews)) };
  if (!reviews.ok) return reviews;
  return { ok: true, settings: { prices: prices.value, timeSlots: timeSlots.value, gallery: gallery.value, reviews: reviews.value } };
}

module.exports = { openDb, getSettings, saveSettings, validateSettings, isValidClock, normalizeTime, isSafeImageUrl, clean };
