"use client";
// لوحة الإدارة — للأدمن فقط (الـ API يتحقق من الدور).
// المستخدمون + الاشتراكات + تعديل رصيد + تفعيل باقات + حظر + سجل العمليات.
import { useCallback, useEffect, useState } from "react";
import EmailTemplatesPanel from "./EmailTemplatesPanel";

const PLAN_LABEL = { trial: "تجريبية", basic: "الأساسية", pro: "الاحترافية", none: "بلا باقة" };

// أسماء ودّية لأنواع العمليات في التفصيل.
const ACTION_LABEL = {
  chat: "أمر شات", "vision-frames": "فحص بصري", "broll-replace": "استبدال بيرول",
  "broll-ai": "بيرول AI", headline: "هدلاين", "motion-regen": "موشن AI",
  "icons-propose": "أيقونات", "audio-enhance": "تحسين صوت", recut: "إعادة قص",
  userBroll: "لقطة مستخدم", podcast: "تحليل بودكاست", podcastShort: "شورت بودكاست",
  lipsync: "لبسنق", video: "معالجة فيديو",
};
const usd = (n) => `$${(Number(n) || 0).toFixed(2)}`;

const S = {
  wrap: { maxWidth: 1150, margin: "0 auto", padding: "24px 16px 80px" },
  cards: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12, margin: "18px 0 26px" },
  card: { padding: "14px 16px", borderRadius: 14, background: "var(--bg-card)", border: "1px solid var(--border)" },
  cardNum: { fontSize: 24, fontWeight: 800, color: "var(--text-primary)" },
  cardLbl: { fontSize: 12, color: "var(--text-tertiary)", marginTop: 2 },
  table: { width: "100%", borderCollapse: "collapse", fontSize: 13 },
  th: { textAlign: "right", padding: "10px 8px", color: "var(--text-tertiary)", fontWeight: 600, borderBottom: "1px solid var(--border)", whiteSpace: "nowrap" },
  td: { padding: "10px 8px", borderBottom: "1px solid var(--border)", color: "var(--text-secondary)", whiteSpace: "nowrap" },
  btn: { padding: "5px 10px", borderRadius: 8, border: "1px solid var(--border)", background: "var(--bg-tertiary)", color: "var(--text-secondary)", cursor: "pointer", fontSize: 12, fontFamily: "inherit" },
  select: { padding: "5px 8px", borderRadius: 8, border: "1px solid var(--border)", background: "var(--bg-tertiary)", color: "var(--text-primary)", fontSize: 12, fontFamily: "inherit" },
  badge: (bg, c) => ({ padding: "3px 9px", borderRadius: 999, fontSize: 11, fontWeight: 700, background: bg, color: c, display: "inline-block" }),
};

function fmtDate(ts) {
  if (!ts) return "—";
  return new Date(ts).toLocaleDateString("ar-SA", { month: "short", day: "numeric" });
}

export default function AdminPage() {
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState("");
  const [ledger, setLedger] = useState(null); // { email, rows }
  const [tickets, setTickets] = useState([]);
  const [ticket, setTicket] = useState(null); // تذكرة مفتوحة للرد
  const [reply, setReply] = useState("");
  const [q, setQ] = useState(""); // بحث بالمستخدمين

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/admin/users", { cache: "no-store" });
      const d = await r.json();
      if (!r.ok) { setErr(d.error || "غير مصرّح."); return; }
      setData(d);
      setErr("");
      const td = await fetch("/api/tickets", { cache: "no-store" }).then((x) => x.json());
      setTickets(td.tickets || []);
    } catch {
      setErr("تعذّر الاتصال.");
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  async function openTicket(id) {
    const d = await fetch(`/api/tickets?id=${id}`, { cache: "no-store" }).then((r) => r.json());
    if (d.ticket) setTicket(d.ticket);
  }

  async function ticketAction(body) {
    const r = await fetch("/api/tickets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const d = await r.json();
    if (!r.ok) window.alert(d.error || "فشلت العملية.");
    return d;
  }

  async function op(userId, body, confirmMsg) {
    if (confirmMsg && !window.confirm(confirmMsg)) return;
    setBusy(userId + body.op);
    try {
      const r = await fetch("/api/admin/user", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, ...body }),
      });
      const d = await r.json();
      if (!r.ok) window.alert(d.error || "فشلت العملية.");
      await load();
    } finally {
      setBusy("");
    }
  }

  async function showLedger(u) {
    const r = await fetch(`/api/admin/user?userId=${u.id}`);
    const d = await r.json();
    setLedger({ email: u.email, rows: d.ledger || [], usage: d.usage || null });
  }

  if (err) {
    return (
      <div style={{ ...S.wrap, textAlign: "center", padding: "80px 16px" }}>
        <h1 style={{ fontSize: 22 }}>لوحة الإدارة</h1>
        <p style={{ color: "var(--error)", marginTop: 12 }}>{err}</p>
      </div>
    );
  }
  if (!data) {
    return <div style={{ ...S.wrap, textAlign: "center", padding: "80px 16px", color: "var(--text-tertiary)" }}>جارٍ التحميل…</div>;
  }

  const { users, stats } = data;

  return (
    <div style={S.wrap} className="fade-in-up">
      <h1 style={{ fontSize: 24, fontWeight: 800 }}>لوحة الإدارة</h1>
      <p style={{ color: "var(--text-tertiary)", fontSize: 13, marginTop: 4 }}>
        المستخدمون والاشتراكات والرصيد — التغييرات تنطبق فوراً.
      </p>

      <div style={S.cards}>
        <div style={S.card}><div style={S.cardNum}>{stats.totalUsers}</div><div style={S.cardLbl}>مستخدم</div></div>
        <div style={S.card}><div style={S.cardNum}>{stats.activeSubs}</div><div style={S.cardLbl}>اشتراك مدفوع نشط</div></div>
        <div style={S.card}><div style={S.cardNum}>{stats.trialUsers}</div><div style={S.cardLbl}>تجريبية نشطة</div></div>
        <div style={S.card}><div style={S.cardNum}>{stats.videos30d}</div><div style={S.cardLbl}>فيديو آخر ٣٠ يوم</div></div>
        <div style={S.card}><div style={S.cardNum}>{stats.creditsSpent30d}</div><div style={S.cardLbl}>كردت مستهلك ٣٠ يوم</div></div>
        <div style={S.card}>
          <div style={{ ...S.cardNum, color: "var(--warning)" }} dir="ltr">≈ {usd(stats.costUsd30d)}</div>
          <div style={S.cardLbl}>تكلفة تقديرية ٣٠ يوم (COGS)</div>
        </div>
        <div style={S.card}>
          <div style={S.cardNum} dir="ltr">{usd(stats.revenueUsd30d)}</div>
          <div style={S.cardLbl}>قيمة الكردت المستهلك</div>
        </div>
        <div style={S.card}><div style={S.cardNum}>{stats.banned}</div><div style={S.cardLbl}>محظور</div></div>
      </div>

      <p style={{ fontSize: 11, color: "var(--text-tertiary)", margin: "-14px 0 22px", lineHeight: 1.7 }}>
        💡 «التكلفة التقديرية» هي حساب COGS تقريبي (النظام ما يسجّل توكنات API فعلية) — يشمل تكلفة معالجة كل فيديو (~{usd(stats.videoProcessUsd)}) + تكلفة كل عملية كردت حسب <span dir="ltr">تسعير-التكاليف.md</span>. للفواتير الدقيقة راجع <span dir="ltr">console.anthropic.com</span>.
      </p>

      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="🔍 ابحث بالاسم أو الإيميل…"
        style={{
          width: "100%", maxWidth: 360, padding: "9px 13px", marginBottom: 12,
          background: "var(--bg-tertiary)", border: "1px solid var(--border)",
          borderRadius: 10, color: "var(--text-primary)", fontSize: 13,
          fontFamily: "inherit", outline: "none",
        }}
      />

      <div className="glass-panel" style={{ borderRadius: 14, padding: 4, overflowX: "auto" }}>
        <table style={S.table}>
          <thead>
            <tr>
              <th style={S.th}>المستخدم</th>
              <th style={S.th}>الحالة</th>
              <th style={S.th}>الباقة</th>
              <th style={S.th}>الفيديوهات</th>
              <th style={S.th}>الكردت</th>
              <th style={S.th}>استهلاك ٣٠ يوم</th>
              <th style={S.th}>تكلفة ٣٠ يوم</th>
              <th style={S.th}>مشاريع</th>
              <th style={S.th}>أجهزة</th>
              <th style={S.th}>تنتهي</th>
              <th style={S.th}>آخر دخول</th>
              <th style={S.th}>إجراءات</th>
            </tr>
          </thead>
          <tbody>
            {users
              .filter((u) => {
                const s = q.trim().toLowerCase();
                if (!s) return true;
                return (u.name || "").toLowerCase().includes(s) || (u.email || "").toLowerCase().includes(s);
              })
              .map((u) => (
              <tr key={u.id}>
                <td style={S.td}>
                  <div style={{ color: "var(--text-primary)", fontWeight: 600 }}>
                    {u.name || "—"}{" "}
                    {u.role === "admin" && <span style={S.badge("var(--accent-subtle)", "var(--text-primary)")}>أدمن</span>}
                  </div>
                  <div style={{ fontSize: 11, color: "var(--text-tertiary)" }} dir="ltr">{u.email}</div>
                </td>
                <td style={S.td}>
                  {u.banned
                    ? <span style={S.badge("var(--error-bg)", "var(--error)")}>محظور</span>
                    : u.role === "admin" || u.status === "active"
                      ? <span style={S.badge("var(--accent-subtle)", "var(--text-secondary)")}>نشط</span>
                      : <span style={S.badge("var(--warning-bg)", "var(--warning)")}>منتهي</span>}
                </td>
                <td style={S.td}>
                  {u.role === "admin" ? "∞" : (
                    <select
                      style={S.select}
                      value={u.plan || "none"}
                      onChange={(e) => op(u.id, { op: "setPlan", plan: e.target.value },
                        `تفعيل باقة «${PLAN_LABEL[e.target.value]}» لـ ${u.email}؟ (دورة جديدة كاملة)`)}
                      disabled={busy.startsWith(u.id)}
                    >
                      {["trial", "basic", "pro", "none"].map((p) => (
                        <option key={p} value={p}>{PLAN_LABEL[p]}</option>
                      ))}
                    </select>
                  )}
                </td>
                <td style={S.td}>{u.role === "admin" ? "∞" : `${u.videos_used ?? 0} / ${u.videos_quota ?? 0}`}</td>
                <td style={S.td}>
                  {u.role === "admin" ? "∞" : (
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <b style={{ color: "var(--text-primary)" }}>{u.credits_balance ?? 0}</b>
                      <button
                        style={S.btn}
                        disabled={busy.startsWith(u.id)}
                        onClick={() => {
                          const v = window.prompt(`تعديل رصيد ${u.email} — اكتب رقم (مثلاً 50 أو -20):`);
                          if (v) op(u.id, { op: "adjustCredits", delta: Number(v) });
                        }}
                      >±</button>
                    </span>
                  )}
                </td>
                <td style={S.td}>
                  {u.role === "admin" ? "—" : (
                    <span>
                      <b style={{ color: "var(--text-primary)" }}>{u.usage30d?.creditsSpent ?? 0}</b> كردت
                      {(u.usage30d?.videoCount ?? 0) > 0 && (
                        <span style={{ color: "var(--text-tertiary)" }}> · {u.usage30d.videoCount} فيديو</span>
                      )}
                    </span>
                  )}
                </td>
                <td style={S.td} dir="ltr">
                  {u.role === "admin" ? "—" : (
                    <span title="تكلفتنا الفعلية التقديرية (COGS) آخر ٣٠ يوم" style={{ color: "var(--warning)", fontWeight: 700 }}>
                      ≈ {usd(u.usage30d?.estCostUsd)}
                    </span>
                  )}
                </td>
                <td style={S.td}>{u.projectCount ?? 0}</td>
                <td style={S.td}>{u.sessionCount ?? 0}</td>
                <td style={S.td}>{u.role === "admin" ? "—" : fmtDate(u.period_end)}</td>
                <td style={S.td}>{fmtDate(u.last_login_at)}</td>
                <td style={S.td}>
                  <span style={{ display: "inline-flex", gap: 6 }}>
                    <button style={S.btn} onClick={() => showLedger(u)}>السجل</button>
                    {u.role !== "admin" && (u.banned
                      ? <button style={S.btn} disabled={busy.startsWith(u.id)} onClick={() => op(u.id, { op: "unban" })}>فك الحظر</button>
                      : <button style={{ ...S.btn, color: "var(--error)" }} disabled={busy.startsWith(u.id)}
                          onClick={() => op(u.id, { op: "ban" }, `حظر ${u.email}؟ بينقطع دخوله فوراً.`)}>حظر</button>)}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* رسائل الإيميل التلقائية — تحريرها من هنا (src/lib/email.js يركّب الهيكل) */}
      <EmailTemplatesPanel />

      <h2 style={{ fontSize: 18, fontWeight: 800, margin: "34px 0 12px" }}>
        تذاكر الدعم {tickets.filter((t) => t.status === "open").length > 0 && (
          <span style={S.badge("var(--warning-bg)", "var(--warning)")}>
            {tickets.filter((t) => t.status === "open").length} مفتوحة
          </span>
        )}
      </h2>
      {tickets.length === 0 && <p style={{ color: "var(--text-tertiary)", fontSize: 13 }}>ما فيه تذاكر.</p>}
      {tickets.map((t) => (
        <div
          key={t.id}
          className="mac-hover"
          onClick={() => openTicket(t.id)}
          style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, padding: "12px 14px", borderRadius: 12, border: "1px solid var(--border)", background: "var(--bg-card)", cursor: "pointer", marginBottom: 8 }}
        >
          <div>
            <div style={{ color: "var(--text-primary)", fontWeight: 600, fontSize: 14 }}>{t.subject}</div>
            <div style={{ fontSize: 11, color: "var(--text-tertiary)", marginTop: 2 }}>
              <span dir="ltr">{t.user_email}</span> · {t.msg_count} رسالة · {fmtDate(t.updated_at)}
            </div>
          </div>
          {t.status === "open"
            ? <span style={S.badge("var(--warning-bg)", "var(--warning)")}>مفتوحة</span>
            : <span style={S.badge("var(--bg-tertiary)", "var(--text-tertiary)")}>مغلقة</span>}
        </div>
      ))}

      {ticket && (
        <div
          onClick={() => setTicket(null)}
          style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", zIndex: 6000, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}
        >
          <div
            className="glass-panel"
            onClick={(e) => e.stopPropagation()}
            style={{ width: "100%", maxWidth: 620, maxHeight: "80vh", overflowY: "auto", borderRadius: 14, padding: 20 }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <h3>{ticket.subject}</h3>
              <button
                style={S.btn}
                onClick={async () => {
                  await ticketAction({ ticketId: ticket.id, op: ticket.status === "open" ? "close" : "reopen" });
                  setTicket(null); load();
                }}
              >{ticket.status === "open" ? "إغلاق التذكرة" : "إعادة فتح"}</button>
            </div>
            <div style={{ fontSize: 11, color: "var(--text-tertiary)", margin: "4px 0 14px" }}>
              <span dir="ltr">{ticket.user_email}</span> · #{ticket.id}
            </div>
            <div style={{ display: "flex", flexDirection: "column" }}>
              {ticket.messages.map((m, i) => (
                <div key={i} style={{
                  maxWidth: "85%", padding: "9px 13px", borderRadius: 12, fontSize: 13, lineHeight: 1.7,
                  whiteSpace: "pre-wrap", wordBreak: "break-word", marginBottom: 8,
                  alignSelf: m.sender === "admin" ? "flex-start" : "flex-end",
                  background: m.sender === "admin" ? "var(--accent-subtle)" : "var(--bg-tertiary)",
                  border: "1px solid var(--border)", color: "var(--text-primary)",
                }}>
                  <div style={{ fontSize: 10, color: "var(--text-tertiary)", marginBottom: 3 }}>
                    {m.sender === "admin" ? "الدعم (أنت)" : ticket.user_name || "المستخدم"} · {new Date(m.ts).toLocaleString("ar-SA", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                  </div>
                  {m.body}
                </div>
              ))}
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!reply.trim()) return;
                const d = await ticketAction({ ticketId: ticket.id, body: reply });
                if (d.ticket) { setTicket(d.ticket); setReply(""); load(); }
              }}
              style={{ display: "flex", gap: 8, marginTop: 12 }}
            >
              <input
                style={{ flex: 1, padding: "10px 13px", background: "var(--bg-tertiary)", border: "1px solid var(--border)", borderRadius: 10, color: "var(--text-primary)", fontSize: 13, fontFamily: "inherit", outline: "none" }}
                value={reply} onChange={(e) => setReply(e.target.value)} placeholder="اكتب ردك…"
              />
              <button className="btn btn-primary btn-sm" disabled={!reply.trim()}>رد</button>
            </form>
          </div>
        </div>
      )}

      {ledger && (
        <div
          onClick={() => setLedger(null)}
          style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", zIndex: 6000, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}
        >
          <div
            className="glass-panel"
            onClick={(e) => e.stopPropagation()}
            style={{ width: "100%", maxWidth: 560, maxHeight: "70vh", overflowY: "auto", borderRadius: 14, padding: 20 }}
          >
            <h3 style={{ marginBottom: 12 }}>سجل العمليات — <span dir="ltr" style={{ fontSize: 13, color: "var(--text-tertiary)" }}>{ledger.email}</span></h3>

            {ledger.usage && (
              <div style={{ marginBottom: 16 }}>
                <div style={{ display: "flex", gap: 18, flexWrap: "wrap", padding: "12px 14px", borderRadius: 12, background: "var(--bg-tertiary)", border: "1px solid var(--border)", marginBottom: 12 }}>
                  <div><div style={{ fontSize: 18, fontWeight: 800, color: "var(--text-primary)" }}>{ledger.usage.creditsSpent}</div><div style={S.cardLbl}>كردت مستهلك (كلي)</div></div>
                  <div><div style={{ fontSize: 18, fontWeight: 800, color: "var(--text-primary)" }} dir="ltr">{usd(ledger.usage.creditValueUsd)}</div><div style={S.cardLbl}>قيمة الكردت</div></div>
                  <div><div style={{ fontSize: 18, fontWeight: 800, color: "var(--warning)" }} dir="ltr">≈ {usd(ledger.usage.estCostUsd)}</div><div style={S.cardLbl}>تكلفة تقديرية (COGS)</div></div>
                  {ledger.usage.videoCount > 0 && (
                    <div><div style={{ fontSize: 18, fontWeight: 800, color: "var(--text-primary)" }}>{ledger.usage.videoCount}</div><div style={S.cardLbl}>فيديو معالَج</div></div>
                  )}
                </div>
                {ledger.usage.byAction.length > 0 && (
                  <table style={S.table}>
                    <thead>
                      <tr>
                        <th style={{ ...S.th, padding: "6px 8px" }}>العملية</th>
                        <th style={{ ...S.th, padding: "6px 8px" }}>مرات</th>
                        <th style={{ ...S.th, padding: "6px 8px" }}>كردت</th>
                        <th style={{ ...S.th, padding: "6px 8px" }}>تكلفة ≈</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ledger.usage.byAction.map((a, i) => (
                        <tr key={i}>
                          <td style={{ ...S.td, padding: "6px 8px", color: "var(--text-primary)" }}>{ACTION_LABEL[a.action] || a.action}</td>
                          <td style={{ ...S.td, padding: "6px 8px" }}>{a.count}</td>
                          <td style={{ ...S.td, padding: "6px 8px" }} dir="ltr">{a.credits || "—"}</td>
                          <td style={{ ...S.td, padding: "6px 8px", color: "var(--warning)" }} dir="ltr">≈ {usd(a.estCostUsd)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                <div style={{ fontSize: 11, color: "var(--text-tertiary)", marginTop: 8, lineHeight: 1.6 }}>
                  التكلفة تقديرية (COGS تقريبي، النظام ما يسجّل توكنات فعلية). آخر ١٠٠ عملية بالسجل تحت:
                </div>
              </div>
            )}

            {ledger.rows.length === 0 && <p style={{ color: "var(--text-tertiary)", fontSize: 13 }}>ما فيه عمليات بعد.</p>}
            <table style={S.table}>
              <tbody>
                {ledger.rows.map((r, i) => (
                  <tr key={i}>
                    <td style={S.td}>{new Date(r.ts).toLocaleString("ar-SA", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</td>
                    <td style={S.td}>{r.action}</td>
                    <td style={{ ...S.td, color: r.amount < 0 ? "var(--error)" : "var(--text-primary)", fontWeight: 700 }} dir="ltr">
                      {r.amount > 0 ? `+${r.amount}` : r.amount}
                    </td>
                    <td style={S.td}>الرصيد: {r.balance}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <button className="btn btn-primary btn-sm" style={{ marginTop: 14 }} onClick={() => setLedger(null)}>إغلاق</button>
          </div>
        </div>
      )}
    </div>
  );
}
