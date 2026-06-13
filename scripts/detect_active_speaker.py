#!/usr/bin/env python3
"""
اكتشاف المتكلم النشط + تبديل الكادر عليه (P2) — تلقائي، بصري، بلا GPU.

الفكرة: كاميرا البودكاست ثابتة فمواقع الوجوه ثابتة. نكشف الوجوه الثابتة
(عناقيد)، ثم نمشي على الفيديو ونقيس **حركة منطقة الفم** لكل وجه عبر فرق
الإطارات (frame differencing). الوجه الأكثر حركة فم = المتكلم. نبني خط زمني
لمن يتكلم متى مع hysteresis (لا نبدّل إلا بفارق واضح) و min-hold (أدنى مدة
قبل أي تبديل) حتى لا يرتجف الكادر.

الإخراج JSON إلى stdout:
{
  "width": int, "height": int,
  "faces": [{centerX, centerY, width, height, count}],   # مرجع
  "segments": [{"start": s, "end": e, "centerX": 0-1}]    # خط تبديل الكادر
}
- وجه واحد أو لا وجوه → segments = []  (المستدعي يقع على وجه واحد ثابت / مركز).

الاستخدام: python3 detect_active_speaker.py <video> [face_samples]
"""
import sys
import json


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"error": "usage: detect_active_speaker.py <video>"}))
        return
    video_path = sys.argv[1]
    face_samples = int(sys.argv[2]) if len(sys.argv) > 2 else 24

    try:
        import cv2
        import numpy as np
    except Exception as e:  # pragma: no cover
        print(json.dumps({"error": f"import failed: {e}"}))
        return

    cascade = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_frontalface_default.xml")
    if cascade.empty():
        print(json.dumps({"error": "haar cascade not found"}))
        return

    cap = cv2.VideoCapture(video_path)
    if not cap.isOpened():
        print(json.dumps({"error": "cannot open video"}))
        return

    total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT)) or 0
    fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
    W = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)) or 0
    H = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT)) or 0
    dur = (total / fps) if fps else 0

    # ───── Pass 1: مواقع الوجوه الثابتة (عناقيد بكسل) ─────
    if total > 0:
        lo, hi = int(total * 0.05), int(total * 0.95)
        step = max(1, (hi - lo) // face_samples)
        idxs = list(range(lo, max(hi, lo + 1), step))[:face_samples]
    else:
        idxs = list(range(face_samples))

    dets = []  # (cx_px, cy_px, w_px, h_px)
    for fi in idxs:
        cap.set(cv2.CAP_PROP_POS_FRAMES, fi)
        ok, frame = cap.read()
        if not ok or frame is None:
            continue
        if W == 0:
            H, W = frame.shape[:2]
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        min_side = max(24, int(H * 0.06))
        rects = cascade.detectMultiScale(gray, scaleFactor=1.1, minNeighbors=6, minSize=(min_side, min_side))
        for (x, y, w, h) in rects:
            dets.append((x + w / 2.0, y + h / 2.0, float(w), float(h)))

    # تجميع أفقي (عتبة 12% من العرض).
    thresh = 0.12 * max(1, W)
    clusters = []
    for d in sorted(dets, key=lambda d: d[0]):
        for c in clusters:
            if abs(c["cx"] / c["n"] - d[0]) <= thresh:
                c["cx"] += d[0]; c["cy"] += d[1]; c["w"] += d[2]; c["h"] += d[3]; c["n"] += 1
                break
        else:
            clusters.append({"cx": d[0], "cy": d[1], "w": d[2], "h": d[3], "n": 1})

    # فلترة العناقيد: حضور كافٍ (≥30% من العيّنات) + حجم وجه معقول. هذا يمنع
    # الكشوف الكاذبة العابرة (ميكروفون/يد/خلفية/انعكاس) التي تخلق "موضعاً
    # وسطياً" لا يخص أي متحدث — فالكادر يبقى دائماً على وجه حقيقي. ثم نُبقي
    # أقوى ٣ حضوراً فقط (يكفي لأي بودكاست عملي ويمنع الأشباح).
    min_count = max(3, int(0.30 * max(1, len(idxs))))
    cand = []
    for c in clusters:
        n = c["n"]; cw = (c["w"] / n) / max(1, W); ch = (c["h"] / n) / max(1, H)
        if n >= min_count and 0.03 <= cw <= 0.45 and 0.05 <= ch <= 0.6:
            cand.append(c)
    if not cand and clusters:
        cand = [max(clusters, key=lambda c: c["n"])]
    cand.sort(key=lambda c: -c["n"])
    cand = cand[:3]
    faces_px = [(c["cx"] / c["n"], c["cy"] / c["n"], c["w"] / c["n"], c["h"] / c["n"], c["n"]) for c in cand]
    faces_px.sort(key=lambda f: f[0])

    faces_out = [{
        "centerX": round(f[0] / W, 4), "centerY": round(f[1] / H, 4),
        "width": round(f[2] / W, 4), "height": round(f[3] / H, 4), "count": f[4],
    } for f in faces_px]

    # أقل من وجهين → لا تبديل (السلوك الثابت الحالي).
    if len(faces_px) < 2:
        cap.release()
        print(json.dumps({"width": W, "height": H, "faces": faces_out, "segments": []}))
        return

    # مناطق الفم لكل وجه (الثلث السفلي الأوسط من صندوق الوجه) بالبكسل.
    mouth_regions = []
    for (cx, cy, w, h, _n) in faces_px:
        mx0 = int(cx - w * 0.30); mx1 = int(cx + w * 0.30)
        my0 = int(cy + h * 0.05); my1 = int(cy + h * 0.45)
        mx0 = max(0, mx0); my0 = max(0, my0); mx1 = min(W, mx1); my1 = min(H, my1)
        mouth_regions.append((mx0, my0, mx1, my1))

    # ───── Pass 2: حركة الفم عبر الزمن (~SAMPLE_FPS) ─────
    SAMPLE_FPS = 6.0
    frame_skip = max(1, int(round(fps / SAMPLE_FPS)))
    cap.set(cv2.CAP_PROP_POS_FRAMES, 0)
    prev = [None] * len(faces_px)
    times, motions = [], []  # motions[t] = [m_face0, m_face1, ...]
    fidx = -1
    while True:
        grabbed = cap.grab()
        if not grabbed:
            break
        fidx += 1
        if fidx % frame_skip != 0:
            continue
        ok, frame = cap.retrieve()
        if not ok or frame is None:
            continue
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        row = []
        for i, (mx0, my0, mx1, my1) in enumerate(mouth_regions):
            patch = gray[my0:my1, mx0:mx1]
            if patch.size == 0:
                row.append(0.0); continue
            if prev[i] is None or prev[i].shape != patch.shape:
                prev[i] = patch; row.append(0.0); continue
            diff = cv2.absdiff(patch, prev[i])
            prev[i] = patch
            row.append(float(np.mean(diff)))
        times.append(fidx / fps)
        motions.append(row)
    cap.release()

    if len(times) < 2:
        print(json.dumps({"width": W, "height": H, "faces": faces_out, "segments": []}))
        return

    nf = len(faces_px)
    motions = np.array(motions)  # [T, nf]
    # تنعيم زمني (متوسط متحرك ~٠.٨ث) — حركة الفم تتذبذب بين الكلمات؛ التنعيم
    # يبرز "من يتكلم" بدل ومضات الإطار الواحد. (الكلام الفعلي ~١٥، السكوت ~٠-٢).
    win = max(3, int(round(0.8 * SAMPLE_FPS)) | 1)  # فردي
    if len(motions) >= win:
        k = np.ones(win) / win
        for i in range(nf):
            motions[:, i] = np.convolve(motions[:, i], k, mode="same")

    # المتكلم لكل عيّنة:
    #  - نبدأ بالأكثر حركة إجمالاً (المتكلم الرئيسي).
    #  - لا نبدّل إلا لو مرشّح آخر **يتكلم فعلاً** (> TALK_MIN) ويتجاوز الحالي
    #    بهامش MARGIN — فالسكتات القصيرة لا تبدّل الكادر.
    TALK_MIN = 3.0   # عتبة "يتكلم" (أعلى بكثير من ضجيج السكوت ~١-٢)
    MARGIN = 1.4
    totals = motions.sum(axis=0)
    active = int(np.argmax(totals))
    raw = []
    for t in range(len(times)):
        row = motions[t]
        cand = int(np.argmax(row))
        if cand != active and row[cand] > TALK_MIN and row[cand] > row[active] * MARGIN:
            active = cand
        raw.append(active)

    # بناء مقاطع خام.
    MIN_HOLD = 0.9
    segs = []
    cur = raw[0]; seg_start = times[0]
    for t in range(1, len(times)):
        if raw[t] != cur:
            segs.append([seg_start, times[t], cur])
            seg_start = times[t]; cur = raw[t]
    segs.append([seg_start, dur or times[-1], cur])

    # دمج تكراري: أي مقطع أقصر من MIN_HOLD يُدمج في جاره (نمدّ الجار ليغطّيه) —
    # يزيل ومضات التبديل في أي مكان (بداية/وسط/نهاية) فلا يظهر "كادر عابر".
    changed = True
    while changed and len(segs) > 1:
        changed = False
        for k in range(len(segs)):
            if segs[k][1] - segs[k][0] < MIN_HOLD:
                if k == 0:
                    tgt = 1
                elif k == len(segs) - 1:
                    tgt = k - 1
                else:
                    tgt = k - 1 if (segs[k - 1][1] - segs[k - 1][0]) >= (segs[k + 1][1] - segs[k + 1][0]) else k + 1
                if tgt < k:
                    segs[tgt][1] = segs[k][1]
                else:
                    segs[tgt][0] = segs[k][0]
                segs.pop(k); changed = True; break

    # دمج المتجاورين المتطابقين (نفس المتحدث).
    final = []
    for s in segs:
        if final and final[-1][2] == s[2]:
            final[-1][1] = s[1]
        else:
            final.append(list(s))

    segments = [{
        "start": round(s[0], 2), "end": round(s[1], 2),
        "centerX": round(faces_px[s[2]][0] / W, 4),
    } for s in final]

    print(json.dumps({"width": W, "height": H, "faces": faces_out, "segments": segments}))


if __name__ == "__main__":
    main()
