"use client";
// شعار النافبار.
//
// قاعدة العرض (طلب المستخدم):
//   • الفيديو المتحرك يظهر في **كل الصفحات** — هو هوية الموقع الثابتة.
//   • اسم/شعار CROW النصّي يظهر في **الصفحة الرئيسية فقط** — داخل الموقع
//     المساحة الأفقية أثمن، والرمز وحده يكفي للتعريف.
//
// مكوّن عميل لأن التفريق يحتاج المسار الحالي (usePathname).
import Link from "next/link";
import { usePathname } from "next/navigation";
import LogoMark from "./LogoMark";

export default function NavLogo() {
  const pathname = usePathname();
  const isHome = pathname === "/";

  return (
    <Link href="/" className="navbar-logo mac-hover" aria-label="CROW">
      {/* الفيديو مباشر بلا إطار — تفاصيل الشفافية والتشغيل داخل LogoMark. */}
      <LogoMark size={48} />
      {isHome && (
        /* eslint-disable-next-line @next/next/no-img-element */
        <img src="/wordmark-crow.png" alt="CROW" className="logo-wordmark" />
      )}
    </Link>
  );
}
