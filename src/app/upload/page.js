"use client";
import { useState, useRef, useCallback } from "react";
import { useRouter } from "next/navigation";

export default function UploadPage() {
  const [dragOver, setDragOver] = useState(false);
  const [files, setFiles] = useState([]);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const fileInputRef = useRef(null);
  const router = useRouter();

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
    const ALLOWED_MODES = ["ai", "split-broll", "broll-only"];
    const urlMode = typeof window !== "undefined"
      ? new URLSearchParams(window.location.search).get("mode")
      : null;
    const mode = ALLOWED_MODES.includes(urlMode) ? urlMode : "ai";

    const file = files[0];
    const CHUNK_SIZE = 50 * 1024 * 1024; // 50MB chunks

    try {
      if (file.size > CHUNK_SIZE) {
        // Large file — chunked upload
        // Step 1: Init upload
        const initRes = await fetch("/api/upload-chunked", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fileName: file.name, fileSize: file.size, action: "init", mode }),
        });
        const { projectId, uploadId } = await initRes.json();
        if (!projectId) throw new Error("فشل بدء الرفع");

        // Step 2: Upload chunks
        const totalChunks = Math.ceil(file.size / CHUNK_SIZE);
        for (let i = 0; i < totalChunks; i++) {
          const start = i * CHUNK_SIZE;
          const end = Math.min(start + CHUNK_SIZE, file.size);
          const chunk = file.slice(start, end);

          const chunkForm = new FormData();
          chunkForm.append("chunk", chunk);
          chunkForm.append("projectId", projectId);
          chunkForm.append("chunkIndex", i.toString());
          chunkForm.append("totalChunks", totalChunks.toString());

          const chunkRes = await fetch("/api/upload-chunked", { method: "PUT", body: chunkForm });
          if (!chunkRes.ok) throw new Error(`فشل رفع الجزء ${i + 1}`);
          setProgress(Math.round(((i + 1) / totalChunks) * 95));
        }

        // Step 3: Finalize
        const finalRes = await fetch("/api/upload-chunked", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId, fileName: file.name, action: "finalize" }),
        });
        const result = await finalRes.json();
        if (result.error) throw new Error(result.error);
        setProgress(100);
        router.push(`/processing/${projectId}`);
      } else {
        // Small file — direct upload with XHR
        const formData = new FormData();
        formData.append("video", file);

        const response = await new Promise((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          xhr.upload.onprogress = (e) => {
            if (e.lengthComputable) setProgress(Math.round((e.loaded / e.total) * 100));
          };
          xhr.onload = () => {
            if (xhr.status === 200) resolve(JSON.parse(xhr.responseText));
            else reject(new Error("فشل الرفع"));
          };
          xhr.onerror = () => reject(new Error("خطأ بالاتصال"));
          xhr.open("POST", "/api/upload?mode=" + encodeURIComponent(mode));
          xhr.send(formData);
        });

        router.push(`/processing/${response.projectId}`);
      }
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
            {!uploading ? (
              <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end" }}>
                <button className="btn btn-ghost btn-sm" onClick={() => { setFiles([]); fileInputRef.current.value = ""; }}>إعادة</button>
                <button className="btn btn-primary" onClick={handleUpload}>
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <polyline points="17 1 21 5 17 9" />
                    <path d="M3 11V9a4 4 0 0 1 4-4h14" />
                  </svg>
                  ابدأ المعالجة ({files.length} ملف{files.length > 1 ? "ات" : ""})
                </button>
              </div>
            ) : (
              <div style={{ minWidth: "120px" }}>
                <div style={{ fontSize: "var(--font-sm)", color: "var(--text-secondary)", marginBottom: "4px", textAlign: "center" }}>{progress}%</div>
                <div className="progress-bar"><div className="progress-bar-fill" style={{ width: `${progress}%` }} /></div>
              </div>
            )}
          </div>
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
