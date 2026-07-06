"use client";
// حسابي — الباقة والرصيد وسجل العمليات وإعدادات الحساب.
import { useCallback, useEffect, useState } from "react";

const S = {
  wrap: { maxWidth: 860, margin: "0 auto", padding: "24px 16px 80px" },
  grid: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 14, marginTop: 18 },
  panel: { borderRadius: 14, padding: 20 },
  h3: { fontSize: 15, marginBottom: 14, color: "var(--text-primary)" },
  input: {
    width: "100%", padding: "10px 13px", background: "var(--bg-tertiary)",
    border: "1px solid var(--border)", borderRadius: 10, marginBottom: 10,
    color: "var(--text-primary)", fontSize: 14, fontFamily: "inherit", outline: "none",
  },
  label: { display: "block", fontSize: 12, color: "var(--text-tertiary)", marginBottom: 5 },
  stat: { display: "flex", justifyContent: "space-between", padding: "9px 0", borderBottom: "1px solid var(--border)", fontSize: 13.5 },
  statL: { color: "var(--text-tertiary)" },
  statV: { color: "var(--text-primary)", fontWeight: 700 },
  bar: { height: 6, borderRadius: 999, background: "var(--bg-tertiary)", overflow: "hidden", marginTop: 6 },
  fill: (pct) => ({ height: "100%", width: `${Math.min(100, pct)}%`, background: "var(--text-secondary)", borderRadius: 999 }),
  msg: (isErr) => ({
    background: isErr ? "var(--error-bg)" : "var(--accent-subtle)",
    color: isErr ? "var(--error)" : "var(--text-primary)",
    padding: "9px 13px", borderRadius: 10, fontSize: 13, marginBottom: 10,
  }),
  td: { padding: "8px 6px", borderBottom: "1px solid var(--border)", fontSize: 12.5, color: "var(--text-secondary)", whiteSpace: "nowrap" },
};

const ACTION_LABEL = {
  "trial-start": "بداية التجريبية", video: "فيديو جديد", chat: "أمر شات",
  brollPexels: "لقطة بيرول", userBroll: "لقطة من مكتبتك", headline: "هدلاينات",
  motionAI: "موشن AI", icons: "أيقونات", recut: "إعادة قص", audioEnhance: "تحسين صوت",
  "admin-adjust": "تعديل من الإدارة",
};

export default function AccountPage() {
  const [data, setData] = useState(null);
  const [msg, setMsg] = useState(null); // { text, isErr, zone }
  const [name, setName] = useState("");
  const [cur, setCur] = useState("");
  const [nxt, setNxt] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const d = await fetch("/api/account", { cache: "no-store" }).then((r) => r.json()).catch(() => null);
    if (d?.user) { setData(d); setName(d.user.name || ""); }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function post(body, zone, okText) {
    setBusy(true); setMsg(null);
    try {
      const r = await fetch("/api/account", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const d = await r.json();
      setMsg({ text: r.ok ? okText : d.error || "فشلت العملية.", isErr: !r.ok, zone });
      if (r.ok) load();
      return r.ok;
    } catch {
      setMsg({ text: "تعذّر الاتصال — حاول مرة ثانية.", isErr: true, zone });
      return false;
    } finally { setBusy(false); }
  }

  if (!data) {
    return <div style={{ ...S.wrap, textAlign: "center", padding: "80px 16px", color: "var(--text-tertiary)" }}>جارٍ التحميل…</div>;
  }

  const sub = data.subscription;
  const isAdmin = sub.plan === "admin";
  const vidPct = sub.videosQuota ? (sub.videosUsed / sub.videosQuota) * 100 : 0;

  return (
    <div style={S.wrap} className="fade-in-up">
      <h1 style={{ fontSize: 24, fontWeight: 800 }}>حسابي</h1>
      <p style={{ color: "var(--text-tertiary)", fontSize: 13, marginTop: 4 }} dir="ltr">{data.user.email}</p>

      <div style={S.grid}>
        {/* الباقة */}
        <div className="glass-panel" style={S.panel}>
          <h3 style={S.h3}>باقتي</h3>
          <div style={S.stat}><span style={S.statL}>الباقة</span><span style={S.statV}>{sub.planLabel}</span></div>
          <div style={S.stat}>
            <span style={S.statL}>الحالة</span>
            <span style={{ ...S.statV, color: sub.status === "active" ? "var(--text-primary)" : "var(--warning)" }}>
              {sub.status === "active" ? "نشطة" : "منتهية"}
            </span>
          </div>
          {!isAdmin && (
            <>
              <div style={S.stat}><span style={S.statL}>رصيد الكردت</span><span style={S.statV}>{sub.balance}</span></div>
              <div style={{ padding: "9px 0", fontSize: 13.5 }}>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span style={S.statL}>فيديوهات الشهر</span>
                  <span style={S.statV}>{sub.videosUsed} / {sub.videosQuota}</span>
                </div>
                <div style={S.bar}><div style={S.fill(vidPct)} /></div>
              </div>
              {sub.periodEnd && (
                <div style={{ ...S.stat, borderBottom: "none" }}>
                  <span style={S.statL}>{sub.status === "active" ? "تتجدد الدورة" : "انتهت"}</span>
                  <span style={S.statV}>{new Date(sub.periodEnd).toLocaleDateString("ar-SA", { month: "long", day: "numeric" })}</span>
                </div>
              )}
            </>
          )}
          {isAdmin && <p style={{ fontSize: 13, color: "var(--text-tertiary)", marginTop: 8 }}>حساب إدارة — بلا حدود.</p>}
        </div>

        {/* الترقية */}
        {!isAdmin && (
          <div className="glass-panel" style={S.panel}>
            <h3 style={S.h3}>ترقية الباقة</h3>
            {msg?.zone === "up" && <div style={S.msg(msg.isErr)}>{msg.text}</div>}
            {["basic", "pro"].map((p) => (
              <div key={p} style={{ ...S.stat, alignItems: "center" }}>
                <span>
                  <b style={{ color: "var(--text-primary)" }}>{data.plans[p].label}</b>
                  <span style={{ color: "var(--text-tertiary)", fontSize: 12 }}>
                    {" "}· {data.plans[p].videos} فيديو + {data.plans[p].credits} كردت — ${data.plans[p].price}/شهر
                  </span>
                </span>
                <button
                  className="btn btn-sm btn-primary" disabled={busy || sub.plan === p}
                  onClick={() => post({ op: "upgrade", plan: p }, "up", "وصلنا طلبك ✅ بنفعّل باقتك ونرد عليك في الدعم بأقرب وقت.")}
                >{sub.plan === p ? "باقتك" : "اشترك"}</button>
              </div>
            ))}
            <p style={{ fontSize: 11.5, color: "var(--text-tertiary)", marginTop: 10 }}>
              الدفع الإلكتروني المباشر قريباً — حالياً الطلب يوصلنا كتذكرة ونفعّل باقتك يدوياً بنفس اليوم.
            </p>
          </div>
        )}

        {/* الإعدادات */}
        <div className="glass-panel" style={S.panel}>
          <h3 style={S.h3}>إعدادات الحساب</h3>
          {msg?.zone === "set" && <div style={S.msg(msg.isErr)}>{msg.text}</div>}
          <label style={S.label}>الاسم</label>
          <div style={{ display: "flex", gap: 8 }}>
            <input style={{ ...S.input, marginBottom: 0 }} value={name} onChange={(e) => setName(e.target.value)} />
            <button className="btn btn-sm" disabled={busy || !name.trim() || name === data.user.name}
              onClick={() => post({ op: "name", name }, "set", "تم تحديث الاسم.")}>حفظ</button>
          </div>
          <div style={{ height: 16 }} />
          <form onSubmit={async (e) => {
            e.preventDefault();
            const ok = await post({ op: "password", current: cur, next: nxt }, "set", "تم تغيير كلمة المرور، وسُجّل الخروج من بقية الأجهزة.");
            if (ok) { setCur(""); setNxt(""); }
          }}>
            <label style={S.label}>كلمة المرور الحالية</label>
            <input style={S.input} type="password" dir="ltr" value={cur} onChange={(e) => setCur(e.target.value)} required autoComplete="current-password" />
            <label style={S.label}>كلمة المرور الجديدة (٨+ أحرف)</label>
            <input style={S.input} type="password" dir="ltr" value={nxt} onChange={(e) => setNxt(e.target.value)} required minLength={8} autoComplete="new-password" />
            <button className="btn btn-sm btn-primary" disabled={busy}>تغيير كلمة المرور</button>
          </form>

          <div style={{ borderTop: "1px solid var(--border)", marginTop: 16, paddingTop: 14 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
              <div>
                <div style={{ fontSize: 13, color: "var(--text-primary)" }}>
                  الأجهزة المتصلة: <b>{data.user.sessionCount ?? 1}</b>
                </div>
                <div style={{ fontSize: 11.5, color: "var(--text-tertiary)", marginTop: 2 }}>
                  لو دخلت من جهاز ما تعرفه، سجّل الخروج من الكل.
                </div>
              </div>
              <button
                className="btn btn-sm"
                disabled={busy || (data.user.sessionCount ?? 1) <= 1}
                onClick={() => post({ op: "logoutOthers" }, "set", "تم تسجيل الخروج من بقية الأجهزة.")}
              >خروج من الأجهزة الأخرى</button>
            </div>
          </div>
        </div>
      </div>

      {/* السجل */}
      {!isAdmin && (
        <div className="glass-panel" style={{ ...S.panel, marginTop: 14 }}>
          <h3 style={S.h3}>سجل العمليات</h3>
          {data.ledger.length === 0 && <p style={{ fontSize: 13, color: "var(--text-tertiary)" }}>ما فيه عمليات بعد.</p>}
          {data.ledger.length > 0 && (
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <tbody>
                  {data.ledger.map((r, i) => (
                    <tr key={i}>
                      <td style={S.td}>{new Date(r.ts).toLocaleString("ar-SA", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</td>
                      <td style={S.td}>{ACTION_LABEL[r.action] || r.action}</td>
                      <td style={{ ...S.td, fontWeight: 700, color: r.amount < 0 ? "var(--error)" : "var(--text-primary)" }} dir="ltr">
                        {r.action === "video" ? "" : r.amount > 0 ? `+${r.amount}` : r.amount}
                      </td>
                      <td style={S.td}>{r.action === "video" ? "خُصم من حصة الفيديوهات" : `الرصيد: ${r.balance}`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
