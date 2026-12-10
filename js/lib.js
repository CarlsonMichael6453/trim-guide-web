// Trim Guide - pure helpers (no DOM). Unit-tested in tests/lib.test.mjs.
// (c) KoiFlame Studios LLC

export const VERSION = "0.1.1";

export const GEMINI_MODELS = [
  { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite (best for free keys)" },
  { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen (smarter, slower)" },
  { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash (tiny free daily limit)" },
];
export const OPENAI_MODELS = [
  { id: "gpt-5.6-luna", label: "GPT-5.6 Luna (small, cheapest)" },
  { id: "gpt-5.4-mini", label: "GPT-5.4 mini" },
];

export const SETTINGS_SCHEMA = 2;

export const DEFAULT_SETTINGS = {
  schema: SETTINGS_SCHEMA,
  provider: "gemini", // "gemini" | "openai" | "demo"
  geminiKey: "",
  openaiKey: "",
  geminiModel: "gemini-3.5-flash-lite",
  openaiModel: "gpt-5.6-luna",
  intervalSec: 5, // free Gemini keys allow only a handful of calls per minute
  region: "", // empty: season advice goes by the phone's time zone
  skipUnchanged: true,
};

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export { clamp };

/* ---------------------------------------------------------------- settings */

// v0.1.0 saved its defaults together with the key, so a stored 2 s interval or the Oregon region
// was almost always the old default, not a choice. Move those to the new defaults once.
const V1_DEFAULT_INTERVAL = 2;
const V1_DEFAULT_REGION = "Oregon, USA (Pacific Northwest)";
export function migrateSettings(stored, timeZone) {
  const s = Object.assign({}, stored || {});
  if (!(s.schema >= SETTINGS_SCHEMA)) {
    if (s.intervalSec === V1_DEFAULT_INTERVAL && (s.provider || "gemini") === "gemini") s.intervalSec = DEFAULT_SETTINGS.intervalSec;
    if (s.region === V1_DEFAULT_REGION && timeZone !== "America/Los_Angeles") s.region = "";
    s.schema = SETTINGS_SCHEMA;
  }
  return s;
}

// What the prompt says about location. A typed region wins; otherwise the phone's time zone
// (e.g. "Australia/Sydney") is enough for the AI to get the hemisphere and climate right.
export function regionForPrompt(region, timeZone) {
  const r = String(region || "").trim();
  if (r) return r;
  const tz = String(timeZone || "").trim();
  if (tz.includes("/")) return "not set by the user; the phone's time zone is " + tz + ", so infer the likely climate and hemisphere from that";
  return "unknown; give advice that depends on the local season and say so";
}

/* ------------------------------------------------------------------ prompts */

export function formatToday(d) {
  return d.toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric" });
}

export function buildLivePrompt({ now = new Date(), region = regionForPrompt("", "") } = {}) {
  return [
    "You are Trim Guide, a careful gardener's assistant. The image is ONE camera frame of a shrub, hedge or plant that a homeowner is about to prune by hand.",
    "Today's date: " + formatToday(now) + ". Location / climate: " + region + ".",
    "",
    "Reply with ONE JSON object only (no markdown, no commentary) with exactly these keys:",
    "{",
    '  "plant_found": boolean,',
    '  "plant": { "name": string (common name, best guess), "confidence": number 0..1 },',
    '  "season": { "good_time": "yes" | "maybe" | "no", "intensity": "none" | "light" | "moderate" | "hard", "advice": string (max 160 chars: is it a good time to prune THIS plant in THIS month and place, and how hard to cut) },',
    '  "steps": [ { "n": 1, "text": string (max 90 chars, imperative, concrete) } ]  (3 to 6 items),',
    '  "cuts": [ { "n": 1, "x1": number, "y1": number, "x2": number, "y2": number, "remove": "above" | "below" | "left" | "right" | "none" } ]  (max 6; one per step that involves a cut; n matches the step),',
    '  "target": null | { "points": [ { "x": number, "y": number } ] }  (2 to 8 points: the desired finished outline, e.g. a straight level top edge for a formal hedge; null if not useful),',
    '  "warnings": [ string ]  (0 to 2 short safety notes)',
    "}",
    "",
    "Rules for coordinates: every x and y is normalized to THIS image, 0..1, where x=0 is the left edge, x=1 the right edge, y=0 the top edge, y=1 the bottom edge. Never use pixels or 0..1000. A cut is a straight line segment drawn ON the foliage in the image showing where the blades should go; \"remove\" says which side of that line is the part to cut away. Put cuts on real branches / foliage you can see.",
    "Rules for advice: never recommend removing more than about one third of the plant's foliage in one session. Prefer cutting back to just above a node, bud or side branch. Remove dead, damaged or crossing wood first. If it is the wrong season for this plant, say so plainly and recommend light tidy-up only (or waiting). Keep it simple for a beginner.",
    "If no plant is visible: set plant_found false, plant.name \"\", steps with one item asking the user to point the camera at the plant, and empty cuts, and target null.",
  ].join("\n");
}

export function buildCheckPrompt({ now = new Date(), region = regionForPrompt("", ""), hasBefore = false } = {}) {
  return [
    "You are Trim Guide, a careful gardener's assistant. A homeowner just pruned a shrub or hedge by hand and wants an honest critique of the result.",
    hasBefore
      ? "You get two images: first the BEFORE photo, then the AFTER photo (the current state). Critique the AFTER photo, using BEFORE only for comparison."
      : "You get one image: the AFTER photo (the current state).",
    "Today's date: " + formatToday(now) + ". Location / climate: " + region + ".",
    "",
    "Reply with ONE JSON object only (no markdown) with exactly these keys:",
    "{",
    '  "plant_found": boolean,',
    '  "plant": { "name": string, "confidence": number 0..1 },',
    '  "verdict": "good" | "needs_work" | "too_much" | "unclear",',
    '  "score": integer 1..10,',
    '  "summary": string (max 200 chars, honest and specific, friendly),',
    '  "fixes": [ { "text": string (max 90 chars), "x": number 0..1 or null, "y": number 0..1 or null } ]  (0 to 4 items; x,y mark where in the AFTER image the fix applies),',
    '  "warnings": [ string ]',
    "}",
    "Coordinates are normalized to the AFTER image: x 0 = left edge, 1 = right edge; y 0 = top edge, 1 = bottom edge. Look for: uneven or wavy top edge, leftover long shoots, ragged cuts, bare patches, cutting into old bare wood, and whether too much (over a third) was removed.",
  ].join("\n");
}

export const TEST_PROMPT = 'Reply with exactly this JSON and nothing else: {"ok": true}';

/* ------------------------------------------------------------ request build */

export function geminiThinkingLevel(model) {
  // Per the thinking guide: 3.5 Flash-Lite already defaults to minimal thinking.
  // Gemini 3 / 4 models that default higher get LOW for latency. Older models: omit (they error on thinkingLevel).
  if (!/^gemini-(3|4)/.test(model)) return null;
  if (/flash-lite/.test(model)) return null;
  return "LOW";
}

export function buildGeminiRequest({ key, model, prompt, images = [], maxTokens = 1500, json = true, thinking = true }) {
  const parts = [];
  images.forEach((img, i) => {
    if (img.label) parts.push({ text: img.label });
    parts.push({ inlineData: { mimeType: "image/jpeg", data: img.b64 } });
  });
  parts.push({ text: prompt });
  const generationConfig = { temperature: 0.2, maxOutputTokens: maxTokens };
  if (json) generationConfig.responseMimeType = "application/json";
  const tl = thinking ? geminiThinkingLevel(model) : null;
  if (tl) generationConfig.thinkingConfig = { thinkingLevel: tl };
  return {
    url: "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: { contents: [{ role: "user", parts }], generationConfig },
  };
}

export function openaiUsesReasoningEffort(model) {
  return /^gpt-(5\.[4-9]|[6-9])/.test(model);
}

export function buildOpenAIRequest({ key, model, prompt, images = [], maxTokens = 1500, effort = true }) {
  const content = [];
  images.forEach((img) => {
    if (img.label) content.push({ type: "text", text: img.label });
    content.push({ type: "image_url", image_url: { url: "data:image/jpeg;base64," + img.b64, detail: "high" } });
  });
  content.push({ type: "text", text: prompt });
  const body = {
    model,
    messages: [{ role: "user", content }],
    response_format: { type: "json_object" },
    max_completion_tokens: maxTokens,
  };
  if (effort && openaiUsesReasoningEffort(model)) body.reasoning_effort = "none";
  return {
    url: "https://api.openai.com/v1/chat/completions",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
    body,
  };
}

/* --------------------------------------------------------- response parsing */

export function extractGeminiText(data) {
  if (!data || typeof data !== "object") throw new AiError("bad", "Empty reply from Gemini.");
  const pf = data.promptFeedback;
  if (pf && pf.blockReason) throw new AiError("blocked", "Gemini blocked this image (" + pf.blockReason + "). Try another angle.");
  const cand = data.candidates && data.candidates[0];
  if (!cand) throw new AiError("bad", "Gemini returned no answer.");
  const parts = (cand.content && cand.content.parts) || [];
  const text = parts.filter((p) => typeof p.text === "string" && !p.thought).map((p) => p.text).join("");
  if (!text) {
    if (cand.finishReason && cand.finishReason !== "STOP") throw new AiError("blocked", "Gemini stopped early (" + cand.finishReason + ").");
    throw new AiError("bad", "Gemini returned an empty answer.");
  }
  return text;
}

export function extractOpenAIText(data) {
  const msg = data && data.choices && data.choices[0] && data.choices[0].message;
  if (!msg) throw new AiError("bad", "OpenAI returned no answer.");
  if (msg.refusal) throw new AiError("blocked", "OpenAI declined: " + msg.refusal);
  if (typeof msg.content !== "string" || !msg.content.trim()) throw new AiError("bad", "OpenAI returned an empty answer.");
  return msg.content;
}

export class AiError extends Error {
  constructor(kind, message, extra) {
    super(message);
    this.name = "AiError";
    this.kind = kind; // auth | rate | daily | quota | model | bad | server | network | blocked | nokey | timeout | aborted
    Object.assign(this, extra || {});
  }
}

export function classifyHttpError(provider, status, bodyText, headers) {
  let msg = "";
  let code = "";
  let retryAfter = null;
  let perDay = false;
  try {
    const j = JSON.parse(bodyText);
    msg = (j.error && (j.error.message || j.error.status)) || "";
    code = (j.error && (j.error.code && String(j.error.code))) || "";
    if (j.error && j.error.type) code += " " + j.error.type;
    const det = (j.error && j.error.details) || [];
    for (const d of det) {
      if (d && typeof d.retryDelay === "string") {
        const m = /([\d.]+)s/.exec(d.retryDelay);
        if (m) retryAfter = Math.ceil(parseFloat(m[1]));
      }
      if (d && d.reason === "API_KEY_INVALID") code += " API_KEY_INVALID";
      // Gemini QuotaFailure: quotaId "GenerateRequestsPerDayPerProjectPerModel-FreeTier" = daily cap, not a short burst limit
      if (d && Array.isArray(d.violations)) {
        for (const v of d.violations) if (v && /perday/i.test(String(v.quotaId || "") + String(v.quotaMetric || ""))) perDay = true;
      }
    }
    if (/requests per day|\(rpd\)/i.test(msg)) perDay = true;
    if (j.error && j.error.code === "invalid_api_key") code += " invalid_api_key";
    if (j.error && j.error.code === "insufficient_quota") code += " insufficient_quota";
    if (j.error && j.error.code === "model_not_found") code += " model_not_found";
  } catch (e) {
    msg = (bodyText || "").slice(0, 200);
  }
  const ra = headers && typeof headers.get === "function" ? parseFloat(headers.get("retry-after")) : NaN;
  if (!isNaN(ra)) retryAfter = Math.ceil(ra);
  const who = provider === "openai" ? "OpenAI" : "Gemini";
  const low = (msg + " " + code).toLowerCase();
  if (status === 401 || /api[_ ]key (not valid|invalid)|invalid_api_key|incorrect api key|api_key_invalid/.test(low))
    return new AiError("auth", who + " says the API key is not valid. Open Settings and paste it again.", { status });
  if (status === 403)
    return new AiError("auth", who + " refused the key (403). It may be restricted, disabled, or not allowed to use this model. " + (msg ? "(" + msg.slice(0, 120) + ")" : ""), { status });
  if (status === 429) {
    if (/insufficient_quota|exceeded your current quota|billing/.test(low) && provider === "openai")
      return new AiError("quota", "OpenAI says this key is out of credit. Add billing at platform.openai.com or switch to Gemini.", { status });
    if (perDay)
      return new AiError("daily", provider === "openai"
        ? "OpenAI's daily request limit for this model is used up. Try again later or pick another model in Settings."
        : "Today's free Gemini requests for this model are used up (they reset at midnight Pacific time). Pick another model in Settings, or turn on billing in Google AI Studio.", { status });
    return new AiError("rate", who + " rate limit hit (too many requests or free-tier quota used up). Slowing down" + (retryAfter ? " - retry in ~" + retryAfter + "s" : "") + ".", { status, retryAfter });
  }
  if (status === 404 || /model_not_found|is not found|not supported for generatecontent/.test(low))
    return new AiError("model", who + " does not know the model name in Settings. Pick another model.", { status });
  if (status === 400)
    return new AiError("bad", who + " rejected the request: " + (msg || "bad request").slice(0, 160), { status, raw: msg });
  if (status >= 500) return new AiError("server", who + " is having trouble (" + status + "). Will retry.", { status });
  return new AiError("bad", who + " error " + status + ": " + (msg || "unknown").slice(0, 160), { status });
}

export function stripToJson(text) {
  let t = String(text).trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)```\s*$/i.exec(t);
  if (fence) t = fence[1].trim();
  try { return JSON.parse(t); } catch (e) { /* fall through */ }
  const a = t.indexOf("{");
  const b = t.lastIndexOf("}");
  if (a >= 0 && b > a) {
    try { return JSON.parse(t.slice(a, b + 1)); } catch (e) { /* fall through */ }
  }
  throw new AiError("bad", "The AI did not return valid JSON. Will try again.");
}

const num = (v) => (typeof v === "number" && isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && isFinite(Number(v)) ? Number(v) : null);

function normScale(values) {
  // Models sometimes answer 0..1000 (bounding-box habit) or 0..100. Detect and rescale to 0..1.
  const nums = values.filter((v) => v !== null);
  if (!nums.length) return 1;
  const mx = Math.max.apply(null, nums);
  if (mx <= 1.5) return 1;
  if (mx <= 100) return 100;
  if (mx <= 1000) return 1000;
  return 0; // nonsense
}

const SIDES = ["above", "below", "left", "right", "none"];

export function normalizeGuidance(raw) {
  if (!raw || typeof raw !== "object") throw new AiError("bad", "The AI answer was not an object.");
  const out = { plantFound: raw.plant_found !== false, plantName: "", confidence: null, goodTime: "maybe", intensity: "light", advice: "", steps: [], cuts: [], target: null, warnings: [] };
  const plant = raw.plant || {};
  out.plantName = typeof plant.name === "string" ? plant.name.trim().slice(0, 60) : "";
  const conf = num(plant.confidence);
  if (conf !== null) out.confidence = clamp(conf > 1 ? conf / 100 : conf, 0, 1);
  const season = raw.season || {};
  if (["yes", "maybe", "no"].includes(season.good_time)) out.goodTime = season.good_time;
  if (["none", "light", "moderate", "hard"].includes(season.intensity)) out.intensity = season.intensity;
  out.advice = typeof season.advice === "string" ? season.advice.trim().slice(0, 240) : "";

  if (Array.isArray(raw.steps)) {
    raw.steps.slice(0, 6).forEach((s, i) => {
      const text = typeof s === "string" ? s : s && typeof s.text === "string" ? s.text : "";
      if (!text.trim()) return;
      const n = s && num(s.n) !== null ? Math.round(num(s.n)) : i + 1;
      out.steps.push({ n, text: text.trim().slice(0, 160) });
    });
  }

  const cutsRaw = Array.isArray(raw.cuts) ? raw.cuts.slice(0, 6) : [];
  const targetPts = raw.target && Array.isArray(raw.target.points) ? raw.target.points.slice(0, 8) : [];
  const allCoords = [];
  cutsRaw.forEach((c) => { if (c) allCoords.push(num(c.x1), num(c.y1), num(c.x2), num(c.y2)); });
  targetPts.forEach((p) => { if (p) allCoords.push(num(p.x), num(p.y)); });
  const scale = normScale(allCoords);
  if (scale !== 0) {
    cutsRaw.forEach((c, i) => {
      if (!c) return;
      const v = [num(c.x1), num(c.y1), num(c.x2), num(c.y2)];
      if (v.some((x) => x === null)) return;
      const [x1, y1, x2, y2] = v.map((x) => clamp(x / scale, 0, 1));
      if (Math.hypot(x2 - x1, y2 - y1) < 0.02) return; // too short to be a line
      const n = num(c.n) !== null ? Math.round(num(c.n)) : i + 1;
      out.cuts.push({ n, x1, y1, x2, y2, remove: SIDES.includes(c.remove) ? c.remove : "none" });
    });
    const pts = [];
    targetPts.forEach((p) => {
      if (!p) return;
      const x = num(p.x), y = num(p.y);
      if (x === null || y === null) return;
      pts.push({ x: clamp(x / scale, 0, 1), y: clamp(y / scale, 0, 1) });
    });
    if (pts.length >= 2) out.target = pts;
  }
  if (Array.isArray(raw.warnings)) out.warnings = raw.warnings.filter((w) => typeof w === "string" && w.trim()).slice(0, 2).map((w) => w.trim().slice(0, 140));
  if (!out.plantFound) { out.cuts = []; out.target = null; }
  return out;
}

export function normalizeCheck(raw) {
  if (!raw || typeof raw !== "object") throw new AiError("bad", "The AI answer was not an object.");
  const out = { plantFound: raw.plant_found !== false, plantName: "", verdict: "unclear", score: null, summary: "", fixes: [], warnings: [] };
  out.plantName = raw.plant && typeof raw.plant.name === "string" ? raw.plant.name.trim().slice(0, 60) : "";
  if (["good", "needs_work", "too_much", "unclear"].includes(raw.verdict)) out.verdict = raw.verdict;
  const sc = num(raw.score);
  if (sc !== null) out.score = clamp(Math.round(sc), 1, 10);
  out.summary = typeof raw.summary === "string" ? raw.summary.trim().slice(0, 300) : "";
  const fixesRaw = Array.isArray(raw.fixes) ? raw.fixes.slice(0, 4) : [];
  const coords = [];
  fixesRaw.forEach((f) => { if (f) coords.push(num(f.x), num(f.y)); });
  const scale = normScale(coords) || 1;
  fixesRaw.forEach((f) => {
    const text = typeof f === "string" ? f : f && typeof f.text === "string" ? f.text : "";
    if (!text.trim()) return;
    const x = f && typeof f === "object" ? num(f.x) : null;
    const y = f && typeof f === "object" ? num(f.y) : null;
    const hasPt = x !== null && y !== null;
    out.fixes.push({ text: text.trim().slice(0, 160), x: hasPt ? clamp(x / scale, 0, 1) : null, y: hasPt ? clamp(y / scale, 0, 1) : null });
  });
  if (Array.isArray(raw.warnings)) out.warnings = raw.warnings.filter((w) => typeof w === "string" && w.trim()).slice(0, 2);
  return out;
}

/* ---------------------------------------------------------------- geometry */

// Video is shown with object-fit: cover. Returns the region of the video frame that is visible on screen.
export function coverRect(vw, vh, W, H) {
  const scale = Math.max(W / vw, H / vh);
  const sw = W / scale, sh = H / scale;
  return { sx: (vw - sw) / 2, sy: (vh - sh) / 2, sw, sh, scale };
}

export function fitSize(w, h, maxSide) {
  const s = Math.min(1, maxSide / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)) };
}

export function expSmooth(cur, tgt, dtSec, tauSec) {
  const k = 1 - Math.exp(-Math.max(0, dtSec) / tauSec);
  return cur + (tgt - cur) * k;
}

export function lineEnds(c) { return [c.x1, c.y1, c.x2, c.y2]; }

// Unit normal (in screen space, y down) pointing toward the side that should be removed.
export function removeNormal(c) {
  if (!c || !c.remove || c.remove === "none") return null;
  const dx = c.x2 - c.x1, dy = c.y2 - c.y1;
  const len = Math.hypot(dx, dy) || 1;
  const n1 = [-dy / len, dx / len];
  const want = { above: [0, -1], below: [0, 1], left: [-1, 0], right: [1, 0] }[c.remove];
  const dot = n1[0] * want[0] + n1[1] * want[1];
  return dot >= 0 ? n1 : [-n1[0], -n1[1]];
}

/* ------------------------------------------------------------ device tilt */

const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

// "World up" expressed in device axes (x right, y toward top of the screen, z out of the screen),
// from W3C DeviceOrientation alpha/beta/gamma (Z-X'-Y'' intrinsic).
export function upInDevice(beta, gamma) {
  const b = rad(beta), g = rad(gamma);
  return [-Math.cos(b) * Math.sin(g), Math.sin(b), Math.cos(b) * Math.cos(g)];
}

// Returns screen-plane "up" (ui right, ui up) after accounting for screen rotation (0/90/180/270).
export function uiUp(u, screenAngle) {
  const a = ((Math.round((screenAngle || 0) / 90) * 90) % 360 + 360) % 360;
  const [ux, uy] = u;
  if (a === 90) return [-uy, ux];
  if (a === 180) return [-ux, -uy];
  if (a === 270) return [uy, -ux];
  return [ux, uy];
}

// Angle (degrees) by which the on-screen horizon line must be rotated clockwise (canvas rotate()) to appear level in the real world.
// Positive: the phone is rolled counter-clockwise (top edge leaning left).
export function horizonAngleDeg(u, screenAngle) {
  const [r, up] = uiUp(u, screenAngle);
  return deg(Math.atan2(r, up));
}

// Camera pitch above the horizon (deg) for the rear camera (looks along -z).
export function cameraPitchDeg(u) {
  return deg(Math.asin(clamp(-u[2], -1, 1)));
}

export function angleBetween(u, v) {
  const nu = Math.hypot(u[0], u[1], u[2]) || 1, nv = Math.hypot(v[0], v[1], v[2]) || 1;
  const d = clamp((u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (nu * nv), -1, 1);
  return deg(Math.acos(d));
}

// Direction the rear camera looks (device -z) in world axes, from W3C alpha/beta/gamma.
// Don't compare raw alpha instead: near upright (beta ~ 90) the Euler angles hit gimbal lock and a 2° roll
// can swing alpha by 90°, while this vector only moves by the real 2°.
export function cameraAim(alpha, beta, gamma) {
  const a = rad(alpha || 0), b = rad(beta), g = rad(gamma);
  const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b), cg = Math.cos(g), sg = Math.sin(g);
  // third column of R = Rz(alpha) Rx(beta) Ry(gamma) is the device z axis; the camera faces the other way
  return [-(ca * sg + sa * sb * cg), -(sa * sg - ca * sb * cg), -(cb * cg)];
}

// How far the view has turned between two poses { u, aim } (degrees): pan/tilt from the camera aim,
// roll/tilt from world-up in device axes.
export function viewChangeDeg(now, then) {
  return Math.max(angleBetween(now.aim, then.aim), angleBetween(now.u, then.u));
}

// Guide opacity factor: full until the view has turned 6°, fading to 35% by 28°.
export function staleFactorFor(movedDeg) {
  return clamp(1 - (movedDeg - 6) / 22, 0.35, 1);
}

export function describeTilt(angleDeg, levelWithin = 1.5) {
  const a = Math.abs(angleDeg);
  if (a < levelWithin) return { level: true, text: "Level" };
  return { level: false, text: a.toFixed(1) + "° " + (angleDeg > 0 ? "tilted left" : "tilted right") };
}

/* ------------------------------------------------------------ frame diff */

export function meanAbsDiff(a, b) {
  if (!a || !b || a.length !== b.length) return Infinity;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / a.length;
}

/* ---------------------------------------------------------------- demo */

export function demoGuidance() {
  return {
    plant_found: true,
    plant: { name: "Demo shrub (fake data)", confidence: 0.5 },
    season: { good_time: "maybe", intensity: "light", advice: "DEMO ONLY - these are fake guides to preview the screen. Pick Gemini or OpenAI in Settings for real guidance." },
    steps: [
      { n: 1, text: "Cut along line 1 to even out the top edge." },
      { n: 2, text: "Trim the side sticking out along line 2." },
      { n: 3, text: "Step back and check it against the dashed outline." },
    ],
    cuts: [
      { n: 1, x1: 0.15, y1: 0.45, x2: 0.85, y2: 0.45, remove: "above" },
      { n: 2, x1: 0.82, y1: 0.5, x2: 0.82, y2: 0.8, remove: "right" },
    ],
    target: { points: [{ x: 0.1, y: 0.45 }, { x: 0.9, y: 0.45 }, { x: 0.9, y: 0.85 }] },
    warnings: ["Demo mode: not real advice."],
  };
}
