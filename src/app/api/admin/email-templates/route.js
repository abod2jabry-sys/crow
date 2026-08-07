import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import {
  listTemplates, saveTemplate, resetTemplate, getTemplate,
  fillVars, renderEmail, sendEmail, TEMPLATE_VARS, SITE_NAME,
} from "@/lib/email";

export const dynamic = "force-dynamic";

// قوالب إيميلات الموقع — للأدمن فقط.
//   GET                       كل القوالب + المتغيّرات المتاحة + حالة الإعداد
//   POST { key, op:"save", subject, body, ctaText, ctaPath, enabled }
//   POST { key, op:"reset" }  إرجاع القالب لأصله
//   POST { key, op:"test" }   إرسال نسخة تجريبية لإيميل الأدمن نفسه
function guard(request) {
  const me = getSessionUser(request);
  if (!me || me.role !== "admin") return null;
  return me;
}

export async function GET(request) {
  const me = guard(request);
  if (!me) return NextResponse.json({ error: "غير مصرّح." }, { status: 403 });
  return NextResponse.json({
    templates: listTemplates(),
    vars: TEMPLATE_VARS,
    site: SITE_NAME,
    // بلا مفتاح Resend ما يوصل شي — الأدمن لازم يعرف قبل ما يظن إن الإرسال شغّال.
    configured: !!process.env.RESEND_API_KEY,
    from: process.env.RESEND_FROM || "onboarding@resend.dev",
  });
}

export async function POST(request) {
  const me = guard(request);
  if (!me) return NextResponse.json({ error: "غير مصرّح." }, { status: 403 });
  try {
    const { key, op, subject, body, ctaText, ctaPath, enabled } = await request.json();

    if (op === "reset") {
      const r = resetTemplate(key);
      if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 });
      return NextResponse.json({ ok: true, template: getTemplate(key) });
    }

    if (op === "test") {
      const t = getTemplate(key);
      if (!t) return NextResponse.json({ error: "قالب غير معروف." }, { status: 400 });
      const origin = new URL(request.url).origin;
      // قيم تجريبية واضحة إنها تجريبية — ما نرسل بيانات مستخدم حقيقي.
      const vars = {
        site: SITE_NAME, name: me.name || "مستخدم تجريبي", email: me.email,
        plan: "الأساسية", videos: 10, credits: 300,
        periodEnd: new Date(Date.now() + 30 * 86400000).toLocaleDateString("ar-EG", { year: "numeric", month: "long", day: "numeric" }),
      };
      const subj = `[تجربة] ${fillVars(t.subject, vars)}`;
      const r = await sendEmail({
        to: me.email,
        subject: subj,
        html: renderEmail({
          subject: fillVars(t.subject, vars),
          body: fillVars(t.body, vars),
          ctaText: t.ctaText,
          ctaUrl: t.ctaPath ? `${origin}${t.ctaPath}` : "",
        }),
      });
      // ‎ (LRM) حول الاسم اللاتيني: بدونه تقفز النقطة الأولى من «.env.local»
      // لآخر الجملة في العرض العربي فتصير «env.local.» ويحتار القارئ.
      if (r.skipped) return NextResponse.json({ error: "خدمة الإيميل مو مربوطة بعد — لازم مفتاح Resend في ملف ‎.env.local‎. التفاصيل في التنبيه الأصفر فوق." }, { status: 400 });
      if (!r.ok) return NextResponse.json({ error: "تعذّر الإرسال. راجع الكونسول." }, { status: 502 });
      return NextResponse.json({ ok: true, sentTo: me.email });
    }

    const r = saveTemplate(key, { subject, body, ctaText, ctaPath, enabled });
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 });
    return NextResponse.json({ ok: true, template: getTemplate(key) });
  } catch (err) {
    console.error("[admin/email-templates]", err);
    return NextResponse.json({ error: "صار خطأ غير متوقع." }, { status: 500 });
  }
}
