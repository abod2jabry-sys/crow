"use client";
// روابط النافبار حسب حالة الدخول — يستبدل الروابط الثابتة القديمة.
import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";

export default function NavAuth() {
  const [user, setUser] = useState(undefined); // undefined = جارٍ التحميل
  const pathname = usePathname();
  const router = useRouter();

  useEffect(() => {
    let alive = true;
    fetch("/api/auth/me", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { user: null }))
      .then((d) => alive && setUser(d.user || null))
      .catch(() => alive && setUser(null));
    return () => {
      alive = false;
    };
  }, [pathname]);

  async function logout() {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch {}
    setUser(null);
    router.push("/");
    router.refresh();
  }

  if (user === undefined) return <div className="navbar-links" />;

  if (!user) {
    return (
      <div className="navbar-links">
        <Link href="/#pricing" className="nav-link mac-hover">الباقات</Link>
        <a href="/login" className="nav-link mac-hover">تسجيل الدخول</a>
        <a href="/register" className="btn btn-primary btn-sm mac-hover shadow-glow">
          ابدأ الآن ✨
        </a>
      </div>
    );
  }

  return (
    <div className="navbar-links">
      {user.role === "admin" && (
        <a href="/admin" className="nav-link mac-hover">الإدارة</a>
      )}
      <a href="/projects" className="nav-link mac-hover">المشاريع</a>
      <a href="/support" className="nav-link mac-hover">الدعم</a>
      <a href="/upload" className="btn btn-primary btn-sm mac-hover shadow-glow">
        فيديو جديد ✨
      </a>
      <a
        href="/account"
        className="nav-link mac-hover"
        title="حسابي"
        style={{ color: "var(--text-tertiary)" }}
      >
        {user.name || user.email}
      </a>
      <button
        onClick={logout}
        className="nav-link mac-hover"
        style={{ background: "none", border: "none", cursor: "pointer", fontFamily: "inherit", fontSize: "inherit" }}
      >
        خروج
      </button>
    </div>
  );
}
