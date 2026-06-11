"use client";
import { memo } from "react";

// م١٠: إعادة تنظيم التابات + م١٢: إضافة تبويب «الهوك» (افتتاحية الفيديو).
const ICONS = [
  { id: "transcript", icon: "📝", label: "التفريغ والقص" },
  { id: "media", icon: "🎬", label: "اللقطات والميديا" },
  { id: "hook", icon: "🪝", label: "الهوك" },
  { id: "effects", icon: "✨", label: "الصوت والتأثيرات" },
  { id: "settings", icon: "⚙️", label: "الإعدادات" },
  { id: "export", icon: "📤", label: "تصدير" },
];

function IconBar({ activePanel, setActivePanel }) {
  return (
    <div className="icon-bar">
      {ICONS.map((item) => (
        <button
          key={item.id}
          className={`icon-bar-btn ${activePanel === item.id ? "active" : ""}`}
          onClick={() => setActivePanel(activePanel === item.id ? null : item.id)}
          title={item.label}
        >
          <span className="icon-bar-icon">{item.icon}</span>
          <span className="icon-bar-label">{item.label}</span>
        </button>
      ))}
    </div>
  );
}

export default memo(IconBar);
