"use client";
import Link from "next/link";
import { useEffect, useState, useCallback } from "react";
import { notify } from "@/lib/notify";

// ═══════════════════════════════════════════════════════════════════════
// بنر "أهم التحديثات" — عدّل المحتوى هنا فقط (أو خلّه null لإخفاء البنر).
// كل ما تغيّر `version` يرجع البنر يظهر لمن أخفاه سابقاً.
// ═══════════════════════════════════════════════════════════════════════
const UPDATES_BANNER = {
  version: "2026-06",
  emoji: "✨",
  title: "أهم التحديثات",
  text: "وحّدنا الكابشن بين المعاينة والرندر · حسّنا جودة لقطات البي رول · صار تقدر ترفع صورك بالسحب داخل الشات.",
  cta: null, // مثال: { label: "اعرف أكثر", href: "/changelog" }
};

const STATUS_LABEL = {
  draft: "مسودة",
  uploading: "جاري الرفع",
  processing: "قيد المعالجة",
  ready: "جاهز",
  rendering: "قيد الرندر",
  done: "مكتمل",
  failed: "فشل",
};

const STATUS_BADGE = {
  draft: "badge-warning",
  uploading: "badge-info",
  processing: "badge-info",
  ready: "badge-success",
  rendering: "badge-info",
  done: "badge-success",
  failed: "badge-error",
};

// قوالب المونتاج — تُعرض فوق ككروت ستايلات (نقطة بداية المشروع) + badge على كل مشروع.
const MODE_META = {
  ai:            { label: "AI كامل",    color: "#ffffff", icon: "✨", desc: "هوك + موشن + بيرول + سبلت — كل الميزات تلقائياً بالذكاء الاصطناعي." },
  "split-broll": { label: "سبلت كامل",  color: "#cbd5e1", icon: "▤",  desc: "كل الفيديو سبلت سكرين (المتكلم + لقطة معبّرة فوقه) من أوله لآخره." },
  "broll-only":  { label: "بيرول كامل", color: "#94a3b8", icon: "▦",  desc: "كل الفيديو لقطات بيرول ملء الشاشة من أوله لآخره." },
  "split-motion": { label: "سبلت موشن", color: "#e2e8f0", icon: "▧", desc: "المتكلم بالنصف السفلي، وفوقه موشن جرافيك متواصل يتصمم بكود مخصص لكل جملة." },
};
const MODE_ORDER = ["ai", "split-broll", "broll-only", "split-motion"];

const STEP_LABEL = [
  "تم الرفع",
  "تحليل الفيديو",
  "تفريغ صوتي",
  "كشف التكرار",
  "بناء المقاطع",
  "كابشن",
  "هدلاين + موشن",
  "بي رول",
  "جاهز للتعديل",
];

function formatBytes(bytes) {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let i = 0;
  while (bytes >= 1024 && i < units.length - 1) {
    bytes /= 1024;
    i++;
  }
  return `${bytes.toFixed(1)} ${units[i]}`;
}

function formatDuration(sec) {
  if (!sec) return "—";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function timeAgo(timestamp) {
  if (!timestamp) return "—";
  const ms = Date.now() - new Date(timestamp).getTime();
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return "الآن";
  const min = Math.floor(sec / 60);
  if (min < 60) return `قبل ${min} د`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `قبل ${hr} س`;
  const d = Math.floor(hr / 24);
  if (d < 30) return `قبل ${d} يوم`;
  const mo = Math.floor(d / 30);
  return `قبل ${mo} شهر`;
}

// ───── معاينة مصغّرة لكل قالب (موك-أب جوال 9:16 يحاكي شكل النمط) ─────
function ModePreview({ mode }) {
  const phone = {
    position: "relative", width: "76px", height: "135px",
    borderRadius: "11px", overflow: "hidden",
    border: "1px solid rgba(255,255,255,0.14)",
    boxShadow: "0 8px 22px rgba(0,0,0,0.45)",
  };
  const cap = { position: "absolute", borderRadius: "3px" };
  if (mode === "split-broll") {
    return (
      <div style={{ ...phone, background: "#16161a" }}>
        <div style={{ position: "absolute", top: 0, left: 0, right: 0, height: "50%", background: "linear-gradient(155deg,#cbd5e1,#64748b)" }} />
        <div style={{ position: "absolute", top: "30%", left: "55%", width: "34%", height: "18%", borderRadius: "50%", background: "rgba(255,255,255,0.22)" }} />
        <div style={{ position: "absolute", bottom: 0, left: 0, right: 0, height: "50%", background: "linear-gradient(160deg,#2c2c34,#161618)" }} />
        <div style={{ position: "absolute", bottom: "20%", left: "34%", width: "32%", height: "20%", borderRadius: "50% 50% 8px 8px", background: "rgba(255,255,255,0.2)" }} />
        <div style={{ ...cap, bottom: "9%", left: "24%", right: "24%", height: "6%", background: "#fff" }} />
      </div>
    );
  }
  if (mode === "broll-only") {
    return (
      <div style={{ ...phone, background: "linear-gradient(155deg,#94a3b8,#334155)" }}>
        <div style={{ position: "absolute", inset: 0, background: "radial-gradient(circle at 62% 34%, rgba(255,255,255,0.22), transparent 55%)" }} />
        <div style={{ position: "absolute", top: "18%", left: "20%", width: "26%", height: "26%", borderRadius: "10px", background: "rgba(255,255,255,0.16)" }} />
        <div style={{ ...cap, bottom: "11%", left: "22%", right: "22%", height: "6%", background: "#fff" }} />
      </div>
    );
  }
  if (mode === "split-motion") {
    // النصف العلوي: لوحة موشن (نص + أشكال متحركة) · السفلي: المتكلم.
    return (
      <div style={{ ...phone, background: "#101014" }}>
        <div style={{ position: "absolute", top: 0, left: 0, right: 0, height: "50%", background: "linear-gradient(150deg,#14151c,#0b0c10)" }} />
        <div style={{ ...cap, top: "12%", left: "18%", right: "18%", height: "9%", background: "#e2e8f0", boxShadow: "0 2px 8px rgba(226,232,240,0.5)" }} />
        <div style={{ ...cap, top: "26%", left: "30%", right: "14%", height: "5%", background: "rgba(226,232,240,0.45)" }} />
        <div style={{ position: "absolute", top: "36%", left: "16%", width: "16%", height: "9%", borderRadius: "50%", border: "2px solid rgba(226,232,240,0.6)" }} />
        <div style={{ position: "absolute", bottom: 0, left: 0, right: 0, height: "50%", background: "linear-gradient(160deg,#2c2c34,#161618)" }} />
        <div style={{ position: "absolute", bottom: "20%", left: "34%", width: "32%", height: "20%", borderRadius: "50% 50% 8px 8px", background: "rgba(255,255,255,0.2)" }} />
        <div style={{ ...cap, bottom: "9%", left: "24%", right: "24%", height: "6%", background: "#fff" }} />
      </div>
    );
  }
  // ai — كل الميزات
  return (
    <div style={{ ...phone, background: "linear-gradient(160deg,#2c2d30,#111215)" }}>
      <div style={{ position: "absolute", inset: 0, background: "linear-gradient(180deg,rgba(255,255,255,0.15),transparent 60%)" }} />
      <div style={{ ...cap, top: "11%", left: "14%", right: "14%", height: "8%", background: "#fff" }} />
      <div style={{ position: "absolute", top: "40%", left: "50%", transform: "translateX(-50%)", width: "42%", height: "13%", background: "#ffffff", borderRadius: "6px", boxShadow: "0 3px 10px rgba(255,255,255,0.4)" }} />
      <div style={{ ...cap, bottom: "12%", left: "24%", right: "24%", height: "6%", background: "#e2e8f0" }} />
    </div>
  );
}

// معاينة مصغّرة لكرت البودكاست — تحوّل أفقي (16:9) → طولي (9:16).
function PodcastPreview() {
  return (
    <div style={{ position: "relative", width: "76px", height: "135px", flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center", borderRadius: "11px", overflow: "hidden", border: "1px solid rgba(255,255,255,0.14)", background: "linear-gradient(160deg,#3a2e12,#181206)", boxShadow: "0 8px 22px rgba(0,0,0,0.45)" }}>
      {/* إطار أفقي صغير فوق */}
      <div style={{ position: "absolute", top: "16%", left: "12%", right: "12%", height: "22%", borderRadius: "4px", background: "linear-gradient(150deg,#f59e0b,#b45309)", opacity: 0.5 }} />
      {/* إطار طولي بارز يقصّ على الوجه */}
      <div style={{ position: "absolute", top: "30%", bottom: "12%", left: "32%", right: "32%", borderRadius: "6px", background: "linear-gradient(160deg,#f59e0b,#92400e)", border: "1.5px solid #fde68a", boxShadow: "0 4px 12px rgba(245,158,11,0.5)" }} />
      <span style={{ position: "absolute", top: "34%", fontSize: "13px" }}>🎙️</span>
      <span style={{ position: "absolute", bottom: "16%", fontSize: "12px", color: "#fff", fontWeight: 800 }}>↓</span>
    </div>
  );
}

// ستايلات شريط الإحصائيات (هوية رمادي/أبيض).
const statCardStyle = {
  background: "var(--bg-secondary)",
  border: "1px solid var(--border)",
  borderRadius: "14px",
  padding: "14px 16px",
};
const statLabelStyle = { fontSize: "12px", color: "var(--text-tertiary)", marginBottom: "6px", fontWeight: 600 };
const statValueStyle = { fontSize: "22px", fontWeight: 800, color: "var(--text-primary)", lineHeight: 1.2 };
const statSubStyle = { fontSize: "12px", fontWeight: 600, color: "var(--text-tertiary)" };
const statBarTrackStyle = { height: "4px", borderRadius: "999px", background: "var(--bg-tertiary)", marginTop: "10px", overflow: "hidden" };
const statBarFillStyle = { height: "100%", borderRadius: "999px", background: "linear-gradient(90deg, var(--accent-dark), var(--accent))" };

export default function ProjectsPage() {
  const [projects, setProjects] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [search, setSearch] = useState("");
  const [deletingId, setDeletingId] = useState(null);
  const [bannerOpen, setBannerOpen] = useState(false);
  const [account, setAccount] = useState(null);
  const [statusFilter, setStatusFilter] = useState("all");
  const [modeFilter, setModeFilter] = useState("all");
  const [sortBy, setSortBy] = useState("newest");
  const [renamingId, setRenamingId] = useState(null);

  const fetchProjects = useCallback(async () => {
    try {
      setLoading(true);
      const res = await fetch("/api/projects");
      const data = await res.json();
      if (data.error) throw new Error(data.error);
      setProjects(data.projects || []);
      setError(null);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchProjects();
  }, [fetchProjects]);

  // بيانات الحساب (الباقة/الكردت/الفيديوهات) لشريط الإحصائيات.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/account");
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled) setAccount(data);
      } catch {}
    })();
    return () => { cancelled = true; };
  }, []);

  // البنر يظهر إلا لو المستخدم أخفى **هذه النسخة** بالضبط.
  useEffect(() => {
    if (!UPDATES_BANNER) return;
    try {
      const dismissed = localStorage.getItem("updates-banner-dismissed");
      setBannerOpen(dismissed !== UPDATES_BANNER.version);
    } catch {
      setBannerOpen(true);
    }
  }, []);

  const dismissBanner = () => {
    setBannerOpen(false);
    try { localStorage.setItem("updates-banner-dismissed", UPDATES_BANNER.version); } catch {}
  };

  const handleDelete = async (id, name) => {
    const okDelete = await notify.confirm({
      title: "حذف المشروع؟",
      message: `«${name}» — ما تقدر ترجّعه بعد الحذف.`,
      confirmText: "احذف", danger: true,
    });
    if (!okDelete) return;
    setDeletingId(id);
    try {
      const res = await fetch(`/api/projects?id=${id}`, { method: "DELETE" });
      const data = await res.json();
      if (data.error) throw new Error(data.error);
      setProjects((prev) => prev.filter((p) => p.id !== id));
    } catch (e) {
      notify.error("تعذّر حذف المشروع. جرّب مرة ثانية.");
      console.error("[projects] delete failed:", e);
    } finally {
      setDeletingId(null);
    }
  };

  const handleRename = async (id, currentName) => {
    const name = await notify.prompt({
      title: "إعادة تسمية المشروع",
      defaultValue: currentName, placeholder: "اسم المشروع",
    });
    if (!name || !name.trim() || name.trim() === currentName) return;
    setRenamingId(id);
    try {
      const res = await fetch("/api/projects", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, name: name.trim() }),
      });
      const data = await res.json();
      if (data.error) throw new Error(data.error);
      setProjects((prev) => prev.map((p) => (p.id === id ? { ...p, fileName: data.fileName } : p)));
    } catch (e) {
      notify.error("تعذّرت إعادة التسمية. جرّب مرة ثانية.");
      console.error("[projects] rename failed:", e);
    } finally {
      setRenamingId(null);
    }
  };

  // بحث عربي ذكي (تطبيع + ترجيح الحقول) — نفس منطق السابق.
  const normalize = (s) => (s || "")
    .toString()
    .toLowerCase()
    .replace(/[ً-ْٰـ]/g, "")
    .replace(/[إأآا]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[^؀-ۿa-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const scoreProject = (p, queryTokens) => {
    if (queryTokens.length === 0) return 1;
    const fields = {
      headline: { text: normalize(p.headline), weight: 6 },
      transcript: { text: normalize(p.transcriptSnippet), weight: 4 },
      fileName: { text: normalize(p.fileName), weight: 2 },
      status: { text: normalize(STATUS_LABEL[p.status] || p.status), weight: 1 },
    };
    let total = 0;
    let hits = 0;
    for (const tok of queryTokens) {
      let tokenScore = 0;
      for (const { text, weight } of Object.values(fields)) {
        if (!text || !tok) continue;
        if (text === tok) tokenScore += weight * 3;
        else if (text.startsWith(tok)) tokenScore += weight * 2;
        else if (text.includes(tok)) tokenScore += weight;
      }
      if (tokenScore > 0) hits++;
      total += tokenScore;
    }
    if (hits === 0) return 0;
    if (queryTokens.length > 1 && hits < queryTokens.length) return 0;
    return total;
  };

  // تجميع الحالات لفلاتر أبسط: جاهز / قيد العمل / مكتمل / فشل.
  const statusGroup = (s) =>
    s === "ready" ? "ready"
    : s === "done" ? "done"
    : s === "failed" ? "failed"
    : "working";

  const STATUS_FILTERS = [
    { id: "all", label: "الكل" },
    { id: "ready", label: "جاهز للتعديل" },
    { id: "working", label: "قيد العمل" },
    { id: "done", label: "مكتمل" },
    { id: "failed", label: "فشل" },
  ];

  const SORTS = [
    { id: "newest", label: "الأحدث" },
    { id: "oldest", label: "الأقدم" },
    { id: "largest", label: "الأكبر حجماً" },
    { id: "longest", label: "الأطول مدة" },
  ];

  const filtered = (() => {
    let list = projects;
    if (statusFilter !== "all") list = list.filter((p) => statusGroup(p.status) === statusFilter);
    if (modeFilter !== "all") list = list.filter((p) => (p.mode || "ai") === modeFilter);

    const q = normalize(search);
    if (q) {
      const tokens = q.split(" ").filter(Boolean);
      return list
        .map((p) => ({ p, score: scoreProject(p, tokens) }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score)
        .map((x) => x.p);
    }

    const sorted = [...list];
    if (sortBy === "oldest") sorted.sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));
    else if (sortBy === "largest") sorted.sort((a, b) => (b.fileSize || 0) - (a.fileSize || 0));
    else if (sortBy === "longest") sorted.sort((a, b) => (b.duration || 0) - (a.duration || 0));
    else sorted.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return sorted;
  })();

  const totalSize = projects.reduce((sum, p) => sum + (p.fileSize || 0), 0);

  // إحصائيات الحساب لشريط اللوحة.
  const sub = account?.subscription;
  const isAdminSub = sub?.plan === "admin";
  const videosLeft = sub && sub.videosQuota != null ? Math.max(0, sub.videosQuota - (sub.videosUsed || 0)) : null;
  const daysLeft = sub?.periodEnd ? Math.max(0, Math.ceil((sub.periodEnd - Date.now()) / 86400_000)) : null;

  return (
    <div className="projects-page" style={{ minHeight: "100vh", padding: "28px 24px 48px", maxWidth: "1280px", margin: "0 auto" }}>

      {/* ───── Header ───── */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "20px", flexWrap: "wrap", gap: "12px" }}>
        <div>
          <h1 style={{ fontSize: "28px", fontWeight: "800", marginBottom: "2px" }}>استوديو المونتاج</h1>
          <p style={{ color: "var(--text-secondary)", fontSize: "13px" }}>
            {projects.length} مشروع · {formatBytes(totalSize)} استهلاك
          </p>
        </div>
        <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
          <input
            type="text"
            placeholder="🔍 ابحث باسم المشروع..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{
              padding: "10px 14px", borderRadius: "10px",
              border: "1px solid var(--border)", background: "var(--bg-secondary)",
              color: "var(--text-primary)", minWidth: "240px", fontSize: "14px",
            }}
          />
          <button onClick={fetchProjects} className="btn btn-secondary" disabled={loading} style={{ padding: "10px 14px" }}>
            {loading ? "⏳" : "↻"} تحديث
          </button>
        </div>
      </div>

      {/* ───── شريط الإحصائيات: الباقة / الفيديوهات / الكردت / المساحة ───── */}
      {sub && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: "12px", marginBottom: "24px" }}>

          <div style={statCardStyle}>
            <div style={statLabelStyle}>🎬 فيديوهات متبقية</div>
            <div style={statValueStyle}>
              {isAdminSub ? "∞" : videosLeft}
              {!isAdminSub && sub.videosQuota != null && (
                <span style={statSubStyle}> من {sub.videosQuota}</span>
              )}
            </div>
            {!isAdminSub && sub.videosQuota > 0 && (
              <div style={statBarTrackStyle}>
                <div style={{ ...statBarFillStyle, width: `${Math.min(100, (videosLeft / sub.videosQuota) * 100)}%` }} />
              </div>
            )}
          </div>

          <div style={statCardStyle}>
            <div style={statLabelStyle}>⚡ رصيد الكردت</div>
            <div style={statValueStyle}>
              {isAdminSub ? "∞" : sub.balance}
              {!isAdminSub && sub.creditsQuota != null && (
                <span style={statSubStyle}> من {sub.creditsQuota}</span>
              )}
            </div>
            {!isAdminSub && sub.creditsQuota > 0 && (
              <div style={statBarTrackStyle}>
                <div style={{ ...statBarFillStyle, width: `${Math.min(100, (sub.balance / sub.creditsQuota) * 100)}%` }} />
              </div>
            )}
          </div>

          <div style={statCardStyle}>
            <div style={statLabelStyle}>💾 المساحة المستخدمة</div>
            <div style={statValueStyle}>{formatBytes(totalSize)}</div>
            <div style={{ ...statSubStyle, marginTop: "6px" }}>{projects.length} مشروع</div>
          </div>

          <div style={statCardStyle}>
            <div style={statLabelStyle}>👤 الباقة</div>
            <div style={statValueStyle}>{sub.planLabel}</div>
            <div style={{ ...statSubStyle, marginTop: "6px" }}>
              {isAdminSub
                ? "صلاحيات كاملة"
                : sub.status !== "active"
                ? <span style={{ color: "var(--warning)" }}>منتهية — جدّد اشتراكك</span>
                : daysLeft != null ? `تتجدد خلال ${daysLeft} يوم` : ""}
            </div>
          </div>
        </div>
      )}

      {/* ───── بنر أهم التحديثات (مكان جاهز — عدّل UPDATES_BANNER فوق) ───── */}
      {UPDATES_BANNER && bannerOpen && (
        <div style={{
          position: "relative", marginBottom: "26px",
          padding: "16px 48px 16px 18px", borderRadius: "16px",
          background: "linear-gradient(120deg, rgba(255,255,255,0.08), rgba(255,255,255,0.03) 60%, transparent)",
          border: "1px solid rgba(255,255,255,0.2)",
          display: "flex", alignItems: "center", gap: "14px",
        }}>
          <div style={{ fontSize: "26px", flexShrink: 0 }}>{UPDATES_BANNER.emoji}</div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: "15px", fontWeight: 800, marginBottom: "2px" }}>{UPDATES_BANNER.title}</div>
            <div style={{ fontSize: "13px", color: "var(--text-secondary)", lineHeight: 1.6 }}>{UPDATES_BANNER.text}</div>
          </div>
          {UPDATES_BANNER.cta && (
            <Link href={UPDATES_BANNER.cta.href} className="btn btn-primary" style={{ padding: "8px 16px", fontSize: "13px", flexShrink: 0 }}>
              {UPDATES_BANNER.cta.label}
            </Link>
          )}
          <button
            onClick={dismissBanner}
            title="إخفاء"
            style={{ position: "absolute", top: "10px", insetInlineEnd: "12px", background: "transparent", border: "none", color: "var(--text-tertiary)", fontSize: "18px", cursor: "pointer", lineHeight: 1 }}
          >✕</button>
        </div>
      )}

      {/* ───── قوالب المونتاج (فوق) — نقطة بداية المشروع ───── */}
      <section style={{ marginBottom: "34px" }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: "10px", marginBottom: "14px" }}>
          <h2 style={{ fontSize: "18px", fontWeight: 800 }}>🎬 قوالب المونتاج</h2>
          <span style={{ fontSize: "13px", color: "var(--text-tertiary)" }}>اختر طريقة وابدأ مشروع جديد</span>
        </div>
        <div style={{ display: "flex", gap: "14px", overflowX: "auto", paddingBottom: "8px", scrollbarWidth: "thin" }}>
          {MODE_ORDER.map((m) => {
            const meta = MODE_META[m];
            return (
              <Link
                key={m}
                href={`/upload?mode=${m}`}
                style={{
                  display: "flex", gap: "14px", alignItems: "center",
                  width: "285px", flexShrink: 0,
                  padding: "14px", borderRadius: "16px", textDecoration: "none",
                  background: "var(--bg-secondary)", border: `1.5px solid ${meta.color}33`,
                  transition: "border-color 0.15s, transform 0.15s, box-shadow 0.15s",
                }}
                onMouseEnter={(e) => { e.currentTarget.style.borderColor = meta.color; e.currentTarget.style.transform = "translateY(-3px)"; e.currentTarget.style.boxShadow = `0 12px 30px ${meta.color}26`; }}
                onMouseLeave={(e) => { e.currentTarget.style.borderColor = `${meta.color}33`; e.currentTarget.style.transform = "translateY(0)"; e.currentTarget.style.boxShadow = "none"; }}
              >
                <ModePreview mode={m} />
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "7px", marginBottom: "6px" }}>
                    <span style={{ width: "30px", height: "30px", borderRadius: "9px", background: `${meta.color}22`, color: meta.color, display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: "16px", flexShrink: 0 }}>{meta.icon}</span>
                    <span style={{ fontSize: "16px", fontWeight: 800, color: "var(--text-primary)" }}>{meta.label}</span>
                  </div>
                  <div style={{ fontSize: "12px", color: "var(--text-secondary)", lineHeight: 1.6 }}>{meta.desc}</div>
                  <div style={{ marginTop: "10px", fontSize: "12.5px", fontWeight: 700, color: meta.color }}>+ ابدأ بهذا القالب ←</div>
                </div>
              </Link>
            );
          })}

          {/* مدخل ميزة البودكاست → شورتات (P1.6) */}
          <Link
            href="/podcast/upload"
            style={{
              display: "flex", gap: "14px", alignItems: "center",
              width: "285px", flexShrink: 0,
              padding: "14px", borderRadius: "16px", textDecoration: "none",
              background: "var(--bg-secondary)", border: "1.5px solid #f59e0b33",
              transition: "border-color 0.15s, transform 0.15s, box-shadow 0.15s",
            }}
            onMouseEnter={(e) => { e.currentTarget.style.borderColor = "#f59e0b"; e.currentTarget.style.transform = "translateY(-3px)"; e.currentTarget.style.boxShadow = "0 12px 30px #f59e0b26"; }}
            onMouseLeave={(e) => { e.currentTarget.style.borderColor = "#f59e0b33"; e.currentTarget.style.transform = "translateY(0)"; e.currentTarget.style.boxShadow = "none"; }}
          >
            <PodcastPreview />
            <div style={{ minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: "7px", marginBottom: "6px" }}>
                <span style={{ width: "30px", height: "30px", borderRadius: "9px", background: "#f59e0b22", color: "#f59e0b", display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: "16px", flexShrink: 0 }}>🎙️</span>
                <span style={{ fontSize: "16px", fontWeight: 800, color: "var(--text-primary)" }}>بودكاست → شورتات</span>
              </div>
              <div style={{ fontSize: "12px", color: "var(--text-secondary)", lineHeight: 1.6 }}>الصق رابط حلقة طويلة — نقترح أقوى ٥ مقاطع ونحوّلها طولية تلاحق المتكلم.</div>
              <div style={{ marginTop: "10px", fontSize: "12.5px", fontWeight: 700, color: "#f59e0b" }}>+ ابدأ من بودكاست ←</div>
            </div>
          </Link>

          {/* مدخل ميزة اللبسنق (صوت + فيديو → lip-sync) */}
          <Link
            href="/lipsync/upload"
            style={{
              display: "flex", gap: "14px", alignItems: "center",
              width: "285px", flexShrink: 0,
              padding: "14px", borderRadius: "16px", textDecoration: "none",
              background: "var(--bg-secondary)", border: "1.5px solid #10b98133",
              transition: "border-color 0.15s, transform 0.15s, box-shadow 0.15s",
            }}
            onMouseEnter={(e) => { e.currentTarget.style.borderColor = "#10b981"; e.currentTarget.style.transform = "translateY(-3px)"; e.currentTarget.style.boxShadow = "0 12px 30px #10b98126"; }}
            onMouseLeave={(e) => { e.currentTarget.style.borderColor = "#10b98133"; e.currentTarget.style.transform = "translateY(0)"; e.currentTarget.style.boxShadow = "none"; }}
          >
            <div style={{ width: "54px", height: "72px", borderRadius: "10px", background: "linear-gradient(135deg,#10b98122,#10b98144)", border: "1px solid #10b98155", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "26px", flexShrink: 0 }}>🗣️</div>
            <div style={{ minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: "7px", marginBottom: "6px" }}>
                <span style={{ width: "30px", height: "30px", borderRadius: "9px", background: "#10b98122", color: "#10b981", display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: "16px", flexShrink: 0 }}>🎤</span>
                <span style={{ fontSize: "16px", fontWeight: 800, color: "var(--text-primary)" }}>لبسنق</span>
              </div>
              <div style={{ fontSize: "12px", color: "var(--text-secondary)", lineHeight: 1.6 }}>سجّل صوتك وارفع فيديو فيه وجهك — نركّب الصوت ونزامن الشفايف، جاهز للمونتاج.</div>
              <div style={{ marginTop: "10px", fontSize: "12.5px", fontWeight: 700, color: "#10b981" }}>+ ابدأ من صوت ←</div>
            </div>
          </Link>
        </div>
      </section>

      {/* ───── مشاريعك (تحت) ───── */}
      <section>
        <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "14px", flexWrap: "wrap" }}>
          <h2 style={{ fontSize: "18px", fontWeight: 800 }}>📁 مشاريعك</h2>
          <span style={{ fontSize: "13px", color: "var(--text-tertiary)" }}>{filtered.length} مشروع</span>

          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", marginInlineStart: "auto", alignItems: "center" }}>
            {STATUS_FILTERS.map((f) => (
              <button
                key={f.id}
                onClick={() => setStatusFilter(f.id)}
                style={{
                  padding: "6px 12px", borderRadius: "999px", fontSize: "12px", fontWeight: 700,
                  cursor: "pointer", transition: "all 0.15s",
                  border: `1px solid ${statusFilter === f.id ? "var(--accent-dark)" : "var(--border)"}`,
                  background: statusFilter === f.id ? "rgba(203,213,225,0.14)" : "transparent",
                  color: statusFilter === f.id ? "var(--text-primary)" : "var(--text-tertiary)",
                }}
              >
                {f.label}
              </button>
            ))}

            <select
              value={modeFilter}
              onChange={(e) => setModeFilter(e.target.value)}
              style={{
                padding: "6px 10px", borderRadius: "999px", fontSize: "12px", fontWeight: 700,
                border: "1px solid var(--border)", background: "var(--bg-secondary)",
                color: modeFilter === "all" ? "var(--text-tertiary)" : "var(--text-primary)", cursor: "pointer",
              }}
              title="فلترة حسب القالب"
            >
              <option value="all">كل القوالب</option>
              {MODE_ORDER.map((m) => (
                <option key={m} value={m}>{MODE_META[m].label}</option>
              ))}
            </select>

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              style={{
                padding: "6px 10px", borderRadius: "999px", fontSize: "12px", fontWeight: 700,
                border: "1px solid var(--border)", background: "var(--bg-secondary)",
                color: "var(--text-secondary)", cursor: "pointer",
              }}
              title="الترتيب"
            >
              {SORTS.map((s) => (
                <option key={s.id} value={s.id}>{s.label}</option>
              ))}
            </select>
          </div>
        </div>

        {error && (
          <div style={{ padding: "16px", background: "rgba(239,68,68,0.1)", border: "1px solid #ef4444", borderRadius: "10px", color: "#ef4444", marginBottom: "16px" }}>
            ⚠ خطأ: {error}
          </div>
        )}

        {loading && projects.length === 0 ? (
          <div style={{ textAlign: "center", padding: "56px 16px", color: "var(--text-secondary)" }}>⏳ جاري التحميل...</div>
        ) : filtered.length === 0 ? (
          <div style={{ textAlign: "center", padding: "64px 16px", border: "1px dashed var(--border)", borderRadius: "16px" }}>
            {search || statusFilter !== "all" || modeFilter !== "all" ? (
              <div style={{ color: "var(--text-secondary)" }}>
                <div style={{ fontSize: "34px", marginBottom: "10px" }}>🔍</div>
                <div>لا توجد نتائج مطابقة{search ? ` لـ "${search}"` : ""}</div>
                <button
                  className="btn btn-ghost"
                  style={{ marginTop: "12px", fontSize: "13px" }}
                  onClick={() => { setSearch(""); setStatusFilter("all"); setModeFilter("all"); }}
                >
                  ✕ امسح الفلاتر
                </button>
              </div>
            ) : (
              <div>
                <div style={{ fontSize: "40px", marginBottom: "12px" }}>🎬</div>
                <div style={{ fontSize: "17px", fontWeight: 800, color: "var(--text-primary)", marginBottom: "6px" }}>ابدأ أول مشروع لك</div>
                <div style={{ fontSize: "13px", color: "var(--text-secondary)", marginBottom: "18px", lineHeight: 1.7 }}>
                  ارفع فيديو متحدّث وخلّ الذكاء الاصطناعي يقصّه ويضيف الكابشن والموشن والبي رول تلقائياً.
                </div>
                <Link href="/upload?mode=ai" className="btn btn-primary" style={{ padding: "10px 24px", fontSize: "14px" }}>
                  ✨ ابدأ بقالب AI كامل
                </Link>
              </div>
            )}
          </div>
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(290px, 1fr))", gap: "16px" }}>
            {filtered.map((p) => {
              const stepLabel = p.status === "ready" ? "جاهز للتعديل" : (STEP_LABEL[p.currentStep] || `الخطوة ${p.currentStep}`);
              const badgeClass = STATUS_BADGE[p.status] || "badge-warning";
              const statusText = STATUS_LABEL[p.status] || p.status;
              const isPortrait = p.height > p.width;
              const aspect = isPortrait ? "9:16" : p.height === p.width ? "1:1" : "16:9";
              const modeMeta = MODE_META[p.mode] || MODE_META.ai;
              const thumbSrc = p.hasFinal
                ? `/api/video?id=${p.id}&type=file&filename=final_output.mp4#t=0.5`
                : p.hasInput ? `/api/video?id=${p.id}&type=file&filename=input.mp4#t=0.5` : null;

              return (
                <div
                  key={p.id}
                  style={{
                    background: "var(--bg-secondary)", border: "1px solid var(--border)",
                    borderRadius: "14px", padding: "16px",
                    display: "flex", flexDirection: "column", gap: "12px",
                    transition: "transform 0.15s, border-color 0.15s",
                  }}
                  onMouseEnter={(e) => { e.currentTarget.style.borderColor = "var(--accent)"; e.currentTarget.style.transform = "translateY(-2px)"; }}
                  onMouseLeave={(e) => { e.currentTarget.style.borderColor = "var(--border)"; e.currentTarget.style.transform = "translateY(0)"; }}
                >
                  <div style={{ position: "relative", width: "100%", height: "150px", borderRadius: "10px", overflow: "hidden", background: "#000", display: "flex", alignItems: "center", justifyContent: "center" }}>
                    {thumbSrc ? (
                      <video src={thumbSrc} muted preload="metadata" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                    ) : (
                      <span style={{ fontSize: "34px", opacity: 0.4 }}>🎬</span>
                    )}
                    <span style={{ position: "absolute", top: "8px", insetInlineStart: "8px", fontSize: "10px", fontWeight: 700, padding: "3px 9px", borderRadius: "999px", background: `${modeMeta.color}e6`, color: "#fff" }}>
                      {modeMeta.icon} {modeMeta.label}
                    </span>
                  </div>

                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                    <span className={`badge ${badgeClass}`} style={{ fontSize: "11px" }}>{statusText}</span>
                    <button
                      onClick={() => handleDelete(p.id, p.fileName)}
                      disabled={deletingId === p.id}
                      title="حذف"
                      style={{ background: "transparent", border: "none", color: "var(--text-tertiary)", cursor: "pointer", padding: "4px 8px", borderRadius: "6px", fontSize: "16px" }}
                      onMouseEnter={(e) => { e.currentTarget.style.color = "#ef4444"; e.currentTarget.style.background = "rgba(239,68,68,0.1)"; }}
                      onMouseLeave={(e) => { e.currentTarget.style.color = "var(--text-tertiary)"; e.currentTarget.style.background = "transparent"; }}
                    >
                      {deletingId === p.id ? "⏳" : "🗑️"}
                    </button>
                  </div>

                  <div style={{ display: "flex", alignItems: "flex-start", gap: "6px", minHeight: "42px" }}>
                    <h3 style={{ fontSize: "15px", fontWeight: "600", lineHeight: "1.4", wordBreak: "break-word", flex: 1 }}>
                      🎥 {p.fileName}
                    </h3>
                    <button
                      onClick={() => handleRename(p.id, p.fileName)}
                      disabled={renamingId === p.id}
                      title="إعادة تسمية"
                      style={{ background: "transparent", border: "none", color: "var(--text-tertiary)", cursor: "pointer", padding: "2px 6px", borderRadius: "6px", fontSize: "13px", flexShrink: 0 }}
                      onMouseEnter={(e) => { e.currentTarget.style.color = "var(--text-primary)"; e.currentTarget.style.background = "rgba(255,255,255,0.08)"; }}
                      onMouseLeave={(e) => { e.currentTarget.style.color = "var(--text-tertiary)"; e.currentTarget.style.background = "transparent"; }}
                    >
                      {renamingId === p.id ? "⏳" : "✏️"}
                    </button>
                  </div>

                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px", fontSize: "12px", color: "var(--text-secondary)" }}>
                    <div>⏱ {formatDuration(p.duration)}</div>
                    <div>💾 {formatBytes(p.fileSize)}</div>
                    <div>📐 {aspect}</div>
                    <div>🕒 {timeAgo(p.updatedAt || p.createdAt)}</div>
                  </div>

                  <div style={{ fontSize: "11px", color: "var(--text-tertiary)", padding: "6px 10px", background: "var(--bg-tertiary)", borderRadius: "6px" }}>
                    {stepLabel}
                  </div>

                  <div style={{ display: "flex", gap: "6px", marginTop: "auto" }}>
                    <Link href={`/editor/${p.id}`} className="btn btn-primary" style={{ flex: 1, textAlign: "center", padding: "8px", fontSize: "13px" }}>
                      افتح المحرر
                    </Link>
                    {p.hasFinal && (
                      <a href={`/api/video?id=${p.id}&type=file&filename=final_output.mp4`} download className="btn btn-secondary" style={{ padding: "8px 12px", fontSize: "13px" }} title="تنزيل النهائي">
                        ⬇
                      </a>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Footer link */}
      <div style={{ textAlign: "center", marginTop: "36px", color: "var(--text-tertiary)", fontSize: "12px" }}>
        <Link href="/" style={{ color: "var(--text-secondary)" }}>← الرجوع للرئيسية</Link>
      </div>
    </div>
  );
}
