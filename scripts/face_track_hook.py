#!/usr/bin/env python3
"""
face_track_hook.py — تتبّع وجه سينمائي (auto-pan + zoom) للقطة الهوك (نمط ٦).

يُنتج لقطة المتحدث متتبَّعة الوجه (الراس مسنتر + زوم خفيف) ليُعرض مسبقاً فوق
الفيديو خلال نافذة الهوك — تماماً مثل hook5 (بناء مسبق ⇒ معاينة==رندر).

الخطوات:
  ١) كشف الوجه لكل فريم (MediaPipe FaceDetector) + عتبة ثقة + اختيار زمني
     (أقرب وجه للسابق، رفض القفزات) ⇒ يتجاهل الكشوف الوهمية بالخلفية.
  ٢) المرساة = نقطة الأنف (keypoint) — أدق من مركز الصندوق مع التفاتة الراس.
  ٣) استيفاء الفجوات + تنعيم One-Euro ثنائي الاتجاه (متكيّف مع السرعة، بلا تأخير).
  ٤) قصّ بدقّة جزء-البكسل (warpAffine) يضع الوجه في الهدف + زوم ثابت.
  ٥) أنبوب مباشر لـ ffmpeg (ترميز H.264 واحد). صوت اختياري.

الاستخدام:
    python3 face_track_hook.py <in.mp4> <out.mp4> <audio_src|none> <ffmpeg_bin> \
        [zoom=1.18] [mincut=1.3] [beta=0.9] [targetY=0.46] [outfps=30] [detect_w=480]

يطبع JSON على stdout: {"ok":true,"frames":N,"detected":N,"detect_rate":R,"W":W,"H":H,"outfps":F}
"""
import sys, json, math, os, subprocess
import cv2
import numpy as np
from mediapipe.tasks import python as mp_python
from mediapipe.tasks.python import vision
import mediapipe as mp

MODEL = os.path.join(os.path.dirname(__file__), "blaze_face_short_range.tflite")
MINSCORE, HIGHSCORE, MAXJUMP, NOSE = 0.55, 0.88, 0.18, 2


def _alpha(c, fps):
    tau = 1.0 / (2 * math.pi * c); te = 1.0 / fps
    return 1.0 / (1.0 + tau / te)


def one_euro(arr, fps, mincut, beta, dcut=1.0):
    xh = arr[0]; dxh = 0.0; out = [xh]
    for i in range(1, len(arr)):
        dx = (arr[i] - xh) * fps; ad = _alpha(dcut, fps); dxh = ad * dx + (1 - ad) * dxh
        a = _alpha(mincut + beta * abs(dxh), fps); xh = a * arr[i] + (1 - a) * xh; out.append(xh)
    return out


def one_euro_bidir(arr, fps, mincut, beta):
    f = one_euro(arr, fps, mincut, beta)
    b = one_euro(arr[::-1], fps, mincut, beta)[::-1]
    return [(x + y) / 2.0 for x, y in zip(f, b)]


def interp_none(arr):
    out = arr[:]; known = [i for i, v in enumerate(out) if v is not None]
    if not known: return None
    for i in range(known[0]): out[i] = out[known[0]]
    for i in range(known[-1] + 1, len(out)): out[i] = out[known[-1]]
    for a, b in zip(known, known[1:]):
        if b > a + 1:
            for i in range(a + 1, b):
                t = (i - a) / (b - a); out[i] = out[a] * (1 - t) + out[b] * t
    return out


def main():
    inp, outp, audio, ffbin = sys.argv[1:5]
    ZOOM   = float(sys.argv[5])  if len(sys.argv) > 5 else 1.18
    MINCUT = float(sys.argv[6])  if len(sys.argv) > 6 else 1.3
    BETA   = float(sys.argv[7])  if len(sys.argv) > 7 else 0.9
    TGTY   = float(sys.argv[8])  if len(sys.argv) > 8 else 0.46
    OUTFPS = float(sys.argv[9])  if len(sys.argv) > 9 else 30.0
    DETW   = int(sys.argv[10])   if len(sys.argv) > 10 else 480

    cap = cv2.VideoCapture(inp)
    W = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)); H = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    INFPS = cap.get(cv2.CAP_PROP_FPS) or 30.0
    step = max(1, round(INFPS / OUTFPS))
    scale = DETW / W if W > DETW else 1.0

    det = vision.FaceDetector.create_from_options(
        vision.FaceDetectorOptions(base_options=mp_python.BaseOptions(model_asset_path=MODEL),
                                   min_detection_confidence=0.3))
    nose  = lambda d: (d.keypoints[NOSE].x, d.keypoints[NOSE].y)
    score = lambda d: d.categories[0].score if d.categories else 0.0

    # المرور ١: كشف فقط (بلا تخزين فريمات)
    raw_x, raw_y = [], []; prev = None; idx = 0
    while True:
        ok, frame = cap.read()
        if not ok: break
        if idx % step == 0:
            small = cv2.resize(frame, (int(W * scale), int(H * scale))) if scale < 1.0 else frame
            rgb = cv2.cvtColor(small, cv2.COLOR_BGR2RGB)
            res = det.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb))
            cands = [d for d in res.detections if score(d) >= MINSCORE]
            pick = None
            if cands:
                if prev is None:
                    pick = max(cands, key=score)
                else:
                    pick = min(cands, key=lambda d: (nose(d)[0] - prev[0]) ** 2 + (nose(d)[1] - prev[1]) ** 2)
                    nx, ny = nose(pick)
                    if math.hypot(nx - prev[0], ny - prev[1]) > MAXJUMP and score(pick) < HIGHSCORE:
                        pick = None
            if pick is not None:
                prev = nose(pick); raw_x.append(prev[0]); raw_y.append(prev[1])
            else:
                raw_x.append(None); raw_y.append(None)
        idx += 1
    cap.release(); det.close()

    n = len(raw_x)
    xs = interp_none(raw_x); ys = interp_none(raw_y)
    if not n or xs is None:
        print(json.dumps({"ok": False, "err": "no faces", "frames": n})); return
    detected = sum(1 for v in raw_x if v is not None)
    fx = one_euro_bidir(xs, OUTFPS, MINCUT, BETA)
    fy = one_euro_bidir(ys, OUTFPS, MINCUT, BETA)

    # المرور ٢: رندر + أنبوب لـ ffmpeg (صوت اختياري)
    cmd = [ffbin, "-y", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{W}x{H}",
           "-r", f"{OUTFPS}", "-i", "-"]
    if audio and audio != "none":
        cmd += ["-i", audio, "-map", "0:v", "-map", "1:a", "-c:a", "aac", "-shortest"]
    cmd += ["-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p",
            outp, "-loglevel", "error"]
    ff = subprocess.Popen(cmd, stdin=subprocess.PIPE)

    cap = cv2.VideoCapture(inp)
    dstx, dsty = 0.5 * W, TGTY * H; idx = 0; j = 0
    while True:
        ok, frame = cap.read()
        if not ok: break
        if idx % step == 0 and j < n:
            sx, sy = fx[j] * W, fy[j] * H
            M = np.float32([[ZOOM, 0, dstx - ZOOM * sx], [0, ZOOM, dsty - ZOOM * sy]])
            warped = cv2.warpAffine(frame, M, (W, H), flags=cv2.INTER_LINEAR,
                                    borderMode=cv2.BORDER_REPLICATE)
            ff.stdin.write(warped.tobytes()); j += 1
        idx += 1
    cap.release(); ff.stdin.close(); ff.wait()

    print(json.dumps({"ok": True, "frames": n, "detected": detected,
                      "detect_rate": round(detected / n, 3), "W": W, "H": H,
                      "outfps": OUTFPS, "detect_w": DETW, "zoom": ZOOM}))


if __name__ == "__main__":
    main()
