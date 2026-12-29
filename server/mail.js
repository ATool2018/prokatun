// Почта: Resend API (как в KatunTrek) — необязательно. Если RESEND_API_KEY не задан,
// письма не отправляются, а функции возвращают поле note.
const RESEND_API_KEY = process.env.RESEND_API_KEY || "";
const RESEND_FROM = process.env.RESEND_FROM || "Alligator Boat <onboarding@resend.dev>";

function mailConfigured() { return Boolean(RESEND_API_KEY); }

function sendEmail({ to, subject, text }) {
  if (!RESEND_API_KEY) return Promise.resolve({ ok: false, note: "email transport not configured" });
  return fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + RESEND_API_KEY },
    body: JSON.stringify({ from: RESEND_FROM, to, subject, text })
  }).then(async (res) => {
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error("Resend: " + (data.message || res.status));
    return { ok: true };
  });
}

module.exports = { mailConfigured, sendEmail };
