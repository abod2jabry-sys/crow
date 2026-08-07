"use client";
import { memo, useRef, useEffect, useState } from "react";
import { CREDIT_COSTS, ensureCredits, refreshCredits } from "@/lib/credits-client";
import { notify } from "@/lib/notify";

// Crisp 1.5-stroke inline SVGs — a small icon set used across the chat panel.
// We avoid emojis entirely (user feedback: "الايقوانت باين موقع عادي مو
// اخترافيه"). Stroke uses currentColor so we recolor via CSS.
const I = {
  user: (p) => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...p}><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-7 8-7s8 3 8 7"/></svg>),
  spark: (p) => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M12 2v6"/><path d="M12 16v6"/><path d="M2 12h6"/><path d="M16 12h6"/><path d="M4.93 4.93l4.24 4.24"/><path d="M14.83 14.83l4.24 4.24"/><path d="M19.07 4.93l-4.24 4.24"/><path d="M9.17 14.83l-4.24 4.24"/></svg>),
  send: (p) => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4 20-7z"/></svg>),
  stop: (p) => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...p}><rect x="6" y="6" width="12" height="12" rx="2"/></svg>),
  mic: (p) => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...p}><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0"/><line x1="12" y1="18" x2="12" y2="22"/></svg>),
  recording: (p) => (<svg viewBox="0 0 24 24" fill="currentColor" {...p}><circle cx="12" cy="12" r="6"/></svg>),
  loader: (p) => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" {...p}><path d="M12 3a9 9 0 1 0 9 9"/></svg>),
  // Action badges
  trash: (p) => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...p}><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>),
  check: (p) => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...p}><polyline points="20 6 9 17 4 12"/></svg>),
  target: (p) => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...p}><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.5"/></svg>),
  scissors: (p) => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...p}><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><line x1="20" y1="4" x2="8.12" y2="15.88"/><line x1="14.47" y1="14.48" x2="20" y2="20"/><line x1="8.12" y1="8.12" x2="12" y2="12"/></svg>),
  motion: (p) => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M3 12h4l3-8 4 16 3-8h4"/></svg>),
  film: (p) => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...p}><rect x="2" y="3" width="20" height="18" rx="2"/><line x1="7" y1="3" x2="7" y2="21"/><line x1="17" y1="3" x2="17" y2="21"/><line x1="2" y1="9" x2="22" y2="9"/><line x1="2" y1="15" x2="22" y2="15"/></svg>),
  bulb: (p) => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M9 21h6"/><path d="M10 17h4"/><path d="M12 3a6 6 0 0 1 4 10.5c-.5.5-1 1.3-1 2.5H9c0-1.2-.5-2-1-2.5A6 6 0 0 1 12 3z"/></svg>),
  text: (p) => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...p}><polyline points="4 7 4 4 20 4 20 7"/><line x1="9" y1="20" x2="15" y2="20"/><line x1="12" y1="4" x2="12" y2="20"/></svg>),
  swap: (p) => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...p}><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>),
  star: (p) => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...p}><polygon points="12 2 15 9 22 9.3 17 14 18.5 21 12 17.5 5.5 21 7 14 2 9.3 9 9 12 2"/></svg>),
  upload: (p) => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>),
};

// Map an action.type → its small icon + label.
const ACTION_META = {
  set_type:           (a) => ({ icon: a.value === "remove" ? I.trash : I.check, label: a.value === "remove" ? "حذف" : "إبقاء" }),
  seek:               () => ({ icon: I.target,    label: "انتقال" }),
  split:              () => ({ icon: I.scissors,  label: "قص" }),
  add_motion:         () => ({ icon: I.motion,    label: "موشن" }),
  add_broll:          () => ({ icon: I.film,      label: "بي رول" }),
  add_broll_pexels:   () => ({ icon: I.film,      label: "Pexels" }),
  highlight_segment:  () => ({ icon: I.bulb,      label: "تمييز" }),
  set_caption_style:  () => ({ icon: I.text,      label: "كابشن" }),
  add_transition:     () => ({ icon: I.swap,      label: "انتقالة" }),
  add_key_point:      () => ({ icon: I.star,      label: "نقطة مهمة" }),
  request_user_upload:() => ({ icon: I.upload,    label: "طلب رفع" }),
};

// م٩: قائمة الاقتراحات القابلة للتنفيذ — تُعرض في الحالة الفارغة وعبر زر
// "الاقتراحات" الدائم فوق الإدخال (المستخدم يبيها متاحة في أي وقت).
const CHAT_SUGGESTIONS = [
  { icon: I.bulb,   text: "حلّل الفيديو واقترح أوامر" },
  { icon: I.motion, text: "وين أماكن تحتاج موشن؟ ضيف لها" },
  { icon: I.upload, text: "وين منتجات/لوقوهات تحتاج رفع؟" },
  { icon: I.film,   text: "اقترح بي رول للمفاهيم" },
  { icon: I.trash,  text: "احذف الفراغات والسكتات" },
  { icon: I.star,   text: "عرض التصدير النهائي" },
];

function AIChatPanel({ projectId, aiCommand, setAiCommand, aiProcessing, aiMessages, executeAICommand, streamingText, handleUploadForRequest, cancelAICommand, chatHistoryReady = true }) {
  const [showSuggestions, setShowSuggestions] = useState(false);
  const messagesEndRef = useRef(null);
  const inputRef = useRef(null);
  const [uploadingRequestId, setUploadingRequestId] = useState(null);
  const [isRecording, setIsRecording] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState(""); // "listening" | "transcribing" | ""
  const recognitionRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const chunksRef = useRef([]);
  const recordingModeRef = useRef(""); // "speech-api" | "groq"
  const autoAnalyzedRef = useRef(false);

  // Attached media (images/videos dragged onto chat) — shown as thumbnails
  // above the input, kept in sync with window.__chatPendingFiles so the
  // existing upload pipeline still works without changes.
  const [attachments, setAttachments] = useState([]);
  // Selected timeline clip context — set by the editor when the user clicks
  // a clip "to discuss in chat". We render it as a card above the input so
  // the user can write things like "بدّل هالكليب بصورة أخرى".
  const [selectedClipCtx, setSelectedClipCtx] = useState(null);

  // Bridge: editor dispatches `chat:select-clip` with detail={item} and
  // `chat:clear-clip` to clear. Using events keeps this panel pluggable
  // without prop-drilling a setter from the page.
  useEffect(() => {
    const onSelect = (e) => setSelectedClipCtx(e.detail || null);
    const onClear = () => setSelectedClipCtx(null);
    window.addEventListener("chat:select-clip", onSelect);
    window.addEventListener("chat:clear-clip", onClear);
    return () => {
      window.removeEventListener("chat:select-clip", onSelect);
      window.removeEventListener("chat:clear-clip", onClear);
    };
  }, []);

  // Keep the global file array in sync with the visible attachment chips.
  // executeAICommand reads window.__chatPendingFiles directly, so we treat
  // it as the source of truth for what gets uploaded on send.
  useEffect(() => {
    if (typeof window !== "undefined") {
      window.__chatPendingFiles = attachments.map(a => a.file);
    }
  }, [attachments]);

  // Same bridge for the selected clip — executeAICommand picks it up so the
  // backend prompt can see which clip the user is referring to.
  useEffect(() => {
    if (typeof window !== "undefined") {
      window.__chatSelectedClip = selectedClipCtx || null;
    }
  }, [selectedClipCtx]);

  const addAttachments = (fileList) => {
    const incoming = Array.from(fileList || []).filter(f => f.type.startsWith("image/") || f.type.startsWith("video/"));
    if (incoming.length === 0) return;
    const next = incoming.map(file => ({
      id: `${file.name}-${file.size}-${Math.random().toString(36).slice(2, 7)}`,
      file,
      kind: file.type.startsWith("image/") ? "image" : "video",
      url: URL.createObjectURL(file),
    }));
    setAttachments(prev => [...prev, ...next]);
  };

  // طلب المستخدم: الرفع ما يكون بمكان مخصص — السحب والإفلات يشتغل على لوحة
  // الشات **كلها** + زر ➕ دائم جنب مربع الكتابة. dragDepth يمنع وميض
  // المؤشر عند المرور فوق العناصر الداخلية (dragleave يطلق لكل عنصر).
  const [dragActive, setDragActive] = useState(false);
  const dragDepthRef = useRef(0);
  const onPanelDragOver = (e) => { e.preventDefault(); };
  const onPanelDragEnter = (e) => {
    e.preventDefault();
    dragDepthRef.current++;
    setDragActive(true);
  };
  const onPanelDragLeave = () => {
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragActive(false);
  };
  const onPanelDrop = (e) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    setDragActive(false);
    // 1. ملفات من سطح المكتب (صور/فيديو) → مرفقات تُرفع مع الرسالة القادمة.
    const files = e.dataTransfer?.files;
    if (files && files.length > 0) {
      const media = Array.from(files).filter(f => f.type.startsWith("image/") || f.type.startsWith("video/"));
      if (media.length > 0) {
        addAttachments(media);
        inputRef.current?.focus();
        return;
      }
    }
    // 2. سحب مقطع من التايم لاين (السلوك الموجود).
    try {
      const dataStr = e.dataTransfer.getData("application/json");
      if (dataStr) {
        const data = JSON.parse(dataStr);
        if (data.type === "timeline-segment" && data.text) {
          setSelectedClipCtx({
            id: data.id || `seg-${Date.now()}`,
            text: data.text,
            start: data.start,
            end: data.end,
            kind: data.clipKind || "segment",
          });
          inputRef.current?.focus();
        }
      }
    } catch (err) {}
  };

  const removeAttachment = (id) => {
    setAttachments(prev => {
      const target = prev.find(a => a.id === id);
      if (target) { try { URL.revokeObjectURL(target.url); } catch {} }
      return prev.filter(a => a.id !== id);
    });
  };

  // Cleanup blob URLs on unmount.
  useEffect(() => () => {
    attachments.forEach(a => { try { URL.revokeObjectURL(a.url); } catch {} });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // After a send completes, the editor clears window.__chatPendingFiles.
  // Clear our local state too so the chips disappear.
  useEffect(() => {
    if (!aiProcessing && attachments.length > 0) {
      // If the global array was wiped (sent) but we still hold attachments,
      // assume the send consumed them.
      if (typeof window !== "undefined" && (!window.__chatPendingFiles || window.__chatPendingFiles.length === 0)) {
        attachments.forEach(a => { try { URL.revokeObjectURL(a.url); } catch {} });
        setAttachments([]);
      }
    }
  }, [aiProcessing]); // eslint-disable-line react-hooks/exhaustive-deps

  // First-time-on-project auto-analysis. User direction:
  // "اول مايفتح المشروع مو جالس يحلل المقطع ويقترح المطلوب" — when the
  // project opens, the AI should analyse it and suggest actions WITHOUT
  // requiring the user to click anything. We fire the canonical analysis
  // command once per project per browser session (sessionStorage key) so
  // navigating back into the same project doesn't re-spend Claude tokens.
  useEffect(() => {
    if (!projectId || autoAnalyzedRef.current) return;
    // م٢: انتظر تحميل تاريخ الشات قبل القرار — وإلا قد ينطلق التحليل التلقائي
    // فوق محادثة محفوظة من جلسة سابقة (سباق async).
    if (!chatHistoryReady) return;
    if (aiMessages && aiMessages.length > 0) { autoAnalyzedRef.current = true; return; }
    if (aiProcessing || streamingText) return;
    const sessionKey = `ai-auto-analyzed:${projectId}`;
    try { if (sessionStorage.getItem(sessionKey)) { autoAnalyzedRef.current = true; return; } } catch {}
    autoAnalyzedRef.current = true;
    try { sessionStorage.setItem(sessionKey, "1"); } catch {}
    const analyzeCmd = "حلّل الفيديو تحليلاً أولياً: تقرير جودة قصير (قوة الافتتاحية + الإيقاع + ملاحظة بصرية إن لزم) ثم قائمة أوامر قابلة للتنفيذ (أزرار فقط): موشن/بيرول/رفع/مؤثرات";
    // Tiny delay so the project payload (segments / motion codes) has had
    // a chance to load into the editor's context block.
    setTimeout(() => { try { executeAICommand(analyzeCmd); } catch {} }, 800);
  }, [projectId, aiMessages, aiProcessing, streamingText, executeAICommand, chatHistoryReady]);

  // Try Web Speech API first, fallback to MediaRecorder + Groq
  const startRecording = async () => {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;

    if (SpeechRecognition) {
      try {
        const recognition = new SpeechRecognition();
        recognition.lang = "ar-SA";
        recognition.continuous = true;
        recognition.interimResults = true;
        recognitionRef.current = recognition;
        recordingModeRef.current = "speech-api";

        let gotResult = false;
        recognition.onresult = (e) => {
          gotResult = true;
          let final = "";
          let interim = "";
          for (let i = 0; i < e.results.length; i++) {
            const t = e.results[i][0].transcript;
            if (e.results[i].isFinal) {
              final += t + " ";
            } else {
              interim = t;
            }
          }
          setAiCommand((final + interim).trim());
        };

        recognition.onerror = (e) => {
          console.warn("Speech API failed:", e.error, "— falling back to Groq");
          recognition.abort();
          recordingModeRef.current = "";
          startGroqRecording();
        };

        recognition.onend = () => {
          if (recordingModeRef.current !== "speech-api") return;
          setIsRecording(false);
          setVoiceStatus("");
          recordingModeRef.current = "";
        };

        recognition.start();
        setIsRecording(true);
        setVoiceStatus("listening");
        return;
      } catch (err) {
        console.warn("Speech API init failed:", err);
      }
    }

    // Fallback: MediaRecorder + Groq
    await startGroqRecording();
  };

  const startGroqRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mediaRecorder = new MediaRecorder(stream, { mimeType: "audio/webm" });
      mediaRecorderRef.current = mediaRecorder;
      chunksRef.current = [];
      recordingModeRef.current = "groq";

      mediaRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };

      mediaRecorder.onstop = async () => {
        stream.getTracks().forEach(t => t.stop());
        const blob = new Blob(chunksRef.current, { type: "audio/webm" });
        if (blob.size < 1000) { setVoiceStatus(""); return; }
        setVoiceStatus("transcribing");
        try {
          const fd = new FormData();
          fd.append("audio", blob, "voice.webm");
          const res = await fetch("/api/voice-transcribe", { method: "POST", body: fd });
          const data = await res.json();
          if (data.text) {
            setAiCommand(data.text);
            executeAICommand(data.text);
          }
        } catch (err) {
          console.error("Groq transcription failed:", err);
        } finally {
          setVoiceStatus("");
          recordingModeRef.current = "";
        }
      };

      mediaRecorder.start();
      setIsRecording(true);
      setVoiceStatus("listening");
    } catch (err) {
      console.error("Microphone access denied:", err);
      setVoiceStatus("");
    }
  };

  const stopRecording = () => {
    if (recordingModeRef.current === "speech-api" && recognitionRef.current) {
      // Get final text from input before stopping
      const currentText = document.querySelector(".ai-chat-input")?.value || "";
      recognitionRef.current.stop();
      setIsRecording(false);
      setVoiceStatus("");
      recordingModeRef.current = "";
      if (currentText.trim()) {
        setTimeout(() => executeAICommand(currentText.trim()), 100);
      }
    } else if (recordingModeRef.current === "groq" && mediaRecorderRef.current) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
    }
  };

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [aiMessages, streamingText]);

  // Render message bubble — supports:
  //   {{زر: نص}}            → action chip (clickable button that runs the command)
  //   {{رفع: time=12,desc=وصف اللقطة}}  → upload button (opens file picker, uploads at given time)
  // When `actions` is provided, we use it to validate upload chips: upload
  // chips are only rendered if there's a matching request_user_upload action.
  const renderBubble = (text, actions) => {
    if (!text) return null;
    // Combined regex: matches either {{زر: ...}} or {{رفع: ...}}
    // Defensive filter (user rule): a "رفع لقطة" chip should only ever appear
    // when the AI actually emitted a request_user_upload action. Some models
    // still paste {{رفع:...}} as decoration — we strip those below so the user
    // never sees an upload button for a motion/price/feature suggestion.
    const parts = [];
    const regex = /\{\{(زر|رفع|وين):\s*([^}]+?)\}\}/g;
    let lastIndex = 0;
    let m;
    let key = 0;
    while ((m = regex.exec(text)) !== null) {
      // Push the plain text before this match
      if (m.index > lastIndex) {
        parts.push(<span key={`t-${key++}`} style={{ whiteSpace: "pre-wrap" }}>{text.substring(lastIndex, m.index)}</span>);
      }
      const kind = m[1];
      const content = m[2].trim();
      if (kind === "وين") {
        // ف٧ب: زر «وين؟» — يقفز المؤشر لموضع اللقطة المقترحة على التايم لاين.
        const t = parseFloat((content.match(/[\d.]+/) || ["0"])[0]);
        parts.push(
          <button
            key={`w-${key++}`}
            className="ai-action-chip"
            title="اعرض مكان هذه اللقطة على التايم لاين"
            onClick={() => { try { window.__locateClip && window.__locateClip(t); } catch {} }}
          >
            👁 وين؟
          </button>
        );
      } else if (kind === "زر") {
        parts.push(
          <button
            key={`b-${key++}`}
            className="ai-action-chip"
            onClick={() => { setAiCommand(content); executeAICommand(content); }}
          >
            ⚡ {content}
          </button>
        );
      } else if (kind === "رفع") {
        // Parse params: time=12,desc=...
        const params = {};
        content.split(",").forEach(pair => {
          const [k, ...vparts] = pair.split("=");
          if (k && vparts.length > 0) params[k.trim()] = vparts.join("=").trim();
        });
        const time = parseFloat(params.time || "0");
        const desc = params.desc || params.description || "لقطة";
        // If the message has an action list and there's NO request_user_upload
        // action matching roughly this time, skip the chip entirely. This is
        // the client-side guard against the AI hallucinating upload buttons
        // for motion/price/feature suggestions.
        if (Array.isArray(actions) && actions.length > 0) {
          const hasMatch = actions.some(a =>
            a?.type === "request_user_upload" &&
            (a.time == null || Math.abs(Number(a.time) - time) < 0.6)
          );
          if (!hasMatch) {
            // Drop this chip — treat it as no-op text.
            lastIndex = m.index + m[0].length;
            continue;
          }
        }
        const reqId = `${time}-${desc}`;
        const isUploading = uploadingRequestId === reqId;
        parts.push(
          <label
            key={`u-${key++}`}
            className={`ai-upload-chip ${isUploading ? "uploading" : ""}`}
            title={`ارفع لقطة لـ "${desc}" عند ${time.toFixed(1)}ث`}
          >
            {isUploading ? "⏳ جاري الرفع..." : "📤 رفع لقطة"}
            <input
              type="file"
              accept="image/*,video/*"
              style={{ display: "none" }}
              disabled={isUploading}
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                setUploadingRequestId(reqId);
                try {
                  await handleUploadForRequest(file, time, desc);
                } finally {
                  setUploadingRequestId(null);
                  e.target.value = ""; // reset input
                }
              }}
            />
          </label>
        );
      }
      lastIndex = m.index + m[0].length;
    }
    // Push remaining text
    if (lastIndex < text.length) {
      parts.push(<span key={`t-${key++}`} style={{ whiteSpace: "pre-wrap" }}>{text.substring(lastIndex)}</span>);
    }
    return parts;
  };

  return (
    <div
      className="ai-chat-panel"
      style={{ position: "relative" }}
      onDragOver={onPanelDragOver}
      onDragEnter={onPanelDragEnter}
      onDragLeave={onPanelDragLeave}
      onDrop={onPanelDrop}
    >
      {/* مؤشر الإفلات — يغطي اللوحة كلها أثناء السحب */}
      {dragActive && (
        <div style={{
          position: "absolute", inset: 6, zIndex: 50, pointerEvents: "none",
          border: "2px dashed var(--accent, #7c3aed)", borderRadius: 12,
          background: "rgba(124,58,237,0.08)",
          display: "flex", alignItems: "center", justifyContent: "center",
        }}>
          <div style={{ fontSize: 13, fontWeight: 800, color: "var(--accent, #a78bfa)", background: "rgba(0,0,0,0.55)", padding: "8px 16px", borderRadius: 999 }}>
            📤 أفلت الصورة/الفيديو هنا
          </div>
        </div>
      )}
      {/* Messages */}
      <div className="ai-chat-messages">
        {aiMessages.length === 0 && !streamingText && (
          <div className="ai-chat-empty">
            <div className="ai-chat-empty-icon"><I.spark width="28" height="28" /></div>
            <p>اكتب أمر للذكاء الاصطناعي</p>
            <div className="ai-chat-suggestions">
              {CHAT_SUGGESTIONS.map(({ icon: Ic, text }, i) => (
                <button key={i} className="ai-chat-suggestion" onClick={() => { setAiCommand(text); executeAICommand(text); }}>
                  <Ic className="ai-chat-suggestion-icon" width="14" height="14" />
                  <span>{text}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {aiMessages.map((msg, i) => (
          <div key={i} className={`ai-chat-msg ${msg.role}`}>
            <div className="ai-chat-msg-avatar">
              {msg.role === "user" ? <I.user width="16" height="16" /> : <I.spark width="16" height="16" />}
            </div>
            <div className="ai-chat-msg-bubble">
              {/* صورة مصغّرة للقطة المعلّمة التي خصّتها هذه الرسالة. */}
              {msg.clipThumb?.url && (
                <div className="ai-chat-msg-clip-thumb" title="هذه الرسالة تخص هذه اللقطة">
                  {msg.clipThumb.kind === "image" ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={msg.clipThumb.url} alt="اللقطة المعلّمة" />
                  ) : (
                    <video src={msg.clipThumb.url} muted playsInline preload="metadata" />
                  )}
                </div>
              )}
              {renderBubble(msg.text, msg.actions)}
              {msg.actions && msg.actions.length > 0 && (
                <div className="ai-actions-summary">
                  {msg.actions.map((a, j) => {
                    const meta = ACTION_META[a.type];
                    const m = meta ? meta(a) : null;
                    const Ic = m?.icon;
                    return (
                      <span key={j} className="ai-action-badge">
                        {Ic ? <Ic className="ai-action-badge-icon" width="12" height="12" /> : null}
                        <span>{m?.label || a.type}</span>
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        ))}

        {/* Streaming indicator — upload chips stay hidden until actions land
            (actions=undefined while streaming → renderBubble suppresses any
            stray {{رفع:}} placeholders until the real action set is known). */}
        {streamingText && (
          <div className="ai-chat-msg ai">
            <div className="ai-chat-msg-avatar"><I.spark width="16" height="16" /></div>
            <div className="ai-chat-msg-bubble ai-streaming">
              {renderBubble(streamingText, [])}
              <span className="ai-cursor">▊</span>
            </div>
          </div>
        )}

        {/* Processing indicator (non-streaming fallback) */}
        {aiProcessing && !streamingText && (
          <div className="ai-chat-msg ai">
            <div className="ai-chat-msg-avatar"><I.spark width="16" height="16" /></div>
            <div className="ai-chat-msg-bubble">
              <div className="ai-thinking">
                <span className="ai-thinking-dot"></span>
                <span className="ai-thinking-dot"></span>
                <span className="ai-thinking-dot"></span>
              </div>
            </div>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Input — السحب والإفلات صار على لوحة الشات كلها (الجذر فوق)، مو هنا فقط. */}
      <div
        className="ai-chat-input-area"
        style={{ position: "relative" }}
      >
        {/* Selected clip card — appears when user clicks/drops a clip into chat */}
        {selectedClipCtx && (
          <div className="ai-chat-clip-card">
            {/* Visual preview: image for image broll, video first-frame for video
                broll/split, generic icon for motion-only (code-rendered) clips. */}
            {selectedClipCtx.previewUrl ? (
              <div className="ai-chat-clip-card-preview">
                {selectedClipCtx.previewKind === "image" ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={selectedClipCtx.previewUrl} alt="preview" />
                ) : (
                  <video src={selectedClipCtx.previewUrl} muted playsInline preload="metadata" />
                )}
              </div>
            ) : (
              <div className="ai-chat-clip-card-icon">
                {selectedClipCtx.kind === "motion" ? "🎬" :
                 selectedClipCtx.kind === "broll" ? "🎥" :
                 selectedClipCtx.kind === "split" ? "🔀" : "🎯"}
              </div>
            )}
            <div className="ai-chat-clip-card-body">
              <div className="ai-chat-clip-card-label">
                {selectedClipCtx.kind === "broll" ? "بي رول محدّد" :
                 selectedClipCtx.kind === "split" ? "سبلت محدّد" :
                 selectedClipCtx.kind === "motion" ? "موشن محدّد" : "مقطع محدّد"}
                {typeof selectedClipCtx.start === "number" && (
                  <span style={{ opacity: 0.6, marginInlineStart: 6, fontSize: 11 }}>
                    {selectedClipCtx.start.toFixed(1)}–{(selectedClipCtx.end ?? selectedClipCtx.start).toFixed(1)}ث
                  </span>
                )}
              </div>
              {/* ف٧أ: لا نعرض شرح/تفاصيل اللقطة — الشكل (الصورة) فقط. */}
            </div>
            <button
              className="ai-chat-clip-card-x"
              onClick={() => setSelectedClipCtx(null)}
              title="إلغاء التحديد"
            >✕</button>
          </div>
        )}

        {/* Attachment thumbnails */}
        {attachments.length > 0 && (
          <div className="ai-chat-attachments">
            {attachments.map(a => (
              <div key={a.id} className={`ai-chat-attachment ai-chat-attachment-${a.kind}`}>
                {a.kind === "image" ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={a.url} alt={a.file.name} />
                ) : (
                  <video src={a.url} muted playsInline />
                )}
                <span className="ai-chat-attachment-kind">{a.kind === "image" ? "📸" : "🎥"}</span>
                <button
                  className="ai-chat-attachment-x"
                  onClick={() => removeAttachment(a.id)}
                  title="إزالة"
                >✕</button>
              </div>
            ))}
            <label className="ai-chat-attachment ai-chat-attachment-add" title="إضافة المزيد">
              <span style={{ fontSize: 24, color: "#8e8e93" }}>＋</span>
              <input
                type="file"
                accept="image/*,video/*"
                multiple
                style={{ display: "none" }}
                onChange={(e) => { addAttachments(e.target.files); e.target.value = ""; }}
              />
            </label>
          </div>
        )}

        {/* م٩: بوب-أوفر الاقتراحات (يفتحه زر اللمبة في صف الإدخال تحت). */}
        {showSuggestions && (
          <div className="ai-chat-suggestions" style={{ flexBasis: "100%", margin: "8px 10px 0" }}>
            {CHAT_SUGGESTIONS.map(({ icon: Ic, text }, i) => (
              <button
                key={i}
                className="ai-chat-suggestion"
                onClick={() => { setShowSuggestions(false); setAiCommand(text); executeAICommand(text); }}
              >
                <Ic className="ai-chat-suggestion-icon" width="14" height="14" />
                <span>{text}</span>
              </button>
            ))}
          </div>
        )}

        <input
          ref={inputRef}
          value={aiCommand}
          onChange={(e) => setAiCommand(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !aiProcessing) {
              e.preventDefault();
              executeAICommand(aiCommand);
            } else if (e.key === "Escape" && aiProcessing && cancelAICommand) {
              e.preventDefault();
              cancelAICommand();
            }
          }}
          placeholder={aiProcessing ? "🛑 اضغط للإلغاء…" : voiceStatus === "listening" ? "🎤 تكلم الآن..." : voiceStatus === "transcribing" ? "⏳ جاري التحويل..." : "اكتب أمر... أو اسحب مقطع هنا"}
          // Input stays editable while AI runs — user can type the next message
          // or hit Escape to cancel the current one.
          className="ai-chat-input"
          dir="rtl"
        />
        {/* زر ➕ لرفع صورة/فيديو — أيقونة شفافة بصف الإدخال (طلب المستخدم). */}
        <label
          className="ai-chat-mic"
          title="أرفق صورة أو فيديو"
          style={{ cursor: "pointer" }}
        >
          <span style={{ fontSize: 19, lineHeight: 1, fontWeight: 700 }}>＋</span>
          <input
            type="file"
            accept="image/*,video/*"
            multiple
            style={{ display: "none" }}
            onChange={(e) => { addAttachments(e.target.files); e.target.value = ""; inputRef.current?.focus(); }}
          />
        </label>
        {/* زر الاقتراحات — انتقل من الدائرة الطافية فوق الشات لصف الإدخال (طلب المستخدم). */}
        <button
          type="button"
          onClick={() => setShowSuggestions((s) => !s)}
          title="اقتراحات سريعة"
          className={`ai-chat-mic ${showSuggestions ? "active" : ""}`}
        >
          <I.bulb width="17" height="17" />
        </button>
        {/* ف١٦: رجوع زر تسجيل الفويس في صف الإدخال. */}
        <button
          onClick={isRecording ? stopRecording : startRecording}
          disabled={aiProcessing || voiceStatus === "transcribing"}
          className={`ai-chat-mic ${isRecording ? "recording" : ""} ${voiceStatus === "transcribing" ? "transcribing" : ""}`}
          title={voiceStatus === "transcribing" ? "جاري التحويل..." : isRecording ? "إيقاف التسجيل" : "تحدث بالعربي"}
          type="button"
        >
          {voiceStatus === "transcribing" ? <I.loader className="ai-spin" width="16" height="16" /> :
           isRecording ? <I.recording width="14" height="14" /> :
           <I.mic width="16" height="16" />}
        </button>
        {/* كلفة الأمر ظاهرة دائماً قبل الضغط — كانت مخفيّة خلف الهوفر فقط. */}
        {!aiProcessing && (
          <span className="credit-hint" title="كل أمر شات يخصم من رصيد الكردت">
            ⚡{CREDIT_COSTS.chat}
          </span>
        )}
        {aiProcessing ? (
          // When the AI is thinking, swap the send button for a Stop button
          // so the user can take back / cancel the request mid-flight.
          <button
            onClick={() => cancelAICommand && cancelAICommand()}
            className="ai-chat-send ai-chat-send-stop"
            title="إيقاف / إلغاء"
          >
            <I.stop width="16" height="16" />
          </button>
        ) : (
          <button
            onClick={async () => {
              // فحص كفاية الرصيد قبل الرحلة (رسالة مبكرة). الخصم الفعلي
              // يتم على السيرفر داخل /api/project/ai-agent.
              const r = await ensureCredits(CREDIT_COSTS.chat);
              if (!r.ok) { notify.error(`رصيدك ما يكفي لهذا الأمر — يحتاج ${CREDIT_COSTS.chat} كردت.`); return; }
              try { await executeAICommand(aiCommand); } finally { refreshCredits(); }
            }}
            disabled={!aiCommand.trim()}
            className="ai-chat-send"
            data-credit-cost={CREDIT_COSTS.chat}
            // زر أيقوني ضيّق — الشارة تُعرض بجانبه (credit-hint) لا داخله.
            data-credit-badge="off"
            title={`إرسال — يكلّف ${CREDIT_COSTS.chat} كردت`}
          >
            <I.send width="16" height="16" />
          </button>
        )}
      </div>
    </div>
  );
}

export default memo(AIChatPanel);
