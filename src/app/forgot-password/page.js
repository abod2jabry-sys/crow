"use client";
import { useState } from "react";
import AuthShell, { authStyles as s } from "../components/AuthShell";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [devUrl, setDevUrl] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setError("");
    setMessage("");
    setBusy(true);
    try {
      const r = await fetch("/api/auth/forgot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const d = await r.json();
      if (!r.ok) {
        setError(d.error || "تعذّر الإرسال — حاول مرة ثانية.");
        return;
      }
      setMessage(d.message || "تم الإرسال.");
      if (d.devResetUrl) setDevUrl(d.devResetUrl);
    } catch {
      setError("تعذّر الاتصال — تأكد من الإنترنت وحاول مرة ثانية.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell
      title="استعادة كلمة المرور"
      subtitle="اكتب إيميلك وبنرسل لك رابط تعيين كلمة مرور جديدة"
    >
      {error && <div style={s.error}>{error}</div>}
      {message && (
        <div style={s.success}>
          {message}
          {devUrl && (
            <div style={{ marginTop: 8 }}>
              <a href={devUrl} style={s.link} dir="ltr">
                فتح رابط الاستعادة (وضع التطوير)
              </a>
            </div>
          )}
        </div>
      )}
      <form onSubmit={submit}>
        <div style={s.field}>
          <label style={s.label}>الإيميل</label>
          <input
            style={s.input}
            type="email"
            dir="ltr"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            autoComplete="email"
          />
        </div>
        <button className="btn btn-primary mac-hover" style={s.submit} disabled={busy}>
          {busy ? "لحظة…" : "أرسل رابط الاستعادة"}
        </button>
      </form>
      <div style={s.footer}>
        تذكّرت كلمتك؟ <a href="/login" style={s.link}>سجّل دخول</a>
      </div>
    </AuthShell>
  );
}
