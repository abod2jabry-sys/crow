"use client";
import { useState, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import AuthShell, { authStyles as s } from "../components/AuthShell";

function ResetForm() {
  const router = useRouter();
  const params = useSearchParams();
  const token = params.get("token") || "";
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setError("");
    if (password !== confirm) {
      setError("كلمتا المرور غير متطابقتين.");
      return;
    }
    setBusy(true);
    try {
      const r = await fetch("/api/auth/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password }),
      });
      const d = await r.json();
      if (!r.ok) {
        setError(d.error || "تعذّر التعيين — حاول مرة ثانية.");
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

  if (!token) {
    return (
      <AuthShell title="رابط غير صالح">
        <div style={s.error}>الرابط ناقص أو غير صحيح — اطلب رابط استعادة جديد.</div>
        <div style={s.footer}>
          <a href="/forgot-password" style={s.link}>طلب رابط جديد</a>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell title="كلمة مرور جديدة" subtitle="عيّن كلمة المرور الجديدة لحسابك">
      {error && <div style={s.error}>{error}</div>}
      <form onSubmit={submit}>
        <div style={s.field}>
          <label style={s.label}>كلمة المرور الجديدة (٨ أحرف على الأقل)</label>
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
        <div style={s.field}>
          <label style={s.label}>تأكيد كلمة المرور</label>
          <input
            style={s.input}
            type="password"
            dir="ltr"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            required
            minLength={8}
            autoComplete="new-password"
          />
        </div>
        <button className="btn btn-primary mac-hover" style={s.submit} disabled={busy}>
          {busy ? "لحظة…" : "تعيين ودخول"}
        </button>
      </form>
    </AuthShell>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={null}>
      <ResetForm />
    </Suspense>
  );
}
