"use client";
// الدعم الفني — تذاكر المستخدم: إنشاء، متابعة، رد.
import { useCallback, useEffect, useState } from "react";

const S = {
  wrap: { maxWidth: 760, margin: "0 auto", padding: "24px 16px 80px" },
  panel: { borderRadius: 14, padding: 20, marginBottom: 16 },
  input: {
    width: "100%", padding: "11px 13px", background: "var(--bg-tertiary)",
    border: "1px solid var(--border)", borderRadius: 10,
    color: "var(--text-primary)", fontSize: 14, fontFamily: "inherit", outline: "none",
  },
  row: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, padding: "13px 14px", borderRadius: 12, border: "1px solid var(--border)", background: "var(--bg-card)", cursor: "pointer", marginBottom: 8 },
  badge: (open) => ({
    padding: "3px 10px", borderRadius: 999, fontSize: 11, fontWeight: 700,
    background: open ? "var(--accent-subtle)" : "var(--bg-tertiary)",
    color: open ? "var(--text-primary)" : "var(--text-tertiary)",
  }),
  msg: (mine) => ({
    maxWidth: "85%", padding: "10px 14px", borderRadius: 12, fontSize: 14, lineHeight: 1.7,
    whiteSpace: "pre-wrap", wordBreak: "break-word", marginBottom: 8,
    alignSelf: mine ? "flex-start" : "flex-end",
    background: mine ? "var(--bg-tertiary)" : "var(--accent-subtle)",
    color: "var(--text-primary)", border: "1px solid var(--border)",
  }),
  err: { background: "var(--error-bg)", color: "var(--error)", padding: "10px 14px", borderRadius: 10, fontSize: 13, marginBottom: 12 },
};

function fmt(ts) {
  return new Date(ts).toLocaleString("ar-SA", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export default function SupportPage() {
  const [tickets, setTickets] = useState(null);
  const [open, setOpen] = useState(null); // التذكرة المفتوحة { ...ticket, messages }
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [reply, setReply] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const d = await fetch("/api/tickets", { cache: "no-store" }).then((r) => r.json());
      setTickets(d.tickets || []);
    } catch { setTickets([]); }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function openTicket(id) {
    const d = await fetch(`/api/tickets?id=${id}`, { cache: "no-store" }).then((r) => r.json());
    if (d.ticket) { setOpen(d.ticket); setErr(""); }
  }

  async function create(e) {
    e.preventDefault();
    setErr(""); setBusy(true);
    try {
      const r = await fetch("/api/tickets", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subject, body }),
      });
      const d = await r.json();
      if (!r.ok) { setErr(d.error || "تعذّر الإرسال."); return; }
      setSubject(""); setBody("");
      await load();
      await openTicket(d.ticketId);
    } catch { setErr("تعذّر الاتصال — حاول مرة ثانية."); }
    finally { setBusy(false); }
  }

  async function sendReply(e) {
    e.preventDefault();
    if (!reply.trim()) return;
    setBusy(true);
    try {
      const r = await fetch("/api/tickets", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ticketId: open.id, body: reply }),
      });
      const d = await r.json();
      if (r.ok && d.ticket) { setOpen(d.ticket); setReply(""); await load(); }
      else setErr(d.error || "تعذّر الإرسال.");
    } finally { setBusy(false); }
  }

  // عرض محادثة تذكرة
  if (open) {
    return (
      <div style={S.wrap} className="fade-in-up">
        <button className="btn btn-sm" style={{ marginBottom: 14 }} onClick={() => { setOpen(null); load(); }}>
          → كل التذاكر
        </button>
        <div className="glass-panel" style={S.panel}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
            <h2 style={{ fontSize: 18 }}>{open.subject}</h2>
            <span style={S.badge(open.status === "open")}>{open.status === "open" ? "مفتوحة" : "مغلقة"}</span>
          </div>
          <div style={{ fontSize: 11, color: "var(--text-tertiary)", marginBottom: 16 }}>#{open.id} · {fmt(open.created_at)}</div>
          {err && <div style={S.err}>{err}</div>}
          <div style={{ display: "flex", flexDirection: "column" }}>
            {open.messages.map((m, i) => (
              <div key={i} style={S.msg(m.sender === "user")}>
                <div style={{ fontSize: 10, color: "var(--text-tertiary)", marginBottom: 4 }}>
                  {m.sender === "user" ? "أنت" : "فريق الدعم"} · {fmt(m.ts)}
                </div>
                {m.body}
              </div>
            ))}
          </div>
          <form onSubmit={sendReply} style={{ display: "flex", gap: 8, marginTop: 14 }}>
            <input
              style={S.input} value={reply} onChange={(e) => setReply(e.target.value)}
              placeholder="اكتب ردك…"
            />
            <button className="btn btn-primary" disabled={busy || !reply.trim()}>إرسال</button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div style={S.wrap} className="fade-in-up">
      <h1 style={{ fontSize: 24, fontWeight: 800 }}>الدعم الفني</h1>
      <p style={{ color: "var(--text-tertiary)", fontSize: 13, margin: "4px 0 20px" }}>
        عندك مشكلة أو اقتراح؟ افتح تذكرة وبنرد عليك هنا.
      </p>

      <div className="glass-panel" style={S.panel}>
        <h3 style={{ fontSize: 15, marginBottom: 12 }}>تذكرة جديدة</h3>
        {err && <div style={S.err}>{err}</div>}
        <form onSubmit={create}>
          <input
            style={{ ...S.input, marginBottom: 10 }} value={subject} maxLength={200}
            onChange={(e) => setSubject(e.target.value)} placeholder="عنوان المشكلة" required
          />
          <textarea
            style={{ ...S.input, minHeight: 100, resize: "vertical" }} value={body} maxLength={5000}
            onChange={(e) => setBody(e.target.value)} placeholder="اشرح المشكلة أو الاقتراح بالتفصيل…" required
          />
          <button className="btn btn-primary" style={{ marginTop: 10 }} disabled={busy}>
            {busy ? "لحظة…" : "إرسال التذكرة"}
          </button>
        </form>
      </div>

      <h3 style={{ fontSize: 15, margin: "22px 0 10px" }}>تذاكرك</h3>
      {tickets === null && <p style={{ color: "var(--text-tertiary)", fontSize: 13 }}>جارٍ التحميل…</p>}
      {tickets?.length === 0 && <p style={{ color: "var(--text-tertiary)", fontSize: 13 }}>ما فيه تذاكر بعد.</p>}
      {tickets?.map((t) => (
        <div key={t.id} style={S.row} onClick={() => openTicket(t.id)} className="mac-hover">
          <div>
            <div style={{ color: "var(--text-primary)", fontWeight: 600, fontSize: 14 }}>{t.subject}</div>
            <div style={{ fontSize: 11, color: "var(--text-tertiary)", marginTop: 2 }}>
              {t.msg_count} رسالة · آخر تحديث {fmt(t.updated_at)}
            </div>
          </div>
          <span style={S.badge(t.status === "open")}>{t.status === "open" ? "مفتوحة" : "مغلقة"}</span>
        </div>
      ))}
    </div>
  );
}
