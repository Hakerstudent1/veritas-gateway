import os
#!/usr/bin/env python3
"""Round 2: vision with local image (base64), math across lanes, auto-cascade diagnosis."""
import json, time, urllib.request, base64, io, os

BASE = "https://astra-gateway-4sbf.zai-ai.site/api/v1"
KEY = GW_KEY
HDRS = {"Authorization": f"Bearer {KEY}", "Content-Type": "application/json"}
OUT = {}

def post(path, payload, timeout=120):
    req = urllib.request.Request(BASE + path, data=json.dumps(payload).encode(), headers=HDRS, method="POST")
    t0 = time.time()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode()), time.time() - t0, r.status
    except urllib.error.HTTPError as e:
        try: return json.loads(e.read().decode()), time.time() - t0, e.code
        except Exception: return {"error": "unreadable"}, time.time() - t0, e.code
    except Exception as e:
        return {"error": str(e)[:200]}, time.time() - t0, 0

def chat(model, prompt, system=None, max_tokens=600, timeout=120, extra=None):
    msgs = ([{"role": "system", "content": system}] if system else []) + [{"role": "user", "content": prompt}]
    payload = {"model": model, "messages": msgs, "max_tokens": max_tokens, "stream": False}
    if extra: payload.update(extra)
    r, ms, code = post("/chat/completions", payload, timeout)
    if code != 200: return {"error": str(r)[:150], "http": code, "s": round(ms, 2)}
    return {"text": r["choices"][0]["message"]["content"], "s": round(ms, 2), "served": r.get("model", "?"), "http": code}

print("=" * 70)
print("ROUND 2 — vision(local img) + math-across-lanes + auto diagnosis")
print("=" * 70)

# --- 1. Vision with locally generated image ---
from PIL import Image, ImageDraw
img = Image.new("RGB", (320, 160), (30, 30, 200))
d = ImageDraw.Draw(img)
d.rectangle([20, 20, 140, 140], fill=(240, 240, 30))   # yellow square left
d.ellipse([180, 30, 300, 130], fill=(30, 200, 60))     # green circle right
buf = io.BytesIO(); img.save(buf, format="PNG")
b64 = base64.b64encode(buf.getvalue()).decode()
print("\n[1] Vision — synthetic image (yellow square LEFT, green circle RIGHT)")
r, ms, code = post("/chat/completions", {"model": "Qwen2.5-VL-72B-Instruct", "max_tokens": 150,
    "messages": [{"role": "user", "content": [
        {"type": "text", "text": "Name the two shapes in this image and their colors, left to right. One sentence."},
        {"type": "image_url", "image_url": {"url": "data:image/png;base64," + b64}}]}]}, 120)
try:
    t = r["choices"][0]["message"]["content"]
    ok = ("yellow" in t.lower() or "square" in t.lower()) and ("green" in t.lower() or "circle" in t.lower())
    OUT["vision"] = {"http": code, "s": round(ms, 2), "ok": ok, "text": t[:200]}
    print(f"  http={code} {round(ms,1)}s ok={ok} :: {t[:150]!r}")
except Exception:
    OUT["vision"] = {"http": code, "error": str(r)[:200]}
    print(f"  http={code} ERROR {str(r)[:180]}")

# --- 2. Math across lanes ---
print("\n[2] Math across lanes (17*23 + 456/8 = 448)")
math_q = "What is 17*23 + 456/8? Reply with ONLY the final number, no words."
OUT["math_lanes"] = {}
for m in ["auto", "gpt-6.3-astra", "gpt-6-luna", "nvidia/nemotron-3-ultra-550b-a55b", "zai/glm-4-plus", "Qwen3.5-397B-A17B", "deep-think"]:
    r = chat(m, math_q, max_tokens=300, timeout=90)
    got = None
    for tok in r.get("text", "").replace(",", "").split():
        try: got = float(tok)
        except Exception: pass
    ok = got is not None and abs(got - 448.0) < 0.01
    OUT["math_lanes"][m] = {"ok": ok, "got": got, "s": r.get("s"), "served": r.get("served", r.get("error", "")[:60])}
    print(f"  {'PASS' if ok else 'FAIL':4s} {m:35s} got={got} ({r.get('s')}s) served={r.get('served', str(r.get('error',''))[:50])}")

# --- 3. Logic/reasoning across lanes ---
print("\n[3] Reasoning — multi-step word problem (answer: 26)")
logic_q = "A bat and a ball cost $1.10 in total. The bat costs $1.00 more than the ball. How much does the ball cost in dollars? Reply with ONLY the number."
OUT["logic_lanes"] = {}
for m in ["auto", "gpt-6.3-astra", "nvidia/nemotron-3-ultra-550b-a55b", "deep-think"]:
    r = chat(m, logic_q, max_tokens=300, timeout=90)
    got = None
    import re
    mm = re.search(r"\$?0?\.?0?5\b|\b0\.05\b|\b5\b|five", r.get("text", "").lower())
    ok = bool(mm)
    OUT["logic_lanes"][m] = {"ok": ok, "got_text": r.get("text", "")[:80], "s": r.get("s"), "served": r.get("served")}
    print(f"  {'PASS' if ok else 'FAIL':4s} {m:35s} :: {r.get('text','')[:60]!r} ({r.get('s')}s, {r.get('served')})")

# --- 4. Keyed pool state (which lanes are ready/hot right now) ---
print("\n[4] Keyed pool live state")
r, ms, code = post("/keys/keyed-pool/refresh", {}, 60)
try:
    print("  refresh:", json.dumps(r, indent=2)[:600])
    OUT["pool_refresh"] = r
except Exception:
    print("  refresh failed:", code, str(r)[:150])

with open("/home/z/my-project/download/t46-round2.json", "w") as f:
    json.dump(OUT, f, indent=2, ensure_ascii=False)
print("\nsaved -> download/t46-round2.json")
