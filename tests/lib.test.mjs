import test from "node:test";
import assert from "node:assert/strict";
import * as L from "../js/lib.js";

test("stripToJson handles fences and chatter", () => {
  assert.deepEqual(L.stripToJson('{"a":1}'), { a: 1 });
  assert.deepEqual(L.stripToJson('```json\n{"a":2}\n```'), { a: 2 });
  assert.deepEqual(L.stripToJson('Sure! Here: {"a":3} hope it helps'), { a: 3 });
  assert.throws(() => L.stripToJson("no json here"), /valid JSON/);
});

const sample = {
  plant_found: true,
  plant: { name: "Boxwood", confidence: 0.82 },
  season: { good_time: "maybe", intensity: "light", advice: "Winter: only a light tidy." },
  steps: [{ n: 1, text: "Level the top." }, { n: 2, text: "Trim the side." }, { n: 3, text: "Step back." }],
  cuts: [
    { n: 1, x1: 0.1, y1: 0.4, x2: 0.9, y2: 0.42, remove: "above" },
    { n: 2, x1: 0.8, y1: 0.5, x2: 0.8, y2: 0.9, remove: "right" },
  ],
  target: { points: [{ x: 0.1, y: 0.4 }, { x: 0.9, y: 0.4 }] },
  warnings: ["Watch for wires."],
};

test("normalizeGuidance keeps good data", () => {
  const g = L.normalizeGuidance(sample);
  assert.equal(g.plantName, "Boxwood");
  assert.equal(g.confidence, 0.82);
  assert.equal(g.steps.length, 3);
  assert.equal(g.cuts.length, 2);
  assert.equal(g.cuts[0].remove, "above");
  assert.equal(g.target.length, 2);
  assert.equal(g.goodTime, "maybe");
});

test("normalizeGuidance rescales 0..1000 coords and clamps", () => {
  const g = L.normalizeGuidance({ ...sample, cuts: [{ n: 1, x1: 100, y1: 400, x2: 900, y2: 420, remove: "up" }], target: null });
  assert.ok(Math.abs(g.cuts[0].x2 - 0.9) < 1e-9);
  assert.equal(g.cuts[0].remove, "none");
  const g2 = L.normalizeGuidance({ ...sample, cuts: [{ n: 1, x1: -0.2, y1: 0.3, x2: 1.1, y2: 0.3 }], target: null });
  assert.equal(g2.cuts[0].x1, 0);
  assert.equal(g2.cuts[0].x2, 1);
});

test("normalizeGuidance drops junk and zero-length cuts, limits counts", () => {
  const g = L.normalizeGuidance({
    plant_found: true,
    steps: Array.from({ length: 9 }, (_, i) => ({ n: i + 1, text: "s" + i })),
    cuts: [{ n: 1, x1: 0.5, y1: 0.5, x2: 0.5, y2: 0.5 }, { n: 2, x1: "a", y1: 0, x2: 1, y2: 1 }, null],
    target: { points: [{ x: 0.1, y: 0.1 }] },
  });
  assert.equal(g.steps.length, 6);
  assert.equal(g.cuts.length, 0);
  assert.equal(g.target, null);
});

test("no plant clears guides", () => {
  const g = L.normalizeGuidance({ plant_found: false, steps: [{ n: 1, text: "Point at a plant" }], cuts: sample.cuts, target: sample.target });
  assert.equal(g.cuts.length, 0);
  assert.equal(g.target, null);
  assert.equal(g.plantFound, false);
});

test("normalizeCheck", () => {
  const c = L.normalizeCheck({ plant_found: true, plant: { name: "Hedge" }, verdict: "needs_work", score: 6.4, summary: "Top is wavy.", fixes: [{ text: "Level here", x: 0.3, y: 0.2 }, { text: "No point", x: null, y: null }] });
  assert.equal(c.verdict, "needs_work");
  assert.equal(c.score, 6);
  assert.equal(c.fixes[0].x, 0.3);
  assert.equal(c.fixes[1].x, null);
});

test("request builders", () => {
  const r = L.buildGeminiRequest({ key: "K", model: "gemini-3.5-flash-lite", prompt: "P", images: [{ b64: "AAA" }] });
  assert.equal(r.url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent");
  assert.equal(r.headers["x-goog-api-key"], "K");
  assert.equal(r.body.contents[0].parts[0].inlineData.mimeType, "image/jpeg");
  assert.equal(r.body.contents[0].parts[1].text, "P");
  assert.equal(r.body.generationConfig.responseMimeType, "application/json");
  assert.equal(r.body.generationConfig.thinkingConfig, undefined); // flash-lite: default minimal
  const h = L.buildGeminiRequest({ key: "K", model: "gemini-4-hydrogen", prompt: "P" });
  assert.equal(h.body.generationConfig.thinkingConfig.thinkingLevel, "LOW");
  const old = L.buildGeminiRequest({ key: "K", model: "gemini-2.5-flash-lite", prompt: "P" });
  assert.equal(old.body.generationConfig.thinkingConfig, undefined);
  const o = L.buildOpenAIRequest({ key: "S", model: "gpt-5.6-luna", prompt: "P", images: [{ b64: "BBB" }] });
  assert.equal(o.url, "https://api.openai.com/v1/chat/completions");
  assert.equal(o.headers.Authorization, "Bearer S");
  assert.equal(o.body.messages[0].content[0].image_url.url, "data:image/jpeg;base64,BBB");
  assert.equal(o.body.response_format.type, "json_object");
  assert.equal(o.body.reasoning_effort, "none");
  assert.equal(L.buildOpenAIRequest({ key: "S", model: "gpt-4o-mini", prompt: "P" }).body.reasoning_effort, undefined);
});

test("extract text", () => {
  assert.equal(L.extractGeminiText({ candidates: [{ content: { parts: [{ text: "{", thought: true }, { text: "{}" }] }, finishReason: "STOP" }] }), "{}");
  assert.throws(() => L.extractGeminiText({ promptFeedback: { blockReason: "SAFETY" } }), /blocked/);
  assert.equal(L.extractOpenAIText({ choices: [{ message: { content: "{}" } }] }), "{}");
});

test("error classification", () => {
  const g400 = L.classifyHttpError("gemini", 400, JSON.stringify({ error: { code: 400, message: "API key not valid. Please pass a valid API key.", status: "INVALID_ARGUMENT", details: [{ reason: "API_KEY_INVALID" }] } }));
  assert.equal(g400.kind, "auth");
  const g429 = L.classifyHttpError("gemini", 429, JSON.stringify({ error: { code: 429, message: "Quota", details: [{ retryDelay: "23s" }] } }));
  assert.equal(g429.kind, "rate");
  assert.equal(g429.retryAfter, 23);
  assert.equal(L.classifyHttpError("openai", 401, JSON.stringify({ error: { message: "Incorrect API key provided", code: "invalid_api_key" } })).kind, "auth");
  assert.equal(L.classifyHttpError("openai", 429, JSON.stringify({ error: { message: "You exceeded your current quota", code: "insufficient_quota" } })).kind, "quota");
  assert.equal(L.classifyHttpError("gemini", 404, "{}").kind, "model");
  assert.equal(L.classifyHttpError("gemini", 503, "{}").kind, "server");
});

test("coverRect: portrait phone, landscape-ish frame", () => {
  // 4:3 portrait frame (480x640) shown on a 390x844 screen: height fills, sides cropped
  const r = L.coverRect(480, 640, 390, 844);
  assert.ok(Math.abs(r.sh - 640) < 1e-6);
  assert.ok(r.sw < 480 && r.sx > 0);
  assert.ok(Math.abs(r.sw / r.sh - 390 / 844) < 1e-9);
});

test("level math: upright, rolled, flat", () => {
  const upright = L.upInDevice(90, 0);
  assert.ok(Math.abs(L.horizonAngleDeg(upright, 0)) < 1e-9);
  assert.ok(Math.abs(L.cameraPitchDeg(upright)) < 1e-9);
  // roll the phone 10 degrees about the viewing axis while upright: Euler angles pass near the gamma=90 pole (beta=80, gamma=90)
  const rolled = L.upInDevice(80, 90);
  assert.ok(Math.abs(Math.abs(L.horizonAngleDeg(rolled, 0)) - 10) < 1e-6);
  // tilting the top back -> camera looks up
  assert.ok(L.cameraPitchDeg(L.upInDevice(100, 0)) > 9);
  // landscape: 90deg screen rotation, device top pointing left => beta 0, gamma -90 region; check a level landscape = 0
  const landscape = L.upInDevice(0, -90);
  assert.ok(Math.abs(L.horizonAngleDeg(landscape, 90)) < 1e-6 || Math.abs(L.horizonAngleDeg(landscape, 270)) < 1e-6);
});

test("describeTilt", () => {
  assert.equal(L.describeTilt(0.5).level, true);
  assert.match(L.describeTilt(3).text, /left/);
  assert.match(L.describeTilt(-3).text, /right/);
});

test("removeNormal points to the removal side", () => {
  const n = L.removeNormal({ x1: 0.1, y1: 0.5, x2: 0.9, y2: 0.5, remove: "above" });
  assert.ok(n[1] < 0);
  const m = L.removeNormal({ x1: 0.9, y1: 0.5, x2: 0.1, y2: 0.5, remove: "above" });
  assert.ok(m[1] < 0);
  assert.equal(L.removeNormal({ x1: 0, y1: 0, x2: 1, y2: 0, remove: "none" }), null);
});

test("smoothing + frame diff", () => {
  assert.ok(L.expSmooth(0, 1, 0.1, 0.1) > 0.6);
  assert.equal(L.expSmooth(0, 1, 0, 0.1), 0);
  assert.equal(L.meanAbsDiff([1, 2, 3], [1, 2, 3]), 0);
  assert.equal(L.meanAbsDiff([0, 0], [10, 20]), 15);
});

test("demo guidance normalizes", () => {
  const g = L.normalizeGuidance(L.demoGuidance());
  assert.equal(g.cuts.length, 2);
});

test("prompts contain date and region", () => {
  const p = L.buildLivePrompt({ now: new Date("2026-12-10T12:00:00"), region: "Oregon" });
  assert.match(p, /December 10, 2026/);
  assert.match(p, /Oregon/);
  assert.match(L.buildCheckPrompt({ hasBefore: true }), /BEFORE/);
});

/* ---------------------------------------------------------- v0.1.1 regressions */

const poseOf = (e) => ({ u: L.upInDevice(e.beta, e.gamma), aim: L.cameraAim(e.alpha, e.beta, e.gamma) });

test("camera aim points where the rear camera looks", () => {
  const upright = L.cameraAim(0, 90, 0); // upright portrait, facing alpha=0
  assert.ok(Math.abs(upright[1] - 1) < 1e-9 && Math.abs(upright[2]) < 1e-9);
  const flat = L.cameraAim(0, 0, 0); // lying flat, screen up: camera looks at the ground
  assert.ok(Math.abs(flat[2] + 1) < 1e-9);
});

test("near upright, a 2° wobble is not mistaken for a big move (gimbal lock)", () => {
  // the same phone tipped back 2° vs rolled 2°: alpha differs by 90°, the view barely changed
  const A = { alpha: 0, beta: 92, gamma: 0 }, B = { alpha: 90, beta: 88, gamma: -90 };
  const moved = L.viewChangeDeg(poseOf(A), poseOf(B));
  assert.ok(moved < 3, "moved " + moved);
  assert.equal(L.staleFactorFor(moved), 1);
});

test("a real 40° pan is detected and fades the guides", () => {
  const moved = L.viewChangeDeg(poseOf({ alpha: 0, beta: 60, gamma: 0 }), poseOf({ alpha: 40, beta: 60, gamma: 0 }));
  assert.ok(moved > 30 && moved < 41, "moved " + moved);
  assert.equal(L.staleFactorFor(moved), 0.35);
  assert.equal(L.staleFactorFor(0), 1);
});

test("settings migration from v0.1.0 defaults", () => {
  const old = { provider: "gemini", geminiKey: "K", intervalSec: 2, region: "Oregon, USA (Pacific Northwest)", skipUnchanged: true };
  const sydney = L.migrateSettings(old, "Australia/Sydney");
  assert.equal(sydney.intervalSec, 5);
  assert.equal(sydney.region, "");
  assert.equal(sydney.geminiKey, "K");
  assert.equal(sydney.schema, L.SETTINGS_SCHEMA);
  assert.equal(L.migrateSettings(old, "America/Los_Angeles").region, old.region); // may really live in Oregon
  assert.equal(L.migrateSettings({ ...old, provider: "openai" }, "Europe/London").intervalSec, 2); // paid key: keep
  const chosen = { ...old, schema: L.SETTINGS_SCHEMA };
  assert.deepEqual(L.migrateSettings(chosen, "Australia/Sydney"), chosen); // saved by v0.1.1: the user's own choice
  assert.ok(L.DEFAULT_SETTINGS.intervalSec >= 4);
  assert.equal(L.DEFAULT_SETTINGS.region, "");
});

test("region for the prompt: typed region, else the phone's time zone", () => {
  assert.equal(L.regionForPrompt("Portland, Oregon", "Australia/Sydney"), "Portland, Oregon");
  assert.match(L.regionForPrompt("", "Australia/Sydney"), /Australia\/Sydney/);
  assert.doesNotMatch(L.regionForPrompt("", "Australia/Sydney"), /Oregon/);
  assert.match(L.regionForPrompt("  ", ""), /unknown/);
  assert.match(L.buildLivePrompt({ region: L.regionForPrompt("", "Europe/Berlin") }), /Europe\/Berlin/);
  assert.doesNotMatch(L.buildLivePrompt(), /Oregon/);
});

test("a used-up daily quota pauses instead of retrying all day", () => {
  const body = (quotaId) => JSON.stringify({ error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "You exceeded your current quota.", details: [
    { "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ quotaMetric: "generativelanguage.googleapis.com/generate_content_free_tier_requests", quotaId }] },
    { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "21s" }] } });
  const day = L.classifyHttpError("gemini", 429, body("GenerateRequestsPerDayPerProjectPerModel-FreeTier"));
  assert.equal(day.kind, "daily");
  assert.match(day.message, /midnight Pacific/);
  const minute = L.classifyHttpError("gemini", 429, body("GenerateRequestsPerMinutePerProjectPerModel-FreeTier"));
  assert.equal(minute.kind, "rate");
  assert.equal(minute.retryAfter, 21);
  const oai = (m) => JSON.stringify({ error: { message: m, code: "rate_limit_exceeded" } });
  assert.equal(L.classifyHttpError("openai", 429, oai("Rate limit reached for gpt-5.6-luna on requests per day (RPD): Limit 200, Used 200")).kind, "daily");
  assert.equal(L.classifyHttpError("openai", 429, oai("Rate limit reached for gpt-5.6-luna on requests per min (RPM): Limit 3")).kind, "rate");
});

test("model labels don't promise free use of the bigger Gemini models", () => {
  const lab = Object.fromEntries(L.GEMINI_MODELS.map((m) => [m.id, m.label]));
  assert.doesNotMatch(lab["gemini-3.8-flash"], /\(free tier\)/);
  assert.doesNotMatch(lab["gemini-4-hydrogen"], /free tier/);
});
