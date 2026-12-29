// Тесты prokatun-server: node --test (без внешних зависимостей, кроме express).
// Запуск: cd server && npm test
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { openDb } = require("./db");
const { createApp } = require("./index");

function makeServer(opts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prokatun-test-"));
  const db = openDb(dir);
  const app = createApp({ db, adminKey: "testkey", ...opts });
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      resolve({
        base: `http://127.0.0.1:${port}`,
        dir,
        close: () => new Promise((r) => server.close(() => { fs.rmSync(dir, { recursive: true, force: true }); r(); }))
      });
    });
  });
}

test("ping и settings без ключа", async () => {
  const s = await makeServer();
  try {
    const ping = await (await fetch(s.base + "/?action=ping")).json();
    assert.equal(ping.ok, true);
    const settings = await (await fetch(s.base + "/?action=settings")).json();
    assert.equal(settings.ok, true);
    assert.ok(settings.settings.prices.length > 0);
  } finally { await s.close(); }
});

test("busy отдаётся JSONP и только по токену", async () => {
  const s = await makeServer();
  try {
    const wrong = await (await fetch(s.base + "/?action=busy&token=bad")).json();
    assert.equal(wrong.ok, false);
    const ok = await (await fetch(s.base + "/?action=busy&token=prokatun-booking-v1")).json();
    assert.deepEqual(ok, { ok: true, busy: [] });
    const jsonp = await (await fetch(s.base + "/?action=busy&token=prokatun-booking-v1&callback=cb1")).text();
    assert.equal(jsonp, 'cb1({"ok":true,"busy":[]});');
  } finally { await s.close(); }
});

test("создание заявки, занятый слот и forbidden без токена", async () => {
  const s = await makeServer();
  try {
    const post = (body) => fetch(s.base + "/", {
      method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(body)
    }).then((r) => r.json());

    const created = await post({ token: "prokatun-booking-v1", name: "Иван", dateISO: "2030-05-01", time: "10:00", tariff: "Стандарт — 60 минут", phone: "+79990001122", email: "ivan@example.com", comment: "тест" });
    assert.equal(created.ok, true);

    const dup = await post({ token: "prokatun-booking-v1", name: "Пётр", dateISO: "2030-05-01", time: "10:00", phone: "+79990003344" });
    assert.deepEqual(dup, { ok: false, error: "slot_busy" });

    const forbidden = await post({ token: "bad", name: "X", dateISO: "2030-05-01", time: "14:00", phone: "+79990005566" });
    assert.deepEqual(forbidden, { ok: false, error: "forbidden" });

    const busy = await (await fetch(s.base + "/?action=busy&token=prokatun-booking-v1")).json();
    assert.deepEqual(busy.busy, [{ date: "2030-05-01", time: "10:00" }]);
  } finally { await s.close(); }
});

test("админские действия требуют ключ и валидируют настройки", async () => {
  const s = await makeServer();
  try {
    const wrong = await (await fetch(s.base + "/?action=health&key=wrong")).json();
    assert.deepEqual(wrong, { ok: false, error: "forbidden" });
    const health = await (await fetch(s.base + "/?action=health&key=testkey")).json();
    assert.equal(health.ok, true);

    const post = (body) => fetch(s.base + "/", {
      method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(body)
    }).then((r) => r.json());

    const bad = await post({ action: "saveSettings", key: "testkey", settings: { prices: [] } });
    assert.equal(bad.ok, false);

    const adm = await (await fetch(s.base + "/?action=adminSettings&key=testkey")).json();
    const settings = adm.settings;
    settings.prices[0].price = 2600;
    const saved = await post({ action: "saveSettings", key: "testkey", settings });
    assert.equal(saved.ok, true);
    const after = await (await fetch(s.base + "/?action=settings")).json();
    assert.equal(after.settings.prices[0].price, 2600);
  } finally { await s.close(); }
});

test("отмена брони проверяет имя/дату/время", async () => {
  const s = await makeServer();
  try {
    const post = (body) => fetch(s.base + "/", {
      method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(body)
    }).then((r) => r.json());
    await post({ token: "prokatun-booking-v1", name: "Иван", dateISO: "2030-05-02", time: "10:00", phone: "+79990001122" });
    const list = await (await fetch(s.base + "/?action=bookings&key=testkey")).json();
    const row = list.bookings[0].row;

    const stale = await post({ action: "cancelBooking", key: "testkey", row, name: "Другой", date: "2030-05-02", time: "10:00" });
    assert.deepEqual(stale, { ok: false, error: "stale" });

    const ok = await post({ action: "cancelBooking", key: "testkey", row, name: "Иван", date: "2030-05-02", time: "10:00" });
    assert.equal(ok.ok, true);

    const busy = await (await fetch(s.base + "/?action=busy&token=prokatun-booking-v1")).json();
    assert.deepEqual(busy.busy, []);
  } finally { await s.close(); }
});

test("экспорт json/csv, статистика и самопроверка", async () => {
  const s = await makeServer();
  try {
    const post = (body) => fetch(s.base + "/", {
      method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(body)
    }).then((r) => r.json());
    await post({ token: "prokatun-booking-v1", name: "Иван", dateISO: "2030-05-03", time: "14:00", tariff: "Прайм — 90 минут", phone: "+79990007788", email: "i@e.ru" });

    const json = await (await fetch(s.base + "/?action=export&format=json&key=testkey")).json();
    assert.equal(json.ok, true);
    const parsed = JSON.parse(json.content);
    assert.equal(parsed.bookings.length, 1);

    const csv = await (await fetch(s.base + "/?action=export&format=csv&key=testkey")).json();
    assert.ok(csv.content.startsWith("\uFEFF"));
    assert.equal(csv.content.split("\r\n").length, 2);

    const st = await (await fetch(s.base + "/?action=stats&key=testkey")).json();
    assert.equal(st.totalBookings, 1);
    assert.equal(st.upcoming, 1);
    assert.equal(st.withEmail, 1);

    const self = await (await fetch(s.base + "/?action=selftest&key=testkey")).json();
    assert.equal(self.ok, true, JSON.stringify(self.checks.filter((c) => !c.ok)));
  } finally { await s.close(); }
});
