// prokatun-server: SQLite + Express, API совместим с Apps Script веб-приложением.
// GET  /?action=busy&token=... | settings | bookings&key=... | adminSettings&key=...
//      | export&format=json|csv|accounting&key=... | digestStatus&key=...
//      | health&key=... | stats&key=... | selftest&key=...
// POST / {action:"saveSettings"|"cancelBooking"|"sendDigest"|"setupDigest"
//            |"setupReminders"|"sendReminders"}  или заявка {token,name,dateISO,time,...}
// Ответы отдаются как JSONP при наличии &callback=... (имитация Apps Script).
const express = require("express");
const path = require("node:path");
const { openDb, getSettings, saveSettings, clean, isValidClock } = require("./db");
const { bookingRateLimitReason, bookingRateLimitCommit } = require("./rate");
const mail = require("./mail");

function createApp(opts) {
  opts = opts || {};
  const db = opts.db || openDb();
  const BOOKING_TOKEN = opts.bookingToken || process.env.BOOKING_TOKEN || "prokatun-booking-v1";
  const ADMIN_KEY = opts.adminKey !== undefined ? opts.adminKey : (process.env.ADMIN_KEY || "");
  const ALLOW_ORIGIN = opts.allowOrigin || process.env.ALLOW_ORIGIN || "*";
  const app = express();

  app.set("trust proxy", 1);
  // Фронт шлёт POST с Content-Type: text/plain;charset=utf-8 — разбираем тело вручную.
  app.use(express.text({ type: ["text/plain", "application/json", "application/x-www-form-urlencoded"], limit: "1mb" }));
  app.use(express.urlencoded({ extended: false }));

  app.use((req, res, next) => {
    res.set({
      "Access-Control-Allow-Origin": ALLOW_ORIGIN,
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type,Accept",
      "X-Content-Type-Options": "nosniff"
    });
    if (req.method === "OPTIONS") return res.sendStatus(204);
    next();
  });

  // ── Хелперы ─────────────────────────────────────────────────
  function jsonOut(res, obj, callback) {
    const body = JSON.stringify(obj);
    if (callback && /^[A-Za-z_$][\w$]*$/.test(callback)) {
      return res.type("application/javascript; charset=utf-8").send(callback + "(" + body + ");");
    }
    return res.type("application/json; charset=utf-8").send(body);
  }

  function isDate(v) { return /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v)); }
  function isTime(v) { return /^([01]\d|2[0-3]):[0-5]\d$/.test(v); }
  function isPhone(v) { return /^\+?\d{10,15}$/.test(String(v).replace(/[\s()-]/g, "")); }
  function isEmail(v) { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(v).trim()); }
  function todayISO() {
    const d = new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }

  function tokenOk(token) { return String(token || "") === BOOKING_TOKEN; }
  function adminKeyOk(key) { return Boolean(ADMIN_KEY) && String(key || "") === ADMIN_KEY; }

  function isBusy(date, time) {
    return !!db.prepare("SELECT id FROM bookings WHERE date = ? AND time = ?").get(date, time);
  }

  function readBusy() {
    return db.prepare("SELECT date, time FROM bookings GROUP BY date, time ORDER BY date, time").all()
      .map((b) => ({ date: b.date, time: b.time }));
  }

  function readBookings() {
    return db.prepare("SELECT id, name, date, time, tariff, phone, comment, email, reminder_sent_at FROM bookings ORDER BY date DESC, time DESC").all()
      .map((b) => ({
        row: b.id, name: b.name, date: b.date, time: b.time, tariff: b.tariff,
        phone: b.phone, comment: b.comment, email: b.email, reminderSentAt: b.reminder_sent_at || ""
      }));
  }

  function parseBody(req) {
    if (req.body && typeof req.body === "object") return req.body;
    const raw = String(req.body || "").trim();
    if (!raw) return {};
    try { return JSON.parse(raw); } catch { return {}; }
  }

  function getMeta(key) {
    const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(key);
    return row ? row.value : "";
  }
  function setMeta(key, value) {
    db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  // ── Операции ────────────────────────────────────────────────
  function cancelBooking(data) {
    const id = Number(data.row);
    const name = clean(data.name, 100);
    const date = clean(data.dateISO || data.date, 10);
    const time = clean(data.time, 5);
    if (!id) return { ok: false, error: "not_found" };
    const row = db.prepare("SELECT id, name, date, time FROM bookings WHERE id = ?").get(id);
    if (!row) return { ok: false, error: "not_found" };
    if (row.date !== date || row.time !== time) return { ok: false, error: "stale" };
    if (name && row.name !== name) return { ok: false, error: "stale" };
    db.prepare("DELETE FROM bookings WHERE id = ?").run(id);
    return { ok: true };
  }

  function csvCell(v) {
    if (v === null || v === undefined) return "";
    const s = String(v);
    return /[",\r\n;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function buildExport(format) {
    const settings = getSettings(db);
    const bookings = readBookings();
    const generatedAt = new Date().toISOString();

    if (format === "csv") {
      const lines = [["Имя", "Дата", "Время", "Тариф", "Телефон", "Комментарий"].map(csvCell).join(";")];
      bookings.forEach((b) => lines.push([b.name, b.date, b.time, b.tariff, b.phone, b.comment].map(csvCell).join(";")));
      return { ok: true, format: "csv", filename: "bookings-" + todayISO() + ".csv", mime: "text/csv;charset=utf-8", content: "\uFEFF" + lines.join("\r\n") };
    }
    if (format === "accounting") {
      const priceByName = {};
      (settings.prices || []).forEach((p) => { priceByName[String(p.name || "").toLowerCase()] = Number(p.price) || 0; });
      const today = todayISO();
      const lines = [["Дата", "Время", "Тариф", "Стоимость, ₽", "Имя", "Телефон", "Комментарий"].map(csvCell).join(";")];
      bookings.filter((b) => b.date < today).forEach((b) => {
        const key = String(b.tariff || "").split(" — ")[0].toLowerCase();
        let price = "";
        Object.keys(priceByName).forEach((n) => { if (key && key.indexOf(n) === 0) price = priceByName[n]; });
        lines.push([b.date, b.time, b.tariff, price, b.name, b.phone, b.comment].map(csvCell).join(";"));
      });
      return { ok: true, format: "accounting", filename: "accounting-" + todayISO() + ".csv", mime: "text/csv;charset=utf-8", content: "\uFEFF" + lines.join("\r\n") };
    }
    return {
      ok: true, format: "json", filename: "backup-" + todayISO() + ".json", mime: "application/json;charset=utf-8",
      content: JSON.stringify({ generatedAt, settings, bookings }, null, 2)
    };
  }

  function stats() {
    const bookings = readBookings();
    const today = todayISO();
    const byTariff = {};
    const byMonth = {};
    let upcoming = 0, past = 0, withEmail = 0;
    bookings.forEach((b) => {
      const t = b.tariff || "не указан";
      byTariff[t] = (byTariff[t] || 0) + 1;
      const month = String(b.date || "").slice(0, 7);
      if (month) byMonth[month] = (byMonth[month] || 0) + 1;
      if (b.date >= today) upcoming++; else past++;
      if (b.email) withEmail++;
    });
    return { ok: true, generatedAt: new Date().toISOString(), totalBookings: bookings.length, upcoming, past, withEmail, byTariff, byMonth, months: Object.keys(byMonth).sort() };
  }

  function health() {
    try {
      const settings = getSettings(db);
      const count = readBookings().length;
      return { ok: true, bookingsCount: count, settingsOk: !!(settings && (settings.prices || []).length), sheetsReadable: true, generatedAt: new Date().toISOString() };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  }

  function digestStatus() {
    const owner = getMeta("OWNER_EMAIL") || "";
    return { ok: true, ownerEmail: owner, triggerInstalled: !!owner, remindersInstalled: !!owner };
  }

  function setupDigest(email) {
    const v = clean(email, 120);
    if (!isEmail(v)) return { ok: false, error: "invalid_email" };
    setMeta("OWNER_EMAIL", v);
    return { ok: true, ownerEmail: v };
  }

  function upcomingWeek() {
    const today = todayISO();
    const end = new Date();
    end.setDate(end.getDate() + 7);
    const endISO = end.toISOString().slice(0, 10);
    return readBookings().filter((b) => b.date >= today && b.date <= endISO)
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
  }

  async function sendDigest() {
    const owner = getMeta("OWNER_EMAIL");
    if (!owner) return { ok: false, error: "no_owner_email" };
    const upcoming = upcomingWeek();
    const lines = [
      "Прогулки на аэролодке Alligator — дайджест", "",
      "Дата: " + todayISO(),
      "Броней на ближайшие 7 дней: " + upcoming.length, ""
    ];
    upcoming.forEach((b) => lines.push("  • " + b.date + " " + b.time + " — " + (b.tariff || "без тарифа") + " — " + b.name));
    lines.push("", "Всего броней: " + readBookings().length);
    if (!mail.mailConfigured()) return { ok: true, sentTo: owner, upcoming: upcoming.length, note: "email transport not configured" };
    await mail.sendEmail({ to: owner, subject: "Alligator — дайджест на " + todayISO() + " (броней: " + upcoming.length + ")", text: lines.join("\n") });
    return { ok: true, sentTo: owner, upcoming: upcoming.length };
  }

  async function sendReminders() {
    const tzNow = Date.now();
    const rows = db.prepare("SELECT id, name, date, time, tariff, email FROM bookings WHERE email != '' AND reminder_sent_at = ''").all();
    const due = rows.filter((b) => {
      const start = new Date(b.date + "T" + b.time + ":00").getTime();
      const diff = start - tzNow;
      return diff > 0 && diff <= 24 * 3600 * 1000;
    });
    let sent = 0;
    for (const b of due) {
      const text = [
        "Здравствуйте, " + b.name + "!", "",
        "Напоминаем о вашей прогулке на аэролодке Alligator:",
        "  • Дата: " + b.date,
        "  • Время: " + b.time,
        b.tariff ? "  • Формат: " + b.tariff : "", "",
        "Если планы изменились или есть вопросы — позвоните нам или ответьте на это письмо.", "",
        "С уважением, команда Alligator"
      ].filter(Boolean).join("\n");
      if (mail.mailConfigured()) {
        await mail.sendEmail({ to: b.email, subject: "Напоминание: прогулка на аэролодке Alligator " + b.date + " в " + b.time, text });
      }
      db.prepare("UPDATE bookings SET reminder_sent_at = ? WHERE id = ?").run(new Date().toISOString(), b.id);
      sent++;
    }
    return { ok: true, sent, note: mail.mailConfigured() ? undefined : "email transport not configured" };
  }

  function selfTest() {
    const checks = [];
    const ok = (name, cond) => checks.push({ name, ok: !!cond });
    ok("isDate", isDate("2027-08-13") && !isDate("13-08-2027"));
    ok("isTime", isTime("23:59") && !isTime("24:00"));
    ok("isPhone", isPhone("+7 999 123-45-67") && !isPhone("123"));
    ok("isEmail", isEmail("a@b.ru") && !isEmail("a@b"));
    ok("isValidClock", isValidClock("10:00") && !isValidClock("25:00"));
    ok("csvCell", csvCell('a;b"c') === '"a;b""c"');
    ok("clean", clean("  Имя   с  пробелами ", 50) === "Имя с пробелами");
    ok("settings.prices не пуст", (getSettings(db).prices || []).length > 0);
    ok("таблица броней читается", readBookings().length >= 0);
    const failed = checks.filter((c) => !c.ok);
    return { ok: failed.length === 0, total: checks.length, failed: failed.length, checks };
  }

  // ── GET ─────────────────────────────────────────────────────
  function handleGet(req, res) {
    const q = req.query || {};
    const action = q.action || "ping";
    const cb = q.callback || "";
    try {
      if (action === "busy") {
        if (q.token && !tokenOk(q.token)) return jsonOut(res, { ok: false, error: "forbidden" }, cb);
        return jsonOut(res, { ok: true, busy: readBusy() }, cb);
      }
      if (action === "settings") return jsonOut(res, { ok: true, settings: getSettings(db) }, cb);
      if (["bookings", "adminSettings", "export", "digestStatus", "health", "stats", "selftest"].includes(action)) {
        if (!adminKeyOk(q.key)) return jsonOut(res, { ok: false, error: "forbidden" }, cb);
        if (action === "bookings") return jsonOut(res, { ok: true, bookings: readBookings() }, cb);
        if (action === "adminSettings") return jsonOut(res, { ok: true, settings: getSettings(db) }, cb);
        if (action === "export") return jsonOut(res, buildExport(q.format === "csv" ? "csv" : q.format === "accounting" ? "accounting" : "json"), cb);
        if (action === "digestStatus") return jsonOut(res, digestStatus(), cb);
        if (action === "health") return jsonOut(res, health(), cb);
        if (action === "stats") return jsonOut(res, stats(), cb);
        if (action === "selftest") return jsonOut(res, selfTest(), cb);
      }
      return jsonOut(res, { ok: true }, cb);
    } catch (err) {
      return jsonOut(res, { ok: false, error: String(err) }, cb);
    }
  }

  // ── POST ────────────────────────────────────────────────────
  async function handlePost(req, res) {
    const data = parseBody(req);
    const cb = (req.query && req.query.callback) || "";
    try {
      if (data.action === "saveSettings") {
        if (!adminKeyOk(data.key)) return jsonOut(res, { ok: false, error: "forbidden" }, cb);
        return jsonOut(res, saveSettings(db, data.settings), cb);
      }
      if (data.action === "cancelBooking") {
        if (!adminKeyOk(data.key)) return jsonOut(res, { ok: false, error: "forbidden" }, cb);
        return jsonOut(res, cancelBooking(data), cb);
      }
      if (data.action === "sendDigest") {
        if (!adminKeyOk(data.key)) return jsonOut(res, { ok: false, error: "forbidden" }, cb);
        return jsonOut(res, await sendDigest(), cb);
      }
      if (data.action === "setupDigest") {
        if (!adminKeyOk(data.key)) return jsonOut(res, { ok: false, error: "forbidden" }, cb);
        return jsonOut(res, setupDigest(data.email), cb);
      }
      if (data.action === "setupReminders") {
        if (!adminKeyOk(data.key)) return jsonOut(res, { ok: false, error: "forbidden" }, cb);
        return jsonOut(res, { ok: true }, cb);
      }
      if (data.action === "sendReminders") {
        if (!adminKeyOk(data.key)) return jsonOut(res, { ok: false, error: "forbidden" }, cb);
        return jsonOut(res, await sendReminders(), cb);
      }

      // Публичная заявка.
      if (!tokenOk(data.token) || data.botcheck) return jsonOut(res, { ok: false, error: "forbidden" }, cb);

      const name = clean(data.name, 100);
      const date = clean(data.dateISO || data.date, 10);
      const time = clean(data.time, 5);
      const tariff = clean(data.tariff, 100);
      const phone = clean(data.phone, 30);
      const comment = clean(data.comment, 500);
      const email = clean(data.email, 120).toLowerCase();

      if (!name || !date || !isDate(date) || date < todayISO() || !time || !isTime(time) || !phone || !isPhone(phone)) {
        return jsonOut(res, { ok: false, error: "invalid" }, cb);
      }
      if (email && !isEmail(email)) return jsonOut(res, { ok: false, error: "invalid" }, cb);
      if (isBusy(date, time)) return jsonOut(res, { ok: false, error: "slot_busy" }, cb);
      const reason = bookingRateLimitReason(phone);
      if (reason) return jsonOut(res, { ok: false, error: reason }, cb);

      const ins = db.prepare("INSERT INTO bookings (name, date, time, tariff, phone, comment, email) VALUES (?,?,?,?,?,?,?)")
        .run(name, date, time, tariff, phone, comment, email);
      try { bookingRateLimitCommit(phone); } catch (_) {}
      return jsonOut(res, { ok: true, row: Number(ins.lastInsertRowid) }, cb);
    } catch (err) {
      return jsonOut(res, { ok: false, error: String(err) }, cb);
    }
  }

  app.get(["/", "/api"], handleGet);
  app.post(["/", "/api"], handlePost);

  if (process.env.SERVE_STATIC === "1") {
    app.use(express.static(path.join(__dirname, "..")));
  }

  return app;
}

if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  const app = createApp();
  app.listen(PORT, () => {
    console.log(`prokatun-server: http://localhost:${PORT}/?action=ping`);
    if (!process.env.ADMIN_KEY) console.warn("⚠️  ADMIN_KEY не задан — админские действия будут отвечать forbidden");
  });
}

module.exports = { createApp };
