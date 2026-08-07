// Central Claude client — migrated from OpenRouter to direct Anthropic API.
//
// Why direct Anthropic:
//   - No OpenRouter markup on token pricing.
//   - Native prompt-caching + better rate limits.
//   - Simpler auth (single ANTHROPIC_API_KEY header).
//
// Model name mapping:
//   OpenRouter                        → Anthropic
//   anthropic/claude-sonnet-4-6       → claude-sonnet-4-6
//   anthropic/claude-sonnet-4         → claude-sonnet-4-5   (fallback to latest 4.x)
//
// API differences we hide from callers:
//   - OpenRouter uses /chat/completions with {choices:[{message:{content}}]}
//   - Anthropic uses /messages with {content:[{type:"text", text}]}
//
// All motion/caption/headline/vision calls should import `claudeChat` from here
// instead of hitting openrouter.ai directly. A shim for the old "callClaude"
// signature is exposed so we can migrate callers gradually.

import Anthropic from "@anthropic-ai/sdk";

let _client = null;
function getClient() {
  if (_client) return _client;
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY غير موجود في البيئة");
  _client = new Anthropic({ apiKey });
  return _client;
}

// Resolve the Anthropic model name. If CLAUDE_MODEL env var is in the old
// OpenRouter format (anthropic/...) we strip the prefix.
function resolveModel(explicit) {
  const raw = explicit || process.env.CLAUDE_MODEL || "claude-sonnet-4-6";
  return raw.replace(/^anthropic\//, "");
}

// الموديل الخفيف للمهام الميكانيكية البسيطة (تصحيح نصي، ترجمة كلمات بحث،
// فحص vision نعم/لا للقطات) — Haiku بثلث سعر Sonnet ($1/$5 مقابل $3/$15).
// قابل للتبديل فوراً عبر env لو لاحظنا فرق جودة: CLAUDE_LIGHT_MODEL=claude-sonnet-4-6
// المهام الحساسة (باسّات القص، اقتراح الموشن، الهدلاينات، مطابقة لقطات
// المستخدم) تبقى على الموديل الافتراضي — لا تمرر lightModel() لها.
export function lightModel() {
  return (process.env.CLAUDE_LIGHT_MODEL || "claude-haiku-4-5").replace(/^anthropic\//, "");
}

/**
 * Low-level call. Returns the assistant's reply text (first text block).
 * @param {string} prompt        User prompt (Arabic or English)
 * @param {object} [opts]
 * @param {string}  [opts.model]        Override the model
 * @param {number}  [opts.max_tokens]   Defaults to 8000 (safe for small credit balances)
 * @param {number}  [opts.temperature]  0-1, defaults to 0.3
 * @param {Array}   [opts.contentBlocks] If set, overrides the simple string prompt.
 *                                      Used for vision (images). Each block:
 *                                      { type: "text", text } or
 *                                      { type: "image", source: { type: "base64", media_type, data } }
 *                                      or { type: "image", source: { type: "url", url } }
 */
export async function claudeChat(prompt, opts = {}) {
  const client = getClient();
  const model = resolveModel(opts.model);
  const max_tokens = opts.max_tokens ?? 8000;
  const temperature = typeof opts.temperature === "number" ? opts.temperature : 0.3;

  const userContent = opts.contentBlocks || prompt;

  // Retry on TRANSIENT failures only. The cut pipeline fires many Claude calls
  // in a burst (3 cut passes + headlines + motion + broll-vision), which can
  // hit a rate-limit (429) or overload (529) window. Without retry, a single
  // transient blip silently degrades the cut (callAI swallows the throw → "{}"
  // → all cut passes no-op). Retrying with backoff makes the pipeline robust.
  //   Retryable:  429 (rate limit), 500/502/503/529 (server/overload),
  //               network errors (no status — ECONNRESET, fetch failed…).
  //   NOT retryable: 400 (bad request), 401 (auth), 402 (low credit), 404.
  const maxAttempts = opts.maxAttempts ?? 4;
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const msg = await client.messages.create({
        model,
        max_tokens,
        temperature,
        messages: [{ role: "user", content: userContent }],
      });
      // content is an array of blocks; we only care about the first text block.
      const textBlock = (msg.content || []).find(b => b.type === "text");
      return textBlock?.text || "";
    } catch (err) {
      lastErr = err;
      const status = err?.status;
      const retryable = status === 429 || status === 529 ||
                        status === 500 || status === 502 || status === 503 ||
                        status == null; // no status = network-level failure
      if (!retryable || attempt === maxAttempts) break;
      // Honor Retry-After when present, else exponential backoff w/ jitter.
      const retryAfter = Number(err?.headers?.["retry-after"]);
      const backoffMs = Number.isFinite(retryAfter) && retryAfter > 0
        ? retryAfter * 1000
        : Math.min(16000, 800 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 400);
      console.warn(`[claudeChat] transient error (status=${status ?? "net"}) attempt ${attempt}/${maxAttempts} — retrying in ${backoffMs}ms: ${err?.message || err}`);
      await new Promise(r => setTimeout(r, backoffMs));
    }
  }
  // All attempts exhausted (or non-retryable) — wrap with friendly context.
  const status = lastErr?.status;
  const hint = status === 401 ? " (تحقق من ANTHROPIC_API_KEY)" :
               status === 402 ? " (رصيد منخفض)" :
               status === 429 ? " (rate-limited — استُنفدت المحاولات)" : "";
  throw new Error(`Claude call failed: ${lastErr?.message || lastErr}${hint}`);
}

/**
 * Vision call — pass an image URL (or base64 data URL) plus a text prompt.
 * Used by fetchPexelsBroll's thumbnail verifier and the analyze-place-user-brolls
 * frame-describer.
 */
export async function claudeVision({ prompt, imageUrls = [], model, max_tokens = 120, temperature = 0 }) {
  const blocks = [{ type: "text", text: prompt }];
  for (const url of imageUrls) {
    if (url.startsWith("data:image/")) {
      // Convert data URL → base64 source
      const match = url.match(/^data:(image\/[\w+-]+);base64,(.+)$/);
      if (!match) continue;
      blocks.push({
        type: "image",
        source: { type: "base64", media_type: match[1], data: match[2] },
      });
    } else {
      blocks.push({
        type: "image",
        source: { type: "url", url },
      });
    }
  }
  return claudeChat("", { contentBlocks: blocks, model, max_tokens, temperature });
}

/**
 * Back-compat helper for code that still calls the old callClaude signature.
 * Accepts (apiKey, prompt, jsonMode) — the apiKey arg is IGNORED (we use env).
 * Returns parsed JSON if jsonMode, else the raw text.
 */
export async function callClaude(_legacyApiKey, prompt, jsonMode = false, opts = {}) {
  const text = await claudeChat(prompt, opts);
  if (!jsonMode) return text;
  const match = text.match(/\[[\s\S]*\]|\{[\s\S]*\}/);
  if (!match) {
    console.error("callClaude: could not parse JSON from response:", text.slice(0, 300));
    return Array.isArray([]) ? [] : null;
  }
  try {
    return JSON.parse(match[0]);
  } catch (e) {
    console.error("callClaude: JSON parse error:", e.message, "raw:", text.slice(0, 300));
    return null;
  }
}
