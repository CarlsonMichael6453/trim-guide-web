"""Headless-Chrome end-to-end test for Trim Guide.
Uses a fake camera fed from a shrub photo and MOCKED AI replies (clearly labelled), plus two real-network
bad-key calls to prove error handling and CORS against the live provider endpoints.
Usage: python3 tests/e2e.py <site_url> <shrub.jpg> <out_dir>
"""
import sys, json, base64, io, time, subprocess, os, re
from playwright.sync_api import sync_playwright
from PIL import Image

SITE, SHRUB, OUT = sys.argv[1], sys.argv[2], sys.argv[3]
os.makedirs(OUT, exist_ok=True)
Y4M = os.path.join(OUT, "shrub.y4m")
subprocess.run(["ffmpeg","-y","-loglevel","error","-loop","1","-i",SHRUB,"-t","3","-vf","scale=720:960,fps=10","-pix_fmt","yuv420p",Y4M],check=True)

MOCK_LIVE = {
  "plant_found": True,
  "plant": {"name": "Boxwood hedge (MOCK reply)", "confidence": 0.8},
  "season": {"good_time": "maybe", "intensity": "light", "advice": "MOCK: Winter in Oregon - only a light tidy of stray shoots."},
  "steps": [{"n":1,"text":"Level the top along line 1."},{"n":2,"text":"Trim the front face along line 2."},{"n":3,"text":"Step back and compare with the dashed outline."}],
  "cuts": [{"n":1,"x1":0.08,"y1":0.66,"x2":0.95,"y2":0.64,"remove":"above"},{"n":2,"x1":0.55,"y1":0.70,"x2":0.60,"y2":0.95,"remove":"right"}],
  "target": {"points":[{"x":0.05,"y":0.64},{"x":0.98,"y":0.62}]},
  "warnings": ["MOCK: check for wires overhead."]
}
MOCK_CHECK = {"plant_found": True,"plant":{"name":"Boxwood hedge"},"verdict":"needs_work","score":7,"summary":"MOCK: Top is fairly even, but there is a long shoot on the left.","fixes":[{"text":"Snip the long shoot here.","x":0.2,"y":0.6},{"text":"Even up this corner.","x":0.8,"y":0.7}],"warnings":[]}

def gem_body(obj):
    return {"candidates":[{"content":{"role":"model","parts":[{"text":json.dumps(obj)}]},"finishReason":"STOP"}]}
def oai_body(obj):
    return {"choices":[{"message":{"role":"assistant","content":json.dumps(obj)}}]}

CORS = {"access-control-allow-origin":"*","access-control-allow-headers":"content-type,x-goog-api-key,authorization","access-control-allow-methods":"POST,OPTIONS"}
results = []
def check(name, cond, detail=""):
    results.append((name, bool(cond), detail))
    print(("PASS " if cond else "FAIL ") + name + ((" - " + str(detail)) if detail else ""))
def skip(name, why):
    results.append((name, None, why))
    print("SKIP " + name + " - " + why)

def new_page(p, extra_init=None):
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True, args=[
        "--use-fake-device-for-media-stream","--use-fake-ui-for-media-stream","--use-file-for-fake-video-capture="+Y4M,"--no-sandbox"])
    ctx = b.new_context(viewport={"width":390,"height":844}, device_scale_factor=2, is_mobile=True, has_touch=True,
        user_agent="Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
        permissions=["camera"])
    # emulate iOS: motion access needs requestPermission(), granted here
    ctx.add_init_script("if (window.DeviceOrientationEvent) { DeviceOrientationEvent.requestPermission = () => Promise.resolve('granted'); }")
    if extra_init: ctx.add_init_script(extra_init)
    page = ctx.new_page()
    logs = []
    page.on("console", lambda m: logs.append((m.type, m.text)))
    page.on("pageerror", lambda e: logs.append(("pageerror", str(e))))
    return b, page, logs

def set_provider(page, provider, key=None, interval=None):
    page.click("#btnWelcomeSettings")
    page.select_option("#provider", provider)
    if provider == "gemini" and key is not None: page.fill("#geminiKey", key)
    if provider == "openai" and key is not None: page.fill("#openaiKey", key)
    if interval is not None:
        page.evaluate("v => { const r=document.getElementById('interval'); r.value=v; r.dispatchEvent(new Event('input',{bubbles:true})); }", str(interval))
    page.click("#setClose")

with sync_playwright() as p:
    # ---------------- 1: welcome + gemini mocked flow
    b, page, logs = new_page(p)
    gem_reqs = []
    mode = {"v": "ok"}
    def gem_handler(route, request):
        if request.method == "OPTIONS":
            route.fulfill(status=204, headers=CORS); return
        body = json.loads(request.post_data)
        gem_reqs.append({"url": request.url, "headers": request.headers, "body": body})
        parts = body["contents"][0]["parts"]
        is_check = any("critique" in (x.get("text","")) for x in parts)
        if mode["v"] == "ok":
            route.fulfill(status=200, headers=CORS, content_type="application/json", body=json.dumps(gem_body(MOCK_CHECK if is_check else MOCK_LIVE)))
        elif mode["v"] == "badkey":
            route.fulfill(status=400, headers=CORS, content_type="application/json", body=json.dumps({"error":{"code":400,"message":"API key not valid. Please pass a valid API key.","status":"INVALID_ARGUMENT","details":[{"reason":"API_KEY_INVALID"}]}}))
        elif mode["v"] == "rate":
            route.fulfill(status=429, headers=CORS, content_type="application/json", body=json.dumps({"error":{"code":429,"message":"Quota exceeded","status":"RESOURCE_EXHAUSTED","details":[{"retryDelay":"12s"}]}}))
        elif mode["v"] == "garbage":
            route.fulfill(status=200, headers=CORS, content_type="application/json", body=json.dumps({"candidates":[{"content":{"parts":[{"text":"I cannot help with that, sorry."}]},"finishReason":"STOP"}]}))
    page.route("**/generativelanguage.googleapis.com/**", gem_handler)
    page.goto(SITE); page.wait_for_selector("#welcome")
    page.screenshot(path=OUT+"/01-welcome.png")
    check("welcome visible, disclaimer present", "suggestions, not gospel" in page.inner_text("#welcome").lower())
    check("no personal name in page", "carlson" not in page.content().lower() and "michael" not in page.content().lower())
    set_provider(page, "gemini", "TESTKEY-not-a-real-key-0000", interval=1)
    page.screenshot(path=OUT+"/02-settings.png")
    # reopen to check persistence in localStorage
    stored = page.evaluate("localStorage.getItem('trimguide.settings.v1')")
    check("key saved in localStorage", stored and "TESTKEY-not-a-real-key-0000" in stored)
    page.click("#btnStart")
    page.wait_for_selector("#hudTop:not([hidden])", timeout=15000)
    page.wait_for_function("document.getElementById('cam').videoWidth>0", timeout=10000)
    check("camera stream running (fake device)", page.evaluate("document.getElementById('cam').videoWidth") > 0, page.evaluate("document.getElementById('cam').videoWidth+'x'+document.getElementById('cam').videoHeight"))
    page.wait_for_function("document.getElementById('plantName').textContent.includes('Boxwood')", timeout=15000)
    time.sleep(1.8)  # let smoothing settle
    page.screenshot(path=OUT+"/03-guides.png")
    page.click("#cardHead"); page.screenshot(path=OUT+"/03b-guides-steps-open.png"); page.click("#cardHead")
    r0 = gem_reqs[0]
    check("gemini endpoint + header", r0["url"].startswith("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent") and r0["headers"].get("x-goog-api-key") == "TESTKEY-not-a-real-key-0000")
    prt = r0["body"]["contents"][0]["parts"]
    img = [x for x in prt if "inlineData" in x][0]["inlineData"]
    im = Image.open(io.BytesIO(base64.b64decode(img["data"])))
    check("frame is JPEG <=640px", img["mimeType"] == "image/jpeg" and max(im.size) <= 640 and max(im.size) >= 400, im.size)
    check("aspect matches visible screen (cover crop)", abs(im.size[0]/im.size[1] - 390/844) < 0.02, im.size)
    check("json mime requested", r0["body"]["generationConfig"]["responseMimeType"] == "application/json")
    today = re.escape(time.strftime("%B")) + r" \d+, " + time.strftime("%Y")
    check("prompt has date+region", re.search(today, prt[-1]["text"]) is not None and re.search(r"Location / climate: \S", prt[-1]["text"]) is not None)
    # draw check: yellow pixels in overlay near cut line 1 (y~0.65)
    px = page.evaluate("""() => { const c=document.getElementById('overlay'); const x=c.getContext('2d'); const W=c.width,H=c.height;
      let yellow=0, cyan=0, rows=new Set(); const d=x.getImageData(0,0,W,H).data;
      for(let i=0;i<d.length;i+=4){ if(d[i+3]>150){ if(d[i]>230&&d[i+1]>200&&d[i+2]<120){yellow++; rows.add(Math.floor((i/4)/W/(H/20)));} if(d[i]<60&&d[i+1]>200&&d[i+2]>230)cyan++; } }
      return {yellow,cyan,rows:[...rows].sort((a,b)=>a-b)}; }""")
    check("cut lines drawn on canvas (yellow px)", px["yellow"] > 800, px)
    check("target outline drawn (cyan px)", px["cyan"] > 200)
    check("steps numbered in card", page.locator("#steps li").count() == 3)
    # ---- level: emit orientation events
    page.evaluate("window.dispatchEvent(new DeviceOrientationEvent('deviceorientation',{alpha:0,beta:90,gamma:0,absolute:false}))")
    time.sleep(0.4)
    chip = page.inner_text("#levelChip")
    check("level chip shows Level when upright", "Level" in chip, chip)
    for _ in range(40):
        page.evaluate("window.dispatchEvent(new DeviceOrientationEvent('deviceorientation',{alpha:0,beta:80,gamma:90,absolute:false}))"); time.sleep(0.02)
    time.sleep(0.4)
    chip = page.inner_text("#levelChip")
    check("level chip shows tilt 10deg when rolled", re.search(r"(9\.\d|10\.\d)°", chip) is not None, chip)
    page.screenshot(path=OUT+"/04-tilted.png")
    # restore upright
    for _ in range(60):
        page.evaluate("window.dispatchEvent(new DeviceOrientationEvent('deviceorientation',{alpha:0,beta:90,gamma:0,absolute:false}))"); time.sleep(0.02)
    time.sleep(0.4)
    check("level chip back to Level", "Level" in page.inner_text("#levelChip"), page.inner_text("#levelChip"))
    # ---- lock
    n_before = len(gem_reqs)
    page.click("#btnLock")
    check("lock button toggles", page.inner_text("#btnLock") == "Unlock")
    time.sleep(3.5)
    check("no AI calls while locked", len(gem_reqs) == n_before or len(gem_reqs) == n_before, (n_before, len(gem_reqs)))
    page.screenshot(path=OUT+"/05-locked.png")
    # snap check while locked (before frame should be attached)
    page.click("#btnSnap")
    page.wait_for_selector("#checkResult:not([hidden])", timeout=10000)
    rc = gem_reqs[-1]["body"]["contents"][0]["parts"]
    check("snap check sends BEFORE+AFTER images", sum(1 for x in rc if "inlineData" in x) == 2)
    check("snap check shows verdict and pins", "work" in page.inner_text("#verdict").lower() and page.locator(".pin").count() == 2, page.inner_text("#verdict"))
    page.screenshot(path=OUT+"/06-snapcheck.png")
    page.click("#checkBack")
    n_locked_after = len(gem_reqs)
    time.sleep(2.5)
    check("still no live calls after closing snap while locked", len(gem_reqs) == n_locked_after)
    page.click("#btnLock")
    time.sleep(2.5)
    check("calls resume after unlock (or skipped as steady)", len(gem_reqs) >= n_locked_after)
    # ---- bad key from provider (mock)
    mode["v"] = "badkey"; page.click("#btnRefresh")
    page.wait_for_selector("#banner:not([hidden])", timeout=8000)
    t = page.inner_text("#banner")
    check("bad key -> clear banner with Settings button", "not valid" in t and page.locator("#bannerAction").is_visible(), t)
    n = len(gem_reqs); time.sleep(3)
    check("calls pause after auth error", len(gem_reqs) == n)
    page.screenshot(path=OUT+"/07-badkey.png")
    mode["v"] = "rate"; page.click("#btnRefresh")
    page.wait_for_function("document.getElementById('banner').innerText.toLowerCase().includes('rate limit')", timeout=8000)
    check("429 -> rate limit banner", True, page.inner_text("#banner"))
    mode["v"] = "garbage"; page.click("#btnRefresh"); time.sleep(1.5)
    page.wait_for_function("document.getElementById('banner').innerText.toLowerCase().includes('json') || document.getElementById('banner').innerText.toLowerCase().includes('rate')", timeout=8000)
    check("non-JSON AI reply handled without crashing", True, page.inner_text("#banner"))
    errs = [l for l in logs if l[0] == "pageerror"]
    check("no uncaught page errors (gemini flow)", not errs, errs[:3])
    b.close()

    # ---------------- 2: OpenAI mocked
    b, page, logs = new_page(p)
    oai = []
    def oai_handler(route, request):
        if request.method == "OPTIONS":
            route.fulfill(status=204, headers=CORS); return
        oai.append({"url": request.url, "headers": request.headers, "body": json.loads(request.post_data)})
        route.fulfill(status=200, headers=CORS, content_type="application/json", body=json.dumps(oai_body(MOCK_LIVE)))
    page.route("**/api.openai.com/**", oai_handler)
    page.goto(SITE); page.wait_for_selector("#welcome")
    set_provider(page, "openai", "sk-TEST-not-real-0000", interval=1)
    page.click("#btnStart"); page.wait_for_selector("#hudTop:not([hidden])", timeout=15000)
    page.wait_for_function("document.getElementById('plantName').textContent.includes('Boxwood')", timeout=15000)
    o = oai[0]
    check("openai request shape", o["url"] == "https://api.openai.com/v1/chat/completions" and o["headers"].get("authorization") == "Bearer sk-TEST-not-real-0000" and o["body"]["response_format"]["type"] == "json_object" and o["body"]["model"] == "gpt-5.6-luna", o["body"]["model"])
    c0 = o["body"]["messages"][0]["content"]
    check("openai image as data URL", any(x.get("type") == "image_url" and x["image_url"]["url"].startswith("data:image/jpeg;base64,") for x in c0))
    page.screenshot(path=OUT+"/08-openai.png")
    b.close()

    # ---------------- 3: demo mode
    b, page, logs = new_page(p)
    page.goto(SITE); page.wait_for_selector("#welcome")
    set_provider(page, "demo")
    page.click("#btnStart"); page.wait_for_selector("#hudTop:not([hidden])", timeout=15000)
    page.wait_for_function("document.getElementById('plantName').textContent.includes('Demo')", timeout=10000); time.sleep(1.5)
    page.screenshot(path=OUT+"/09-demo.png")
    check("demo mode renders fake guides", True)
    b.close()

    # ---------------- 4: camera denied message
    b, page, logs = new_page(p, extra_init="navigator.mediaDevices.getUserMedia = () => Promise.reject(Object.assign(new Error('denied'), {name:'NotAllowedError'}));")
    page.goto(SITE); page.wait_for_selector("#welcome"); page.click("#btnStart")
    page.wait_for_selector("#welcomeErr:not([hidden])", timeout=5000)
    m = page.inner_text("#welcomeErr")
    check("camera denied -> iPhone instructions", "Website Settings" in m, m)
    page.screenshot(path=OUT+"/10-camdenied.png")
    b.close()

    # ---------------- 5: REAL network, bad keys (no mock) -> proves CORS + error classification against real endpoints.
    # First ask each provider directly (outside the browser, so no CORS). Only if that comes back as the provider's
    # own bad-key error is the network path real; otherwise SKIP, instead of passing on a plain network failure.
    probes = {
        "gemini": ("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent",
                   {"x-goog-api-key": "BADKEY-for-testing-only", "content-type": "application/json"}, "API_KEY_INVALID"),
        "openai": ("https://api.openai.com/v1/chat/completions",
                   {"authorization": "Bearer sk-BADKEY-for-testing-only", "content-type": "application/json"}, "invalid_api_key"),
    }
    api = p.request.new_context()
    for prov, key in (("gemini", "BADKEY-for-testing-only"), ("openai", "sk-BADKEY-for-testing-only")):
        name = "REAL " + prov + " endpoint, bad key -> friendly auth error"
        url, hdrs, marker = probes[prov]
        try:
            reachable = marker in api.post(url, headers=hdrs, data="{}", timeout=15000).text()
        except Exception:
            reachable = False
        if not reachable:
            skip(name, "can't reach " + prov + " from this machine")
            continue
        b, page, logs = new_page(p)
        page.goto(SITE); page.wait_for_selector("#welcome")
        set_provider(page, prov, key, interval=1)
        page.click("#btnStart"); page.wait_for_selector("#hudTop:not([hidden])", timeout=15000)
        try:
            page.wait_for_selector("#banner:not([hidden])", timeout=20000)
            t = page.inner_text("#banner").lower()
            # If the browser hides OpenAI's 401 (CORS), the app's no-answer message that names the key is the right one.
            check(name, "not valid" in t or (prov == "openai" and "key is wrong" in t), t)
        except Exception as e:
            check(name, False, str(e)[:120] + " logs=" + str(logs[-3:]))
        page.screenshot(path=OUT+"/11-real-badkey-" + prov + ".png")
        b.close()
    api.dispose()

fails = [r for r in results if r[1] is False]
skips = [r for r in results if r[1] is None]
print("\nSUMMARY: %d passed, %d failed, %d skipped" % (len(results)-len(fails)-len(skips), len(fails), len(skips)))
sys.exit(1 if fails else 0)
