"use client";
import { useState, useRef, useCallback, useMemo, useEffect } from "react";
import { useRouter } from "next/navigation";

export default function UploadPage() {
  const [dragOver, setDragOver] = useState(false);
  const [files, setFiles] = useState([]);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [statusMsg, setStatusMsg] = useState("");
  const fileInputRef = useRef(null);
  const router = useRouter();

  // #8: لقطات المستخدم الخاصة (منتج/مشاهد) — تُرفع بعد إنشاء المشروع وتُستعمل
  // كبي رول تلقائياً (analyze-place-user-brolls يُستدعى بعد المعالجة).
  const [shotFiles, setShotFiles] = useState([]);
  const [shotDragOver, setShotDragOver] = useState(false);
  const shotInputRef = useRef(null);
  // روابط معاينة (صور مصغّرة) للقطات — تُلغى عند التغيير لتفادي التسريب.
  const shotUrls = useMemo(() => shotFiles.map((f) => URL.createObjectURL(f)), [shotFiles]);
  useEffect(() => () => shotUrls.forEach((u) => URL.revokeObjectURL(u)), [shotUrls]);
  const handleShots = useCallback((fileList) => {
    const valid = Array.from(fileList).filter(f =>
      f.type.startsWith("video/") || f.name.match(/\.(mp4|mov|webm|mkv|m4v)$/i)
    );
    setShotFiles(prev => [...prev, ...valid].slice(0, 10));
  }, []);
  const removeShot = useCallback((idx) => setShotFiles(prev => prev.filter((_, i) => i !== idx)), []);
  const uploadShots = useCallback(async (projectId) => {
    if (!shotFiles.length) return;
    setStatusMsg("جاري رفع لقطاتك...");
    const failed = [];
    for (const f of shotFiles) {
      try {
        const fd = new FormData();
        fd.append("projectId", projectId);
        fd.append("file", f);
        const res = await fetch("/api/project/upload-user-broll", { method: "POST", body: fd });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.error) failed.push(`${f.name}: ${data.error || "فشل الرفع"}`);
      } catch (e) { failed.push(`${f.name}: ${e.message}`); }
    }
    if (failed.length) alert("⚠ بعض اللقطات ما اترفعت:\n" + failed.join("\n"));
  }, [shotFiles]);

  // رفع ملف واحد (chunked للكبير، مباشر للصغير) ويرجّع projectId. يُعاد استخدامه
  // للفيديو الأساسي وللفيديوهات الإضافية (كلٌّ مشروع مؤقّت يُدمج ثم يُحذف).
  const uploadOne = useCallback(async (file, mode, onProg) => {
    // 8MB: يبقى تحت سقف جسم الطلب عبر middleware في Next 16 (~10MB) وخفيف على الذاكرة.
    const CHUNK_SIZE = 8 * 1024 * 1024;
    if (file.size > CHUNK_SIZE) {
      const initRes = await fetch("/api/upload-chunked", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fileName: file.name, fileSize: file.size, action: "init", mode }),
      });
      const { projectId } = await initRes.json();
      if (!projectId) throw new Error("فشل بدء الرفع");
      const totalChunks = Math.ceil(file.size / CHUNK_SIZE);
      for (let i = 0; i < totalChunks; i++) {
        const chunk = file.slice(i * CHUNK_SIZE, Math.min((i + 1) * CHUNK_SIZE, file.size));
        const cf = new FormData();
        cf.append("chunk", chunk); cf.append("projectId", projectId);
        cf.append("chunkIndex", i.toString()); cf.append("totalChunks", totalChunks.toString());
        const r = await fetch("/api/upload-chunked", { method: "PUT", body: cf });
        if (!r.ok) throw new Error(`فشل رفع الجزء ${i + 1}`);
        onProg?.(Math.round(((i + 1) / totalChunks) * 95));
      }
      const fr = await fetch("/api/upload-chunked", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, fileName: file.name, action: "finalize" }),
      });
      const res = await fr.json();
      if (res.error) throw new Error(res.error);
      onProg?.(100);
      return projectId;
    }
    const fd = new FormData();
    fd.append("video", file);
    const response = await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProg?.(Math.round((e.loaded / e.total) * 100)); };
      xhr.onload = () => { xhr.status === 200 ? resolve(JSON.parse(xhr.responseText)) : reject(new Error("فشل الرفع")); };
      xhr.onerror = () => reject(new Error("خطأ بالاتصال"));
      xhr.open("POST", "/api/upload?mode=" + encodeURIComponent(mode));
      xhr.send(fd);
    });
    return response.projectId;
  }, []);

  // دمج: الفيديوهات الإضافية (مشاريع مؤقّتة) تُدمج على المشروع الأساسي بالترتيب
  // فتصير فيديو واحد متّصل، ثم تُحذف المؤقّتة. الفيديو الواحد لا يمرّ من هنا.
  const concatExtras = useCallback(async (projectId, extraProjectIds) => {
    if (!extraProjectIds?.length) return;
    setStatusMsg("جاري دمج الفيديوهات في فيديو واحد...");
    try {
      await fetch("/api/project/concat-extra-videos", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, extraProjectIds }),
      });
    } catch { /* best-effort — يكمل بالفيديو الأول لو فشل الدمج */ }
  }, []);

  const handleFiles = useCallback((fileList) => {
    const validFiles = Array.from(fileList).filter(f =>
      f.type.startsWith("video/") || f.name.match(/\.(mp4|mov|avi|mkv|webm)$/i)
    );
    if (validFiles.length === 0) {
      alert("يرجى رفع ملفات فيديو صالحة");
      return;
    }
    setFiles(prev => [...prev, ...validFiles]);
  }, []);

  const removeFile = useCallback((idx) => {
    setFiles(prev => prev.filter((_, i) => i !== idx));
  }, []);

  const handleDrop = useCallback((e) => {
    e.preventDefault();
    setDragOver(false);
    handleFiles(e.dataTransfer.files);
  }, [handleFiles]);

  const handleUpload = async () => {
    if (files.length === 0) return;
    setUploading(true);
    setProgress(0);

    // نمط التحرير من الـ URL (?mode=) — يُختار من واجهة المشاريع. الافتراضي "ai".
    const ALLOWED_MODES = ["ai", "split-broll", "broll-only", "split-motion"];
    const urlMode = typeof window !== "undefined"
      ? new URLSearchParams(window.location.search).get("mode")
      : null;
    const mode = ALLOWED_MODES.includes(urlMode) ? urlMode : "ai";

    try {
      // الفيديو الأساسي — نفس الأسلوب القديم تماماً (فيديو واحد = بلا دمج).
      const mainId = await uploadOne(files[0], mode, setProgress);

      // فيديوهات إضافية (فيديوهين فأكثر) → مشاريع مؤقّتة ثم دمج بالترتيب على الأساسي.
      if (files.length > 1) {
        const extraIds = [];
        for (let i = 1; i < files.length; i++) {
          setStatusMsg(`جاري رفع الفيديو ${i + 1} من ${files.length}...`);
          setProgress(0);
          extraIds.push(await uploadOne(files[i], mode, setProgress));
        }
        await concatExtras(mainId, extraIds);
      }

      await uploadShots(mainId);
      router.push(`/processing/${mainId}`);
    } catch (err) {
      alert("حصل خطأ أثناء الرفع: " + err.message);
      setUploading(false);
    }
  };

  const formatSize = (bytes) => {
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + " MB";
    return (bytes / (1024 * 1024 * 1024)).toFixed(2) + " GB";
  };

  return (
    <div className="upload-page page-enter">
      {/* Background video */}
      <video
        autoPlay muted loop playsInline
        style={{
          position: "fixed", top: 0, left: 0, width: "100vw", height: "100vh",
          objectFit: "cover", zIndex: 0, opacity: 0.25, pointerEvents: "none",
        }}
        src="/bg-video.mp4"
      />
      <div style={{ position: "fixed", top: 0, left: 0, width: "100vw", height: "100vh", zIndex: 0, background: "linear-gradient(180deg, rgba(10,10,18,0.6) 0%, rgba(10,10,18,0.92) 100%)", pointerEvents: "none" }} />

      <h1>محرر الفيديو الذكي</h1>
      <p>ارفع فيديوك وخلّ الذكاء الاصطناعي يتكفّل بالباقي — قص، كابشن، موشن، وتصدير</p>

      <div className="upload-wrapper">
        <div
          className={`upload-zone ${dragOver ? "drag-over" : ""}`}
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDrop}
          onClick={() => files.length === 0 && fileInputRef.current?.click()}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept="video/*"
            multiple
            style={{ display: "none" }}
            onChange={(e) => handleFiles(e.target.files)}
          />

          {files.length === 0 ? (
            <>
              <svg className="upload-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="17 8 12 3 7 8" />
                <line x1="12" y1="3" x2="12" y2="15" />
              </svg>
              <div className="upload-title">اسحب الفيديو هنا</div>
              <div className="upload-subtitle">أو اضغط لاختيار ملف</div>
              <div className="upload-formats">
                <span className="badge badge-accent">MP4</span>
                <span className="badge badge-accent">MOV</span>
                <span className="badge badge-accent">AVI</span>
                <span className="badge badge-accent">WebM</span>
              </div>
            </>
          ) : (
            <div style={{ textAlign: "center" }}>
              <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="var(--success)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ margin: "0 auto 16px" }}>
                <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
                <polyline points="22 4 12 14.01 9 11.01" />
              </svg>
              <div className="upload-title" style={{ fontSize: "var(--font-xl)" }}>تم اختيار {files.length} ملف{files.length > 1 ? "ات" : ""}</div>
              <div style={{ fontSize: "var(--font-xs)", color: "var(--text-secondary)", marginTop: "4px", cursor: "pointer" }} onClick={(e) => { e.stopPropagation(); fileInputRef.current?.click(); }}>+ إضافة المزيد</div>
            </div>
          )}
        </div>

        {files.length > 0 && (
          <div className="fade-in" style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            {files.map((f, i) => (
              <div key={i} className="file-info">
                <div className="file-info-icon">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <polygon points="23 7 16 12 23 17 23 7" />
                    <rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
                  </svg>
                </div>
                <div className="file-info-details">
                  <div className="file-info-name">{f.name}</div>
                  <div className="file-info-meta">{formatSize(f.size)}</div>
                </div>
                {!uploading && (
                  <button className="btn btn-ghost btn-sm" onClick={() => removeFile(i)} style={{ fontSize: "11px" }}>✕</button>
                )}
              </div>
            ))}
            {files.length > 1 && !uploading && (
              <div style={{ fontSize: "var(--font-xs)", color: "var(--accent)", textAlign: "right", padding: "2px 4px" }}>
                ℹ️ بيتم دمج الـ{files.length} فيديوهات بالترتيب في فيديو واحد متّصل.
              </div>
            )}
          </div>
        )}

        {/* لقطاتك الخاصة (B-roll) — أوضح/أكبر + صور مصغّرة + سحب-إفلات. يفهمها الـAI ويوزّعها. */}
        {files.length > 0 && !uploading && (
          <div className="fade-in" style={{ marginTop: "16px", textAlign: "right" }}>
            <div style={{ fontWeight: 700, fontSize: "15px", marginBottom: "4px" }}>🎬 لقطاتك الخاصة (B-roll) — اختياري</div>
            <div style={{ fontSize: "var(--font-xs)", color: "var(--text-secondary)", marginBottom: "10px", lineHeight: 1.6 }}>
              ارفع لقطات منتجك أو مشاهد تبيها تظهر — يفهمها الذكاء الاصطناعي ويوزّعها في الأماكن المناسبة تلقائياً. (حتى ١٠ لقطات، ٦٠ ثانية للقطة)
            </div>
            <input ref={shotInputRef} type="file" accept="video/*" multiple style={{ display: "none" }} onChange={(e) => handleShots(e.target.files)} />
            <div
              onClick={() => shotInputRef.current?.click()}
              onDragOver={(e) => { e.preventDefault(); setShotDragOver(true); }}
              onDragLeave={() => setShotDragOver(false)}
              onDrop={(e) => { e.preventDefault(); setShotDragOver(false); handleShots(e.dataTransfer.files); }}
              style={{
                border: `2px dashed ${shotDragOver ? "var(--accent)" : "var(--border)"}`,
                borderRadius: "14px", padding: "22px 16px", textAlign: "center", cursor: "pointer",
                background: shotDragOver ? "rgba(201,160,78,0.08)" : "var(--bg-secondary)",
                transition: "border-color .15s, background .15s",
              }}
            >
              <div style={{ fontSize: "26px", marginBottom: "6px" }}>🎞️</div>
              <div style={{ fontSize: "var(--font-sm)", fontWeight: 700 }}>اسحب لقطاتك هنا أو اضغط للاختيار</div>
              <div style={{ fontSize: "var(--font-xs)", color: "var(--text-tertiary)", marginTop: "4px" }}>{shotFiles.length}/10 لقطات</div>
            </div>
            {shotFiles.length > 0 && (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(110px, 1fr))", gap: "10px", marginTop: "12px" }}>
                {shotFiles.map((f, i) => (
                  <div key={i} style={{ position: "relative", borderRadius: "10px", overflow: "hidden", background: "#000", border: "1px solid var(--border)" }}>
                    <video src={shotUrls[i]} muted preload="metadata" playsInline style={{ width: "100%", height: "82px", objectFit: "cover", display: "block" }} />
                    <div style={{ fontSize: "10px", color: "var(--text-secondary)", padding: "4px 6px", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", direction: "ltr", textAlign: "left" }}>{f.name}</div>
                    <button onClick={(e) => { e.stopPropagation(); removeShot(i); }} style={{ position: "absolute", top: "4px", left: "4px", width: "20px", height: "20px", borderRadius: "50%", border: "none", background: "rgba(0,0,0,0.65)", color: "#fff", fontSize: "12px", cursor: "pointer", lineHeight: 1 }}>✕</button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* زر البدء — تحت كل شي (بعد الفيديو واللقطات) */}
        {files.length > 0 && (
          !uploading ? (
            <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end", marginTop: "16px" }}>
              <button className="btn btn-ghost btn-sm" onClick={() => { setFiles([]); setShotFiles([]); if (fileInputRef.current) fileInputRef.current.value = ""; }}>إعادة</button>
              <button className="btn btn-primary" onClick={handleUpload}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <polyline points="17 1 21 5 17 9" />
                  <path d="M3 11V9a4 4 0 0 1 4-4h14" />
                </svg>
                ابدأ المعالجة ({files.length} فيديو{shotFiles.length ? ` + ${shotFiles.length} لقطة` : ""})
              </button>
            </div>
          ) : (
            <div style={{ marginTop: "16px" }}>
              <div style={{ fontSize: "var(--font-sm)", color: "var(--text-secondary)", marginBottom: "4px", textAlign: "center" }}>{progress}%</div>
              <div className="progress-bar"><div className="progress-bar-fill" style={{ width: `${progress}%` }} /></div>
              {statusMsg && <div style={{ fontSize: "var(--font-xs)", color: "var(--text-secondary)", marginTop: "6px", textAlign: "center" }}>{statusMsg}</div>}
            </div>
          )
        )}

        {/* Features */}
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "12px", marginTop: "32px" }}>
          {[
            { icon: "✂️", title: "قص ذكي", desc: "حذف السكتات والتكرارات" },
            { icon: "💬", title: "كابشن تلقائي", desc: "تفريغ وعرض مع 3 ستايلات" },
            { icon: "🎬", title: "موشن وبي رول", desc: "عناصر بصرية بالذكاء الاصطناعي" },
          ].map((f, i) => (
            <div key={i} className="card" style={{ padding: "20px", textAlign: "center" }}>
              <div style={{ fontSize: "28px", marginBottom: "8px" }}>{f.icon}</div>
              <div style={{ fontWeight: 600, fontSize: "var(--font-sm)", marginBottom: "4px" }}>{f.title}</div>
              <div style={{ fontSize: "var(--font-xs)", color: "var(--text-secondary)" }}>{f.desc}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
