# دليل توليد الموشن باستخدام Remotion — شامل ومفصل
> هذا الدليل مخصص لـ AI يولّد موشن جرافيكس لفيديوهات سوشل ميديا عمودية (1080x1920).
> الهدف: تحويل فكرة نصية إلى كود React/Remotion يُنتج موشن احترافي قابل للرندر.

---

## الفهرس
1. [أساسيات Remotion — الأدوات المتاحة](#1-أساسيات-remotion)
2. [مكتبة الموشنات الجاهزة — 15+ نوع](#2-مكتبة-الموشنات)
3. [قواعد التصميم الإلزامية](#3-قواعد-التصميم)
4. [كيف تفكر إبداعياً — من الجملة للموشن](#4-التفكير-الإبداعي)
5. [أمثلة كود كاملة ومُجرّبة](#5-أمثلة-كود)
6. [أخطاء شائعة وحلولها](#6-أخطاء-شائعة)

---

## 1. أساسيات Remotion — الأدوات المتاحة

### 1.1 الحصول على الفريم الحالي
```tsx
import { useCurrentFrame, useVideoConfig } from "remotion";

const frame = useCurrentFrame();    // رقم الفريم الحالي (يبدأ من 0)
const { fps, width, height } = useVideoConfig();  // 30fps, 1080, 1920
```
- داخل `<Sequence>` الفريم يبدأ من 0 بالنسبة لبداية الـ Sequence
- لتحويل ثواني لفريمات: `Math.round(seconds * fps)`
- لتحويل فريمات لثواني: `frame / fps`

### 1.2 interpolate() — محرك الأنيميشن الأساسي
**يحوّل قيمة من نطاق لنطاق ثاني. هذا أساس كل حركة.**
```tsx
import { interpolate, Easing } from "remotion";

// مثال: opacity يظهر تدريجياً أول 20 فريم
const opacity = interpolate(frame, [0, 20], [0, 1], {
  extrapolateRight: "clamp",   // ما يتجاوز 1
  extrapolateLeft: "clamp",    // ما ينزل تحت 0
});

// مثال: حركة من تحت لفوق أول 75 فريم (2.5 ثانية)
const translateY = interpolate(frame, [0, 75], [60, 0], {
  easing: Easing.out(Easing.exp),
  extrapolateRight: "clamp",
});

// مثال: أكثر من keyframe (يظهر ثم يختفي)
const scale = interpolate(frame, [0, 20, 80, 90], [0, 1, 1, 0], {
  extrapolateRight: "clamp",
});
```

**⚠️ قواعد مهمة:**
- **دائماً** استخدم `extrapolateRight: "clamp"` لمنع القيم من التجاوز
- `inputRange` لازم يكون **تصاعدي** (أرقام أكبر)
- يقبل أي عدد من الـ keyframes (مو بس 2)

### 1.3 interpolateColors() — أنيميشن الألوان
```tsx
import { interpolateColors } from "remotion";

const color = interpolateColors(frame, [0, 30], ["#ffffff", "#c9a04e"]);
// يتحول من أبيض لذهبي خلال 30 فريم
```
يدعم: hex, rgb, rgba, hsl, named colors

### 1.4 spring() — حركة فيزيائية طبيعية
**أفضل من interpolate لما تبي حركة "حية" فيها ارتداد أو مرونة.**
```tsx
import { spring } from "remotion";

const scale = spring({
  frame,
  fps,
  config: {
    damping: 10,      // كل ما زاد = أقل ارتداد (200 = بدون ارتداد)
    stiffness: 100,   // كل ما زاد = أسرع
    mass: 1,          // كل ما قل = أسرع وأخف
    overshootClamping: false,  // true = يوقف عند الهدف بدون تجاوز
  },
  from: 0,            // يبدأ من
  to: 1,              // يوصل لـ
  delay: 0,           // تأخير بالفريمات
  durationInFrames: 40, // يمط الحركة على 40 فريم (اختياري)
});
```

**وصفات Spring جاهزة:**
| الاسم | damping | stiffness | mass | الوصف |
|-------|---------|-----------|------|-------|
| **ناعم** | 200 | 60 | 1 | حركة هادية بدون ارتداد |
| **مرن** | 8 | 200 | 0.5 | ارتداد سريع (زي زر ينضغط) |
| **ثقيل** | 15 | 40 | 2 | حركة بطيئة ومهيبة |
| **نطاط** | 5 | 150 | 0.8 | ارتداد واضح (زي كرة) |
| **حاد** | 80 | 300 | 0.3 | سريع ودقيق |

### 1.5 Easing — منحنيات الحركة
```tsx
import { Easing } from "remotion";
```

**المنحنيات الأساسية:**
| المنحنى | الوصف | متى تستخدمه |
|---------|-------|-------------|
| `Easing.linear` | ثابت السرعة | progress bars, عدادات |
| `Easing.ease` | CSS ease العادي | حركات عامة |
| `Easing.quad` | تسارع خفيف | fade in/out |
| `Easing.cubic` | تسارع متوسط | حركات طبيعية |
| `Easing.exp` | تسارع قوي جداً | **⭐ المعتمد — بداية سريعة ونهاية بطيئة جداً** |
| `Easing.sin` | موجة sin | حركات دائرية |
| `Easing.circle` | دائري | حركات حادة |
| `Easing.back()` | يرجع قبل ما يتقدم | عناصر تنط |
| `Easing.bounce` | ارتداد كرة | عناصر تسقط |
| `Easing.elastic(n)` | مطاطي | عناصر مرنة |
| `Easing.bezier(x1,y1,x2,y2)` | مخصص | أي منحنى تبيه |

**المعدّلات (Modifiers):**
- `Easing.in(curve)` — تسارع (بطيء→سريع)
- `Easing.out(curve)` — تباطؤ (سريع→بطيء) ⭐ **الأكثر استخداماً**
- `Easing.inOut(curve)` — تسارع ثم تباطؤ

**⭐ المعتمد بالسكل: `Easing.out(Easing.exp)` على 2.5 ثانية (75 فريم)**

### 1.6 Sequence — التحكم بالتوقيت
```tsx
import { Sequence } from "remotion";

// يظهر من الفريم 30 ويستمر 90 فريم (3 ثواني)
<Sequence from={30} durationInFrames={90}>
  <MyComponent />
</Sequence>

// يظهر من الفريم 0 بدون حد زمني
<Sequence from={0}>
  <MyComponent />
</Sequence>
```

**ملاحظة مهمة:** `useCurrentFrame()` داخل Sequence يرجع الفريم **بالنسبة لبداية الـ Sequence** (يبدأ من 0)

### 1.7 Series — تسلسل تلقائي
```tsx
import { Series } from "remotion";

<Series>
  <Series.Sequence durationInFrames={90}>
    <SceneA />  {/* 0-90 */}
  </Series.Sequence>
  <Series.Sequence durationInFrames={60}>
    <SceneB />  {/* 90-150 */}
  </Series.Sequence>
  <Series.Sequence durationInFrames={90} offset={-15}>
    <SceneC />  {/* 135-225 (overlap 15 فريم مع B) */}
  </Series.Sequence>
</Series>
```

### 1.8 Audio — إضافة صوت
```tsx
import { Audio, staticFile } from "remotion";

<Audio src={staticFile("hit.wav")} volume={0.4} />
<Audio src={staticFile("whoosh.wav")} volume={0.35} startFrom={10} />
```

### 1.9 Noise — حركة عضوية عشوائية
```tsx
import { noise2D } from "@remotion/noise";

// حركة عشوائية سلسة (مو random حاد)
const wobbleX = noise2D("seed-x", frame * 0.02, 0) * 10;
const wobbleY = noise2D("seed-y", 0, frame * 0.02) * 10;
// الناتج: أرقام بين -10 و 10 تتغير بسلاسة
```
**استخدامات:** اهتزاز خفيف، حركة عائمة، تأثيرات طبيعية

### 1.10 SVG Paths — رسم مسارات متحركة
```tsx
import { evolvePath, getLength, getPointAtLength } from "@remotion/paths";

// رسم خط متحرك (مثل سهم يرسم نفسه)
const progress = interpolate(frame, [0, 60], [0, 1], { extrapolateRight: "clamp" });
const pathStyle = evolvePath(progress, "M 100 500 L 500 500 L 500 200");
// pathStyle.strokeDasharray + pathStyle.strokeDashoffset

// تحريك عنصر على مسار
const point = getPointAtLength(myPath, getLength(myPath) * progress);
// point.x, point.y
```

### 1.11 Transitions — انتقالات بين المشاهد
```tsx
import { TransitionSeries } from "@remotion/transitions";
import { slide } from "@remotion/transitions/slide";
import { fade } from "@remotion/transitions/fade";
import { wipe } from "@remotion/transitions/wipe";
import { springTiming } from "@remotion/transitions";

<TransitionSeries>
  <TransitionSeries.Sequence durationInFrames={60}>
    <SceneA />
  </TransitionSeries.Sequence>
  <TransitionSeries.Transition
    presentation={slide({ direction: "from-left" })}
    timing={springTiming({ config: { damping: 200 } })}
  />
  <TransitionSeries.Sequence durationInFrames={60}>
    <SceneB />
  </TransitionSeries.Sequence>
</TransitionSeries>
```

**الانتقالات المتاحة:**
| النوع | الوصف | الاتجاهات |
|-------|-------|-----------|
| `slide()` | يدفع المشهد القديم | from-left, from-right, from-top, from-bottom |
| `fade()` | يذوب الجديد فوق القديم | — |
| `wipe()` | ينزلق فوق القديم | 8 اتجاهات (شامل الأقطار) |
| `flip()` | يقلب الشاشة | 4 اتجاهات |
| `clockWipe()` | مسح دائري (ساعة) | — |

---

## 2. مكتبة الموشنات — 15+ نوع إبداعي

### الفكرة: كل موشن = كومبوننت React مستقل يستقبل props

**القالب الأساسي لأي موشن:**
```tsx
const MotionName: React.FC<{ /* props */ }> = ({ /* props */ }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  // 1. حساب الأنيميشن
  // 2. return JSX

  return (
    <AbsoluteFill style={{ display: "flex", alignItems: "center", justifyContent: "center" }}>
      {/* المحتوى */}
    </AbsoluteFill>
  );
};
```

### 2.1 CounterMotion — عداد يعد لرقم
**متى؟** إحصائيات، نسب، أرقام مهمة
```
"90% من الناس" → عداد يعد من 0 لـ 90
"مليون مشاهدة" → عداد يعد لـ 1,000,000
```
```tsx
const CounterMotion: React.FC<{
  target: number;       // الرقم النهائي
  suffix: string;       // "%" أو "+" أو "K"
  label: string;        // نص تحت الرقم
  color?: string;       // لون الرقم (افتراضي: ذهبي)
}> = ({ target, suffix, label, color = "#c9a04e" }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const progress = spring({
    frame, fps,
    config: { damping: 80, stiffness: 60 },
    durationInFrames: 70,
  });

  const current = Math.round(progress * target);

  const textY = interpolate(frame, [0, 20], [60, 0], {
    easing: Easing.out(Easing.exp), extrapolateRight: "clamp",
  });

  const labelDelay = 8;
  const labelY = interpolate(frame, [labelDelay, labelDelay + 20], [40, 0], {
    easing: Easing.out(Easing.exp),
    extrapolateLeft: "clamp", extrapolateRight: "clamp",
  });
  const labelOpacity = interpolate(frame, [labelDelay, labelDelay + 12], [0, 1], {
    extrapolateLeft: "clamp", extrapolateRight: "clamp",
  });

  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 20 }}>
      <div style={{
        fontSize: 180, fontWeight: 900, color,
        fontFamily: "IBM Plex Sans Arabic", direction: "rtl",
        transform: `translateY(${textY}px)`,
        textShadow: `0 4px 30px ${color}66`,
      }}>
        {current.toLocaleString("ar-SA")}{suffix}
      </div>
      <div style={{
        fontSize: 60, fontWeight: 700, color: "#fff",
        fontFamily: "IBM Plex Sans Arabic", direction: "rtl",
        transform: `translateY(${labelY}px)`, opacity: labelOpacity,
      }}>
        {label}
      </div>
    </div>
  );
};
```

### 2.2 ScaleMotion — ميزان/مقارنة
**متى؟** مقارنة بين شيئين، أيهما أفضل
```
"القهوة أحسن من الشاي" → كفتين ميزان
"العمل أولى من الراحة" → ميزان يميل
```

### 2.3 WarningMotion — تحذير/إنذار
**متى؟** تحذير، خطر، شيء سلبي
```
"عقلية خطيرة" → دائرة تحذير تومض + نص
"تحذير مهم" → أيقونة إنذار مع وميض
```

### 2.4 ProgressBarMotion — شريط تقدم
**متى؟** نسبة إكمال، مقارنة نسبية
```tsx
const ProgressBarMotion: React.FC<{
  percentage: number;
  label: string;
  barColor?: string;
}> = ({ percentage, label, barColor = "#c9a04e" }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const progress = spring({ frame, fps, config: { damping: 80, stiffness: 40 }, durationInFrames: 60 });
  const width = progress * percentage;

  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 30, width: 800 }}>
      <div style={{ fontSize: 72, fontWeight: 700, color: "#fff", fontFamily: "IBM Plex Sans Arabic", direction: "rtl" }}>
        {label}
      </div>
      <div style={{ width: "100%", height: 40, backgroundColor: "rgba(255,255,255,0.1)", borderRadius: 20, overflow: "hidden" }}>
        <div style={{ width: `${width}%`, height: "100%", backgroundColor: barColor, borderRadius: 20, transition: "none" }} />
      </div>
      <div style={{ fontSize: 100, fontWeight: 900, color: barColor, fontFamily: "IBM Plex Sans Arabic" }}>
        {Math.round(progress * percentage)}%
      </div>
    </div>
  );
};
```

### 2.5 ListMotion — قائمة نقاط متتابعة
**متى؟** خطوات، قائمة أسباب، نصائح
```
"3 خطوات للنجاح" → نقاط تظهر واحدة واحدة
```
```tsx
const ListMotion: React.FC<{
  items: string[];
  icon?: string;
}> = ({ items, icon = "✦" }) => {
  const frame = useCurrentFrame();

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 30, direction: "rtl", maxWidth: 850 }}>
      {items.map((item, i) => {
        const delay = i * 18; // 0.6s بين كل عنصر
        const y = interpolate(frame, [delay, delay + 75], [50, 0], {
          easing: Easing.out(Easing.exp),
          extrapolateLeft: "clamp", extrapolateRight: "clamp",
        });
        const opacity = interpolate(frame, [delay, delay + 15], [0, 1], {
          extrapolateLeft: "clamp", extrapolateRight: "clamp",
        });
        return (
          <div key={i} style={{ display: "flex", alignItems: "center", gap: 20, transform: `translateY(${y}px)`, opacity }}>
            <span style={{ fontSize: 40, color: "#c9a04e" }}>{icon}</span>
            <span style={{ fontSize: 64, fontWeight: 700, color: "#fff", fontFamily: "IBM Plex Sans Arabic" }}>{item}</span>
          </div>
        );
      })}
    </div>
  );
};
```

### 2.6 BigWordMotion — كلمة كبيرة تملأ الشاشة
**متى؟** كلمة مفتاحية واحدة مهمة
```
"لا!" → كلمة "لا" تملأ الشاشة مع ارتداد
"توقف" → كلمة كبيرة مع تأثير ضربة
```

### 2.7 ComparisonMotion — مقارنة جنب جنب
**متى؟** قبل/بعد، صح/غلط، الفرق بين شيئين

**⚠️ قاعدة مهمة — منع النص من النزول تحت:**
- كل جانب (يسار/يمين) يجب أن يكون بـ `flex: 1` + `minWidth: 0` + `overflow: hidden`
- **حد أقصى 4 كلمات** لكل عنصر — إذا أطول اختصره
- استخدم `flexShrink: 0` على العناوين حتى ما تنضغط
- **اختبر دائماً**: إذا عنصر نزل للسطر الثاني → اختصر النص أو صغّر الخط
```tsx
// ⚠️ الهيكل الصحيح — يمنع النزول
<div style={{ display: "flex", gap: 20, width: 950 }}>
  <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", alignItems: "center" }}>
    {/* العنوان + العناصر */}
  </div>
  <div style={{ width: 4, backgroundColor: accentColor }} /> {/* الفاصل */}
  <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", alignItems: "center" }}>
    {/* العنوان + العناصر */}
  </div>
</div>
```

### 2.8 TimelineMotion — خط زمني
**متى؟** مراحل، تطور، تاريخ

### 2.9 QuoteMotion — اقتباس/آية
**متى؟** آية قرآنية، حديث، اقتباس مشهور
```tsx
const QuoteMotion: React.FC<{
  text: string;      // النص الأساسي (بالتشكيل للآيات)
  source: string;    // المصدر "سورة البقرة: 255"
  icon?: string;     // "❝" أو رمز آخر
}> = ({ text, source, icon = "❝" }) => {
  const frame = useCurrentFrame();

  const iconScale = spring({ frame, fps: 30, config: { damping: 8, stiffness: 200 } });
  const textY = interpolate(frame, [10, 85], [50, 0], {
    easing: Easing.out(Easing.exp), extrapolateLeft: "clamp", extrapolateRight: "clamp",
  });
  const textOpacity = interpolate(frame, [10, 25], [0, 1], {
    extrapolateLeft: "clamp", extrapolateRight: "clamp",
  });
  const sourceOpacity = interpolate(frame, [30, 45], [0, 1], {
    extrapolateLeft: "clamp", extrapolateRight: "clamp",
  });

  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 30, maxWidth: 900 }}>
      <div style={{ fontSize: 120, color: "#c9a04e", transform: `scale(${iconScale})`, opacity: iconScale }}>{icon}</div>
      <div style={{
        fontSize: 72, fontWeight: 700, color: "#fff", fontFamily: "IBM Plex Sans Arabic",
        direction: "rtl", textAlign: "center", lineHeight: 1.6,
        transform: `translateY(${textY}px)`, opacity: textOpacity,
      }}>{text}</div>
      <div style={{
        fontSize: 36, color: "#c9a04e", fontFamily: "IBM Plex Sans Arabic",
        direction: "rtl", opacity: sourceOpacity,
      }}>— {source}</div>
    </div>
  );
};
```

### 2.10 GaugeMotion — مؤشر/عداد دائري
**متى؟** نسبة، مستوى خطر، مقياس

### 2.11 PathDrawMotion — سهم/مسار يرسم نفسه
**متى؟** من نقطة A لنقطة B، مسار، خطوة أولى
```
"الخطوة الأولى" → سهم يرسم مسار من نقطة لنقطة
```

### 2.12 FlipCardMotion — بطاقة تنقلب
**متى؟** سر، كشف معلومة، سؤال وجواب

### 2.13 TypewriterMotion — نص يُكتب حرف حرف
**متى؟** رسالة، تعليق مهم، اقتباس

### 2.14 ShakeMotion — اهتزاز عنصر
**متى؟** تأكيد على شيء، رفض، تحذير شديد
```tsx
// اهتزاز باستخدام noise
const shakeX = noise2D("shake", frame * 0.3, 0) * 15;
const shakeY = noise2D("shake", 0, frame * 0.3) * 10;
```

### 2.15 SpotlightMotion — إضاءة/تسليط ضوء
**متى؟** تسليط الضوء على نقطة مهمة

---

## 3. قواعد التصميم الإلزامية

### 3.1 المناطق الآمنة
```
┌─────────────────────────┐
│                         │  0-300px: هدلاين فقط
│    📌 منطقة المحتوى     │  300-1400px: المحتوى الرئيسي
│    (الموشن هنا)         │  ← مركز الشاشة عمودياً
│                         │
│─────────────────────────│
│  ⚠️ ممنوع (كابشن+أزرار) │  1400-1920px: ممنوع
└─────────────────────────┘
```
- **المحتوى لازم يكون متوسط عمودياً**: `display: flex, alignItems: center, justifyContent: center`
- **ممنوع تداخل** بين العناصر

### 3.2 الخلفيات — عشوائية من المرفقات + ألوان متناسقة
- **بدون ترانزشن**: تظهر وتختفي فوراً (opacity: 1 أو 0)
- **⚠️ الخلفيات دائماً من الخلفيات المرفقة** — اختر عشوائياً من الملفات الموجودة بمجلد `خلفيات/`
- **لا تثبّت خلفية واحدة** — كل موشن ممكن يكون له خلفية مختلفة (تنوّع بصري)
- **⚠️ تباين تلقائي — الألوان تتبع الخلفية (إلزامي)**:
  1. اكشف سطوع الخلفية (فاتحة أو داكنة)
  2. اختر الألوان المتناسقة تلقائياً:

  | الخلفية | لون النص الرئيسي | لون الهايلايت | نص فوق الهايلايت | Overlay |
  |---------|-----------------|---------------|-----------------|---------|
  | **داكنة** | `#ffffff` (أبيض) | `#c9a04e` (ذهبي) | `#1a1a1a` (داكن) | `rgba(0,0,0,0.3)` |
  | **فاتحة** | `#1a1a1a` (داكن) | `#c9a04e` (ذهبي) | `#ffffff` (أبيض) | `rgba(255,255,255,0.2)` |

- **كل عناصر الموشن** (نصوص، أيقونات، أشكال، borders) تتبع نفس القواعد — مو بس النص الرئيسي
- **مثال عملي**: خلفية فاتحة → نص العداد `#1a1a1a` + رقم العداد `#c9a04e` + border الصورة `#c9a04e`

### 3.3 أحجام العناصر
- **نصوص**: 100px كحد أدنى — تملأ عرض الشاشة
- **عنوان رئيسي**: 120-180px
- **عنوان فرعي**: 60-72px
- **فيديو/صورة داخل الموشن**: مستطيل أفقي `900x450` أو دائرة `350x350` — مع `border: 4px solid #c9a04e` + **الصورة فوق والنص تحت دائماً**
- **⚠️ لا عناصر صغيرة** — كل شي واضح وبارز على الموبايل

### 3.4 حركة النصوص — القاعدة الذهبية
```tsx
// ⭐ Easing معتمد: Easing.out(Easing.exp) على 75 فريم (2.5 ثانية)
const move = interpolate(frame, [delay, delay + 75], [startPos, 0], {
  easing: Easing.out(Easing.exp),
  extrapolateLeft: "clamp",
  extrapolateRight: "clamp",
});

// الاتجاه حسب الموقع:
// وسط → من تحت لفوق: translateY(40 → 0)
// يمين → من اليمين لليسار: translateX(80 → 0)
// يسار → من اليسار لليمين: translateX(-80 → 0)

// Stagger بين الأسطر: 0.4 ثانية (12 فريم) بين كل سطر
```

**⚠️ ممنوعات:**
- ❌ `scale` كأنيميشن دخول (لا تكبّر العنصر)
- ❌ حركات بطيئة جداً (أكثر من 3 ثواني)
- ❌ حركات كثيرة بنفس الوقت (تشتت الانتباه)

### 3.5 الأشكال الزخرفية — الحركة المستمرة
```tsx
// ⭐ القاعدة: يدخل سريع ثم يكمل نفس الاتجاه ببطء لنهاية الموشن
const shapeMove = interpolate(
  frame,
  [0, Math.round(3.33 * fps)],  // ~100 فريم
  [0, 500],                      // يتحرك 500px
  {
    easing: Easing.out(Easing.exp),
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  }
);
// يبدأ من خارج الفريم — لا يتوقف أبداً
```
- أشكال: **دائرة** أو **مربع مائل (ماسة)** أو **مربع** — شبه شفاف (opacity: 0.15)
- لون: `#c9a04e` (ذهبي)

### 3.6 الألوان المعتمدة
| العنصر | خلفية فاتحة | خلفية داكنة |
|--------|-------------|-------------|
| نص رئيسي | `#1a1a1a` | `#ffffff` |
| هايلايت/تمييز | `#c9a04e` (ذهبي) | `#c9a04e` (ذهبي) |
| نص فوق هايلايت | أبيض | `#1a1a1a` |
| overlay | `rgba(255,255,255,0.2)` | `rgba(0,0,0,0.3)` |

### 3.7 النجوم التزيينية
```tsx
// نجوم ✦ تظهر مع scale + rotate
const starScale = spring({ frame: Math.max(0, frame - delay), fps, config: { damping: 8, stiffness: 200 } });
const starRotate = interpolate(frame, [delay, delay + 40], [0, 360], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
```

### 3.8 مدة الموشن
- تبدأ **0.5 ثانية قبل** أول كلمة مرتبطة
- تنتهي **0.5 ثانية بعد** آخر كلمة مرتبطة
- إذا الموشن فيه أكثر من phase → الخلفية تبقى والنص يتغير

### 3.9 ساوند إفكت مع الموشن
| الحدث | الملف | التوقيت | Volume |
|-------|-------|---------|--------|
| ظهور خلفية الموشن | `whoosh.wav` | 0.7 ثانية **قبل** | 0.35 |
| ظهور كل سطر نص | `hit.wav` | **مع** الظهور | 0.4 |
| مفاجأة/درامي | `burst.mp3` | مع الحدث | 0.5 |

### 3.10 الآيات والأحاديث
- **إلزامي**: ابحث بالإنترنت عن النص الصحيح + التشكيل الكامل
- لا تعتمد على التفريغ الصوتي
- أضف اسم السورة/رقم الآية تحت النص بخط أصغر

---

## 4. التفكير الإبداعي — من الجملة للموشن

### القاعدة الذهبية: "نص على خلفية" ≠ موشن إبداعي

**❌ مرفوض:**
```
"90% من الناس" → نص "90%" على خلفية
```

**✅ مطلوب:**
```
"90% من الناس" → عداد يعد من 0 لـ 90 (CounterMotion)
```

### جدول التحويل — من المعنى للموشن:

| نوع الجملة | المعنى | نوع الموشن |
|------------|--------|-----------|
| إحصائية/رقم | "90%"، "مليون"، "3 مرات" | `CounterMotion` — عداد متحرك |
| مقارنة | "أحسن من"، "الفرق بين" | `ScaleMotion` — ميزان كفتين |
| تحذير | "خطير"، "حذّر"، "احترس" | `WarningMotion` — دائرة إنذار |
| خطوات | "أولاً"، "ثانياً"، "3 خطوات" | `ListMotion` — قائمة متتابعة |
| كلمة مفتاحية | "لا!"، "توقف"، "انتبه" | `BigWordMotion` — كلمة ضخمة |
| نسبة/تقدم | "أكثر من النص"، "شوي" | `ProgressBarMotion` — شريط تقدم |
| اقتباس/آية | آية، حديث، حكمة | `QuoteMotion` — اقتباس مزخرف |
| مسار/رحلة | "من...إلى"، "الطريق" | `PathDrawMotion` — سهم يرسم نفسه |
| سر/كشف | "السر هو"، "الحقيقة" | `FlipCardMotion` — بطاقة تنقلب |
| قبل/بعد | "كان...صار"، "الفرق" | `ComparisonMotion` — جنب جنب |
| تأكيد | "بالضبط"، "هذا هو" | `ShakeMotion` — اهتزاز |
| مرور الوقت | "من 2020 لـ 2024" | `TimelineMotion` — خط زمني |
| رسالة | "تخيل لو..."، "فكّر" | `TypewriterMotion` — كتابة حرف حرف |

### خطوات توليد الموشن:
1. **اقرأ الجملة** — وش المعنى اللي يبي يوصله المتحدث؟
2. **حدد النوع** — من الجدول فوق
3. **صمم الفكرة** — وش العنصر البصري اللي يوصّل المعنى؟
4. **اختر الخلفية** — من مجلد الخلفيات (فاتحة/داكنة حسب المزاج)
5. **ابنِ الكومبوننت** — React component فعلي
6. **أضف الساوند** — whoosh قبل + hit مع النص
7. **اختبر** — تأكد المحتوى متوسط ولا في تداخل

---

## 5. أمثلة كود كاملة ومُجرّبة

### مثال شامل — موشن متعدد المراحل (Phases)
```tsx
const MultiPhaseMotion: React.FC<{
  phases: { text: string; startFrame: number; endFrame: number }[];
  backgroundImage: string;
}> = ({ phases, backgroundImage }) => {
  const frame = useCurrentFrame();

  return (
    <AbsoluteFill>
      {/* الخلفية */}
      <Img src={staticFile(backgroundImage)} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
      <div style={{ position: "absolute", inset: 0, backgroundColor: "rgba(0,0,0,0.4)" }} />

      {/* شكل زخرفي */}
      <FloatingShape type="diamond" color="#c9a04e" startX={-80} startY={400} direction="left-to-right" />

      {/* نجوم */}
      <StarDecor x={120} y={450} delay={5} />
      <StarDecor x={880} y={600} delay={15} />

      {/* المراحل */}
      {phases.map((phase, i) => (
        <Sequence key={i} from={phase.startFrame} durationInFrames={phase.endFrame - phase.startFrame}>
          <AbsoluteFill style={{ display: "flex", alignItems: "center", justifyContent: "center" }}>
            <StaggeredText
              lines={splitToLines(phase.text, 5)}  // max 5 كلمات بالسطر
              position="center"
            />
          </AbsoluteFill>
        </Sequence>
      ))}
    </AbsoluteFill>
  );
};

// مساعد: تقسيم النص لأسطر (max كلمات بالسطر)
function splitToLines(text: string, maxWords: number): string[] {
  const words = text.split(" ");
  const lines: string[] = [];
  for (let i = 0; i < words.length; i += maxWords) {
    lines.push(words.slice(i, i + maxWords).join(" "));
  }
  return lines;
}
```

### مثال — موشن مع فيديو بي رول داخلي
```tsx
<div style={{
  width: 900, height: 450, borderRadius: 20,
  border: "3px solid #c9a04e", overflow: "hidden",
  transform: `translateY(${enterY}px)`,
}}>
  <OffthreadVideo
    src={staticFile("broll.mp4")}
    style={{ width: "100%", height: "100%", objectFit: "cover" }}
  />
</div>
```

---

## 6. عرض الصور والأيقونات داخل الموشن (إلزامي)

### 6.1 القاعدة: إذا الموضوع يحتاج صورة → حمّلها واعرضها

**السيناريو:** المتكلم يتكلم عن تطبيق، منتج، شخصية، مكان، لوقو — أي شي ممكن تجيب له صورة مرتبطة.

**الخطوات:**
1. **ابحث بالإنترنت** عن الصورة/الأيقونة/اللوقو:
   - `"Claude logo PNG transparent"` ← لوقو شفاف
   - `"ChatGPT icon SVG"` ← أيقونة
   - `"coffee beans PNG"` ← صورة منتج
2. **حمّلها** بـ `curl` لمجلد `public/` بمشروع Remotion
3. **اعرضها** داخل **مستطيل أفقي** بالموشن

### 6.2 طريقة العرض — شكلين متاحين

**الترتيب دائماً: الصورة فوق ← النص كله تحت**

#### الشكل 1: مستطيل أفقي (للصور العامة والمنتجات)
```tsx
<div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 40 }}>
  {/* الصورة فوق */}
  <div style={{
    width: 900, height: 450, borderRadius: 20,
    border: "4px solid #c9a04e",
    overflow: "hidden",
    transform: `translateY(${enterY}px)`, opacity: enterOpacity,
  }}>
    <Img src={staticFile("image.png")} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
  </div>
  {/* النص تحت */}
  <div style={{ fontSize: 88, fontWeight: 700, direction: "rtl", textAlign: "center" }}>
    {label}
  </div>
</div>
```

#### الشكل 2: دائرة (للوقوات والأيقونات والبورتريه)
```tsx
<div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 40 }}>
  {/* الصورة فوق — دائرة */}
  <div style={{
    width: 350, height: 350, borderRadius: "50%",
    border: "4px solid #c9a04e",
    overflow: "hidden",
    transform: `translateY(${enterY}px)`, opacity: enterOpacity,
  }}>
    <Img src={staticFile("logo.png")} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
  </div>
  {/* النص تحت */}
  <div style={{ fontSize: 88, fontWeight: 700, direction: "rtl", textAlign: "center" }}>
    {label}
  </div>
</div>
```

**القواعد:**
- **الصورة دائماً فوق — النص كله تحت**
- مستطيل: `900 × 450`, `borderRadius: 20` + border ذهبي
- دائرة: `350 × 350`, `borderRadius: "50%"` + border ذهبي
- الحركة: **تحت لفوق** (translateY: 120→0) مع `Easing.out(Easing.exp)` على 2.5 ثانية
- **ممنوع scale** كأنيميشن دخول
- **متى تستخدم مستطيل؟** صور عامة، منتجات، مشاهد، screenshots
- **متى تستخدم دائرة؟** لوقوات، أيقونات تطبيقات، بورتريه أشخاص

### 6.4 مصادر التحميل
| المصدر | النوع | مثال البحث |
|--------|-------|------------|
| **الإنترنت** | لوقوات، أيقونات PNG شفافة | `"brand logo PNG transparent"` |
| **Pexels API** | فيديوهات بي رول | `query=coffee+beans&orientation=portrait` |
| **مجلد المستخدم** | أصول محلية جاهزة | ملفات بمجلد الملفات |

**⚠️ التحميل تلقائي** — لا تسأل المستخدم عن صلاحيات

---

## 7. مراحل الموشن (Phases) — خلفية واحدة + نص يتغير

### القاعدة
الموشن يقدر يكون فيه أكثر من مرحلة — الخلفية تبقى والنص يتغير مع الكلام.

```tsx
// مثال: خلفية واحدة + 3 phases
<AbsoluteFill>
  {/* الخلفية ثابتة */}
  <Img src={staticFile("bg.jpg")} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
  <div style={{ position: "absolute", inset: 0, backgroundColor: "rgba(0,0,0,0.4)" }} />

  {/* Phase 1 */}
  <Sequence from={0} durationInFrames={90}>
    <StaggeredText lines={["السطر الأول", "السطر الثاني"]} />
  </Sequence>

  {/* Phase 2 — نفس الخلفية، نص مختلف */}
  <Sequence from={90} durationInFrames={90}>
    <StaggeredText lines={["السطر الثالث", "السطر الرابع"]} />
  </Sequence>
</AbsoluteFill>
```

**القواعد:**
- كل phase = جملة **كاملة** (مو كلمة واحدة)
- النصوص **متزامنة مع الكلام** باستخدام word timestamps
- الخلفية **بدون ترانزشن** (تظهر وتختفي فوراً)

---

## 8. الساوند إفكت — التوقيت الدقيق

| الملف | التوقيت | Volume | الحدث |
|-------|---------|--------|-------|
| `whoosh.wav` | **0.7 ثانية قبل** ظهور خلفية الموشن | 0.35 | الخلفية تطلع |
| `hit.wav` | **مع ظهور كل سطر نص** (مو مرة واحدة!) | 0.4 | كل سطر يظهر |
| `burst.mp3` | مع الحدث الدرامي | 0.5 | مفاجأة/انفجار |
| `رايزر.wav` | **ينتهي** مع آخر كلمة من الهوك | 0.5 | بيلد أب |

```tsx
// ⚠️ whoosh يسبق الخلفية بـ 21 فريم (0.7s × 30fps)
<Sequence from={motionStartFrame - 21} durationInFrames={60}>
  <Audio src={staticFile("whoosh.wav")} volume={0.35} />
</Sequence>

// ⚠️ hit مع كل سطر — مو hit واحد!
{lines.map((line, i) => (
  <Sequence key={i} from={motionStartFrame + i * 12} durationInFrames={10}>
    <Audio src={staticFile("hit.wav")} volume={0.4} />
  </Sequence>
))}
```

---

## 9. الآيات القرآنية والأحاديث — إلزامي

**قبل ما تكتب أي آية أو حديث:**
1. **ابحث بالإنترنت** عن النص الصحيح
2. **التشكيل الكامل** — نفس المصحف (فتحة، ضمة، كسرة، شدة، سكون)
3. **اسم السورة + رقم الآية** تحت النص بخط أصغر

```
❌ خطأ: "أفرأيت من اتخذ إلهه هواه"
✅ صح: "أَفَرَأَيْتَ مَنِ اتَّخَذَ إِلَٰهَهُ هَوَاهُ" — الجاثية: 23
```

**لا تعتمد على التفريغ الصوتي** — ابحث دائماً من الإنترنت.

---

## 10. أخطاء شائعة وحلولها

### ❌ خطأ 1: نسيان clamp
```tsx
// ❌ القيمة تتجاوز النطاق
const opacity = interpolate(frame, [0, 20], [0, 1]);
// عند frame=40 → opacity = 2!

// ✅ الحل
const opacity = interpolate(frame, [0, 20], [0, 1], { extrapolateRight: "clamp" });
```

### ❌ خطأ 2: scale كأنيميشن دخول
```tsx
// ❌ ممنوع
transform: `scale(${interpolate(frame, [0, 20], [0, 1])})`

// ✅ استخدم translateY بدل
transform: `translateY(${interpolate(frame, [0, 75], [40, 0], { easing: Easing.out(Easing.exp), extrapolateRight: "clamp" })}px)`
```

### ❌ خطأ 3: المحتوى مو متوسط
```tsx
// ❌ المحتوى فوق
<div style={{ position: "absolute", top: 100 }}>

// ✅ المحتوى متوسط
<AbsoluteFill style={{ display: "flex", alignItems: "center", justifyContent: "center" }}>
```

### ❌ خطأ 4: نص صغير
```tsx
// ❌ ما يبين على الموبايل
fontSize: 24

// ✅ واضح ومقروء
fontSize: 100  // نص رئيسي
fontSize: 60   // نص ثانوي
```

### ❌ خطأ 5: موشن "نص على خلفية" بدون فكرة
```tsx
// ❌ مرفوض — مو إبداعي
<div style={{ fontSize: 100 }}>90%</div>

// ✅ مطلوب — فكرة بصرية
<CounterMotion target={90} suffix="%" label="من الناس ما يعرفون" />
```

### ❌ خطأ 6: استخدام Video بدل OffthreadVideo
```tsx
// ❌ يسبب timeout مع فيديوهات كبيرة
<Video src={...} />

// ✅ الصحيح
<OffthreadVideo src={...} />
```

### ❌ خطأ 7: نسيان direction: "rtl" للعربي
```tsx
// ❌ النص مقلوب
<div>السلام عليكم</div>

// ✅ الاتجاه صحيح
<div style={{ direction: "rtl", fontFamily: "IBM Plex Sans Arabic" }}>السلام عليكم</div>
```

### ❌ خطأ 8: حذف الساوند إفكت
```tsx
// ❌ إذا تغير هيكل الموشن — لا تحذف الساوند
// الساوند جزء أساسي — عدّله مو احذفه

// ✅ عدّل الكود ليتوافق مع الهيكل الجديد
```

---

## ملخص سريع — Cheat Sheet

```
📐 المقاس: 1080x1920 (عمودي) | 30fps
🎨 الألوان: تتبع الخلفية تلقائياً:
   خلفية داكنة → نص أبيض #fff | هايلايت ذهبي #c9a04e | نص فوقه #1a1a1a
   خلفية فاتحة → نص داكن #1a1a1a | هايلايت ذهبي #c9a04e | نص فوقه #fff
🖼️ الخلفيات: عشوائية من المرفقات — لا تثبّت خلفية واحدة
📝 حجم النص: رئيسي 100px+ | فرعي 70px+ | أيقونات 70px+
🎬 Easing: Easing.out(Easing.exp) على 75 فريم
⏱️ Stagger: 12 فريم (0.4s) بين كل سطر
🔲 الشكل الزخرفي: opacity 0.15 + يتحرك نفس الاتجاه دائماً + شكل واحد بس
🔊 Whoosh: 0.7s قبل الخلفية (vol: 0.35)
🔊 Hit: مع كل سطر نص (vol: 0.4)
📍 المنطقة الآمنة: 300-1400px
🖼️ الصور: فوق دائماً + النص تحت | مستطيل 900x450 أو دائرة 350x350
🚫 ممنوع: scale كدخول | نص صغير | عناصر نسائية
✅ لازم: توسيط | direction:rtl | OffthreadVideo | clamp | ألوان متناسقة مع الخلفية
```
