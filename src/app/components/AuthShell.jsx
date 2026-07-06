"use client";
// غلاف موحّد لصفحات الحسابات (دخول/تسجيل/استعادة) — بطاقة زجاجية
// وسط الشاشة بهوية الموقع (رمادي/أبيض، بلا ألوان زرقاء/خضراء).

export const authStyles = {
  input: {
    width: "100%",
    padding: "12px 14px",
    background: "var(--bg-tertiary)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-md)",
    color: "var(--text-primary)",
    fontSize: "var(--font-base)",
    fontFamily: "var(--font-family)",
    outline: "none",
    transition: "border-color 150ms",
  },
  label: {
    display: "block",
    marginBottom: 6,
    color: "var(--text-secondary)",
    fontSize: "var(--font-sm)",
  },
  field: { marginBottom: 16 },
  error: {
    background: "var(--error-bg)",
    color: "var(--error)",
    padding: "10px 14px",
    borderRadius: "var(--radius-md)",
    fontSize: "var(--font-sm)",
    marginBottom: 16,
  },
  success: {
    background: "var(--accent-subtle)",
    color: "var(--text-primary)",
    padding: "10px 14px",
    borderRadius: "var(--radius-md)",
    fontSize: "var(--font-sm)",
    marginBottom: 16,
  },
  submit: { width: "100%", justifyContent: "center", marginTop: 4 },
  footer: {
    marginTop: 20,
    textAlign: "center",
    color: "var(--text-tertiary)",
    fontSize: "var(--font-sm)",
  },
  link: { color: "var(--text-secondary)", textDecoration: "underline" },
};

export default function AuthShell({ title, subtitle, children }) {
  return (
    <div
      style={{
        minHeight: "calc(100vh - 80px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "var(--space-lg)",
      }}
    >
      <div
        className="glass-panel fade-in-up"
        style={{
          width: "100%",
          maxWidth: 420,
          padding: "var(--space-xl)",
          borderRadius: "var(--radius-lg)",
        }}
      >
        <h1 style={{ fontSize: "var(--font-2xl)", marginBottom: 6, textAlign: "center" }}>
          {title}
        </h1>
        {subtitle ? (
          <p
            style={{
              color: "var(--text-tertiary)",
              fontSize: "var(--font-sm)",
              textAlign: "center",
              marginBottom: 24,
            }}
          >
            {subtitle}
          </p>
        ) : (
          <div style={{ marginBottom: 24 }} />
        )}
        {children}
      </div>
    </div>
  );
}
