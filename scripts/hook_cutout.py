#!/usr/bin/env python3
"""
hook_cutout.py — Hook 5 ("الشخص المعزول فوق B-roll").

يقص الشخص المتكلّم من أول ثواني الفيديو (نافذة الهوك) عبر MediaPipe selfie
segmentation، ويركّبه مباشرةً فوق لقطة B-roll (فيديو أو صورة)، وينتج mp4 عادي
واحد — بلا قناة alpha (ffmpeg-static لا يرمّز VP9/VP8 alpha فعلياً، فنتجنّبها).

التركيب يتم مسبقاً (pre-merge) فيخرج ملف واحد تستهلكه المعاينة والرندر بالتساوي
→ معاينة==رندر مضمونة.

الاستخدام:
    python3 hook_cutout.py '<json-config>'      (الوسيط: JSON كنص)
    echo '<json-config>' | python3 hook_cutout.py -   (أو عبر stdin)

config:
    {
      "cutVideo":  "projects/<id>/cut.mp4",     # مصدر المتكلّم (إلزامي)
      "broll":     "projects/<id>/x.mp4|.jpg",   # الخلفية (فيديو أو صورة) (إلزامي)
      "output":    "projects/<id>/hook5.mp4",    # الناتج (إلزامي)
      "model":     "scripts/selfie_segmenter.tflite",  # نموذج الـ segmentation
      "ffmpeg":    "node_modules/ffmpeg-static/ffmpeg", # ثنائي ffmpeg
      "startSec":  0.0,        # بداية نافذة الهوك داخل cutVideo
      "durationSec": 3.5,      # مدة الهوك
      "fps":       30,         # إطارات/ثانية للناتج
      "feather":   2.0,        # تنعيم حواف القص (gaussian sigma)
      "smooth":    0.6         # EMA زمني للقناع (0=بلا، 1=ثابت) لتقليل الارتجاف
    }

يطبع JSON على stdout: {"ok":true,"output":...,"frames":N,"width":W,"height":H}
"""

import sys, os, json, subprocess, tempfile, shutil

def log(*a):
    print("[hook_cutout]", *a, file=sys.stderr, flush=True)

def read_config():
    arg = sys.argv[1] if len(sys.argv) > 1 else "-"
    raw = sys.stdin.read() if arg == "-" else arg
    return json.loads(raw)

def run(cmd):
    p = subprocess.run(cmd, capture_output=True, text=True)
    if p.returncode != 0:
        raise RuntimeError(f"cmd failed: {' '.join(cmd[:3])}... \n{p.stderr[-800:]}")
    return p.stdout

def main():
    import numpy as np
    import cv2
    import mediapipe as mp
    from mediapipe.tasks import python as mp_python
    from mediapipe.tasks.python import vision

    cfg = read_config()
    cut_video   = cfg["cutVideo"]
    broll       = cfg["broll"]
    output      = cfg["output"]
    model       = cfg.get("model", "scripts/selfie_segmenter.tflite")
    ffmpeg      = cfg.get("ffmpeg", "node_modules/ffmpeg-static/ffmpeg")
    start_sec   = float(cfg.get("startSec", 0.0))
    dur_sec     = float(cfg.get("durationSec", 3.5))
    fps         = int(cfg.get("fps", 30))
    feather       = float(cfg.get("feather", 0.8))
    smooth        = float(cfg.get("smooth", 0.6))
    outline       = bool(cfg.get("outline", False))
    outline_width = int(cfg.get("outlineWidth", 12))
    mask_cache    = cfg.get("maskCache")        # مجلد لحفظ/قراءة الأقنعة (تسريع تغيير الخلفية)
    reuse_masks   = bool(cfg.get("reuseMasks", False))
    head_top_pct  = float(cfg.get("headTopPct", 0.46))  # حدّ أعلى لرأس الشخص (نسبة من الارتفاع)
    # مع الخط الأبيض: تلاشي أحدّ (أقل) حتى يبان الخط نظيفاً على حدود الجسم.
    if outline and "feather" not in cfg:
        feather = 0.3

    for p in (cut_video, broll, model, ffmpeg):
        if not os.path.exists(p):
            raise FileNotFoundError(p)

    tmp = tempfile.mkdtemp(prefix="hook5_")
    try:
        # 1) استخرج نافذة الهوك من فيديو المتكلّم بإطارات منتظمة (fps ثابت).
        seg_cut = os.path.join(tmp, "cut_seg.mp4")
        run([ffmpeg, "-y", "-ss", str(start_sec), "-t", str(dur_sec),
             "-i", cut_video, "-an", "-vf", f"fps={fps}",
             "-c:v", "libx264", "-preset", "ultrafast", "-crf", "23",
             "-pix_fmt", "yuv420p", seg_cut, "-loglevel", "error"])

        cap = cv2.VideoCapture(seg_cut)
        W = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
        H = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        if W == 0 or H == 0:
            raise RuntimeError("تعذّر قراءة أبعاد المقطع")

        # 2) جهّز إطارات الـ B-roll (صورة ثابتة أو فيديو) بمقاس cover = WxH.
        broll_is_img = broll.lower().endswith((".jpg", ".jpeg", ".png", ".webp"))
        broll_frames = []
        if broll_is_img:
            bimg = cv2.imread(broll)
            broll_frames = [cover_resize(bimg, W, H)]
        else:
            seg_broll = os.path.join(tmp, "broll_seg.mp4")
            run([ffmpeg, "-y", "-stream_loop", "-1", "-t", str(dur_sec),
                 "-i", broll, "-an", "-vf", f"fps={fps},scale={W}:{H}:force_original_aspect_ratio=increase,crop={W}:{H}",
                 "-c:v", "libx264", "-preset", "ultrafast", "-crf", "23",
                 "-pix_fmt", "yuv420p", seg_broll, "-loglevel", "error"])
            bcap = cv2.VideoCapture(seg_broll)
            while True:
                ok, bf = bcap.read()
                if not ok: break
                broll_frames.append(bf)
            bcap.release()
        if not broll_frames:
            raise RuntimeError("لا توجد إطارات B-roll")

        # 3) اقرأ إطارات المتكلّم كاملة (نحتاج عددها لمطابقة كاش الأقنعة).
        cut_frames = []
        while True:
            ok, frame = cap.read()
            if not ok: break
            cut_frames.append(frame)
        cap.release()
        n = len(cut_frames)
        if n == 0:
            raise RuntimeError("لم تُقرأ أي إطارات")

        # 4) الأقنعة: من الكاش لو متوفّرة بنفس العدد (تغيير الخلفية/الخط بلا إعادة
        #    segmentation = سريع)، وإلا ولّدها بالـ MediaPipe واحفظها للكاش.
        masks = None
        if reuse_masks and mask_cache and os.path.isdir(mask_cache):
            cached = sorted(f for f in os.listdir(mask_cache) if f.startswith("m_") and f.endswith(".png"))
            # صالح فقط لو العدد مطابق والكاش أحدث من فيديو المصدر (وإلا الفيديو تغيّر).
            fresh = len(cached) == n and n > 0 and \
                os.path.getmtime(os.path.join(mask_cache, cached[0])) >= os.path.getmtime(cut_video)
            if fresh:
                masks = [cv2.imread(os.path.join(mask_cache, f), cv2.IMREAD_GRAYSCALE).astype(np.float32) / 255.0 for f in cached]
                log(f"reused {n} cached masks (skipped segmentation)")
        if masks is None:
            base = mp_python.BaseOptions(model_asset_path=model)
            # selfie_multiclass: قناع تصنيفي (0=خلفية، الباقي=الشخص) — حوافه أدق
            # بكثير من selfie_segmenter الخفيف (شعر/كتف/أطراف). كل ما ليس خلفية
            # = foreground.
            opts = vision.ImageSegmenterOptions(base_options=base, output_category_mask=True)
            segmenter = vision.ImageSegmenter.create_from_options(opts)
            masks = []
            prev_mask = None
            for frame in cut_frames:
                rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
                mpimg = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
                cat = np.asarray(segmenter.segment(mpimg).category_mask.numpy_view())
                m = (cat > 0).astype(np.float32)
                # EMA زمني لتقليل ارتجاف الحواف بين الإطارات
                if prev_mask is not None and smooth > 0:
                    m = smooth * prev_mask + (1.0 - smooth) * m
                prev_mask = m
                masks.append(m)
            if mask_cache:
                os.makedirs(mask_cache, exist_ok=True)
                # نظّف أي أقنعة قديمة بعدد مختلف
                for old in os.listdir(mask_cache):
                    if old.startswith("m_") and old.endswith(".png"):
                        os.remove(os.path.join(mask_cache, old))
                for idx, m in enumerate(masks):
                    cv2.imwrite(os.path.join(mask_cache, f"m_{idx:05d}.png"), (m * 255).astype(np.uint8))

        # قاعدة "رأس الشخص لا يكون مرتفعاً جداً": أعلى نقطة للشخص (median عبر الإطارات
        # للثبات)؛ لو فوق head_top_pct ننزّل الشخص بإزاحة ثابتة فيصير الرأس عند ذلك
        # الحد تقريباً (الجزء العلوي المكشوف = B-roll، والجسم السفلي يُقص قليلاً).
        head_shift = 0
        if head_top_pct > 0:
            tops = []
            for m in masks:
                # أعلى صف فيه كثافة شخص حقيقية (≥6% من العرض) — يتجاهل ضجيج البكسلات.
                rows = np.where((m > 0.5).sum(axis=1) > 0.06 * m.shape[1])[0]
                if len(rows):
                    tops.append(int(rows[0]))
            if tops:
                top_y = int(np.percentile(tops, 25))  # تحفّظي ومقاوم للضجيج بين الإطارات
                head_shift = max(0, int(head_top_pct * H) - top_y)
                log(f"head top_y={top_y} ({top_y * 100 // H}%) -> shift={head_shift}px")

        # 5) الدمج + الترميز مباشرة عبر pipe (rawvideo إلى ffmpeg) — يتجنّب كتابة
        #    مئات صور PNG على القرص وإعادة قراءتها، وهو الجزء الأبطأ بفارق كبير.
        enc = subprocess.Popen(
            [ffmpeg, "-y", "-f", "rawvideo", "-pix_fmt", "bgr24",
             "-s", f"{W}x{H}", "-r", str(fps), "-i", "-",
             "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast",
             "-movflags", "+faststart", output, "-loglevel", "error"],
            stdin=subprocess.PIPE)
        small_kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
        for i, frame in enumerate(cut_frames):
            mask = masks[i]
            if head_shift > 0:
                fr = np.zeros_like(frame); fr[head_shift:] = frame[:H - head_shift]
                mk = np.zeros_like(mask);  mk[head_shift:] = mask[:H - head_shift]
                frame, mask = fr, mk
            a = cv2.GaussianBlur(mask, (0, 0), feather) if feather > 0 else mask
            a = a[..., None]
            bg = broll_frames[i % len(broll_frames)]
            comp = (frame.astype(np.float32) * a + bg.astype(np.float32) * (1.0 - a)).astype(np.uint8)
            # خط أبيض على حدود القص (كأنه مرسوم) — حدود مُنعّمة بلا تعرّجات:
            #   blur قوي + إغلاق مورفولوجي + تجاهل القطع الصغيرة + anti-aliased.
            if outline:
                # المعالجة على قناع مصغّر 4× أسرع بكثير؛ نكبّر نقاط الكفاف ونرسم
                # على الإطار الكامل بـ anti-alias (الجودة شبه متطابقة، أسرع بمراحل).
                sc = 4
                sm = cv2.resize(mask, (mask.shape[1] // sc, mask.shape[0] // sc))
                sm = cv2.GaussianBlur(sm, (0, 0), 1.5)
                binm = (sm > 0.5).astype(np.uint8) * 255
                binm = cv2.morphologyEx(binm, cv2.MORPH_CLOSE, small_kernel)
                cnts, _ = cv2.findContours(binm, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
                cnts = [c * sc for c in cnts if cv2.contourArea(c) * sc * sc > 2500]
                cv2.drawContours(comp, cnts, -1, (255, 255, 255), outline_width, cv2.LINE_AA)
            enc.stdin.write(np.ascontiguousarray(comp).tobytes())
        enc.stdin.close()
        if enc.wait() != 0:
            raise RuntimeError("فشل ترميز الفيديو")

        print(json.dumps({"ok": True, "output": output, "frames": n,
                          "width": W, "height": H, "fps": fps}))
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def cover_resize(img, W, H):
    import cv2
    h, w = img.shape[:2]
    scale = max(W / w, H / h)
    nw, nh = int(round(w * scale)), int(round(h * scale))
    r = cv2.resize(img, (nw, nh))
    x = (nw - W) // 2
    y = (nh - H) // 2
    return r[y:y+H, x:x+W]


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        print(json.dumps({"ok": False, "error": str(e)}))
        sys.stderr.write(f"[hook_cutout] ERROR: {e}\n")
        sys.exit(1)
