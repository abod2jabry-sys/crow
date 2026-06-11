"use client";
import Link from "next/link";
import { useState } from "react";

export default function DashboardPage() {
  const [projects] = useState([
    { id: "1", name: "vlog_مصر_الجزء_الثاني.mp4", date: "2026-04-03", status: "مكتمل", size: "320MB" },
    { id: "2", name: "إعلان_منتج_قهوة.mov", date: "2026-04-01", status: "مكتمل", size: "115MB" },
    { id: "3", name: "شرح_تطبيقات_الذكاء_الاصطناعي.mp4", date: "2026-03-25", status: "فشل", size: "45MB" },
  ]);

  return (
    <div className="dashboard-page container fade-in-up">
      <div className="dashboard-header text-center pt-md pb-lg">
        <h1 className="hero-title">لوحة التحكم والمشاريع</h1>
        <p className="text-secondary">تابع مشاريعك السابقة واستهلاكك للباقة بكل سهولة.</p>
      </div>

      <div className="stats-grid delay-1 fade-in-up">
        {/* Credits Stat */}
        <div className="stat-card glass-panel mac-hover">
          <div className="stat-icon bg-accent-soft">🎬</div>
          <div className="stat-details">
            <span className="stat-label">الفيديوهات المتبقية</span>
            <span className="stat-value text-accent">14 <span className="stat-total">/ 20</span></span>
          </div>
          <div className="progress-bar-container">
            <div className="progress-bar-fill bg-accent" style={{ width: "70%" }}></div>
          </div>
        </div>

        {/* Storage Stat */}
        <div className="stat-card glass-panel mac-hover">
          <div className="stat-icon bg-info-soft">☁️</div>
          <div className="stat-details">
            <span className="stat-label">مساحة التخزين المستخدمة</span>
            <span className="stat-value text-info">2.4 <span className="stat-total">GB / 20 GB</span></span>
          </div>
          <div className="progress-bar-container">
            <div className="progress-bar-fill bg-info" style={{ width: "12%" }}></div>
          </div>
        </div>

        {/* Current Plan Stat */}
        <div className="stat-card glass-panel mac-hover">
          <div className="stat-icon bg-warning-soft">🌟</div>
          <div className="stat-details">
            <span className="stat-label">الباقة الحالية</span>
            <span className="stat-value text-warning">الأساسية</span>
          </div>
          <Link href="/#pricing" className="btn btn-ghost btn-sm mt-sm w-full mac-hover">ترقية الباقة</Link>
        </div>
      </div>

      {/* Projects List */}
      <div className="projects-section glass-panel mt-lg delay-2 fade-in-up">
        <div className="projects-header">
          <h2>مشاريعك السابقة</h2>
          <Link href="/upload" className="btn btn-primary mac-hover shadow-glow">
            <span>+</span> فيديو جديد
          </Link>
        </div>
        
        {projects.length === 0 ? (
          <div className="empty-state text-center py-lg">
            <div className="empty-icon text-tertiary mb-md">📂</div>
            <p className="text-secondary">لا توجد مشاريع حتى الآن.</p>
            <Link href="/upload" className="btn btn-secondary mt-sm mac-hover">قم برفع أول فيديو</Link>
          </div>
        ) : (
          <div className="projects-list">
            {projects.map((project, idx) => (
              <div key={project.id} className="project-card mac-hover">
                <div className="project-info">
                  <div className="project-icon bg-bg-tertiary">🎥</div>
                  <div>
                    <h4 className="project-name">{project.name}</h4>
                    <p className="project-meta text-tertiary">{project.date} • {project.size}</p>
                  </div>
                </div>
                <div className="project-actions">
                  {project.status === "مكتمل" ? (
                    <span className="badge badge-success">{project.status}</span>
                  ) : (
                    <span className="badge badge-error">{project.status}</span>
                  )}
                  <button className="btn btn-ghost btn-icon mac-hover">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <circle cx="12" cy="12" r="1" />
                      <circle cx="12" cy="5" r="1" />
                      <circle cx="12" cy="19" r="1" />
                    </svg>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
