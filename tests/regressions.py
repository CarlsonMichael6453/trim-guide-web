"""Regression tests for the bugs fixed in v0.1.1.
Headless Chrome with a fake camera and a simulated motion sensor. AI replies are mocked inside the page
(not over the network) so their timing and cancellation can be controlled exactly.
Usage: python3 tests/regressions.py <site_url> <shrub.jpg> <out_dir>
"""
import math, os, random, subprocess, sys, time
from playwright.sync_api import sync_playwright

SITE, SHRUB, OUT = sys.argv[1], sys.argv[2], sys.argv[3]
os.makedirs(OUT, exist_ok=True)
Y4M = os.path.join(OUT, "shrub.y4m")
subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-loop", "1", "-i", SHRUB, "-t", "3", "-vf", "scale=720:960,fps=10", "-pix_fmt", "yuv420p", Y4M], check=True)

# ---- physical phone pose -> W3C DeviceOrientation (Z-X'-Y'', beta in [-180,180), gamma in [-90,90))
def _rx(a): c, s = math.cos(a), math.sin(a); return [[1, 0, 0], [0, c, -s], [0, s, c]]
def _rz(a): c, s = math.cos(a), math.sin(a); return [[c, -s, 0], [s, c, 0], [0, 0, 1]]
def _mm(A, B): return [[sum(A[i][k] * B[k][j] for k in range(3)) for j in range(3)] for i in range(3)]
def pose(yaw, pitch, roll):
    """Upright portrait facing north, then pitch (+ = camera aims up), roll about the screen, yaw about vertical."""
    R = _mm(_mm(_rz(math.radians(yaw)), _rx(math.radians(90 + pitch))), _rz(math.radians(roll)))
    R20, R21, R22, R01, R11 = R[2][0], R[2][1], R[2][2], R[0][1], R[1][1]
    if R22 > 1e-12: b, g, a = math.asin(R21), math.atan2(-R20, R22), math.atan2(-R01, R11)
    elif R22 < -1e-12: b, g, a = math.pi - math.asin(R21), math.atan2(R20, -R22), math.atan2(R01, -R11)
    elif abs(R20) > 1e-12: g = -math.pi / 2; b = math.atan2(R21, R20); a = math.atan2(-R01 / R20, R11 / R20)
    else: return {"alpha": yaw % 360, "beta": 90 + pitch, "gamma": 0}
    return {"alpha": math.degrees(a) % 360, "beta": (math.degrees(b) + 180) % 360 - 180, "gamma": math.degrees(g)}

MOCK_LIVE = {
    "plant_found": True, "plant": {"name": "Boxwood hedge (MOCK)", "confidence": 0.8},
    "season": {"good_time": "maybe", "intensity": "light", "advice": "MOCK advice."},
    "steps": [{"n": 1, "text": "Level the top along line 1."}, {"n": 2, "text": "Trim the side along line 2."}],
    "cuts": [{"n": 1, "x1": 0.1, "y1": 0.42, "x2": 0.9, "y2": 0.42, "remove": "above"},
             {"n": 2, "x1": 0.8, "y1": 0.45, "x2": 0.8, "y2": 0.7, "remove": "right"}],
    "target": None, "warnings": [],
}
MOCK_CHECK = {"plant_found": True, "plant": {"name": "Boxwood"}, "verdict": "needs_work", "score": 7, "summary": "MOCK summary.", "warnings": [],
              "fixes": [{"text": "Fix A (upper left)", "x": 0.2, "y": 0.3}, {"text": "Fix B (middle)", "x": 0.5, "y": 0.55},
                        {"text": "Fix C (lower right)", "x": 0.8, "y": 0.75}, {"text": "Fix D (bottom edge)", "x": 0.5, "y": 0.95}]}
DAILY_429 = {"error": {"code": 429, "status": "RESOURCE_EXHAUSTED", "message": "You exceeded your current quota.", "details": [
    {"@type": "type.googleapis.com/google.rpc.QuotaFailure", "violations": [{"quotaId": "GenerateRequestsPerDayPerProjectPerModel-FreeTier"}]},
    {"@type": "type.googleapis.com/google.rpc.RetryInfo", "retryDelay": "20s"}]}}

INIT = r"""
(() => {
  if (window.DeviceOrientationEvent) DeviceOrientationEvent.requestPermission = () => Promise.resolve('granted');
  const M = window.__mock = { log: [], liveDelay: 300, checkDelay: 300, live: null, check: null, mode: 'ok', daily: null };
  const realFetch = window.fetch.bind(window);
  window.fetch = (url, opts = {}) => {
    if (!/generativelanguage\.googleapis\.com|api\.openai\.com/.test(String(url))) return realFetch(url, opts);
    const body = JSON.parse(opts.body || '{}');
    const parts = (body.contents && body.contents[0] && body.contents[0].parts) || [];
    const isCheck = parts.some(p => (p.text || '').includes('critique'));
    const e = { id: M.log.length, kind: isCheck ? 'check' : 'live', status: 'pending', prompt: (parts[parts.length - 1] || {}).text || '' };
    M.log.push(e);
    return new Promise((resolve, reject) => {
      const done = () => {
        e.status = 'done';
        if (M.mode === 'daily') { resolve(new Response(JSON.stringify(M.daily), { status: 429, headers: { 'content-type': 'application/json' } })); return; }
        const text = JSON.stringify(isCheck ? M.check : M.live);
        resolve(new Response(JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }] }),
                             { status: 200, headers: { 'content-type': 'application/json' } }));
      };
      const t = setTimeout(done, isCheck ? M.checkDelay : M.liveDelay);
      const abort = () => { clearTimeout(t); if (e.status === 'pending') e.status = 'aborted'; reject(new DOMException('The operation was aborted.', 'AbortError')); };
      const sig = opts.signal;
      if (sig) { if (sig.aborted) abort(); else sig.addEventListener('abort', abort); }
    });
  };
  window.__pose = null; // fake phone pose, sent at 30 Hz once set
  setInterval(() => { if (window.__pose) window.dispatchEvent(new DeviceOrientationEvent('deviceorientation', Object.assign({ absolute: false }, window.__pose))); }, 33);
})();
"""

# Yellow guide pixels on the overlay. "opaque" counts those drawn at full strength: thousands when the guides
# are shown normally, about zero when they are faded to the 35% "you moved" level.
GUIDES = """() => { const c = document.getElementById('overlay'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let opaque = 0, n = 0; for (let i = 0; i < d.length; i += 4) { const r = d[i], g = d[i+1], b = d[i+2], a = d[i+3];
    if (a > 0 && r > 150 && g > 120 && b < 110 && r - b > 80) { n++; if (a >= 250) opaque++; } } return { opaque, n }; }"""

results = []
def check(name, ok, detail=""):
    results.append((name, bool(ok)))
    print(("PASS " if ok else "FAIL ") + name + ((" - " + str(detail)) if detail != "" else ""), flush=True)

def launch(p, viewport=(390, 844), tz=None, extra_init=None):
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True, args=[
        "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--use-file-for-fake-video-capture=" + Y4M, "--no-sandbox"])
    kw = dict(viewport={"width": viewport[0], "height": viewport[1]}, device_scale_factor=2, is_mobile=True, has_touch=True,
              user_agent="Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
              permissions=["camera"], timezone_id=tz or "America/New_York")
    ctx = b.new_context(**kw)
    ctx.add_init_script(INIT)
    if extra_init: ctx.add_init_script(extra_init)
    page = ctx.new_page()
    errs = []
    page.on("pageerror", lambda e: errs.append(str(e)))
    page.goto(SITE); page.wait_for_selector("#welcome")
    page.evaluate("([l, c, d]) => { __mock.live = l; __mock.check = c; __mock.daily = d; }", [MOCK_LIVE, MOCK_CHECK, DAILY_429])
    return b, page, errs

def settings(page, key=None, interval=None, skip_unchanged=None):
    page.click("#btnWelcomeSettings")
    page.select_option("#provider", "gemini")
    if key is not None: page.fill("#geminiKey", key)
    if interval is not None:
        page.evaluate("v => { const r = document.getElementById('interval'); r.value = v; r.dispatchEvent(new Event('input', { bubbles: true })); }", str(interval))
    if skip_unchanged is not None and page.is_checked("#skipUnchanged") != skip_unchanged: page.click("#skipUnchanged")
    page.click("#setClose")

def start(page):
    page.click("#btnStart"); page.wait_for_selector("#hudTop:not([hidden])", timeout=15000)
    page.wait_for_function("document.getElementById('cam').videoWidth > 0", timeout=10000)

def log(page): return page.evaluate("__mock.log.map(e => ({ kind: e.kind, status: e.status }))")
def set_pose(page, e): page.evaluate("p => { window.__pose = p; }", e)
def wait_idle(page, timeout=10):
    t = time.time()
    while time.time() - t < timeout:
        if not any(e["status"] == "pending" for e in log(page)): return
        time.sleep(0.05)
def wait_guides(page): page.wait_for_function("document.getElementById('plantName').textContent.includes('MOCK')", timeout=15000)
KEY = "TESTKEY-not-real-0000"

with sync_playwright() as p:
    # 1. the "No API key" banner stays closed once dismissed
    b, page, errs = launch(p)
    start(page)
    page.wait_for_function("document.getElementById('bannerText').textContent.includes('No Gemini API key')", timeout=5000)
    page.click("#bannerClose"); time.sleep(1.0)
    check("no-key banner stays closed after tapping X", not page.is_visible("#banner"))
    check("status pill still says the key is missing", "API key" in page.inner_text("#status"), page.inner_text("#status"))
    b.close()

    # 2. Back always cancels a Snap check, and Snap works again right away
    for in_flight in (True, False):
        b, page, errs = launch(p)
        if in_flight: settings(page, key=KEY, interval=1, skip_unchanged=False)   # a live analysis is usually running
        else: settings(page, key=KEY, interval=10, skip_unchanged=True)           # one analysis, then steady: nothing running
        page.evaluate("() => { __mock.liveDelay = 1500; __mock.checkDelay = 6000; }")
        start(page); wait_guides(page)
        if in_flight: page.wait_for_function("__mock.log.some(e => e.kind === 'live' && e.status === 'pending')", timeout=5000)
        else: wait_idle(page); time.sleep(0.5)
        page.click("#btnSnap"); page.wait_for_selector("#checkView:not([hidden])", timeout=3000)
        time.sleep(0.4); page.click("#checkBack"); time.sleep(0.4)
        status = [e for e in log(page) if e["kind"] == "check"][-1]["status"]
        page.click("#btnSnap"); time.sleep(1.0)
        label = "while a live analysis was running" if in_flight else "with nothing else running"
        check("Back cancels the Snap check (" + label + ")", status == "aborted", status)
        check("Snap check opens again right after Back (" + label + ")", page.is_visible("#checkView"))
        b.close()

    # 3 + 4. guide fading follows where the photo was taken, and ignores hand wobble near upright
    b, page, errs = launch(p)
    settings(page, key=KEY, interval=10, skip_unchanged=True)
    P0, P1 = pose(0, -30, 0), pose(40, -30, 0)   # aiming 30° down at a hedge; same but panned 40° sideways
    set_pose(page, P0)
    start(page); wait_guides(page); wait_idle(page); time.sleep(1.5)
    page.evaluate("() => { __mock.liveDelay = 2500; }")
    n0 = len(log(page)); page.click("#btnRefresh")
    page.wait_for_function(f"__mock.log.length > {n0}", timeout=3000)
    time.sleep(0.15); set_pose(page, P1)          # the user pans away while the AI is thinking
    wait_idle(page); time.sleep(1.6)
    away = page.evaluate(GUIDES); page.screenshot(path=OUT + "/r3-panned-away.png")
    set_pose(page, P0); time.sleep(1.2)
    back = page.evaluate(GUIDES); page.screenshot(path=OUT + "/r3-back-on-target.png")
    check("guides fade when the phone points 40° away from the analyzed view", away["opaque"] < 30, away)
    check("guides are full strength when aimed back at the analyzed view", back["opaque"] > 300, back)

    A, B = pose(0, 2, 0), pose(0, 0, 2)            # upright: tipped back 2° vs rolled 2° (alpha jumps 90°)
    set_pose(page, A); time.sleep(0.5)
    page.evaluate("() => { __mock.liveDelay = 300; }")
    n0 = len(log(page)); page.click("#btnRefresh")
    page.wait_for_function(f"__mock.log.length > {n0}", timeout=3000); wait_idle(page); time.sleep(1.6)
    set_pose(page, B); time.sleep(0.6)
    wob = page.evaluate(GUIDES); page.screenshot(path=OUT + "/r4-wobble.png")
    check("a 2° wobble while holding the phone upright doesn't fade the guides", wob["opaque"] > 300, {"A": A, "B": B, "guides": wob})
    random.seed(3); dim = 0; N = 40
    for _ in range(N):
        set_pose(page, pose(random.uniform(-1, 1), random.uniform(-1.5, 1.5), random.uniform(-1.5, 1.5))); time.sleep(0.12)
        if page.evaluate(GUIDES)["opaque"] < 30: dim += 1
    check("random ±1.5° hand jitter near upright never fades the guides", dim == 0, f"{dim}/{N} samples faded")
    check("no uncaught page errors (pose tests)", not errs, errs[:3])
    b.close()

    # 5. every Snap-check pin is visible above the results card and on the photo
    b, page, errs = launch(p)
    settings(page, key=KEY, interval=10)
    start(page); wait_guides(page)
    page.click("#btnSnap"); page.wait_for_selector("#checkResult:not([hidden])", timeout=8000); time.sleep(0.5)
    info = page.evaluate("""() => { const s = document.getElementById('checkSheet').getBoundingClientRect();
      const box = document.getElementById('stillBox').getBoundingClientRect();
      return { sheetTop: s.top, box: [box.left, box.top, box.right, box.bottom], pins: [...document.querySelectorAll('.pin')].map(p => {
        const r = p.getBoundingClientRect(); return { n: p.textContent, cx: r.left + r.width / 2, cy: r.top + r.height / 2 }; }) }; }""")
    page.screenshot(path=OUT + "/r5-snap-pins.png")
    hidden = [q["n"] for q in info["pins"] if not (q["cy"] < info["sheetTop"] and info["box"][1] - 1 <= q["cy"] <= info["box"][3] + 1)]
    check("all 4 Snap-check pins sit on the photo, above the results card", len(info["pins"]) == 4 and not hidden, info)
    b.close()

    # 6. season advice uses the phone's time zone, not Oregon
    b, page, errs = launch(p, tz="Australia/Sydney")
    settings(page, key=KEY, interval=10)
    start(page); page.wait_for_function("__mock.log.length > 0", timeout=10000)
    line = [l for l in page.evaluate("__mock.log[0].prompt").splitlines() if l.startswith("Today")][0]
    check("prompt goes by the Sydney time zone, not Oregon", "Australia/Sydney" in line and "Oregon" not in line, line)
    b.close()

    # 7. old saved settings (v0.1.0 defaults) move to the new defaults
    seed = """localStorage.setItem('trimguide.settings.v1', JSON.stringify({ provider: 'gemini', geminiKey: 'OLDKEY-0000', openaiKey: '',
      geminiModel: 'gemini-3.5-flash-lite', openaiModel: 'gpt-5.6-luna', intervalSec: 2, region: 'Oregon, USA (Pacific Northwest)', skipUnchanged: true }));"""
    b, page, errs = launch(p, tz="Australia/Sydney")
    page.evaluate(seed); page.reload(); page.wait_for_selector("#welcome")
    page.click("#btnWelcomeSettings")
    got = {"interval": page.inner_text("#intervalVal"), "region": page.input_value("#region"), "placeholder": page.get_attribute("#region", "placeholder"), "key": page.input_value("#geminiKey")}
    check("v0.1.0 settings: 2 s -> 5 s, Oregon cleared outside Pacific time, key kept", got["interval"] == "5" and got["region"] == "" and "Sydney" in got["placeholder"] and got["key"] == "OLDKEY-0000", got)
    b.close()

    # 8. a used-up daily quota pauses calls with a clear message
    b, page, errs = launch(p)
    settings(page, key=KEY, interval=1, skip_unchanged=False)
    page.evaluate("() => { __mock.mode = 'daily'; }")
    set_pose(page, pose(0, -10, 0))   # a phone with a motion sensor (otherwise a "no motion readings" notice takes the banner)
    start(page)
    page.wait_for_function("document.getElementById('bannerText').textContent.includes('used up')", timeout=8000)
    banner = page.inner_text("#bannerText")
    n = len(log(page)); time.sleep(3.0)
    check("daily-quota 429 -> paused, no more calls for 3 s", len(log(page)) == n, {"calls": n, "after": len(log(page)), "status": page.inner_text("#status")})
    check("daily-quota banner says when it resets", "midnight Pacific" in banner, banner)
    b.close()

    # 9. fresh install defaults to 5 s
    b, page, errs = launch(p)
    page.click("#btnWelcomeSettings")
    check("fresh install analyzes every 5 s", page.inner_text("#intervalVal") == "5" and page.input_value("#interval") == "5")
    b.close()

    # 10. camera-blocked message is on screen on a small phone
    b, page, errs = launch(p, viewport=(375, 667), extra_init="navigator.mediaDevices.getUserMedia = () => Promise.reject(Object.assign(new Error('denied'), { name: 'NotAllowedError' }));")
    page.click("#btnStart"); page.wait_for_selector("#welcomeErr:not([hidden])", timeout=5000); time.sleep(1.0)
    r = page.evaluate("() => { const r = document.getElementById('welcomeErr').getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), screen: innerHeight }; }")
    page.screenshot(path=OUT + "/r10-camerr-se.png")
    check("camera-blocked message is fully on screen at 375x667", r["top"] >= 0 and r["bottom"] <= r["screen"], r)
    b.close()

    # 11. level line can still be dragged
    b, page, errs = launch(p)
    set_pose(page, {"alpha": 0, "beta": 90, "gamma": 0})
    start(page); time.sleep(0.8)
    line_y = """() => { const c = document.getElementById('overlay'); const d = c.getContext('2d').getImageData(Math.round(c.width / 2), 0, 1, c.height).data;
      const ys = []; for (let y = 0; y < c.height; y++) { const i = y * 4; if (d[i+3] > 200 && d[i] < 80 && d[i+1] > 200) ys.push(y); }
      return ys.length ? Math.round(ys.reduce((a, b) => a + b) / ys.length / devicePixelRatio) : null; }"""
    y0 = page.evaluate(line_y)
    page.mouse.move(195, 422); page.mouse.down(); page.mouse.move(195, 360, steps=5); page.mouse.move(195, 300, steps=5); page.mouse.up(); time.sleep(0.3)
    y1 = page.evaluate(line_y)
    check("level line drags from the middle to y=300", y0 is not None and y1 is not None and abs(y1 - 300) < 6, f"{y0} -> {y1}")
    b.close()

fails = [r for r in results if not r[1]]
print("\nSUMMARY: %d passed, %d failed" % (len(results) - len(fails), len(fails)))
sys.exit(1 if fails else 0)
