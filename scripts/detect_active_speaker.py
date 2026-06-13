#!/usr/bin/env python3
"""
اكتشاف المتكلم النشط + تبديل الكادر — **واعٍ بكتات الكاميرا** (P4)، CPU، بلا GPU.

المشكلة التي يحلّها: البودكاست المنشور غالباً فيه **كتات كاميرا** (لقطة لكل
شخص، لقطة عريضة...). الافتراض القديم "موضع ثابت لكل متحدث طول المقطع" يكسر
عند الكتّ فيظهر "كادر فاضي وسطي" لا يخص أحداً.

الحل: الكادر **يلاحق وجهاً موجوداً فعلاً في كل لحظة**:
  ١. نعيّن إطارات بمعدّل ثابت، نكشف الوجوه ونحفظ إطاراً رمادياً مصغّراً.
  ٢. نكتشف **حدود اللقطات** (كتّ الكاميرا = فرق إطار كامل كبير).
  ٣. داخل كل لقطة (الكاميرا ثابتة فيها): الوجوه ثابتة → نكشفها، وإن كان فيها
     متحدثان نختار النشط بحركة الفم؛ وإن واحداً نثبت عليه. **الكادر دائماً على
     وجه مكتشف** → لا فراغ وسطي أبداً.
  ٤. نبني خط زمني من مقاطع كل اللقطات (مع min-hold ودمج المتجاور).

الإخراج JSON: { width, height, faces:[...مرجع عام...], segments:[{start,end,centerX}] }
- segments فاضية = متحدث واحد ثابت طول المقطع (المستدعي يقصّ ثابتاً).

الاستخدام: python3 detect_active_speaker.py <video> [sample_fps]
"""
import sys
import json


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"error": "usage: detect_active_speaker.py <video>"}))
        return
    video_path = sys.argv[1]
    try:
        sample_fps = float(sys.argv[2]) if len(sys.argv) > 2 else 5.0
    except ValueError:
        sample_fps = 5.0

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

    fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
    W = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)) or 0
    H = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT)) or 0
    total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT)) or 0
    dur = (total / fps) if fps else 0

    # ───── المرحلة ١: تعيين الإطارات (كشف وجوه + رمادي مصغّر) ─────
    skip = max(1, int(round(fps / sample_fps)))
    DS_W = 480  # عرض الرمادي المصغّر (لكشف الكتّ + حركة الفم)
    ds_scale = DS_W / W if W else 1.0
    DS_H = int(round(H * ds_scale)) if H else 0

    samples = []  # {t, faces:[(cx,cy,w,h) px أصلي], gray: مصغّر}
    fi = -1
    while True:
        if not cap.grab():
            break
        fi += 1
        if fi % skip != 0:
            continue
        ok, frame = cap.retrieve()
        if not ok or frame is None:
            continue
        if W == 0:
            H, W = frame.shape[:2]; ds_scale = DS_W / W; DS_H = int(round(H * ds_scale))
        gray_full = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        min_side = max(24, int(H * 0.06))
        rects = cascade.detectMultiScale(gray_full, scaleFactor=1.1, minNeighbors=6, minSize=(min_side, min_side))
        faces = [(x + w / 2.0, y + h / 2.0, float(w), float(h)) for (x, y, w, h) in rects]
        ds = cv2.resize(gray_full, (DS_W, DS_H)) if DS_H else gray_full
        samples.append({"t": fi / fps, "faces": faces, "gray": ds})
    cap.release()

    if len(samples) < 2:
        print(json.dumps({"width": W, "height": H, "faces": [], "segments": []}))
        return

    # ───── المرحلة ٢: حدود اللقطات (كتّ الكاميرا) ─────
    CUT_TH = 22.0  # فرق متوسط الإطار المصغّر الذي يُعتبر كتّاً
    shot_starts = [0]
    for i in range(1, len(samples)):
        d = float(np.mean(cv2.absdiff(samples[i]["gray"], samples[i - 1]["gray"])))
        if d > CUT_TH:
            shot_starts.append(i)
    shot_starts.append(len(samples))
    shots = [(shot_starts[k], shot_starts[k + 1]) for k in range(len(shot_starts) - 1)]

    # أدوات مشتركة.
    def cluster_faces(face_dets, thresh_ratio=0.12):
        thresh = thresh_ratio * max(1, W)
        clusters = []
        for (cx, cy, w, h) in sorted(face_dets, key=lambda d: d[0]):
            for c in clusters:
                if abs(c["cx"] / c["n"] - cx) <= thresh:
                    c["cx"] += cx; c["cy"] += cy; c["w"] += w; c["h"] += h; c["n"] += 1
                    break
            else:
                clusters.append({"cx": cx, "cy": cy, "w": w, "h": h, "n": 1})
        return clusters

    def mouth_region(cx, cy, w, h):
        mx0 = int((cx - w * 0.30) * ds_scale); mx1 = int((cx + w * 0.30) * ds_scale)
        my0 = int((cy + h * 0.05) * ds_scale); my1 = int((cy + h * 0.45) * ds_scale)
        return max(0, mx0), max(0, my0), min(DS_W, mx1), min(DS_H, my1)

    SAMPLE_FPS = sample_fps
    TALK_MIN = 3.0
    MARGIN = 1.4
    MIN_HOLD = 0.9

    global_face_dets = []  # لمرجع الـ faces العام (للواجهة)
    raw_segments = []      # [start, end, centerX]
    prev_centerX = 0.5

    # ───── المرحلة ٣: لكل لقطة → مقاطع ─────
    for (a, b) in shots:
        shot = samples[a:b]
        if not shot:
            continue
        t0 = shot[0]["t"]
        t1 = samples[b]["t"] if b < len(samples) else (dur or shot[-1]["t"])
        # عناقيد وجوه هذه اللقطة (مواقع ثابتة داخلها).
        dets = [f for s in shot for f in s["faces"]]
        global_face_dets.extend(dets)
        clusters = cluster_faces(dets)
        # فلترة: حضور كافٍ داخل اللقطة + حجم معقول.
        min_count = max(2, int(0.25 * len(shot)))
        strong = []
        for c in clusters:
            n = c["n"]; cw = (c["w"] / n) / max(1, W); ch = (c["h"] / n) / max(1, H)
            if n >= min_count and 0.03 <= cw <= 0.5 and 0.05 <= ch <= 0.7:
                strong.append({"cx": c["cx"] / n, "cy": c["cy"] / n, "w": c["w"] / n, "h": c["h"] / n, "n": n})
        if not strong and clusters:
            bc = max(clusters, key=lambda c: c["n"])
            strong = [{"cx": bc["cx"] / bc["n"], "cy": bc["cy"] / bc["n"], "w": bc["w"] / bc["n"], "h": bc["h"] / bc["n"], "n": bc["n"]}]
        strong.sort(key=lambda f: f["cx"])

        if not strong:
            # لا وجوه في اللقطة (لوحة/جرافيك) — نُبقي آخر موضع (تفادي قفزة فاضية).
            raw_segments.append([t0, t1, prev_centerX])
            continue

        if len(strong) == 1:
            cx = strong[0]["cx"] / W
            raw_segments.append([t0, t1, cx])
            prev_centerX = cx
            continue

        # ── وجهان+ في اللقطة: المتكلم النشط بحركة الفم داخل اللقطة ──
        regions = [mouth_region(f["cx"], f["cy"], f["w"], f["h"]) for f in strong]
        nf = len(strong)
        prevp = [None] * nf
        times = []
        motions = []
        for s in shot:
            g = s["gray"]
            row = []
            for i, (mx0, my0, mx1, my1) in enumerate(regions):
                patch = g[my0:my1, mx0:mx1]
                if patch.size == 0 or prevp[i] is None or prevp[i].shape != patch.shape:
                    prevp[i] = patch if patch.size else prevp[i]
                    row.append(0.0); continue
                row.append(float(np.mean(cv2.absdiff(patch, prevp[i]))))
                prevp[i] = patch
            times.append(s["t"]); motions.append(row)

        motions = np.array(motions) if motions else np.zeros((1, nf))
        win = max(3, int(round(0.8 * SAMPLE_FPS)) | 1)
        if len(motions) >= win:
            k = np.ones(win) / win
            for i in range(nf):
                motions[:, i] = np.convolve(motions[:, i], k, mode="same")
        totals = motions.sum(axis=0)
        active = int(np.argmax(totals))
        raw = []
        for ti in range(len(times)):
            r = motions[ti]
            cand = int(np.argmax(r))
            if cand != active and r[cand] > TALK_MIN and r[cand] > r[active] * MARGIN:
                active = cand
            raw.append(active)
        # مقاطع داخل اللقطة (بحدود اللقطة).
        if not raw:
            cx = strong[0]["cx"] / W
            raw_segments.append([t0, t1, cx]); prev_centerX = cx; continue
        segs = []
        cur = raw[0]; ss = t0
        for ti in range(1, len(times)):
            if raw[ti] != cur:
                segs.append([ss, times[ti], cur]); ss = times[ti]; cur = raw[ti]
        segs.append([ss, t1, cur])
        for s in segs:
            raw_segments.append([s[0], s[1], strong[s[2]]["cx"] / W])
        prev_centerX = strong[raw[-1]]["cx"] / W

    # ───── دمج + min-hold عبر كامل الخط ─────
    # دمج المتجاورين بنفس المركز (ضمن تسامح) أولاً.
    TOL = 0.04
    merged = []
    for s in raw_segments:
        if merged and abs(merged[-1][2] - s[2]) <= TOL:
            merged[-1][1] = s[1]
        else:
            merged.append(list(s))
    # إزالة المقاطع القصيرة (دمج في الجار) — لكن لا ندمج عبر كتّ لو الموضع مختلف
    # كثيراً (يبقى الكادر صحيحاً بعد الكتّ). نسمح بدمج القصير في جاره دائماً لأن
    # كلا الجارين على وجه حقيقي.
    changed = True
    while changed and len(merged) > 1:
        changed = False
        for k in range(len(merged)):
            if merged[k][1] - merged[k][0] < MIN_HOLD:
                if k == 0:
                    tgt = 1
                elif k == len(merged) - 1:
                    tgt = k - 1
                else:
                    tgt = k - 1 if (merged[k - 1][1] - merged[k - 1][0]) >= (merged[k + 1][1] - merged[k + 1][0]) else k + 1
                if tgt < k:
                    merged[tgt][1] = merged[k][1]
                else:
                    merged[tgt][0] = merged[k][0]
                merged.pop(k); changed = True; break
    # دمج نهائي للمتجاور المتطابق.
    final = []
    for s in merged:
        if final and abs(final[-1][2] - s[2]) <= TOL:
            final[-1][1] = s[1]
        else:
            final.append(list(s))

    # faces مرجعية عامة (أقوى موضعين-ثلاثة عبر الفيديو — للواجهة فقط).
    gclusters = cluster_faces(global_face_dets)
    gclusters.sort(key=lambda c: -c["n"])
    gfaces = [{
        "centerX": round(c["cx"] / c["n"] / W, 4), "centerY": round(c["cy"] / c["n"] / H, 4),
        "width": round(c["w"] / c["n"] / W, 4), "height": round(c["h"] / c["n"] / H, 4), "count": c["n"],
    } for c in gclusters[:3]]
    gfaces.sort(key=lambda f: f["centerX"])

    # لو كل المقاطع على نفس الموضع تقريباً ولقطة واحدة → اعتبره ثابتاً (segments فاضية).
    distinct = len(set(round(s[2], 2) for s in final))
    if distinct <= 1:
        print(json.dumps({"width": W, "height": H, "faces": gfaces, "segments": []}))
        return

    segments = [{"start": round(s[0], 2), "end": round(s[1], 2), "centerX": round(s[2], 4)} for s in final]
    print(json.dumps({"width": W, "height": H, "faces": gfaces, "segments": segments}))


if __name__ == "__main__":
    main()
