import "./globals.css";
import Link from "next/link";
import { GOOGLE_FONTS_URL } from "@/lib/fonts";
import CreditsHud from "./components/CreditsHud";
import NavAuth from "./components/NavAuth";

export const metadata = {
  title: "محرر الفيديو الذكي — Video Editor",
  description: "أداة تحرير فيديو ذكية تعمل بالذكاء الاصطناعي. ارفع فيديوك وخلّ الأداة تشتغل.",
};

export default function RootLayout({ children }) {
  // الروابط اليمنى للنافبار صارت في NavAuth (تتبدل حسب حالة الدخول).
  return (
    <html lang="ar" dir="rtl">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link rel="stylesheet" href={GOOGLE_FONTS_URL} />
      </head>
      <body>
        <nav className="navbar">
          <div className="navbar-inner">
            <Link href="/" className="navbar-logo mac-hover">
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polygon points="23 7 16 12 23 17 23 7" />
                <rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
              </svg>
              <span>محرر الفيديو</span>
            </Link>
            <NavAuth />
          </div>
        </nav>
        <CreditsHud />
        {children}
      </body>
    </html>
  );
}
