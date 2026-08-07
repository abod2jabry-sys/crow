"use client";
import Link from "next/link";
import { useEffect, useState, useRef } from "react";

export default function LandingPage() {
  const [isScrolled, setIsScrolled] = useState(false);
  const sectionsRef = useRef([]);
  const containerRef = useRef(null);
  const group1Ref = useRef(null);
  const group2Ref = useRef(null);

  useEffect(() => {
    let ticking = false;
    let lastScrolled = false;
    const updateFromScroll = () => {
      ticking = false;
      const scrolled = window.scrollY > 50;
      if (scrolled !== lastScrolled) {
        lastScrolled = scrolled;
        setIsScrolled(scrolled);
      }

      // Scroll logic for sticky gallery groups
      if (containerRef.current && group1Ref.current && group2Ref.current) {
        const { top, height } = containerRef.current.getBoundingClientRect();
        const scrollableDistance = height - window.innerHeight;
        
        if (top <= 0 && top >= -scrollableDistance) {
          const progress = Math.abs(top) / scrollableDistance;
          
          if (progress < 0.4) {
            group1Ref.current.style.opacity = 1;
            group1Ref.current.style.transform = `translate(-50%, -50%)`;
            group1Ref.current.style.pointerEvents = 'auto';
            
            group2Ref.current.style.opacity = 0;
            group2Ref.current.style.transform = `translate(-50%, calc(-50% + 100px))`;
            group2Ref.current.style.pointerEvents = 'none';
          } else if (progress >= 0.4 && progress <= 0.6) {
            const localProgress = (progress - 0.4) * 5; // 0 to 1
            group1Ref.current.style.opacity = 1 - localProgress;
            group1Ref.current.style.transform = `translate(-50%, calc(-50% - ${localProgress * 150}px))`;
            group1Ref.current.style.pointerEvents = 'none';
            
            group2Ref.current.style.opacity = localProgress;
            group2Ref.current.style.transform = `translate(-50%, calc(-50% + ${(1-localProgress) * 150}px))`;
            group2Ref.current.style.pointerEvents = 'auto';
          } else {
            group1Ref.current.style.opacity = 0;
            group1Ref.current.style.pointerEvents = 'none';
            
            group2Ref.current.style.opacity = 1;
            group2Ref.current.style.transform = `translate(-50%, -50%)`;
            group2Ref.current.style.pointerEvents = 'auto';
          }
        } else if (top > 0) {
          group1Ref.current.style.opacity = 1;
          group1Ref.current.style.transform = `translate(-50%, -50%)`;
          group2Ref.current.style.opacity = 0;
          group2Ref.current.style.transform = `translate(-50%, calc(-50% + 100px))`;
        } else if (top < -scrollableDistance) {
          group1Ref.current.style.opacity = 0;
          group2Ref.current.style.opacity = 1;
          group2Ref.current.style.transform = `translate(-50%, -50%)`;
        }
      }
    };

    const handleScroll = () => {
      if (!ticking) {
        ticking = true;
        window.requestAnimationFrame(updateFromScroll);
      }
    };

    window.addEventListener("scroll", handleScroll, { passive: true });
    // Run once on mount to set initial state
    updateFromScroll();

    // Reveal on scroll intersection observer
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-visible");
          }
        });
      },
      { threshold: 0.1, rootMargin: "0px 0px -50px 0px" }
    );

    sectionsRef.current.forEach((el) => {
      if (el) observer.observe(el);
    });

    return () => {
      window.removeEventListener("scroll", handleScroll);
      observer.disconnect();
    };
  }, []);

  const addToRefs = (el) => {
    if (el && !sectionsRef.current.includes(el)) {
      sectionsRef.current.push(el);
    }
  };

  const galleryItems = [
    { bg: "linear-gradient(135deg, #2a2a2c 0%, #151516 100%)", label: "موشن جرافيك تلقائي" },
    { bg: "linear-gradient(45deg, #1e1e1f 0%, #171718 100%)", label: "كابشن احترافي 3D" },
    { bg: "linear-gradient(to bottom, #272729 0%, #1e1e1f 100%)", label: "تأثيرات البي رول" },
    { bg: "linear-gradient(180deg, #1c1c1e 0%, #131313 100%)", label: "قص ذكي وسريع" },
    { bg: "linear-gradient(120deg, #252528 0%, #181819 100%)", label: "موشن للبودكاست" },
    { bg: "linear-gradient(160deg, #1a1a1c 0%, #0d0d0e 100%)", label: "تصدير بجودة عالية" },
  ];

  return (
    <div className="landing-page">
      {/* Background Elements */}
      <div className="bg-gradient-orb orb-1"></div>
      <div className="bg-gradient-orb orb-2"></div>
      <div className="bg-overlay"></div>

      <main>
        {/* Hero Section */}
        <section className="hero-section text-center reveal-on-scroll container" ref={addToRefs}>
          <div className="hero-badge badge badge-accent mac-hover">
            <span>✨ الذكاء الاصطناعي للمونتاج التلقائي</span>
          </div>
          <h1 className="hero-title">
            وداعاً لساعات المونتاج،<br />
            <span className="text-gradient">مرحباً بالإبداع المطلق</span>
          </h1>
          <p className="hero-description text-secondary" style={{ maxWidth: '600px', margin: '0 auto 48px' }}>
            أداة الذكاء الاصطناعي الأفضل لتحويل محتواك الخام إلى تحف فنية جاهزة للنشر، مع دعم الفلاتر التلقائية، والكابشن، والموشن بدون أي تدخل بشري.
          </p>
          <div className="hero-actions">
            <Link href="/upload" className="btn btn-primary btn-lg mac-hover">
              ابدأ المونتاج الآن
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ marginRight: '8px' }}>
                <path d="M5 12h14M12 5l7 7-7 7" />
              </svg>
            </Link>
          </div>
        </section>

        {/* Vertical Sticky Fade Groups */}
        <div className="sticky-gallery-container" ref={containerRef}>
          <div className="sticky-gallery-sticky">
            <div className="sticky-gallery-header fade-in-up">
              <h2 className="section-title">نماذج من المستقبل</h2>
              <p className="text-secondary">اسحب للأسفل لاستكشاف إمكانياتنا اللامحدودة (Scroll Down)</p>
            </div>
            
            {/* Group 1 */}
            <div className="sticky-gallery-group" ref={group1Ref}>
              {galleryItems.slice(0, 3).map((item, idx) => (
                <div key={idx} className="gallery-item mac-hover" style={{ background: item.bg }}>
                  <div className="gallery-caption">{item.label}</div>
                </div>
              ))}
            </div>

            {/* Group 2 */}
            <div className="sticky-gallery-group" ref={group2Ref}>
              {galleryItems.slice(3, 6).map((item, idx) => (
                <div key={idx + 3} className="gallery-item mac-hover" style={{ background: item.bg }}>
                  <div className="gallery-caption">{item.label}</div>
                </div>
              ))}
            </div>

          </div>
        </div>

        {/* Before / After Section */}
        <section className="before-after-section reveal-on-scroll container" ref={addToRefs}>
          <div className="section-header text-center">
            <h2 className="section-title">الفرق واضح: قبل وبعد المعالجة</h2>
            <p className="section-subtitle">شاهد كيف يحول الذكاء الاصطناعي فيديوهاتك لقصص احترافية.</p>
          </div>
          <div className="comparison-container">
            <div className="comparison-card mac-hover">
              <div className="comparison-label">قبل (خام)</div>
              <video autoPlay muted loop playsInline src="/test_video.mov" style={{ filter: 'grayscale(30%)' }}></video>
            </div>
            <div className="comparison-card mac-hover shadow-glow" style={{ borderColor: 'var(--accent)' }}>
              <div className="comparison-label" style={{ background: 'var(--accent)', color: '#000' }}>بعد (مونتاج الذكاء)</div>
              <video autoPlay muted loop playsInline src="/motion_showcase.mp4"></video>
            </div>
          </div>
        </section>

        {/* Features Section */}
        <section className="features-section reveal-on-scroll container" ref={addToRefs}>
          <div className="section-header text-center">
            <h2 className="section-title">أدوات متطورة في واجهة بسيطة</h2>
          </div>
          <div className="features-grid">
            <div className="feature-card glass-panel mac-hover">
              <div className="feature-icon bg-accent-soft">✂️</div>
              <h3 className="feature-card-title">قص ذكي وفوري</h3>
              <p className="feature-card-desc">تحليل الصوت وحذف السكتات تلقائياً لتحصل على إيقاع فيديو تفاعلي وجذاب.</p>
            </div>
            <div className="feature-card glass-panel mac-hover">
              <div className="feature-icon bg-info-soft">💬</div>
              <h3 className="feature-card-title">كابشن احترافي</h3>
              <p className="feature-card-desc">تفريغ دقيق للصوت وإضافة قوالب كابشن مميزة ترفع نسبة المشاهدة.</p>
            </div>
            <div className="feature-card glass-panel mac-hover">
              <div className="feature-icon bg-success-soft">🎬</div>
              <h3 className="feature-card-title">موشن وبي رول</h3>
              <p className="feature-card-desc">المنصة تضيف اللقطات الجمالية بناءً على سياق كلامك في الوقت المناسب.</p>
            </div>
          </div>
        </section>

        {/* Pricing Section */}
        <section id="pricing" className="pricing-section reveal-on-scroll container" ref={addToRefs}>
          <div className="section-header text-center">
            <h2 className="section-title">اختر الباقة الأنسب واستثمر وقتك</h2>
            <p className="section-subtitle">لا تفوت الفرصة، انضم للمستقبل اليوم.</p>
          </div>
          
          <div className="pricing-grid">
            <div className="pricing-card glass-panel mac-hover">
              <div className="pricing-header">
                <h3 className="pricing-plan">الأساسية</h3>
                <div className="pricing-price">$20<span>/شهرياً</span></div>
                <p className="pricing-desc">صناع المحتوى المبتدئين.</p>
              </div>
              <ul className="pricing-features">
                <li><span className="check">✓</span> <strong>٢٠ فيديو</strong> شهرياً</li>
                <li><span className="check">✓</span> <strong>٢٠ جيجابايت</strong> تخزين</li>
                <li><span className="check">✓</span> جودة 1080p</li>
              </ul>
              <Link href="/dashboard" className="btn btn-secondary w-full mac-hover mt-auto">اشترك</Link>
            </div>

            <div className="pricing-card glass-panel premium-card mac-hover scale-on-desktop">
              <div className="popular-badge">الأكثر شيوعاً</div>
              <div className="pricing-header">
                <h3 className="pricing-plan text-accent">الاحترافية</h3>
                <div className="pricing-price">$50<span>/شهرياً</span></div>
                <p className="pricing-desc">صناع المحتوى المستمرين.</p>
              </div>
              <ul className="pricing-features">
                <li><span className="check">✓</span> <strong>٥٠ فيديو</strong> شهرياً</li>
                <li><span className="check">✓</span> <strong>٥٠ جيجابايت</strong> تخزين</li>
                <li><span className="check">✓</span> جودة 4K</li>
                <li><span className="check">✓</span> بي رول غير محدود</li>
              </ul>
              <Link href="/dashboard" className="btn btn-primary w-full mac-hover mt-auto shadow-glow">اشترك الآن</Link>
            </div>

            <div className="pricing-card glass-panel mac-hover">
              <div className="pricing-header">
                <h3 className="pricing-plan">الأعمال</h3>
                <div className="pricing-price">$99<span>/شهرياً</span></div>
                <p className="pricing-desc">للوكالات والشركات.</p>
              </div>
              <ul className="pricing-features">
                <li><span className="check">✓</span> <strong>١٥٠ فيديو</strong> شهرياً</li>
                <li><span className="check">✓</span> <strong>٢٠٠ جيجابايت</strong> تخزين</li>
                <li><span className="check">✓</span> مدير حساب مخصص</li>
              </ul>
              <Link href="/dashboard" className="btn btn-secondary w-full mac-hover mt-auto">اشترك</Link>
            </div>
          </div>
        </section>

        {/* Custom CTA */}
        <section className="cta-section text-center glass-panel gradient-border mac-hover reveal-on-scroll container" ref={addToRefs}>
          <h2>مستعد لتغيير طريقة عملك؟</h2>
          <p className="text-secondary" style={{ marginBottom: "24px" }}>انضم الآن وكن من أوائل المحترفين.</p>
          <Link href="/upload" className="btn btn-primary btn-lg mt-md mac-hover shadow-glow">
            ابدأ صناعة أول فيديو مجاناً
          </Link>
        </section>
      </main>

      <footer className="footer border-top">
        <div className="container footer-content">
          <div className="footer-brand">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <polygon points="23 7 16 12 23 17 23 7" />
              <rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
            </svg>
            <span>محرر الفيديو الذكي</span>
          </div>
          <div className="footer-links">
            <a href="#">الشروط</a>
            <a href="#">الخصوصية</a>
            <a href="#">تواصل معنا</a>
          </div>
        </div>
      </footer>
    </div>
  );
}
