// Trim Guide - app logic. (c) KoiFlame Studios LLC
import * as L from "./lib.js";

const $ = (id) => document.getElementById(id);
const el = {
  cam: $("cam"), overlay: $("overlay"), hudTop: $("hudTop"), hudBottom: $("hudBottom"), status: $("status"),
  btnRefresh: $("btnRefresh"), btnSettings: $("btnSettings"), levelChip: $("levelChip"), banner: $("banner"),
  bannerText: $("bannerText"), bannerAction: $("bannerAction"), bannerClose: $("bannerClose"),
  card: $("card"), cardHead: $("cardHead"), plantName: $("plantName"), goodChip: $("goodChip"), advice: $("advice"),
  steps: $("steps"), warns: $("warns"), btnLock: $("btnLock"), btnSnap: $("btnSnap"),
  checkView: $("checkView"), stillWrap: $("stillWrap"), stillBox: $("stillBox"), stillImg: $("stillImg"), checkBusy: $("checkBusy"),
  checkResult: $("checkResult"), verdict: $("verdict"), score: $("score"), checkSummary: $("checkSummary"),
  fixes: $("fixes"), checkWarns: $("checkWarns"), checkError: $("checkError"), checkBack: $("checkBack"),
  welcome: $("welcome"), btnStart: $("btnStart"), btnWelcomeSettings: $("btnWelcomeSettings"), welcomeKey: $("welcomeKey"),
  welcomeErr: $("welcomeErr"), ver: $("ver"),
  settings: $("settings"), setClose: $("setClose"), provider: $("provider"), geminiBox: $("geminiBox"), openaiBox: $("openaiBox"),
  geminiKey: $("geminiKey"), openaiKey: $("openaiKey"), geminiModelSel: $("geminiModelSel"), geminiModelCustom: $("geminiModelCustom"),
  openaiModelSel: $("openaiModelSel"), openaiModelCustom: $("openaiModelCustom"), interval: $("interval"), intervalVal: $("intervalVal"),
  skipUnchanged: $("skipUnchanged"), region: $("region"), btnTest: $("btnTest"), btnForget: $("btnForget"), testResult: $("testResult"),
  callCount: $("callCount"),
};
el.ver.textContent = L.VERSION;

/* ------------------------------------------------------------- settings */
const LS_KEY = "trimguide.settings.v1";
const TZ = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch (e) { return ""; } })();
let memStore = null;
function loadSettings() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    return Object.assign({}, L.DEFAULT_SETTINGS, L.migrateSettings(raw ? JSON.parse(raw) : {}, TZ));
  } catch (e) { return Object.assign({}, L.DEFAULT_SETTINGS, memStore || {}); }
}
let settings = loadSettings();
function saveSettings() {
  memStore = Object.assign({}, settings);
  try { localStorage.setItem(LS_KEY, JSON.stringify(settings)); } catch (e) { /* private mode: keep in memory */ }
  S.pause = null; // changed settings: try again
  S.backoff = 1;
  refreshWelcomeKey();
}
function activeKey() { return settings.provider === "gemini" ? settings.geminiKey.trim() : settings.provider === "openai" ? settings.openaiKey.trim() : "demo"; }
function activeModel() { return settings.provider === "gemini" ? settings.geminiModel.trim() : settings.openaiModel.trim(); }
function providerName() { return settings.provider === "gemini" ? "Gemini" : settings.provider === "openai" ? "OpenAI" : "Demo"; }

/* ---------------------------------------------------------------- state */
const S = {
  // liveCtrl / checkCtrl: each request owns its AbortController, so finishing one never clears the other's
  running: false, locked: false, inFlight: false, liveCtrl: null, checkCtrl: null, lastStart: 0, lastOk: false, lastOkAt: 0, lastSig: null, lastCap: null,
  cooldownUntil: 0, backoff: 1, errStreak: 0, pause: null, calls: 0,
  guides: { cuts: new Map(), target: null },
  levelY: 0.5, motionOn: false, haveOrient: false, u: [0, 1, 0], uRaw: [0, 1, 0], aim: [0, 1, 0], alpha: 0, lastOrientAt: 0, drag: false,
  capPose: null, beforeFrame: null, checkOpen: false, checkBusy: false, stream: null, wl: null, levelAngle: 0,
  bannerKind: "", noKeyDismissed: false,
};
function countCall() {
  S.calls++;
  el.callCount.textContent = S.calls + " AI call" + (S.calls === 1 ? "" : "s") + " so far this session.";
}

/* ------------------------------------------------------------- ui bits */
function setStatus(text, cls) {
  el.status.textContent = text;
  el.status.className = "pill" + (cls ? " " + cls : "");
}
let bannerTimer = 0;
function showBanner(text, opts = {}) {
  el.bannerText.textContent = text;
  el.banner.className = "banner" + (opts.info ? " info" : "");
  el.bannerAction.hidden = !opts.action;
  el.bannerAction.textContent = opts.action || "";
  el.bannerAction.onclick = opts.onAction || openSettings;
  el.banner.hidden = false;
  S.bannerKind = opts.kind || "";
  clearTimeout(bannerTimer);
  if (opts.ms) bannerTimer = setTimeout(() => { el.banner.hidden = true; }, opts.ms);
}
function hideBanner() { el.banner.hidden = true; clearTimeout(bannerTimer); }
el.bannerClose.onclick = () => {
  if (S.bannerKind === "nokey") S.noKeyDismissed = true; // the status pill still says a key is missing
  hideBanner();
};

function refreshWelcomeKey() {
  if (settings.provider === "demo") el.welcomeKey.textContent = "Demo mode: fake guides, no AI. Pick a provider in Settings for the real thing.";
  else if (activeKey()) el.welcomeKey.textContent = providerName() + " key saved on this phone ✓ (…" + activeKey().slice(-4) + ")";
  else el.welcomeKey.textContent = "No " + providerName() + " key yet. You can start the camera, but you need a key in Settings to get AI guides.";
}
refreshWelcomeKey();

/* ------------------------------------------------------------- camera */
function camErrorMessage(e) {
  if (!window.isSecureContext) return "The camera only works on a secure (https) page.";
  const n = e && e.name;
  if (n === "NotAllowedError" || n === "SecurityError" || n === "PermissionDeniedError")
    return "Camera access is blocked. On iPhone: tap the aA icon in the address bar → Website Settings → Camera → Allow, then reload. (Also check Settings → Privacy → Camera is on for Safari.)";
  if (n === "NotFoundError" || n === "OverconstrainedError" || n === "DevicesNotFoundError") return "No camera was found on this device.";
  if (n === "NotReadableError" || n === "TrackStartError") return "The camera is busy. Close other apps or tabs using it and try again.";
  return "Could not start the camera: " + ((e && (e.message || e.name)) || "unknown error");
}

async function startCamera() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    const err = new Error("no mediaDevices"); err.name = window.isSecureContext ? "NotFoundError" : "SecurityError"; throw err;
  }
  if (S.stream) S.stream.getTracks().forEach((t) => t.stop());
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
  } catch (e) {
    if (e && e.name === "OverconstrainedError") stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    else throw e;
  }
  S.stream = stream;
  el.cam.srcObject = stream;
  el.cam.setAttribute("playsinline", ""); el.cam.muted = true;
  await el.cam.play();
}

async function keepAwake() {
  try { if ("wakeLock" in navigator && !document.hidden) S.wl = await navigator.wakeLock.request("screen"); } catch (e) { /* optional */ }
}

/* -------------------------------------------------------- motion / level */
function screenAngle() {
  return (screen.orientation && typeof screen.orientation.angle === "number") ? screen.orientation.angle : (typeof window.orientation === "number" ? window.orientation : 0);
}
function smoothUnit(cur, raw, dt) {
  const v = cur.map((x, i) => L.expSmooth(x, raw[i], dt, 0.07));
  const n = Math.hypot(v[0], v[1], v[2]) || 1;
  return v.map((x) => x / n);
}
function onOrient(e) {
  if (e.beta == null || e.gamma == null) return;
  const now = performance.now();
  if (typeof e.alpha === "number") S.alpha = e.alpha;
  const raw = L.upInDevice(e.beta, e.gamma);
  const rawAim = L.cameraAim(S.alpha, e.beta, e.gamma);
  const dt = S.lastOrientAt ? (now - S.lastOrientAt) / 1000 : 1;
  S.lastOrientAt = now;
  if (!S.haveOrient) { S.u = raw.slice(); S.aim = rawAim; }
  else { S.u = smoothUnit(S.u, raw, dt); S.aim = smoothUnit(S.aim, rawAim, dt); }
  S.uRaw = raw;
  if (!S.haveOrient && el.bannerText.textContent.startsWith("No motion readings")) hideBanner();
  S.haveOrient = true;
}
function currentPose() { return S.motionOn && S.haveOrient ? { u: S.u.slice(), aim: S.aim.slice() } : null; }
function enableMotion() {
  // Must be called synchronously from a tap on iOS.
  if (S.motionOn) return Promise.resolve("granted");
  const D = window.DeviceOrientationEvent;
  if (!D) return Promise.resolve("unsupported");
  const attach = () => { window.addEventListener("deviceorientation", onOrient, true); S.motionOn = true; return "granted"; };
  if (typeof D.requestPermission === "function") {
    return D.requestPermission().then((r) => (r === "granted" ? attach() : "denied"), () => "denied");
  }
  return Promise.resolve(attach());
}
function motionHelp(state) {
  if (state === "denied") return "Motion access was denied, so the level line is off. Close this tab, reopen the page, tap Start and choose Allow.";
  if (state === "unsupported") return "This device has no motion sensor, so the level line is off.";
  return "";
}

/* ------------------------------------------------------------- capture */
const work = document.createElement("canvas");
const tiny = document.createElement("canvas");
function capture(maxSide, quality) {
  const vw = el.cam.videoWidth, vh = el.cam.videoHeight;
  const W = el.cam.clientWidth || window.innerWidth, H = el.cam.clientHeight || window.innerHeight;
  const r = L.coverRect(vw, vh, W, H); // only the part of the frame the user actually sees
  const { w, h } = L.fitSize(r.sw, r.sh, maxSide);
  work.width = w; work.height = h;
  const ctx = work.getContext("2d");
  ctx.drawImage(el.cam, r.sx, r.sy, r.sw, r.sh, 0, 0, w, h);
  const dataUrl = work.toDataURL("image/jpeg", quality);
  tiny.width = 24; tiny.height = 32;
  const tctx = tiny.getContext("2d", { willReadFrequently: true });
  tctx.drawImage(work, 0, 0, 24, 32);
  const px = tctx.getImageData(0, 0, 24, 32).data;
  const sig = new Array(24 * 32);
  for (let i = 0; i < sig.length; i++) sig[i] = (px[i * 4] * 0.3 + px[i * 4 + 1] * 0.59 + px[i * 4 + 2] * 0.11);
  // pose = where the phone pointed when THIS frame was taken; the guides drawn from it belong to that view
  return { b64: dataUrl.slice(dataUrl.indexOf(",") + 1), w, h, sig, at: Date.now(), pose: currentPose() };
}

/* ------------------------------------------------------------- AI calls */
const DEMO_CHECK = { plant_found: true, plant: { name: "Demo shrub (fake data)" }, verdict: "needs_work", score: 6, summary: "DEMO ONLY: this is a fake critique to preview the screen.", fixes: [{ text: "Fake fix: even out this corner.", x: 0.3, y: 0.4 }], warnings: [] };

async function callAI({ mode, images, prompt, maxTokens, signal }) {
  const provider = settings.provider;
  if (provider === "demo") {
    await new Promise((r) => setTimeout(r, 700));
    if (signal && signal.aborted) throw new L.AiError("aborted", "cancelled");
    return JSON.stringify(mode === "check" ? DEMO_CHECK : mode === "test" ? { ok: true } : L.demoGuidance());
  }
  const key = activeKey();
  if (!key) throw new L.AiError("nokey", "Add your " + providerName() + " API key in Settings first.");
  const model = activeModel();
  if (!model) throw new L.AiError("model", "Pick a model in Settings.");
  const region = L.regionForPrompt(settings.region, TZ);
  const thePrompt = prompt || (mode === "check"
    ? L.buildCheckPrompt({ region, hasBefore: images.length > 1 })
    : L.buildLivePrompt({ region }));
  const opts = { thinking: true, effort: true };
  for (let attempt = 0; attempt < 2; attempt++) {
    const req = provider === "gemini"
      ? L.buildGeminiRequest({ key, model, prompt: thePrompt, images, maxTokens: maxTokens || 1500, thinking: opts.thinking })
      : L.buildOpenAIRequest({ key, model, prompt: thePrompt, images, maxTokens: maxTokens || 1500, effort: opts.effort });
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, 25000);
    const outer = signal;
    const onAbort = () => ctrl.abort();
    if (outer) { if (outer.aborted) { clearTimeout(timer); throw new L.AiError("aborted", "cancelled"); } outer.addEventListener("abort", onAbort); }
    let res;
    try {
      res = await fetch(req.url, { method: "POST", headers: req.headers, body: JSON.stringify(req.body), signal: ctrl.signal, cache: "no-store", referrerPolicy: "no-referrer" });
    } catch (e) {
      if (timedOut) throw new L.AiError("timeout", "The AI took too long to answer. Will try again.");
      if (e && e.name === "AbortError") throw new L.AiError("aborted", "cancelled");
      throw new L.AiError("network", provider === "openai"
        ? "Can't get an answer from OpenAI. Either you have no signal, or the key is wrong (the browser hides OpenAI's wrong-key reply). Check the key in Settings."
        : "Can't reach " + providerName() + ". Check your signal.");
    } finally { clearTimeout(timer); if (outer) outer.removeEventListener("abort", onAbort); }
    const text = await res.text();
    if (!res.ok) {
      const err = L.classifyHttpError(provider, res.status, text, res.headers);
      if (err.kind === "bad" && attempt === 0 && /thinking|reasoning/i.test(err.raw || "")) { opts.thinking = false; opts.effort = false; continue; }
      throw err;
    }
    let data;
    try { data = JSON.parse(text); } catch (e) { throw new L.AiError("bad", "Unreadable reply from " + providerName() + "."); }
    return provider === "gemini" ? L.extractGeminiText(data) : L.extractOpenAIText(data);
  }
  throw new L.AiError("bad", "The AI request failed.");
}

/* ------------------------------------------------------------ live loop */
function tick() {
  if (!S.running || S.locked || S.checkOpen || document.hidden || S.inFlight) return;
  if (!el.settings.hidden) return;
  if (S.pause) return;
  const now = performance.now();
  if (now < S.cooldownUntil) return;
  if (el.cam.readyState < 2 || !el.cam.videoWidth) return;
  if (settings.provider !== "demo" && !activeKey()) {
    setStatus("Add API key in Settings", "err");
    if (el.banner.hidden && !S.noKeyDismissed) showBanner("No " + providerName() + " API key yet. The camera and level line work, but the AI guides need a key.", { action: "Settings", kind: "nokey" });
    return;
  }
  if (now - S.lastStart < settings.intervalSec * 1000 * S.backoff) return;
  runLive(false);
}

async function runLive(force) {
  if (S.inFlight || S.locked) return;
  const now = performance.now();
  S.lastStart = now;
  let cap;
  try { cap = capture(640, 0.7); } catch (e) { return; }
  if (!force && settings.skipUnchanged && S.lastSig && S.lastOk && L.meanAbsDiff(cap.sig, S.lastSig) < 5 && Date.now() - S.lastOkAt < 120000) {
    setStatus("Steady · guides current", "ok");
    return;
  }
  S.inFlight = true;
  const ctrl = new AbortController();
  S.liveCtrl = ctrl;
  setStatus(settings.provider === "demo" ? "DEMO · analyzing…" : "Analyzing…", "busy");
  countCall();
  try {
    const text = await callAI({ mode: "live", images: [{ b64: cap.b64 }], signal: ctrl.signal });
    if (ctrl.signal.aborted || S.locked || S.checkOpen) return;
    const g = L.normalizeGuidance(L.stripToJson(text));
    applyGuidance(g, cap);
    S.lastSig = cap.sig; S.lastCap = cap; S.lastOk = true; S.lastOkAt = Date.now(); S.errStreak = 0;
    S.backoff = Math.max(1, S.backoff / 2);
    hideBanner();
    setStatus(settings.provider === "demo" ? "DEMO · fake guides" : g.plantFound ? "Guides updated" : "No plant spotted", "ok");
  } catch (e) {
    if (!(e instanceof L.AiError) || e.kind !== "aborted") handleError(e);
  } finally {
    S.inFlight = false;
    if (S.liveCtrl === ctrl) S.liveCtrl = null;
  }
}

function handleError(e) {
  S.lastOk = false;
  const kind = e instanceof L.AiError ? e.kind : "bad";
  const msg = e instanceof L.AiError ? e.message : "Something went wrong: " + (e && e.message);
  S.errStreak++;
  if (kind === "auth" || kind === "quota" || kind === "model" || kind === "nokey" || kind === "daily") {
    S.pause = kind; // stop calling until Settings change or the user taps refresh
    setStatus(kind === "daily" ? "Paused · daily limit used up" : "Paused · fix in Settings", "err");
    showBanner(msg, { action: "Settings" });
  } else if (kind === "rate") {
    S.backoff = Math.min(8, S.backoff * 2);
    S.cooldownUntil = performance.now() + Math.max(8000, (e.retryAfter || 0) * 1000);
    setStatus("Rate limited · slowing down", "err");
    showBanner(msg + " Tip: raise the interval in Settings.", { action: "Settings", ms: 9000 });
  } else if (kind === "network" && settings.provider === "openai" && S.errStreak >= 3) {
    S.pause = "net";
    setStatus("Paused · check key/signal", "err");
    showBanner(msg, { action: "Settings" });
  } else {
    S.cooldownUntil = performance.now() + Math.min(15000, 2000 * S.errStreak);
    setStatus(kind === "network" ? "Offline? retrying…" : "AI hiccup · retrying", "err");
    showBanner(msg, { ms: 7000 });
  }
}

/* ------------------------------------------------------------- guides */
function applyGuidance(g, cap) {
  renderCard(g);
  const cuts = S.guides.cuts;
  const seen = new Set();
  g.cuts.forEach((c) => {
    seen.add(c.n);
    const ex = cuts.get(c.n);
    if (ex) { ex.tgt = { x1: c.x1, y1: c.y1, x2: c.x2, y2: c.y2 }; ex.remove = c.remove; ex.aT = 1; }
    else cuts.set(c.n, { n: c.n, cur: { x1: c.x1, y1: c.y1, x2: c.x2, y2: c.y2 }, tgt: { x1: c.x1, y1: c.y1, x2: c.x2, y2: c.y2 }, remove: c.remove, a: 0, aT: 1 });
  });
  cuts.forEach((c, n) => { if (!seen.has(n)) c.aT = 0; });
  if (g.target) {
    const t = S.guides.target;
    if (t && t.tgt.length === g.target.length) { t.tgt = g.target; t.aT = 1; }
    else S.guides.target = { cur: g.target.map((p) => ({ x: p.x, y: p.y })), tgt: g.target, a: t ? t.a : 0, aT: 1 };
  } else if (S.guides.target) S.guides.target.aT = 0;
  S.capPose = cap.pose; // the pose when the photo was taken, not when the answer arrived
}

function renderCard(g) {
  el.card.hidden = false;
  el.plantName.textContent = g.plantFound ? ((g.plantName || "Plant") + (g.confidence !== null ? " · " + Math.round(g.confidence * 100) + "%" : "")) : "No plant spotted";
  if (g.plantFound) {
    const label = g.goodTime === "yes" ? "Good time to trim" : g.goodTime === "no" ? "Better to wait" : "Light trim only";
    el.goodChip.textContent = label + (g.goodTime !== "no" && g.intensity !== "none" ? " · " + g.intensity : "");
    el.goodChip.className = "goodchip " + g.goodTime;
    el.goodChip.hidden = false;
  } else el.goodChip.hidden = true;
  el.advice.textContent = g.advice;
  el.advice.hidden = !g.advice;
  el.steps.textContent = "";
  g.steps.forEach((s) => {
    const li = document.createElement("li");
    const n = document.createElement("span"); n.className = "n"; n.textContent = String(s.n);
    const t = document.createElement("span"); t.textContent = s.text;
    li.append(n, t); el.steps.append(li);
  });
  el.warns.textContent = g.warnings.length ? "⚠ " + g.warnings.join("  ⚠ ") : "";
  el.warns.hidden = !g.warnings.length;
}
el.cardHead.onclick = () => {
  const c = el.card.classList.toggle("collapsed");
  el.cardHead.setAttribute("aria-expanded", String(!c));
  $("caret").textContent = c ? "Steps ▴" : "Hide ▾";
};

/* ------------------------------------------------------------- drawing */
const ctx = el.overlay.getContext("2d");
let cw = 0, ch = 0, dpr = 1;
function resizeCanvas() {
  dpr = Math.min(3, window.devicePixelRatio || 1);
  cw = window.innerWidth; ch = window.innerHeight;
  el.overlay.width = Math.round(cw * dpr); el.overlay.height = Math.round(ch * dpr);
}
window.addEventListener("resize", resizeCanvas);
window.addEventListener("orientationchange", () => setTimeout(resizeCanvas, 200));
resizeCanvas();

function halo(path, w, color, alpha) {
  ctx.lineCap = "round"; ctx.lineJoin = "round";
  ctx.strokeStyle = "rgba(0,0,0," + (0.78 * alpha) + ")"; ctx.lineWidth = w + 5; path(); ctx.stroke();
  ctx.strokeStyle = color; ctx.globalAlpha = alpha; ctx.lineWidth = w; path(); ctx.stroke(); ctx.globalAlpha = 1;
}
function badge(x, y, text, alpha) {
  const bx = L.clamp(x, 20, cw - 20), by = L.clamp(y, 20, ch - 20);
  ctx.globalAlpha = alpha;
  ctx.beginPath(); ctx.arc(bx, by, 16, 0, Math.PI * 2); ctx.fillStyle = "#101418"; ctx.fill();
  ctx.lineWidth = 3; ctx.strokeStyle = "#ffe14d"; ctx.stroke();
  ctx.fillStyle = "#ffe14d"; ctx.font = "800 17px -apple-system,Helvetica,Arial,sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.fillText(text, bx, by + 1);
  ctx.globalAlpha = 1;
}

function staleFactor() {
  const now = currentPose();
  if (S.locked || !S.capPose || !now) return 1;
  return L.staleFactorFor(L.viewChangeDeg(now, S.capPose));
}

let lastT = 0, lastChip = 0;
function frame(t) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (t - (lastT || t)) / 1000); lastT = t;
  if (window.innerWidth !== cw || window.innerHeight !== ch) resizeCanvas();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cw, ch);
  if (!S.running) return;
  const stale = staleFactor();
  // cuts
  S.guides.cuts.forEach((c, n) => {
    ["x1", "y1", "x2", "y2"].forEach((k) => { c.cur[k] = L.expSmooth(c.cur[k], c.tgt[k], dt, 0.22); });
    c.a = L.expSmooth(c.a, c.aT, dt, 0.2);
    if (c.aT === 0 && c.a < 0.03) { S.guides.cuts.delete(n); return; }
    drawCut(c, c.a * stale);
  });
  const tg = S.guides.target;
  if (tg) {
    tg.cur.forEach((p, i) => { p.x = L.expSmooth(p.x, tg.tgt[i].x, dt, 0.22); p.y = L.expSmooth(p.y, tg.tgt[i].y, dt, 0.22); });
    tg.a = L.expSmooth(tg.a, tg.aT, dt, 0.2);
    if (tg.aT === 0 && tg.a < 0.03) S.guides.target = null; else drawTarget(tg, tg.a * stale);
  }
  drawLevel();
  if (t - lastChip > 100) { lastChip = t; updateChip(); }
}

function drawCut(c, alpha) {
  const x1 = c.cur.x1 * cw, y1 = c.cur.y1 * ch, x2 = c.cur.x2 * cw, y2 = c.cur.y2 * ch;
  const nrm = L.removeNormal({ x1: c.cur.x1, y1: c.cur.y1, x2: c.cur.x2, y2: c.cur.y2, remove: c.remove });
  if (nrm) {
    const len = Math.hypot(x2 - x1, y2 - y1);
    const path = () => { ctx.beginPath(); for (let d = 10; d < len; d += 24) { const px = x1 + ((x2 - x1) * d) / len, py = y1 + ((y2 - y1) * d) / len; ctx.moveTo(px, py); ctx.lineTo(px + nrm[0] * 16, py + nrm[1] * 16); } };
    halo(path, 3, "#ff453a", alpha);
  }
  const path = () => { ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); };
  halo(path, 5, "#ffe14d", alpha);
  badge(x1, y1, String(c.n), alpha);
}
function drawTarget(tg, alpha) {
  const path = () => { ctx.beginPath(); tg.cur.forEach((p, i) => { if (i) ctx.lineTo(p.x * cw, p.y * ch); else ctx.moveTo(p.x * cw, p.y * ch); }); };
  ctx.setLineDash([14, 10]); halo(path, 4, "#00e5ff", alpha); ctx.setLineDash([]);
}

function levelLineAt(x) {
  const cy = S.levelY * ch;
  return cy + Math.tan((S.levelAngle * Math.PI) / 180) * (x - cw / 2);
}
function drawLevel() {
  if (!S.motionOn || !S.haveOrient) return;
  const ang = L.horizonAngleDeg(S.u, screenAngle());
  S.levelAngle = ang;
  const lvl = L.describeTilt(ang).level;
  const cy = S.levelY * ch, len = Math.hypot(cw, ch);
  ctx.save();
  ctx.translate(cw / 2, cy); ctx.rotate((ang * Math.PI) / 180);
  const path = () => { ctx.beginPath(); ctx.moveTo(-len, 0); ctx.lineTo(len, 0); };
  halo(path, lvl ? 4 : 3, lvl ? "#22e06b" : "#ffffff", 0.95);
  // ticks every 60px
  ctx.beginPath();
  for (let x = -len; x < len; x += 60) { ctx.moveTo(x, -7); ctx.lineTo(x, 7); }
  ctx.strokeStyle = "rgba(0,0,0,.7)"; ctx.lineWidth = 5; ctx.stroke();
  ctx.strokeStyle = lvl ? "#22e06b" : "#ffffff"; ctx.lineWidth = 2; ctx.stroke();
  ctx.restore();
  // fixed screen-horizontal notches at the edges so the tilt is obvious
  const ey = cy;
  ctx.fillStyle = lvl ? "#22e06b" : "#ffffff"; ctx.strokeStyle = "rgba(0,0,0,.8)"; ctx.lineWidth = 2;
  [[0, 1], [cw, -1]].forEach(([x, s]) => { ctx.beginPath(); ctx.moveTo(x, ey - 12); ctx.lineTo(x + s * 18, ey); ctx.lineTo(x, ey + 12); ctx.closePath(); ctx.fill(); ctx.stroke(); });
}
function updateChip() {
  if (!S.motionOn) { el.levelChip.hidden = true; return; }
  if (!S.haveOrient) { el.levelChip.hidden = false; el.levelChip.className = "pill chip"; el.levelChip.textContent = "Level: waiting for motion sensor…"; return; }
  const d = L.describeTilt(S.levelAngle);
  const pitch = L.cameraPitchDeg(S.u);
  el.levelChip.hidden = false;
  el.levelChip.className = "pill chip" + (d.level ? " level" : "");
  const pr = Math.round(pitch) || 0;
  el.levelChip.textContent = (d.level ? "✓ Level" : d.text) + " · aim " + (pr > 0 ? "+" : "") + pr + "°";
}

// drag the level line to the hedge top
el.overlay.addEventListener("pointerdown", (e) => {
  if (!S.motionOn || !S.haveOrient) return;
  if (Math.abs(e.clientY - levelLineAt(e.clientX)) < 64) { S.drag = true; try { el.overlay.setPointerCapture(e.pointerId); } catch (x) { /* ok */ } e.preventDefault(); }
});
el.overlay.addEventListener("pointermove", (e) => {
  if (!S.drag) return;
  const cy = e.clientY - Math.tan((S.levelAngle * Math.PI) / 180) * (e.clientX - cw / 2);
  S.levelY = L.clamp(cy / ch, 0.04, 0.96);
});
const endDrag = () => { S.drag = false; };
el.overlay.addEventListener("pointerup", endDrag);
el.overlay.addEventListener("pointercancel", endDrag);
requestAnimationFrame(frame);

/* ------------------------------------------------------------ lock / snap */
function setLocked(on) {
  S.locked = on;
  el.btnLock.textContent = on ? "Unlock" : "Lock";
  el.btnLock.classList.toggle("locked", on);
  el.btnLock.setAttribute("aria-pressed", String(on));
  if (on) {
    if (S.liveCtrl) S.liveCtrl.abort();
    S.beforeFrame = S.lastCap && Date.now() - S.lastCap.at < 10 * 60000 ? S.lastCap : (el.cam.videoWidth ? capture(640, 0.7) : null);
    setStatus("🔒 Locked · guides frozen", "locked");
  } else {
    S.lastStart = 0; S.lastSig = null;
    setStatus("Resuming…", "busy");
  }
}
el.btnLock.onclick = () => setLocked(!S.locked);
el.btnRefresh.onclick = () => {
  if (S.locked) { showBanner("Unlock first to refresh the guides.", { info: true, ms: 2500 }); return; }
  S.pause = null; S.cooldownUntil = 0; S.backoff = 1;
  if (S.inFlight) return;
  if (settings.provider !== "demo" && !activeKey()) { showBanner("Add your " + providerName() + " API key in Settings first.", { action: "Settings" }); return; }
  runLive(true);
};

async function snapCheck() {
  if (S.checkBusy || !S.running) return;
  if (el.cam.readyState < 2) return;
  if (settings.provider !== "demo" && !activeKey()) { showBanner("Add your " + providerName() + " API key in Settings first.", { action: "Settings" }); return; }
  let cap;
  try { cap = capture(1024, 0.8); } catch (e) { showBanner("Couldn't grab a photo from the camera. Try again.", { ms: 5000 }); return; }
  S.checkBusy = true; S.checkOpen = true;
  if (S.liveCtrl) S.liveCtrl.abort(); // the live answer would be for a view we're about to leave
  const ctrl = new AbortController(); S.checkCtrl = ctrl;
  el.stillBox.querySelectorAll(".pin").forEach((p) => p.remove());
  el.stillImg.src = "data:image/jpeg;base64," + cap.b64;
  el.checkView.hidden = false; el.checkBusy.hidden = false; el.checkResult.hidden = true; el.checkError.hidden = true;
  layoutStill();
  countCall();
  try {
    const images = [];
    const before = S.beforeFrame && Date.now() - S.beforeFrame.at < 30 * 60000 ? S.beforeFrame : null;
    if (before) images.push({ label: "BEFORE photo:", b64: before.b64 });
    images.push({ label: before ? "AFTER photo (current state):" : undefined, b64: cap.b64 });
    const text = await callAI({ mode: "check", images, maxTokens: 1500, signal: ctrl.signal });
    if (ctrl.signal.aborted) return;
    const c = L.normalizeCheck(L.stripToJson(text));
    renderCheck(c);
  } catch (e) {
    if (ctrl.signal.aborted || (e instanceof L.AiError && e.kind === "aborted")) return;
    el.checkBusy.hidden = true; el.checkError.hidden = false;
    el.checkError.textContent = e instanceof L.AiError ? e.message : "Something went wrong: " + (e && e.message);
  } finally {
    if (S.checkCtrl === ctrl) { S.checkCtrl = null; S.checkBusy = false; } // a cancelled check must not touch a newer one
    layoutStill();
  }
}
// Fit the whole photo above the results card ("contain"), so no pin can end up hidden under it.
function layoutStill() {
  const W = el.stillImg.naturalWidth, H = el.stillImg.naturalHeight;
  const bw = el.stillWrap.clientWidth, bh = el.stillWrap.clientHeight;
  if (!W || !H || !bw || !bh) return;
  const s = Math.min(bw / W, bh / H), w = W * s, h = H * s;
  const st = el.stillBox.style;
  st.width = w + "px"; st.height = h + "px"; st.left = (bw - w) / 2 + "px"; st.top = (bh - h) / 2 + "px";
}
el.stillImg.addEventListener("load", layoutStill);
if (window.ResizeObserver) new ResizeObserver(layoutStill).observe(el.stillWrap);
else window.addEventListener("resize", layoutStill);
function renderCheck(c) {
  el.checkBusy.hidden = true; el.checkResult.hidden = false;
  const names = { good: "Looks good", needs_work: "Needs a little work", too_much: "Took off too much", unclear: "Hard to tell" };
  el.verdict.textContent = names[c.verdict]; el.verdict.className = "verdict " + c.verdict;
  el.score.textContent = c.score !== null ? c.score + " / 10" : "";
  el.checkSummary.textContent = c.summary || (c.plantFound ? "" : "I couldn't see a plant. Point the camera at it and try again.");
  el.fixes.textContent = "";
  c.fixes.forEach((f, i) => {
    const li = document.createElement("li");
    const n = document.createElement("span"); n.className = "n"; n.textContent = String(i + 1);
    const t = document.createElement("span"); t.textContent = f.text;
    li.append(n, t); el.fixes.append(li);
    if (f.x !== null) { const pin = document.createElement("div"); pin.className = "pin"; pin.style.left = f.x * 100 + "%"; pin.style.top = f.y * 100 + "%"; pin.textContent = String(i + 1); el.stillBox.append(pin); }
  });
  el.checkWarns.textContent = c.warnings.length ? "⚠ " + c.warnings.join("  ⚠ ") : ""; el.checkWarns.hidden = !c.warnings.length;
}
el.btnSnap.onclick = snapCheck;
el.checkBack.onclick = () => {
  if (S.checkCtrl) { S.checkCtrl.abort(); S.checkCtrl = null; } // always cancel a pending check
  S.checkBusy = false; // so Snap check works again right away
  el.checkView.hidden = true; S.checkOpen = false; S.lastStart = 0;
};

/* ---------------------------------------------------------------- settings UI */
function fillModelSelect(sel, custom, list, current) {
  sel.textContent = "";
  list.forEach((m) => { const o = document.createElement("option"); o.value = m.id; o.textContent = m.label; sel.append(o); });
  const oc = document.createElement("option"); oc.value = "__custom"; oc.textContent = "Custom model id…"; sel.append(oc);
  const known = list.some((m) => m.id === current);
  sel.value = known ? current : "__custom";
  custom.hidden = known; custom.value = known ? "" : current;
}
function loadSettingsUI() {
  el.provider.value = settings.provider;
  el.geminiKey.value = settings.geminiKey; el.openaiKey.value = settings.openaiKey;
  fillModelSelect(el.geminiModelSel, el.geminiModelCustom, L.GEMINI_MODELS, settings.geminiModel);
  fillModelSelect(el.openaiModelSel, el.openaiModelCustom, L.OPENAI_MODELS, settings.openaiModel);
  el.interval.value = settings.intervalSec; el.intervalVal.textContent = settings.intervalSec;
  el.skipUnchanged.checked = settings.skipUnchanged; el.region.value = settings.region;
  el.region.placeholder = TZ.includes("/") ? "Using your time zone (" + TZ.split("/").pop().replace(/_/g, " ") + ")" : "e.g. Portland, Oregon";
  showProviderBoxes(); el.testResult.textContent = "";
}
function showProviderBoxes() {
  el.geminiBox.hidden = el.provider.value !== "gemini"; el.openaiBox.hidden = el.provider.value !== "openai";
}
function readSettingsUI() {
  settings.provider = el.provider.value;
  settings.geminiKey = el.geminiKey.value.trim(); settings.openaiKey = el.openaiKey.value.trim();
  settings.geminiModel = el.geminiModelSel.value === "__custom" ? el.geminiModelCustom.value.trim() : el.geminiModelSel.value;
  settings.openaiModel = el.openaiModelSel.value === "__custom" ? el.openaiModelCustom.value.trim() : el.openaiModelSel.value;
  settings.intervalSec = parseFloat(el.interval.value) || L.DEFAULT_SETTINGS.intervalSec;
  settings.skipUnchanged = el.skipUnchanged.checked;
  settings.region = el.region.value.trim(); // empty = go by the phone's time zone
  settings.schema = L.SETTINGS_SCHEMA;
  saveSettings();
}
["change", "input"].forEach((ev) => {
  [el.provider, el.geminiKey, el.openaiKey, el.geminiModelSel, el.geminiModelCustom, el.openaiModelSel, el.openaiModelCustom, el.interval, el.skipUnchanged, el.region].forEach((x) => x.addEventListener(ev, () => {
    el.intervalVal.textContent = el.interval.value;
    el.geminiModelCustom.hidden = el.geminiModelSel.value !== "__custom";
    el.openaiModelCustom.hidden = el.openaiModelSel.value !== "__custom";
    showProviderBoxes(); readSettingsUI();
  }));
});
let settingsFrom = "welcome";
function openSettings() { settingsFrom = el.welcome.hidden ? "camera" : "welcome"; loadSettingsUI(); el.settings.hidden = false; }
function closeSettings() { readSettingsUI(); el.settings.hidden = true; S.lastStart = 0; if (!el.banner.hidden && activeKey()) hideBanner(); }
el.btnSettings.onclick = openSettings; el.btnWelcomeSettings.onclick = openSettings; el.setClose.onclick = closeSettings;
el.btnForget.onclick = () => {
  settings.geminiKey = ""; settings.openaiKey = ""; saveSettings(); loadSettingsUI();
  el.testResult.textContent = "Keys removed from this phone.";
};
el.btnTest.onclick = async () => {
  readSettingsUI();
  el.testResult.textContent = "Testing…";
  try {
    const text = await callAI({ mode: "test", images: [], prompt: L.TEST_PROMPT, maxTokens: 60 });
    el.testResult.textContent = settings.provider === "demo" ? "Demo mode needs no key." : "✓ " + providerName() + " answered with your key (" + activeModel() + ").";
    void text;
  } catch (e) { el.testResult.textContent = "✗ " + (e instanceof L.AiError ? e.message : (e && e.message)); }
};

/* ------------------------------------------------------------------ start */
el.btnStart.onclick = async () => {
  el.welcomeErr.hidden = true;
  el.btnStart.disabled = true;
  const motionP = enableMotion(); // first call inside the tap, as iOS requires
  try {
    await startCamera();
  } catch (e) {
    el.welcomeErr.hidden = false; el.welcomeErr.textContent = camErrorMessage(e);
    el.welcomeErr.scrollIntoView({ block: "center", behavior: "smooth" }); // it sits below the fold on small phones
    el.btnStart.disabled = false;
    return;
  }
  const motion = await motionP;
  el.welcome.hidden = true; el.hudTop.hidden = false; el.hudBottom.hidden = false;
  S.running = true; S.lastStart = 0;
  setStatus(settings.provider === "demo" ? "DEMO · starting…" : "Camera ready", "ok");
  keepAwake();
  const help = motionHelp(motion);
  if (help) showBanner(help, { info: true, ms: 9000 });
  else if (motion === "granted") setTimeout(() => { if (!S.haveOrient) { showBanner("No motion readings yet, so the level line is off. (Normal on a computer.)", { info: true, ms: 6000 }); } }, 2500);
  el.btnStart.disabled = false;
};
setInterval(tick, 250);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) { if (S.running && el.cam.paused) el.cam.play().catch(() => {}); keepAwake(); }
});
loadSettingsUI();
