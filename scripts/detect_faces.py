#!/usr/bin/env python3
"""
كشف الوجوه الثابتة في فيديو بودكاست (P1.2).

كاميرا البودكاست ثابتة، فمواقع الوجوه ثابتة تقريباً. نأخذ عيّنة إطارات على
طول الفيديو، نكشف الوجوه في كل إطار بـ OpenCV Haar cascade (مبني داخل
opencv، بلا تحميل نموذج، CPU، يشتغل على سيرفر Linux)، ثم نجمّع الكشوف في
"عناقيد" حسب الموقع الأفقي (كل عنقود = شخص في مكان ثابت) ونرجّع مراكزها.

الإخراج: JSON إلى stdout:
{
  "width": int, "height": int,
  "faces": [
     {"centerX": 0-1, "centerY": 0-1, "width": 0-1, "height": 0-1, "count": n}
  ]   # مرتبة من اليسار لليمين
}
لا وجوه → faces: []  (المستدعي يقع على مركز الكادر).

الاستخدام: python3 detect_faces.py <video_path> [num_samples]
"""
import sys
import json


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"error": "usage: detect_faces.py <video> [samples]"}))
        return
    video_path = sys.argv[1]
    num_samples = int(sys.argv[2]) if len(sys.argv) > 2 else 20

    try:
        import cv2
    except Exception as e:  # pragma: no cover
        print(json.dumps({"error": f"import failed: {e}"}))
        return

    cascade_path = cv2.data.haarcascades + "haarcascade_frontalface_default.xml"
    face_cascade = cv2.CascadeClassifier(cascade_path)
    if face_cascade.empty():
        print(json.dumps({"error": "haar cascade not found"}))
        return

    cap = cv2.VideoCapture(video_path)
    if not cap.isOpened():
        print(json.dumps({"error": "cannot open video"}))
        return

    total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT)) or 0
    W = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)) or 0
    H = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT)) or 0

    # عيّنة فهارس موزّعة (نتفادى أول/آخر إطار حيث قد يكون انتقال/شعار).
    if total <= 0:
        idxs = list(range(0, num_samples))
    else:
        lo, hi = int(total * 0.05), int(total * 0.95)
        hi = max(hi, lo + 1)
        step = max(1, (hi - lo) // num_samples)
        idxs = list(range(lo, hi, step))[:num_samples]

    detections = []  # (centerX, centerY, w, h) منسوبة 0-1
    for fi in idxs:
        cap.set(cv2.CAP_PROP_POS_FRAMES, fi)
        ok, frame = cap.read()
        if not ok or frame is None:
            continue
        if W == 0 or H == 0:
            H, W = frame.shape[0], frame.shape[1]
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        # minSize ~6% من ارتفاع الكادر يستبعد الكشوف الصغيرة الكاذبة.
        min_side = max(24, int(H * 0.06))
        rects = face_cascade.detectMultiScale(
            gray, scaleFactor=1.1, minNeighbors=6, minSize=(min_side, min_side)
        )
        for (x, y, w, h) in rects:
            cx = (x + w / 2.0) / W
            cy = (y + h / 2.0) / H
            if 0 <= cx <= 1 and 0 <= cy <= 1:
                detections.append((cx, cy, w / W, h / H))
    cap.release()

    # تجميع حسب القرب الأفقي (عتبة 12% من العرض = نفس الشخص الثابت).
    THRESH = 0.12
    clusters = []  # كل عنصر: dict تجميعي
    for (cx, cy, w, h) in sorted(detections, key=lambda d: d[0]):
        placed = False
        for c in clusters:
            if abs(c["cx"] / c["n"] - cx) <= THRESH:
                c["cx"] += cx; c["cy"] += cy; c["w"] += w; c["h"] += h; c["n"] += 1
                placed = True
                break
        if not placed:
            clusters.append({"cx": cx, "cy": cy, "w": w, "h": h, "n": 1})

    # نتجاهل العناقيد الضعيفة (كشف عابر/خطأ): لازم تظهر في ≥20% من العيّنات
    # المكتشفة على الأقل، أو ٢ كحد أدنى.
    min_count = max(2, int(0.2 * max(1, len(idxs))))
    faces = []
    for c in clusters:
        if c["n"] < min_count:
            continue
        faces.append({
            "centerX": round(c["cx"] / c["n"], 4),
            "centerY": round(c["cy"] / c["n"], 4),
            "width": round(c["w"] / c["n"], 4),
            "height": round(c["h"] / c["n"], 4),
            "count": c["n"],
        })
    # لو الكل ضعيف لكن فيه عناقيد، خذ الأقوى (لا نرجع فاضي إن وُجد وجه فعلاً).
    if not faces and clusters:
        best = max(clusters, key=lambda c: c["n"])
        faces.append({
            "centerX": round(best["cx"] / best["n"], 4),
            "centerY": round(best["cy"] / best["n"], 4),
            "width": round(best["w"] / best["n"], 4),
            "height": round(best["h"] / best["n"], 4),
            "count": best["n"],
        })
    faces.sort(key=lambda f: f["centerX"])
    print(json.dumps({"width": W, "height": H, "faces": faces}))


if __name__ == "__main__":
    main()
