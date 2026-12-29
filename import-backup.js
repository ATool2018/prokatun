// Импорт данных из Google-таблицы (выгрузка JSON-бэкапа из админки
// prokatun: «JSON — настройки и брони») в базу prokatun-server.
//
// Использование:
//   node server/import-backup.js backup-2026-12-29.json [--data-dir ./server/data]
//
// Ожидает формат: { "settings": {...}, "bookings": [...] } либо вложенный
// { ok: true, content: "{...}" } (как отдаёт action=export).
const fs = require("node:fs");
const path = require("node:path");
const { openDb, saveSettings } = require("./db");

function parseArgs(argv) {
  const out = { file: "", dataDir: "" };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === "--data-dir") out.dataDir = argv[++i];
    else if (!out.file) out.file = argv[i];
  }
  return out;
}

function extractPayload(raw) {
  let data = JSON.parse(raw);
  if (data && typeof data.content === "string" && !data.bookings) {
    data = JSON.parse(data.content);
  }
  if (!data || typeof data !== "object") throw new Error("Неизвестный формат файла");
  return data;
}

function normalizeDate(v) {
  if (!v) return "";
  if (typeof v === "string") {
    const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(v.trim());
    if (iso) return iso[1] + "-" + iso[2] + "-" + iso[3];
  }
  const d = new Date(v);
  if (isNaN(d.getTime())) return "";
  return d.toISOString().slice(0, 10);
}

function normalizeTime(v) {
  if (!v) return "";
  const s = String(v).trim();
  const m = /^(\d{1,2}):(\d{2})/.exec(s);
  return m ? String(m[1]).padStart(2, "0") + ":" + m[2] : "";
}

function main() {
  const args = parseArgs(process.argv);
  if (!args.file) {
    console.error("Укажи файл бэкапа: node server/import-backup.js backup.json");
    process.exit(1);
  }
  const raw = fs.readFileSync(args.file, "utf-8");
  const payload = extractPayload(raw);
  const db = openDb(args.dataDir || undefined);

  let importedBookings = 0;
  let skipped = 0;
  const seen = new Set();
  for (const b of payload.bookings || []) {
    const date = normalizeDate(b.date);
    const time = normalizeTime(b.time);
    const name = String(b.name || "").trim();
    if (!name || !date || !time) { skipped++; continue; }
    const key = date + "|" + time;
    if (seen.has(key)) { skipped++; continue; }
    seen.add(key);
    db.prepare(
      "INSERT INTO bookings (name, date, time, tariff, phone, comment, email, reminder_sent_at) VALUES (?,?,?,?,?,?,?,?)"
    ).run(
      name, date, time,
      String(b.tariff || ""), String(b.phone || ""), String(b.comment || ""),
      String(b.email || "").toLowerCase(), String(b.reminderSentAt || "")
    );
    importedBookings++;
  }

  let settingsImported = false;
  if (payload.settings) {
    const res = saveSettings(db, payload.settings);
    settingsImported = !!res.ok;
    if (!res.ok) console.warn("Настройки не импортированы:", res.error);
  }

  console.log(JSON.stringify({ ok: true, importedBookings, skipped, settingsImported }));
}

if (require.main === module) main();
module.exports = { normalizeDate, normalizeTime, extractPayload };
