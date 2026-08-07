"use client";
import { memo } from "react";
import { useEditorLang } from "@/lib/editor-i18n";

// شريط التبويبات: **أيقونة فوق + اسم إنجليزي تحت**، والشرح العربي في التلميح
// عند مرور الماوس فقط (طلب المستخدم) — فيبقى الشريط نظيفاً بلا ازدحام نص.
//
// الأيقونات SVG خطّية بلا لون خاص (currentColor) — لا إيموجي ملوّن: الإيموجي
// كان يعطي انطباع «موقع عادي» لا أداة احترافية، والخط الأحادي يأخذ لون الحالة
// (رمادي عادي / أبيض مضيء عند التفعيل) فيتماشى مع هوية المحرّر.
const S = { fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round" };

const ICONS = {
  // نص/تفريغ — أسطر كتابة
  transcript: (<svg viewBox="0 0 24 24" {...S}><path d="M4 6h16" /><path d="M4 11h16" /><path d="M4 16h9" /></svg>),
  // ميديا — شريط فيلم
  media: (<svg viewBox="0 0 24 24" {...S}><rect x="2.5" y="4.5" width="19" height="15" rx="2.5" /><path d="M7 4.5v15M17 4.5v15M2.5 12h19" /></svg>),
  // موشن — موجة حركة
  motion: (<svg viewBox="0 0 24 24" {...S}><path d="M2.5 12h4l3-7.5 4.5 15 3-7.5h4.5" /></svg>),
  // هوك — صنّارة
  hook: (<svg viewBox="0 0 24 24" {...S}><path d="M15 3.5v9a5 5 0 0 1-10 0V11" /><circle cx="15" cy="20.5" r="1.6" /><path d="M15 12.5v6.4" /></svg>),
  // إعدادات — مسطّرات
  settings: (<svg viewBox="0 0 24 24" {...S}><path d="M5 21V14M5 10V3M12 21v-9M12 8V3M19 21v-5M19 12V3" /><path d="M2.5 14h5M9.5 8h5M16.5 16h5" /></svg>),
  // تصدير — سهم خارج
  export: (<svg viewBox="0 0 24 24" {...S}><path d="M12 15.5V3.5" /><path d="M8 7.5l4-4 4 4" /><path d="M4 14v4.5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V14" /></svg>),
};

const TABS = [
  { id: "transcript", label: "Transcript" },
  { id: "media",      label: "Media" },
  { id: "motion",     label: "Motion" },
  { id: "hook",       label: "Hook" },
  // دُمج تبويب «الصوت والتأثيرات» داخل «الإعدادات» (تبويب واحد لكل الخانات).
  { id: "settings",   label: "Settings" },
  { id: "export",     label: "Export" },
];

function IconBar({ activePanel, setActivePanel }) {
  const { t, lang, toggle } = useEditorLang();
  return (
    <div className="icon-bar">
      {/* مبدّل اللغة — نفس مفتاح تفضيل الهبوط (lang_pref)، فالاختيار واحد
          عبر الموقع كلّه ولا يُسأل المستخدم مرّتين. */}
      <button
        className="lang-toggle"
        onClick={toggle}
        title={lang === "ar" ? "Switch interface to English" : "حوّل الواجهة للعربي"}
      >
        {lang === "ar" ? "EN" : "ع"}
      </button>
      {TABS.map((item) => (
        <button
          key={item.id}
          className={`icon-bar-btn ${activePanel === item.id ? "active" : ""}`}
          onClick={() => setActivePanel(activePanel === item.id ? null : item.id)}
          // الشرح العربي هنا فقط — يظهر بالهوفر ولا يزاحم الشريط.
          title={t.tabs[item.id]}
        >
          <span className="icon-bar-glyph">{ICONS[item.id]}</span>
          <span className="icon-bar-label">{item.label}</span>
        </button>
      ))}
    </div>
  );
}

export default memo(IconBar);
