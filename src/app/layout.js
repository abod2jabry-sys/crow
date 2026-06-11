import "./globals.css";
import { GOOGLE_FONTS_URL } from "@/lib/fonts";

export const metadata = {
  title: "محرر الفيديو الذكي — Video Editor",
  description: "أداة تحرير فيديو ذكية تعمل بالذكاء الاصطناعي. ارفع فيديوك وخلّ الأداة تشتغل.",
};

export default function RootLayout({ children }) {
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
            <a href="/" className="navbar-logo mac-hover">
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polygon points="23 7 16 12 23 17 23 7" />
                <rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
              </svg>
              <span>محرر الفيديو</span>
            </a>
            <div className="navbar-links">
              <a href="/#pricing" className="nav-link mac-hover">الباقات</a>
              <a href="/projects" className="nav-link mac-hover">المشاريع</a>
              <a href="/upload" className="btn btn-primary btn-sm mac-hover shadow-glow">ابدأ الآن ✨</a>
            </div>
          </div>
        </nav>
        {children}
      </body>
    </html>
  );
}
