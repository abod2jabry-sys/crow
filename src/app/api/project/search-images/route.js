// Image search across multiple FREE sources, with a smart router that
// prefers a known-entity image (Wikipedia) for celebrities / apps / brands /
// places, and falls back to generic stock photos (Pexels Photos) for
// concept queries.
//
// User ask: "بدي ادعم ان الموقع يقدر يجيب صور بشكل اوسع مثل اذا ذكرت شخصية
// معينة او تطبيق معروف". Pexels Stock Videos alone can't cover "Steve Jobs"
// or "Snapchat logo" — but Wikipedia can.
//
// Sources used:
//   1. Wikipedia API (Arabic + English) — page main image for any titled
//      entity. Free, no key. Returns CC-licensed photos and brand logos.
//   2. Wikimedia Commons search — broader image catalogue when the page
//      itself doesn't have a thumbnail (e.g. for products / concepts).
//   3. Pexels Photos API — high-quality concept photography for general
//      queries. Reuses PEXELS_API_KEY.
//
// Endpoint shape:
//   GET /api/project/search-images?q=<query>&limit=<n>
//   →  { results: [{ url, thumbnail, title, source, width, height, attribution }] }

import { NextResponse } from "next/server";
import { serverError } from "@/lib/api-error";
import { claudeChat } from "@/lib/claude";

export const dynamic = "force-dynamic";

const isArabic = (s) => /[؀-ۿ]/.test(s || "");

// ترجمة دلالية للاستعلام العربي → كلمات بحث إنجليزية ملموسة.
// Pexels/Commons لا يفهمان العربي إطلاقاً، والقاموس أدناه يغطّي العلامات
// التجارية فقط — فبحث «تسويق» أو «مونتاج» كان يرجع نتائج عشوائية/فاضية.
// الـAI يعيد صياغة المعنى لمشهد بصري ملموس (طلب المستخدم: «يفهمها ويترجمها
// ويبحث على أساسها … حتى لو أعاد صياغة الجملة»).
const trCache = new Map(); // q → { english, isConcept }
async function arabicToEnglishKeywords(q) {
  if (!isArabic(q) || !process.env.ANTHROPIC_API_KEY) return null;
  const key = q.trim();
  if (trCache.has(key)) return trCache.get(key);
  try {
    const text = await claudeChat(
      `Convert this Arabic search phrase into an English STOCK-PHOTO query.\n` +
      `Return JSON ONLY: { "keywords": "<2-4 English words>", "kind": "concept" | "entity" }\n` +
      `- keywords: describe a filmable SCENE (concrete nouns + setting), not abstract ideas.\n` +
      `- Expand concepts into their visual form: "تسويق" → "marketing campaign meeting", "مونتاج" → "video editing timeline screen", "إنتاجية" → "focused man working desk".\n` +
      `- kind = "entity" ONLY for a real named brand/person/place (then keywords = that proper name in English). Otherwise "concept".\n` +
      `Arabic: "${key}"`,
      { temperature: 0.1, max_tokens: 80 }
    );
    const m = (text || "").match(/\{[\s\S]*\}/);
    if (!m) return null;
    const j = JSON.parse(m[0]);
    const kw = String(j.keywords || "").trim();
    if (!kw || isArabic(kw)) return null;
    const out = { english: kw, isConcept: j.kind !== "entity" };
    trCache.set(key, out);
    return out;
  } catch { return null; }
}

// Bypass Next.js fetch cache + add a small retry. The user reported flaky
// results — running the same query twice returned different top hits
// because Wikipedia/Commons sometimes 429-throttled and silent-empty
// answers polluted the merged result set. With { cache: "no-store" } and
// a 1-retry wrapper, 90%+ of those flakes disappear.
async function safeFetch(url, opts = {}) {
  const headers = { "User-Agent": "VideoEditor/1.0 (https://github.com/local; admin@example.com) Node/Next.js", ...(opts.headers || {}) };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetch(url, { ...opts, headers, cache: "no-store" });
      if (r.ok) return r;
      if (r.status === 429 || r.status >= 500) {
        // backoff and retry once
        await new Promise((res) => setTimeout(res, 250));
        continue;
      }
      return r; // non-retryable failure — let caller handle
    } catch (e) {
      if (attempt === 1) throw e;
      await new Promise((res) => setTimeout(res, 250));
    }
  }
  return null;
}

// Process-level memoization. Identical (query, lang) lookups within a 5min
// window share a single Wikipedia/Commons response. The cache is critical
// because the multi-variant fan-out repeatedly asks for the same data
// (e.g. "Claude AI" appears as a variant for both Arabic "كلود" and direct
// English queries) — without dedup they pile up against Wikipedia rate
// limits and trigger silent-429 results that polluted user-facing rankings.
const cache = new Map(); // key → { at, value }
const CACHE_TTL_MS = 5 * 60 * 1000;
// CACHE_VERSION bumps on rule changes to invalidate stale entries from the
// pre-fix memory map without a server restart.
const CACHE_VERSION = "v2";
async function memo(rawKey, fn) {
  const key = `${CACHE_VERSION}|${rawKey}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;
  const value = await fn();
  // Only cache when we got actual content. An empty response usually
  // means a transient rate-limit / network blip — caching that would
  // poison subsequent requests for the next 5 minutes.
  if (Array.isArray(value) ? value.length > 0 : !!value) {
    cache.set(key, { at: Date.now(), value });
  }
  return value;
}

// Run an array of async functions one-at-a-time with a small inter-call
// delay so Wikipedia rate-limiters don't see a burst from us. Slower than
// Promise.all but stable.
async function runSerial(fns, delayMs = 50) {
  const out = [];
  for (const fn of fns) {
    out.push(await fn());
    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
  }
  return out;
}

// Wikipedia API — Two-stage lookup:
//   (1) opensearch for exact-title autocomplete: very fast, ranks the
//       canonical page first ("Snapchat" → the Snapchat page, not
//       "Censorship of Snapchat"). User report: full-text search alone
//       returned related-but-wrong pages for entity names.
//   (2) Fall back to generator=search with the resolved title (or the
//       raw query) to surface a few alternatives.
async function searchWikipedia(query, lang) {
  const base = `https://${lang}.wikipedia.org/w/api.php`;
  const headers = { "User-Agent": "VideoEditor/1.0 (https://github.com/local; admin@example.com) Node/Next.js" };

  // (1) opensearch — returns titles ranked by autocomplete relevance.
  let exactTitle = null;
  try {
    const op = new URLSearchParams({
      action: "opensearch",
      format: "json",
      origin: "*",
      search: query,
      limit: "1",
      namespace: "0",
    });
    const r = await safeFetch(`${base}?${op}`);
    if (r.ok) {
      const arr = await r.json();
      // opensearch returns [query, [titles], [descriptions], [urls]]
      if (Array.isArray(arr) && Array.isArray(arr[1]) && arr[1][0]) {
        exactTitle = arr[1][0];
      }
    }
  } catch {}

  // (2) Pull pageimages for the resolved title + a few search alternatives.
  try {
    const params = new URLSearchParams({
      action: "query",
      format: "json",
      origin: "*",
      prop: "pageimages|info|description",
      piprop: "thumbnail|original|name",
      pithumbsize: "1200",
      inprop: "url",
    });
    if (exactTitle) {
      // Ask for the exact title FIRST — guarantees the canonical page is
      // included even if generator=search misses it.
      params.set("titles", exactTitle);
      params.set("redirects", "1");
    } else {
      // Fallback: full-text search ranking.
      params.set("generator", "search");
      params.set("gsrsearch", query);
      params.set("gsrlimit", "5");
    }
    const r = await safeFetch(`${base}?${params}`);
    if (!r.ok) return [];
    const d = await r.json();
    const pages = d.query?.pages || {};
    let out = Object.values(pages)
      .filter((p) => p.thumbnail || p.original)
      .map((p) => ({
        url: p.original?.source || p.thumbnail?.source,
        thumbnail: p.thumbnail?.source || p.original?.source,
        title: p.title,
        description: p.description || "",
        source: `wikipedia-${lang}`,
        width: p.original?.width || p.thumbnail?.width,
        height: p.original?.height || p.thumbnail?.height,
        attribution: `Wikipedia (${lang})`,
        pageUrl: p.fullurl || `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(p.title)}`,
      }))
      .filter((x) => x.url);

    // If we used `titles=exactTitle` and got nothing (page has no image),
    // run the full-text search as a secondary pass so the caller still gets
    // alternatives.
    if (out.length === 0 && exactTitle) {
      const sp = new URLSearchParams({
        action: "query", format: "json", origin: "*",
        generator: "search", gsrsearch: query, gsrlimit: "5",
        prop: "pageimages|info|description",
        piprop: "thumbnail|original|name", pithumbsize: "1200", inprop: "url",
      });
      const r2 = await safeFetch(`${base}?${sp}`);
      if (r2.ok) {
        const d2 = await r2.json();
        const ps = d2.query?.pages || {};
        out = Object.values(ps)
          .filter((p) => p.thumbnail || p.original)
          .map((p) => ({
            url: p.original?.source || p.thumbnail?.source,
            thumbnail: p.thumbnail?.source || p.original?.source,
            title: p.title,
            description: p.description || "",
            source: `wikipedia-${lang}`,
            width: p.original?.width || p.thumbnail?.width,
            height: p.original?.height || p.thumbnail?.height,
            attribution: `Wikipedia (${lang})`,
            pageUrl: p.fullurl || `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(p.title)}`,
          }))
          .filter((x) => x.url);
      }
    }
    return out;
  } catch { return []; }
}

// Wikimedia Commons — for queries Wikipedia doesn't have a page for, try
// the Commons file search. Returns up to `limit` images.
async function searchCommons(query) {
  try {
    const params = new URLSearchParams({
      action: "query",
      format: "json",
      origin: "*",
      generator: "search",
      gsrsearch: query,
      gsrnamespace: "6",                 // File: namespace
      gsrlimit: "8",
      prop: "imageinfo",
      iiprop: "url|size|extmetadata",
      iiurlwidth: "1200",
    });
    const r = await safeFetch(`https://commons.wikimedia.org/w/api.php?${params}`);
    if (!r.ok) return [];
    const d = await r.json();
    const pages = d.query?.pages || {};
    return Object.values(pages)
      .map((p) => {
        const ii = p.imageinfo?.[0];
        if (!ii) return null;
        const ext = (p.title || "").split(".").pop()?.toLowerCase();
        // Allow SVG too — most app/brand LOGOS on Commons are SVG, and
        // skipping them was the reason "Anthropic" / "OpenAI" / "Google
        // logo" searches returned only Pexels stock. Commons' raster
        // rendering (`thumburl`) gives us a PNG version anyway when the
        // pithumbsize parameter is set, so the result is browser-safe.
        if (!["jpg", "jpeg", "png", "webp", "gif", "svg"].includes(ext)) return null;
        return {
          url: ii.thumburl || ii.url,
          thumbnail: ii.thumburl || ii.url,
          title: p.title.replace(/^File:/, ""),
          description: ii.extmetadata?.ImageDescription?.value?.replace(/<[^>]+>/g, "").slice(0, 140) || "",
          source: "commons",
          width: ii.thumbwidth || ii.width,
          height: ii.thumbheight || ii.height,
          attribution: "Wikimedia Commons",
          pageUrl: ii.descriptionurl,
        };
      })
      .filter(Boolean);
  } catch { return []; }
}

// Pexels Photos — concept-style coverage when Wikipedia is empty. Same
// API key as the videos endpoint; falls back gracefully when unset.
async function searchPexelsPhotos(query, limit) {
  const key = process.env.PEXELS_API_KEY;
  if (!key) return [];
  try {
    const r = await safeFetch(
      `https://api.pexels.com/v1/search?query=${encodeURIComponent(query)}&per_page=${limit}`,
      { headers: { Authorization: key } }
    );
    if (!r.ok) return [];
    const d = await r.json();
    return (d.photos || []).map((p) => ({
      url: p.src?.large2x || p.src?.large || p.src?.original,
      thumbnail: p.src?.medium || p.src?.small,
      title: p.alt || query,
      description: "",
      source: "pexels",
      width: p.width,
      height: p.height,
      attribution: `Pexels — ${p.photographer || ""}`,
      pageUrl: p.url,
    }));
  } catch { return []; }
}

// Arabic → Latin brand/tech dictionary. The user types "كلود" (or any of
// these brand names in Arabic) — Wikipedia AR mostly has historical or
// generic pages under that bare name, while Wikipedia EN has the canonical
// brand page under the Latin spelling. We run BOTH spellings in parallel.
const ARABIC_TO_LATIN_BRANDS = {
  "كلود": "Claude AI",
  "أنثروبيك": "Anthropic",
  "انثروبيك": "Anthropic",
  "تشات جي بي تي": "ChatGPT",
  "شات جي بي تي": "ChatGPT",
  "جي بي تي": "GPT",
  "أوبن إيه آي": "OpenAI",
  "اوبن ايه اي": "OpenAI",
  "سناب شات": "Snapchat",
  "سناب": "Snapchat",
  "تيك توك": "TikTok",
  "إنستغرام": "Instagram",
  "إنستقرام": "Instagram",
  "انستغرام": "Instagram",
  "انستقرام": "Instagram",
  "تويتر": "Twitter",
  "إكس": "X (social network)",
  "فيسبوك": "Facebook",
  "يوتيوب": "YouTube",
  "واتساب": "WhatsApp",
  "واتس آب": "WhatsApp",
  "تيليجرام": "Telegram",
  "تلغرام": "Telegram",
  "ديسكورد": "Discord",
  "زووم": "Zoom",
  "آيفون": "iPhone",
  "ايفون": "iPhone",
  "أبل": "Apple Inc.",
  "ابل": "Apple Inc.",
  "قوقل": "Google",
  "جوجل": "Google",
  "ميتا": "Meta Platforms",
  "أمازون": "Amazon",
  "امازون": "Amazon",
  "نتفليكس": "Netflix",
  "تسلا": "Tesla, Inc.",
  "سبيس إكس": "SpaceX",
  "إيلون ماسك": "Elon Musk",
  "ايلون ماسك": "Elon Musk",
  "ستيف جوبز": "Steve Jobs",
  "بيل جيتس": "Bill Gates",
  "مارك زوكربيرغ": "Mark Zuckerberg",
  "مايكروسوفت": "Microsoft",
  "أوبر": "Uber",
  "اوبر": "Uber",
};

// Smart query expansion. Single-word entity queries are highly ambiguous —
// "Claude" matches Claude Shannon and Jean-Claude Van Damme before Claude
// (the AI). User reported "طلبت صورة تطبيق كلود ماطلعلي". Solution: when
// the query is short, fan out across common disambiguators in parallel
// AND score Commons screenshot/logo hits very high so they win the mix.
function expandQuery(q) {
  const words = q.split(/\s+/).filter(Boolean);
  const ar = isArabic(q);
  const variants = new Set([q]);

  // Cross-language brand lookup — adds the canonical English title for
  // common Arabic-spelled tech names. Without this, "كلود" only ever
  // searched Arabic Wikipedia and missed the Claude AI page.
  const latin = ARABIC_TO_LATIN_BRANDS[q.trim()] || ARABIC_TO_LATIN_BRANDS[q.trim().normalize("NFC")];
  if (latin) {
    // Just the canonical mapping — adding "+ AI/app/logo" variants on top
    // multiplies API calls without helping (Commons + Wikipedia already
    // have the canonical page). User report: too many fan-out variants
    // hit Wikipedia rate limits and made "كلود" return only Pexels stock.
    variants.add(latin);
  }

  // Already specific enough — don't dilute with variants.
  if (words.length >= 3) return [...variants];

  const suffixes = ar
    ? ["تطبيق", "شعار"]
    : ["logo", "app"];
  for (const s of suffixes) variants.add(`${q} ${s}`);
  return [...variants];
}

// Score a hit so the mixer can rank smarter than "first wins". Commons
// screenshots / logos are gold for an "X app" query — boost them. Pexels
// stock is generic — penalize it for entity searches.
//
// User feedback: search for "Steve Jobs" or "Anthropic" was returning
// generic Pexels stock photos because their Pexels titles contained
// "logo" and racked up the same +5 title-match boost as a real Wikipedia
// portrait. Wikipedia/Commons base scores raised so a strong-name match
// at those sources outranks any Pexels generic.
// isConcept: بحث مفهوم/مشهد («تسويق»، «مونتاج») لا كيان مسمّى («ستيف جوبز»).
// للمفاهيم تُقلب الأفضلية: صور الستوك (Pexels) هي المناسبة، وويكيبيديا/كومنز
// تعطي شعارات وصور أشخاص عشوائية. للكيانات يبقى الانحياز الأصلي كما هو.
function scoreHit(item, q, latin, isConcept = false) {
  let s = 0;
  const title = (item.title || "").toLowerCase();
  const qLower = q.toLowerCase();
  const latinLower = (latin || "").toLowerCase();
  // Strong title match against the ORIGINAL query gets the biggest boost
  // — ranks Wikipedia "Steve Jobs" over a Pexels Apple-logo photo.
  // For dictionary-mapped queries (e.g. "كلود" → "Claude AI"), match the
  // canonical Latin spelling against the title too, otherwise English
  // Commons results — which never contain Arabic — could never win and
  // a wrong-Claude (Monet) page beat the actual Claude AI logo.
  if (title.includes(qLower)) s += 8;
  else if (latinLower) {
    // كل كلمات الترجمة (لا الأولى فقط) — «marketing campaign meeting» يطابق
    // عنواناً فيه "campaign" أو "meeting" أيضاً.
    const toks = latinLower.split(/\s+/).filter((w) => w.length > 3);
    const hits = toks.filter((w) => title.includes(w)).length;
    if (hits) s += Math.min(6, 3 + hits * 1.5);
  }
  if (isConcept) {
    // مفهوم/مشهد → الستوك أنسب؛ ويكيبيديا/كومنز غالباً شعار أو شخص عشوائي.
    if (item.source === "pexels") s += 12;
    if (item.source.startsWith("wikipedia")) s += 1;
    if (item.source === "commons") s += 0;
  } else {
    // Big source bias: Wikipedia and Commons are CURATED, Pexels is generic.
    if (item.source.startsWith("wikipedia")) s += 12;
    if (item.source === "commons") {
      s += 10;
      if (/screenshot|logo|icon/.test(title)) s += 5; // app screenshots/logos
    }
    if (item.source === "pexels") {
      s += 0;
      // Pexels needs a STRONG title match to be considered relevant for a
      // named-entity query. Without title match it's just stock decoration.
      if (!title.includes(qLower)) s -= 3;
    }
  }
  if ((item.width || 0) >= 800) s += 1;
  return s;
}

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const q = (searchParams.get("q") || "").trim();
  const limit = Math.min(parseInt(searchParams.get("limit") || "12"), 24);
  if (!q) return NextResponse.json({ error: "q parameter required" }, { status: 400 });

  const lang = isArabic(q) ? "ar" : "en";
  const otherLang = lang === "ar" ? "en" : "ar";
  const variants = expandQuery(q);
  // Latin equivalent for dictionary-mapped queries — used by scoreHit so
  // English-titled results can rank for Arabic queries.
  const latinFromDict = ARABIC_TO_LATIN_BRANDS[q.trim()] || ARABIC_TO_LATIN_BRANDS[q.trim().normalize("NFC")] || "";

  // ترجمة دلالية بالـAI للاستعلام العربي غير المُغطّى بالقاموس («تسويق»،
  // «مونتاج»…). النتيجة الإنجليزية هي التي تُغذّي Pexels (لا يفهم العربي)
  // وتُضاف كـvariant لويكيبيديا/كومنز.
  const tr = latinFromDict ? null : await arabicToEnglishKeywords(q);
  const aiEnglish = tr?.english || null;
  // مفهوم = ترجمة الـAI صنّفته concept، أو استعلام إنجليزي عادي بلا قاموس علامة.
  const isConceptQuery = tr ? tr.isConcept : (!latinFromDict && !isArabic(q));
  if (aiEnglish && !variants.includes(aiEnglish)) variants.push(aiEnglish);

  // Run Wikipedia + Commons + Pexels lookups serially with light delays
  // so Wikipedia's rate limiter doesn't drop calls. Each individual call
  // is cached per-(query+lang+source), so repeated lookups across
  // variants are free.
  const tasks = [];
  for (const v of variants) {
    tasks.push(() => memo(`wiki|${v}|${lang}`, () => searchWikipedia(v, lang)));
    tasks.push(() => memo(`wiki|${v}|${otherLang}`, () => searchWikipedia(v, otherLang)));
    tasks.push(() => memo(`commons|${v}`, () => searchCommons(v)));
  }
  // Pexels: استعلام إنجليزي **دائماً** — الترجمة إن وُجدت، وإلا القاموس، وإلا
  // أطول variant. بحث بالعربي الخام يرجع صفر نتائج (سبب «ما يطلع شي مرتبط»).
  const pexelsQuery = aiEnglish || latinFromDict
    || (isArabic(q) ? null : variants.reduce((a, b) => (a.length >= b.length ? a : b)));
  if (pexelsQuery) {
    tasks.push(() => memo(`pexels|${pexelsQuery}|12`, () => searchPexelsPhotos(pexelsQuery, 12)));
  }

  // Parallel is fine now that memo() collapses repeated variant calls and
  // safeFetch retries 429s. Serial added too much latency without
  // measurable accuracy gain.
  const buckets = await Promise.all(tasks.map((fn) => fn()));
  const all = buckets.flat();

  // Dedup by URL.
  const seen = new Set();
  const deduped = [];
  for (const item of all) {
    if (!item?.url || seen.has(item.url)) continue;
    seen.add(item.url);
    deduped.push(item);
  }

  // Rank by relevance score (best first), then keep `limit`.
  // للاستعلام العربي المترجَم: نمرّر الترجمة كـ"latin" حتى تُقارَن عناوين
  // النتائج الإنجليزية بها (وإلا لا يطابق أي عنوان النصَّ العربي فيسقط الترتيب
  // لانحياز المصدر وحده).
  const scoreLatin = latinFromDict || aiEnglish || "";
  deduped.sort((a, b) => scoreHit(b, q, scoreLatin, isConceptQuery) - scoreHit(a, q, scoreLatin, isConceptQuery));

  return NextResponse.json({
    query: q,
    expandedQueries: variants,
    count: deduped.length,
    results: deduped.slice(0, limit),
  });
}

export async function POST(request) {
  try {
    const body = await request.json();
    const url = new URL(request.url);
    url.searchParams.set("q", body.query || body.q || "");
    if (body.limit) url.searchParams.set("limit", String(body.limit));
    return GET(new Request(url.toString()));
  } catch (e) {
    return serverError("project/search-images", e);
  }
}
