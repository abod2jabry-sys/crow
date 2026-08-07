"use client";
// HUD الكردت — ظاهر بكل الصفحات:
//   ١) شارة رصيد ثابتة فوق يمين (RTL) تتحدث لحظياً عبر حدث credits:changed.
//   ٢) تلميح عائم لأي عنصر عليه data-credit-cost — "سيكلفك N كردت"
//      (+ data-credit-note لنص إضافي مثل «لكل دقيقة صوت»).
// هوية المحرّر: رمادي/أبيض، الأكسنت #cbd5e1 — بلا أزرق/أخضر.
import { useEffect, useRef, useState } from "react";
import { getCredits } from "@/lib/credits-client";

export default function CreditsHud() {
  const [balance, setBalance] = useState(null);
  const [tip, setTip] = useState(null); // { x, y, cost, note }
  const hideTimer = useRef(null);

  useEffect(() => {
    let alive = true;
    getCredits().then((b) => { if (alive && b != null) setBalance(b); });
    const onChange = (e) => { if (e.detail?.balance != null) setBalance(e.detail.balance); };
    const onFocus = () => getCredits().then((b) => { if (alive && b != null) setBalance(b); });
    window.addEventListener("credits:changed", onChange);
    window.addEventListener("focus", onFocus);
    return () => { alive = false; window.removeEventListener("credits:changed", onChange); window.removeEventListener("focus", onFocus); };
  }, []);

  // تلميح التكلفة — مستمع مفوَّض واحد يغطي أي زر حالي أو مستقبلي.
  useEffect(() => {
    const onOver = (e) => {
      const el = e.target?.closest?.("[data-credit-cost]");
      if (!el) return;
      clearTimeout(hideTimer.current);
      const r = el.getBoundingClientRect();
      setTip({
        x: Math.min(window.innerWidth - 10, Math.max(10, r.left + r.width / 2)),
        y: r.top,
        cost: el.getAttribute("data-credit-cost"),
        note: el.getAttribute("data-credit-note") || "",
      });
    };
    const onOut = (e) => {
      const el = e.target?.closest?.("[data-credit-cost]");
      if (!el) return;
      hideTimer.current = setTimeout(() => setTip(null), 80);
    };
    document.addEventListener("mouseover", onOver, true);
    document.addEventListener("mouseout", onOut, true);
    return () => { document.removeEventListener("mouseover", onOver, true); document.removeEventListener("mouseout", onOut, true); };
  }, []);

  return (
    <>
      <div
        title="رصيد الكردت — للإضافات الذكية"
        style={{
          position: "fixed", top: "72px", right: "16px", zIndex: 5000,
          display: "flex", alignItems: "center", gap: "7px",
          padding: "7px 13px", borderRadius: "999px",
          background: "rgba(16,16,18,0.92)", backdropFilter: "blur(8px)",
          border: "1px solid rgba(203,213,225,0.35)",
          color: "#e5e7eb", fontSize: "13px", fontWeight: 700,
          boxShadow: "0 6px 22px rgba(0,0,0,0.45)", pointerEvents: "auto",
          direction: "rtl", userSelect: "none",
        }}
      >
        <span style={{ color: "#cbd5e1", fontSize: "14px", lineHeight: 1 }}>⚡</span>
        <span>{balance == null ? "…" : balance.toLocaleString("ar-EG")}</span>
        <span style={{ color: "#9ca3af", fontWeight: 500 }}>كردت</span>
      </div>

      {tip && (
        <div
          style={{
            position: "fixed", left: tip.x, top: tip.y - 10, zIndex: 6000,
            transform: "translate(-50%, -100%)",
            background: "rgba(16,16,18,0.96)", border: "1px solid rgba(203,213,225,0.4)",
            borderRadius: "9px", padding: "7px 12px",
            color: "#e5e7eb", fontSize: "12px", fontWeight: 600, whiteSpace: "nowrap",
            boxShadow: "0 8px 26px rgba(0,0,0,0.55)", pointerEvents: "none", direction: "rtl",
          }}
        >
          سيكلفك <span style={{ color: "#cbd5e1", fontWeight: 800 }}>{tip.cost}</span> كردت{tip.note ? ` ${tip.note}` : ""}
        </div>
      )}
    </>
  );
}
