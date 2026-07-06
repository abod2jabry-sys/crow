import { NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { getSessionUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { rateLimit, clientIp } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

// تذاكر الدعم.
// GET: تذاكري (أو الكل للأدمن) — ?id=<ticketId> يرجع التذكرة برسائلها.
// POST: { subject, body } إنشاء | { ticketId, body } رد | { ticketId, op:"close"|"reopen" }

function ticketWithMessages(db, id) {
  const t = db
    .prepare(
      `SELECT t.*, u.email AS user_email, u.name AS user_name
       FROM tickets t JOIN users u ON u.id = t.user_id WHERE t.id = ?`
    )
    .get(id);
  if (!t) return null;
  t.messages = db
    .prepare("SELECT sender, body, ts FROM ticket_messages WHERE ticket_id = ? ORDER BY ts")
    .all(id);
  return t;
}

export async function GET(request) {
  try {
    const user = getSessionUser(request);
    if (!user) return NextResponse.json({ error: "سجّل دخولك أولاً." }, { status: 401 });
    const db = getDb();
    const id = new URL(request.url).searchParams.get("id");

    if (id) {
      const t = ticketWithMessages(db, id);
      if (!t || (t.user_id !== user.id && user.role !== "admin")) {
        return NextResponse.json({ error: "التذكرة غير موجودة." }, { status: 404 });
      }
      return NextResponse.json({ ticket: t });
    }

    const rows =
      user.role === "admin"
        ? db.prepare(
            `SELECT t.*, u.email AS user_email, u.name AS user_name,
               (SELECT COUNT(*) FROM ticket_messages m WHERE m.ticket_id = t.id) AS msg_count
             FROM tickets t JOIN users u ON u.id = t.user_id
             ORDER BY (t.status = 'open') DESC, t.updated_at DESC`
          ).all()
        : db.prepare(
            `SELECT t.*,
               (SELECT COUNT(*) FROM ticket_messages m WHERE m.ticket_id = t.id) AS msg_count
             FROM tickets t WHERE t.user_id = ? ORDER BY t.updated_at DESC`
          ).all(user.id);
    return NextResponse.json({ tickets: rows });
  } catch (err) {
    console.error("[tickets GET]", err);
    return NextResponse.json({ error: "تعذّر جلب التذاكر." }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const user = getSessionUser(request);
    if (!user) return NextResponse.json({ error: "سجّل دخولك أولاً." }, { status: 401 });
    const db = getDb();
    const { subject, body, ticketId, op } = await request.json();
    const now = Date.now();

    // إغلاق/فتح
    if (ticketId && op) {
      const t = db.prepare("SELECT * FROM tickets WHERE id = ?").get(ticketId);
      if (!t || (t.user_id !== user.id && user.role !== "admin")) {
        return NextResponse.json({ error: "التذكرة غير موجودة." }, { status: 404 });
      }
      if (op !== "close" && op !== "reopen") {
        return NextResponse.json({ error: "عملية غير معروفة." }, { status: 400 });
      }
      db.prepare("UPDATE tickets SET status = ?, updated_at = ? WHERE id = ?").run(
        op === "close" ? "closed" : "open", now, ticketId
      );
      return NextResponse.json({ ok: true });
    }

    const text = String(body || "").trim();
    if (!text) return NextResponse.json({ error: "اكتب رسالتك." }, { status: 400 });
    if (text.length > 5000) return NextResponse.json({ error: "الرسالة طويلة جداً." }, { status: 400 });

    // رد على تذكرة قائمة
    if (ticketId) {
      const t = db.prepare("SELECT * FROM tickets WHERE id = ?").get(ticketId);
      if (!t || (t.user_id !== user.id && user.role !== "admin")) {
        return NextResponse.json({ error: "التذكرة غير موجودة." }, { status: 404 });
      }
      const sender = user.role === "admin" && t.user_id !== user.id ? "admin" : "user";
      db.prepare("INSERT INTO ticket_messages (ticket_id, sender, body, ts) VALUES (?, ?, ?, ?)").run(
        ticketId, sender, text, now
      );
      // أي رد يعيد فتح التذكرة المغلقة ويحدّث ترتيبها.
      db.prepare("UPDATE tickets SET status = 'open', updated_at = ? WHERE id = ?").run(now, ticketId);
      return NextResponse.json({ ok: true, ticket: ticketWithMessages(db, ticketId) });
    }

    // إنشاء تذكرة جديدة
    if (!String(subject || "").trim()) {
      return NextResponse.json({ error: "اكتب عنوان المشكلة." }, { status: 400 });
    }
    if (!rateLimit(`ticket:${clientIp(request)}:${user.id}`, { max: 5, windowMs: 60 * 60_000 })) {
      return NextResponse.json({ error: "وصلت حد التذاكر بالساعة — جرّب بعدين." }, { status: 429 });
    }
    const id = randomUUID().split("-")[0];
    db.prepare(
      "INSERT INTO tickets (id, user_id, subject, status, created_at, updated_at) VALUES (?, ?, ?, 'open', ?, ?)"
    ).run(id, user.id, String(subject).trim().slice(0, 200), now, now);
    db.prepare("INSERT INTO ticket_messages (ticket_id, sender, body, ts) VALUES (?, 'user', ?, ?)").run(
      id, text, now
    );
    return NextResponse.json({ ok: true, ticketId: id });
  } catch (err) {
    console.error("[tickets POST]", err);
    return NextResponse.json({ error: "صار خطأ غير متوقع — حاول مرة ثانية." }, { status: 500 });
  }
}
