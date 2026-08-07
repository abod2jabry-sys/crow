"use client";
// upload-manager.js — الرفع يعيش **خارج شجرة React** عمداً.
//
// لماذا: المستخدم يضغط «معالجة» فينتقل فوراً لصفحة المعالجة بينما الملف ما زال
// يُرفع. لو كان الرفع داخل مكوّن صفحة الرفع لانقطع لحظة تفكيك المكوّن. التنقّل
// داخل SPA لا يُفرِّغ الوحدات، فالحالة والطلبات الجارية تبقى حيّة هنا.
//
// صفحة المعالجة تشترك بالحالة عبر subscribeUpload وتنتظر phase="done" قبل أن
// تطلق الخطوة ٠ — فالمستخدم يشوف تقدّم الرفع ثم المعالجة في شاشة واحدة.

const CHUNK_SIZE = 8 * 1024 * 1024;   // تحت سقف جسم الطلب في Next 16 (~10MB)
// رفع القطع **بالتوازي**: كان `for` متتابعاً، أي رحلة ذهاب-وإياب كاملة لكل
// ٨ ميﭺا. ٣ متزامنة تملأ عرض النطاق بلا إغراق الاتصال (الأعلى يزاحم نفسه).
const CHUNK_CONC = 3;
const CHUNK_RETRIES = 2;              // القطعة الفاشلة تعني رفعاً فاشلاً — نعيد المحاولة

let state = { projectId: null, phase: "idle", progress: 0, label: "", error: null };
const listeners = new Set();

function set(patch) {
  state = { ...state, ...patch };
  for (const fn of listeners) { try { fn(state); } catch {} }
}

/** اشترك بحالة الرفع. يُستدعى فوراً بالحالة الحالية. يرجع دالة إلغاء. */
export function subscribeUpload(fn) {
  listeners.add(fn);
  try { fn(state); } catch {}
  return () => listeners.delete(fn);
}

/** حالة الرفع لمشروع بعينه، أو null لو ما فيه رفع يديره هذا المدير (فتح مباشر/إعادة محاولة). */
export function uploadStateFor(projectId) {
  return state.projectId && String(state.projectId) === String(projectId) ? state : null;
}

// يرجع عدد القطع المسموح بالتوازي حسب ازدحام الخادم (يرسله مع كل رد).
async function putChunk(projectId, file, i, totalChunks) {
  const chunk = file.slice(i * CHUNK_SIZE, Math.min((i + 1) * CHUNK_SIZE, file.size));
  for (let attempt = 0; ; attempt++) {
    try {
      const cf = new FormData();
      cf.append("chunk", chunk);
      cf.append("projectId", projectId);
      cf.append("chunkIndex", String(i));
      cf.append("totalChunks", String(totalChunks));
      const r = await fetch("/api/upload-chunked", { method: "PUT", body: cf });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const d = await r.json().catch(() => ({}));
      return Number(d.chunkConcurrency) || null;
    } catch (e) {
      if (attempt >= CHUNK_RETRIES) throw new Error(`فشل رفع الجزء ${i + 1}`);
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }
}

// onId يُستدعى **بمجرد** معرفة معرّف المشروع (بعد init) — قبل رفع أي بايت.
// هذا ما يسمح بالانتقال الفوري لصفحة المعالجة.
async function uploadOne(file, mode, onProg, onId) {
  if (file.size > CHUNK_SIZE) {
    const initRes = await fetch("/api/upload-chunked", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fileName: file.name, fileSize: file.size, action: "init", mode }),
    });
    const { projectId } = await initRes.json();
    if (!projectId) throw new Error("فشل بدء الرفع");
    onId?.(projectId);

    const totalChunks = Math.ceil(file.size / CHUNK_SIZE);
    let doneCount = 0;
    let next = 0;
    // التوازي **متكيّف**: الخادم يرجع chunkConcurrency مع كل قطعة حسب عدد
    // الرافعين الآن. لو دخل رافعون كثر، ينسحب عمّالنا الزائدون فوراً فيصير
    // الرفع قطعة-قطعة — ولا أحد يقف بالطابور، الجميع يتقدّم بحصّة عادلة.
    let allowed = CHUNK_CONC;
    let workers = Math.min(CHUNK_CONC, totalChunks);
    await Promise.all(
      Array.from({ length: workers }, async (_, w) => {
        for (let i = next++; i < totalChunks; i = next++) {
          // عامل زائد عن الحصّة المسموحة ينسحب (يبقى واحد دائماً حتى لا يتوقف الرفع).
          if (w >= allowed && workers > 1) { workers--; next--; return; }
          const conc = await putChunk(projectId, file, i, totalChunks);
          if (conc) allowed = conc;
          doneCount++;
          onProg?.(Math.round((doneCount / totalChunks) * 95));
        }
      })
    );

    const fr = await fetch("/api/upload-chunked", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId, fileName: file.name, action: "finalize" }),
    });
    const res = await fr.json();
    if (res.error) throw new Error(res.error);
    onProg?.(100);
    return projectId;
  }

  // ملف صغير: مسار الرفع المباشر — المعرّف لا يُعرف إلا بعد اكتماله، لكنه
  // ينتهي بثوانٍ فلا يتأخّر الانتقال عملياً.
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
  onId?.(response.projectId);
  return response.projectId;
}

/**
 * يبدأ الرفع ويرجع **معرّف المشروع فوراً** (بمجرد init) — والباقي يكمل بالخلفية.
 * صفحة المعالجة تتابع البقية عبر subscribeUpload.
 */
export function startUpload({ files, shotFiles = [], mode = "ai" }) {
  return new Promise((resolveId, rejectId) => {
    let announced = false;
    const announce = (id) => {
      if (announced) return;
      announced = true;
      set({ projectId: String(id) });   // قبل الإعلان: صفحة المعالجة تبحث بالمعرّف
      resolveId(String(id));
    };

    (async () => {
      try {
        set({ projectId: null, phase: "uploading", progress: 0, error: null, label: "جاري رفع الفيديو…" });
        const mainId = await uploadOne(files[0], mode, (p) => set({ progress: p }), announce);
        announce(mainId);

        // فيديوهات إضافية → مشاريع مؤقّتة تُدمج على الأساسي بالترتيب.
        if (files.length > 1) {
          const extraIds = [];
          for (let i = 1; i < files.length; i++) {
            set({ label: `جاري رفع الفيديو ${i + 1} من ${files.length}…`, progress: 0 });
            extraIds.push(await uploadOne(files[i], mode, (p) => set({ progress: p })));
          }
          set({ label: "جاري دمج الفيديوهات…", progress: 100 });
          try {
            await fetch("/api/project/concat-extra-videos", {
              method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ projectId: mainId, extraProjectIds: extraIds }),
            });
          } catch { /* أفضل جهد — يكمل بالفيديو الأول لو فشل الدمج */ }
        }

        // لقطات المستخدم — فشلها لا يوقف المعالجة (يقدر يضيفها من المحرّر).
        if (shotFiles.length) {
          set({ label: "جاري رفع لقطاتك…" });
          const failed = [];
          for (const f of shotFiles) {
            try {
              const fd = new FormData();
              fd.append("projectId", mainId);
              fd.append("file", f);
              const res = await fetch("/api/project/upload-user-broll", { method: "POST", body: fd });
              const data = await res.json().catch(() => ({}));
              if (!res.ok || data.error) failed.push(f.name);
            } catch { failed.push(f.name); }
          }
          if (failed.length) console.warn("[upload] shots failed:", failed);
        }

        set({ phase: "done", progress: 100, label: "اكتمل الرفع" });
      } catch (e) {
        console.error("[upload] failed:", e);
        set({ phase: "error", error: e?.message || "تعثّر الرفع", label: "تعثّر الرفع" });
        if (!announced) { announced = true; rejectId(e); }
      }
    })();
  });
}

/** تصفير الحالة — تُستدعى عند بدء رفع جديد من صفحة الرفع. */
export function resetUpload() {
  set({ projectId: null, phase: "idle", progress: 0, label: "", error: null });
}
