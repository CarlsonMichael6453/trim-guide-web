# Trim Guide

Point your phone camera at a bush or hedge. A vision AI model draws numbered cut guides on the live view, and a gyro-based level line helps you keep a hedge top straight.

A KoiFlame Studios LLC prototype. Static site (plain HTML/CSS/JS, no build step, no dependencies), designed for iPhone Safari over HTTPS.

## Use
1. Open the page on your phone (HTTPS is required for the camera).
2. Settings → choose **Google Gemini** (default, free tier) or **OpenAI**, paste **your own API key**. It is stored only in this browser's localStorage and sent only to the provider you picked.
3. Start camera → allow Camera and Motion access.
4. Guides refresh about every 5 s (adjustable; free Gemini keys have per-minute and per-day limits). **Lock** freezes them (and stops AI calls); **Snap check** critiques your finished cut.

Season advice uses the town or region you type in Settings, or your phone's time zone if you leave it empty.

Guides are suggestions, not gospel. Never cut more than about a third of a plant at once.

## Free Gemini key
https://aistudio.google.com/apikey → sign in → Create API key → copy. Paste it into Settings.

## Privacy
No ads, analytics, cookies or accounts. No API key is in this repository. Camera frames (~640 px JPEG) go straight from the phone to Google or OpenAI only while the camera is live and unlocked, or when you tap Snap check.

## Dev
```
node --test tests/lib.test.mjs          # unit tests (parsing, normalization, level math, request builders)
python3 -m http.server 8000             # serve locally (localhost counts as a secure context for the camera)
python3 tests/e2e.py http://localhost:8000/ shrub.jpg out/   # headless Chrome, fake camera, mocked AI replies
python3 tests/regressions.py http://localhost:8000/ shrub.jpg out/   # v0.1.1 bug fixes: guide fading, Snap check cancel, pins, region, quotas
```
The two real-network checks in `e2e.py` are skipped (not passed) when the machine can't reach Google or OpenAI.
