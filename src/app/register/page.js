"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import AuthShell, { authStyles as s } from "../components/AuthShell";

export default function RegisterPage() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      const r = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, email, password }),
      });
      const d = await r.json();
      if (!r.ok) {
        setError(d.error || "تعذّر إنشاء الحساب — حاول مرة ثانية.");
        return;
      }
      router.push("/projects");
      router.refresh();
    } catch {
      setError("تعذّر الاتصال — تأكد من الإنترنت وحاول مرة ثانية.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell title="إنشاء حساب" subtitle="ابدأ مونتاج فيديوهاتك بالذكاء الاصطناعي">
      {error && <div style={s.error}>{error}</div>}
      <form onSubmit={submit}>
        <div style={s.field}>
          <label style={s.label}>الاسم</label>
          <input
            style={s.input}
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            autoComplete="name"
          />
        </div>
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
        <div style={s.field}>
          <label style={s.label}>كلمة المرور (٨ أحرف على الأقل)</label>
          <input
            style={s.input}
            type="password"
            dir="ltr"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            minLength={8}
            autoComplete="new-password"
          />
        </div>
        <button className="btn btn-primary mac-hover" style={s.submit} disabled={busy}>
          {busy ? "لحظة…" : "إنشاء الحساب"}
        </button>
      </form>
      <div style={s.footer}>
        عندك حساب؟ <a href="/login" style={s.link}>سجّل دخول</a>
      </div>
    </AuthShell>
  );
}
