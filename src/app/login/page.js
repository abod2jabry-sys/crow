"use client";
import { useState, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import AuthShell, { authStyles as s } from "../components/AuthShell";

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      const r = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const d = await r.json();
      if (!r.ok) {
        setError(d.error || "تعذّر تسجيل الدخول — حاول مرة ثانية.");
        return;
      }
      const next = params.get("next");
      // نتجنب الوجهات الخارجية — داخلي فقط.
      router.push(next && next.startsWith("/") ? next : "/projects");
      router.refresh();
    } catch {
      setError("تعذّر الاتصال — تأكد من الإنترنت وحاول مرة ثانية.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell title="تسجيل الدخول" subtitle="أهلاً بعودتك 👋">
      {error && <div style={s.error}>{error}</div>}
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
        <div style={s.field}>
          <label style={s.label}>كلمة المرور</label>
          <input
            style={s.input}
            type="password"
            dir="ltr"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            autoComplete="current-password"
          />
        </div>
        <button className="btn btn-primary mac-hover" style={s.submit} disabled={busy}>
          {busy ? "لحظة…" : "دخول"}
        </button>
      </form>
      <div style={s.footer}>
        <a href="/forgot-password" style={s.link}>نسيت كلمة المرور؟</a>
        <div style={{ marginTop: 8 }}>
          ما عندك حساب؟ <a href="/register" style={s.link}>سجّل الآن</a>
        </div>
      </div>
    </AuthShell>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={null}>
      <LoginForm />
    </Suspense>
  );
}
