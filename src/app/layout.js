import "./globals.css";
import { GOOGLE_FONTS_URL } from "@/lib/fonts";
import CreditsHud from "./components/CreditsHud";
import NavAuth from "./components/NavAuth";
import NavLogo from "./components/NavLogo";
import Notifications from "./components/Notifications";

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
            <NavLogo />
            <NavAuth />
          </div>
        </nav>
        <CreditsHud />
        {/* الراسم الوحيد للإشعارات والحوارات — أي صفحة تناديه عبر @/lib/notify */}
        <Notifications />
        {children}
      </body>
    </html>
  );
}
