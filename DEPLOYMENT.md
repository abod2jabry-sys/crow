# خطط النشر — محرر الفيديو الذكي

> ⚠️ **تحديث 2026-07-07:** نظام الحسابات صار **مدمجاً بالموقع** (SQLite + جلسات) — ما عاد فيه حاجة لـ Supabase. القسم أدناه هو **قائمة الإطلاق الفعلية**.

## ✅ قائمة الإطلاق (Launch Checklist)

**منفَّذ وجاهز (متحقق E2E):**
تسجيل/دخول/استعادة كلمة مرور · حماية كل الصفحات والـ API · ملكية المشاريع (بوابة مركزية بالـ middleware) · اشتراكات وكردت لكل مستخدم (تجريبية ثم $19/$30) · خصم فيديوهات الشهر وحد ١٠ دقائق · لوحة إدارة `/admin` (باقات/رصيد/حظر/تذاكر) · دعم فني `/support` · صفحة حسابي `/account` (+ طلب ترقية يفتح تذكرة) · `next build` يمر نظيفاً.

**على السيرفر (Linux) قبل الفتح للناس:**
1. انسخ المشروع + `npm ci` + `npm run build` + شغّل بـ PM2 (`npm start -- -p 3005`).
2. **سجّل حسابك أولاً** — أول حساب يتسجل = الأدمن. (على جهاز التطوير مسجَّل بالفعل: abod.2jabry — قاعدة `data/app.db` إن نُسخت للسيرفر ينتقل معها.)
3. أضف لـ `.env.local`: `RESEND_API_KEY` + `RESEND_FROM` (إيميلات استعادة كلمة المرور — بدونها تشتغل بوضع يعرض الرابط مباشرة).
4. **جدار ناري**: البورت 3005 لا يُفتح للعامة — فقط عبر reverse proxy (nginx/Cloudflare) الذي يمرر `x-forwarded-for` (يعتمد عليه حد المعدل).
5. **نسخ احتياطي**: `data/app.db` (الحسابات والاشتراكات) + `data/internal-key` (ثابت لكل نسخة) + مجلد `projects/`.
6. `unset ANTHROPIC_API_KEY` غير مطلوب على السيرفر (المشكلة خاصة ببيئة التطوير مع Claude Code).

**مؤجَّل (يحتاج جهة خارجية):**
- **بوابة الدفع Paddle**: البنية جاهزة (`setPlan` في `src/lib/credits.js` + webhooks لاحقاً). حالياً زر «اشترك» في `/account` يفتح تذكرة، وأنت تفعّل الباقة من `/admin` بضغطة.
- إيميلات تنبيه (رد تذكرة/انتهاء باقة) — تنضاف مع Resend بعد الربط.

---

## الخطة A: على جهازك M1 Max (مجاني)

### البنية
```
جهازك M1 Max                          الكلاود
──────────────                         ──────
Next.js (port 3005)                    Supabase (حسابات + database)
FFmpeg (قص + تحليل)                    Cloudflare R2 (تخزين الفيديوهات)
PM2 (يشغل الموقع 24/7)                Remotion Lambda (رندر على AWS)
                                       Cloudflare Tunnel (دومين → جهازك)
```

### التكلفة الشهرية
| الخدمة | السعر |
|--------|-------|
| جهازك M1 Max | $0 (عندك) |
| Supabase (auth + DB) | $0 (مجاني لـ 50K مستخدم) |
| Cloudflare R2 (10GB) | $0 (مجاني) |
| Cloudflare R2 (100GB) | $1.50 |
| Cloudflare Tunnel | $0 |
| Remotion Lambda | ~$0.05/فيديو |
| دومين .com | ~$1/شهر |
| **المجموع الثابت** | **~$2.50/شهر** |

### السعة
- تصفح وتعديل: 100+ مستخدم بنفس الوقت ✅
- رفع + قص FFmpeg: ~10-15 بالتوازي ✅
- رندر: بلا حد (Remotion Lambda) ✅

### المميزات
- تقريبا مجاني
- جهازك قوي (10 cores, 32GB)
- تتحكم بكل شي

### العيوب
- لازم جهازك شغال 24/7
- لو انقطعت الكهرباء أو الإنترنت = الموقع يطفي
- سرعة رفع الإنترنت المنزلي محدودة
- ما ينفع لو سافرت وأغلقت الجهاز

### الإعداد
```bash
# 1. تثبيت PM2
npm install -g pm2

# 2. تشغيل الموقع
cd /path/to/video-editor
pm2 start npm --name "video-editor" -- start -- -p 3005
pm2 save
pm2 startup  # يشتغل تلقائي لما تشغل الجهاز

# 3. تثبيت Cloudflare Tunnel
brew install cloudflared
cloudflared tunnel login
cloudflared tunnel create video-editor
cloudflared tunnel route dns video-editor yourdomain.com

# 4. تشغيل Tunnel
cloudflared tunnel run video-editor
# أو عبر PM2:
pm2 start cloudflared --name "tunnel" -- tunnel run video-editor
```

---

## الخطة B: كل شي كلاود (بدون جهازك)

### البنية
```
Hetzner VPS (CX32)                     الكلاود
──────────────                         ──────
Ubuntu 22.04                           Supabase (حسابات + database)
Nginx (reverse proxy + SSL)            Cloudflare R2 (تخزين الفيديوهات)
Next.js (PM2)                          Remotion Lambda (رندر على AWS)
FFmpeg (مثبت)                          Cloudflare DNS (دومين)
Node.js 20
```

### التكلفة الشهرية
| الخدمة | السعر |
|--------|-------|
| Hetzner CX32 (4 CPU, 8GB RAM) | $7.50 |
| أو Hetzner CAX21 (4 ARM CPU, 8GB) | $5.50 |
| أو Hetzner CX42 (8 CPU, 16GB RAM) | $14.50 |
| Supabase | $0 |
| Cloudflare R2 (100GB) | $1.50 |
| Remotion Lambda | ~$0.05/فيديو |
| دومين .com | ~$1/شهر |
| **المجموع (CX32)** | **~$10/شهر** |
| **المجموع (CX42 - أقوى)** | **~$17/شهر** |

### السعة
- تصفح وتعديل: 200+ مستخدم ✅
- رفع + قص FFmpeg: ~5-8 بالتوازي (CX32) / ~15 (CX42) ✅
- رندر: بلا حد (Remotion Lambda) ✅

### المميزات
- شغال 24/7 بدون تدخلك
- سرعة إنترنت 1Gbps
- لو سافرت أو أغلقت جهازك = الموقع شغال
- سهل تكبره (ترقي السيرفر بضغطة زر)
- احترافي للعملاء

### العيوب
- $7.50-14.50/شهر تكلفة ثابتة
- تحتاج إعداد أولي (مرة واحدة)

### الإعداد
```bash
# ====== على السيرفر الجديد ======

# 1. تحديث النظام
sudo apt update && sudo apt upgrade -y

# 2. تثبيت Node.js 20
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs

# 3. تثبيت FFmpeg
sudo apt install -y ffmpeg

# 4. تثبيت PM2
sudo npm install -g pm2

# 5. تثبيت Nginx
sudo apt install -y nginx

# 6. رفع الكود (Git)
cd /home
git clone YOUR_REPO_URL video-editor
cd video-editor
npm install
npm run build

# 7. تشغيل بـ PM2
pm2 start npm --name "video-editor" -- start -- -p 3005
pm2 save
pm2 startup

# 8. إعداد Nginx
sudo tee /etc/nginx/sites-available/video-editor << 'EOF'
server {
    listen 80;
    server_name yourdomain.com;

    client_max_body_size 2G;

    location / {
        proxy_pass http://localhost:3005;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_cache_bypass $http_upgrade;
        proxy_read_timeout 300s;
    }
}
EOF
sudo ln -s /etc/nginx/sites-available/video-editor /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx

# 9. SSL مجاني (Let's Encrypt)
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d yourdomain.com

# 10. Firewall
sudo ufw allow 80
sudo ufw allow 443
sudo ufw allow 22
sudo ufw enable
```

---

## مقارنة سريعة

|  | الخطة A (جهازك) | الخطة B (كلاود) |
|--|-----------------|-----------------|
| التكلفة | ~$2.50/شهر | ~$10/شهر |
| شغال 24/7 | لا (يعتمد عليك) | نعم |
| السرعة | سريع جدا (M1 Max) | جيد (CX32) / سريع (CX42) |
| التوسع | محدود بجهازك | ترقي بضغطة زر |
| الأمان | جهازك الشخصي | سيرفر مخصص |
| لو كبرت | تحتاج تنتقل | تكمل عادي |

---

## التوصية

### ابدأ بالخطة A (جهازك) لأول 3-6 شهور
- وفر فلوس
- جرب المنتج مع أول 20-50 مشترك
- تأكد إن الناس مستعدة تدفع

### انتقل للخطة B لما:
- توصل 30+ مشترك نشط
- تحس إنك تبي الموقع يشتغل بدونك
- تبي تسافر أو ما تبي تخلي جهازك شغال

### الانتقال سهل لأن:
- الملفات على R2 (ما تتأثر)
- الحسابات على Supabase (ما تتأثر)
- الرندر على Lambda (ما يتأثر)
- بس تنقل كود Next.js + FFmpeg للسيرفر الجديد

---

## الخدمات المشتركة (نفسها بالخطتين)

| الخدمة | الوظيفة | طريقة الإعداد |
|--------|---------|--------------|
| **Supabase** | حسابات + database | supabase.com → مشروع جديد |
| **Cloudflare R2** | تخزين فيديوهات | dash.cloudflare.com → R2 → bucket جديد |
| **Remotion Lambda** | رندر الفيديو | npx remotion lambda sites create |
| **Stripe** | اشتراكات ودفع | stripe.com → products + webhooks |
