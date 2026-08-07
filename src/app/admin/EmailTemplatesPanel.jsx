"use client";
// قسم «رسائل الإيميل» في لوحة الإدارة — تحرير نص الرسائل التلقائية بلا كود.
// النص عادي (لا HTML) والهيكل يُركَّب في src/lib/email.js، فأي تعديل هنا آمن.
import { useCallback, useEffect, useState } from "react";
import { notify } from "@/lib/notify";

const S = {
  wrap: { marginTop: 34 },
  h2: { fontSize: 18, fontWeight: 800, margin: "0 0 12px" },
  note: { fontSize: 12.5, lineHeight: 1.8, color: "var(--text-tertiary)", marginBottom: 14 },
  card: { padding: "16px 18px", borderRadius: 14, background: "var(--bg-card)", border: "1px solid var(--border)", marginBottom: 12 },
  head: { display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 12 },
  title: { fontSize: 14.5, fontWeight: 700, color: "var(--text-primary)" },
  label: { display: "block", fontSize: 11.5, color: "var(--text-tertiary)", margin: "10px 0 5px", fontWeight: 600 },
  input: { width: "100%", padding: "8px 11px", borderRadius: 9, border: "1px solid var(--border)", background: "var(--bg-tertiary)", color: "var(--text-primary)", fontSize: 13, fontFamily: "inherit" },
  area: { width: "100%", minHeight: 210, padding: "10px 12px", borderRadius: 9, border: "1px solid var(--border)", background: "var(--bg-tertiary)", color: "var(--text-primary)", fontSize: 13, lineHeight: 1.9, fontFamily: "inherit", resize: "vertical" },
  row: { display: "flex", gap: 10, flexWrap: "wrap" },
  col: { flex: "1 1 200px", minWidth: 0 },
  actions: { display: "flex", gap: 8, marginTop: 14, flexWrap: "wrap", alignItems: "center" },
  btn: { padding: "6px 13px", borderRadius: 8, border: "1px solid var(--border)", background: "var(--bg-tertiary)", color: "var(--text-secondary)", cursor: "pointer", fontSize: 12, fontFamily: "inherit", fontWeight: 600 },
  btnMain: { padding: "6px 15px", borderRadius: 8, border: "1px solid #cbd5e1", background: "#cbd5e1", color: "#0e0e10", cursor: "pointer", fontSize: 12, fontFamily: "inherit", fontWeight: 700 },
  chip: { padding: "2px 8px", borderRadius: 999, fontSize: 10.5, fontWeight: 700, border: "1px solid var(--border)", background: "var(--bg-tertiary)", color: "var(--text-secondary)", cursor: "pointer", fontFamily: "inherit", direction: "ltr" },
  warn: { padding: "9px 12px", borderRadius: 10, fontSize: 12.5, lineHeight: 1.7, background: "rgba(251,191,36,0.08)", border: "1px solid rgba(251,191,36,0.3)", color: "var(--text-secondary)", marginBottom: 14 },
};

export default function EmailTemplatesPanel() {
  const [state, setState] = useState(null);   // { templates, vars, configured, from }
  const [drafts, setDrafts] = useState({});   // key → مسودّة قيد التحرير
  const [busy, setBusy] = useState("");
  const [openKey, setOpenKey] = useState(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/admin/email-templates", { cache: "no-store" });
      const d = await r.json();
      if (!r.ok) return;
      setState(d);
      const next = {};
      for (const t of d.templates) next[t.key] = { ...t };
      setDrafts(next);
    } catch {}
  }, []);

  useEffect(() => { load(); }, [load]);

  const set = (key, patch) => setDrafts((p) => ({ ...p, [key]: { ...p[key], ...patch } }));

  async function post(key, op, extra = {}) {
    setBusy(`${key}:${op}`);
    try {
      const r = await fetch("/api/admin/email-templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key, op, ...extra }),
      });
      const d = await r.json();
      if (!r.ok) { notify.error(d.error || "تعذّرت العملية."); return null; }
      return d;
    } catch {
      notify.error("تعذّر الاتصال بالخادم.");
      return null;
    } finally {
      setBusy("");
    }
  }

  async function save(key) {
    const d = drafts[key];
    const res = await post(key, "save", {
      subject: d.subject, body: d.body, ctaText: d.ctaText, ctaPath: d.ctaPath, enabled: d.enabled,
    });
    if (res) { notify.success("تم حفظ الرسالة."); set(key, { ...res.template }); }
  }

  async function reset(key) {
    const yes = await notify.confirm({
      title: "إرجاع الرسالة لنصّها الأصلي؟",
      message: "تعديلاتك على هذه الرسالة رح تنحذف.",
      confirmText: "أرجِعها", danger: true,
    });
    if (!yes) return;
    const res = await post(key, "reset");
    if (res) { notify.success("رجعت للنص الأصلي."); set(key, { ...res.template }); }
  }

  async function test(key) {
    const res = await post(key, "test");
    if (res) notify.success(`أُرسلت نسخة تجريبية إلى ${res.sentTo}`);
  }

  // إدراج متغيّر عند مؤشر الكتابة داخل نص الرسالة.
  function insertVar(key, varKey) {
    const el = document.getElementById(`tpl-body-${key}`);
    const token = `{{${varKey}}}`;
    if (!el) { set(key, { body: (drafts[key]?.body || "") + token }); return; }
    const { selectionStart: a, selectionEnd: b, value } = el;
    const next = value.slice(0, a) + token + value.slice(b);
    set(key, { body: next });
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(a + token.length, a + token.length); });
  }

  if (!state) return null;

  return (
    <div style={S.wrap}>
      <h2 style={S.h2}>📧 رسائل الإيميل التلقائية</h2>
      <p style={S.note}>
        هذي الرسائل تُرسل تلقائياً. عدّل نصّها هنا بلا أي كود — الأسطر تُحفظ كما هي،
        و{"{{"}المتغيّرات{"}}"} تنستبدل ببيانات المستخدم وقت الإرسال.
      </p>

      {!state.configured && (
        <div style={S.warn}>
          ⚠️ ما فيه <b dir="ltr">RESEND_API_KEY</b> في <span dir="ltr">.env.local</span> — الرسائل ما راح توصل لأحد.
          أضِف المفتاح ووثّق دومينك في Resend، وإلا الإيميلات تطلع من عنوان تجريبي وتروح للسبام.
        </div>
      )}

      {state.templates.map((t) => {
        const d = drafts[t.key] || t;
        const isOpen = openKey === t.key;
        return (
          <div key={t.key} style={S.card}>
            <div style={S.head}>
              <button style={S.btn} onClick={() => setOpenKey(isOpen ? null : t.key)}>
                {isOpen ? "▾" : "▸"}
              </button>
              <span style={S.title}>{t.label}</span>
              {d.customized && <span style={{ ...S.chip, cursor: "default" }}>معدّلة</span>}
              <label style={{ marginInlineStart: "auto", display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--text-secondary)", cursor: "pointer" }}>
                <input type="checkbox" checked={!!d.enabled} onChange={(e) => set(t.key, { enabled: e.target.checked })} />
                مفعّلة
              </label>
            </div>

            {isOpen && (
              <>
                <label style={S.label}>عنوان الرسالة (Subject)</label>
                <input style={S.input} value={d.subject} onChange={(e) => set(t.key, { subject: e.target.value })} />

                <label style={S.label}>نص الرسالة</label>
                <textarea id={`tpl-body-${t.key}`} style={S.area} value={d.body} onChange={(e) => set(t.key, { body: e.target.value })} />

                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8, alignItems: "center" }}>
                  <span style={{ fontSize: 11.5, color: "var(--text-tertiary)" }}>أدرج متغيّر:</span>
                  {state.vars.map((v) => (
                    <button key={v.key} style={S.chip} title={v.label} onClick={() => insertVar(t.key, v.key)}>
                      {`{{${v.key}}}`}
                    </button>
                  ))}
                </div>

                <div style={{ ...S.row, marginTop: 6 }}>
                  <div style={S.col}>
                    <label style={S.label}>نص الزر (اتركه فاضي = بلا زر)</label>
                    <input style={S.input} value={d.ctaText} onChange={(e) => set(t.key, { ctaText: e.target.value })} />
                  </div>
                  <div style={S.col}>
                    <label style={S.label}>مسار الزر داخل الموقع</label>
                    <input style={{ ...S.input, direction: "ltr", textAlign: "left" }} value={d.ctaPath} placeholder="/upload" onChange={(e) => set(t.key, { ctaPath: e.target.value })} />
                  </div>
                </div>

                <div style={S.actions}>
                  <button style={S.btnMain} disabled={busy.startsWith(t.key)} onClick={() => save(t.key)}>
                    {busy === `${t.key}:save` ? "جاري الحفظ…" : "احفظ"}
                  </button>
                  <button style={S.btn} disabled={busy.startsWith(t.key)} onClick={() => test(t.key)}>
                    {busy === `${t.key}:test` ? "جاري الإرسال…" : "أرسل تجربة لإيميلي"}
                  </button>
                  <button style={S.btn} disabled={busy.startsWith(t.key)} onClick={() => reset(t.key)}>
                    أرجِع النص الأصلي
                  </button>
                  <span style={{ fontSize: 11, color: "var(--text-tertiary)", marginInlineStart: "auto", direction: "ltr" }}>
                    من: {state.from}
                  </span>
                </div>
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}
