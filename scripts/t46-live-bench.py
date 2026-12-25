import os
#!/usr/bin/env python3
"""Live capability benchmark for astra-gateway (cloud v23, Dec 18 2026).
Tests: latency, streaming TTFT, tools, math (executed), code (unit-tested),
long-context recall, vision, research lane, and the agents orchestrator."""
import json, time, urllib.request, base64, sys, os

BASE = "https://astra-gateway-4sbf.zai-ai.site/api/v1"
KEY = os.environ.get("GW_KEY", GW_KEY)
HDRS = {"Authorization": f"Bearer {KEY}", "Content-Type": "application/json"}
OUT = {}

def post(path, payload, timeout=120):
    req = urllib.request.Request(BASE + path, data=json.dumps(payload).encode(), headers=HDRS, method="POST")
    t0 = time.time()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode()), time.time() - t0, r.status
    except urllib.error.HTTPError as e:
        return {"error": e.read().decode()[:300]}, time.time() - t0, e.code
    except Exception as e:
        return {"error": str(e)[:200]}, time.time() - t0, 0

def stream_ttft(model, prompt, max_tokens=200):
    payload = {"model": model, "messages": [{"role": "user", "content": prompt}], "stream": True, "max_tokens": max_tokens}
    req = urllib.request.Request(BASE + "/chat/completions", data=json.dumps(payload).encode(), headers=HDRS, method="POST")
    t0 = time.time(); ttft = None; chunks = 0; text_len = 0
    try:
        with urllib.request.urlopen(req, timeout=90) as r:
            for raw in r:
                line = raw.decode("utf-8", "replace").strip()
                if not line.startswith("data: ") or line == "data: [DONE]": continue
                chunks += 1
                try:
                    d = json.loads(line[6:])
                    delta = d.get("choices", [{}])[0].get("delta", {}).get("content", "")
                    if delta and ttft is None: ttft = time.time() - t0
                    text_len += len(delta or "")
                except Exception: pass
        return {"ttft_s": round(ttft, 2) if ttft else None, "total_s": round(time.time() - t0, 2), "chunks": chunks, "text_chars": text_len}
    except Exception as e:
        return {"error": str(e)[:150], "total_s": round(time.time() - t0, 2)}

def chat(model, prompt, system=None, max_tokens=1000, timeout=120):
    msgs = ([{"role": "system", "content": system}] if system else []) + [{"role": "user", "content": prompt}]
    r, ms, code = post("/chat/completions", {"model": model, "messages": msgs, "max_tokens": max_tokens, "stream": False}, timeout)
    if code != 200: return {"error": r.get("error", r) if isinstance(r, dict) else str(r)[:150], "http": code, "s": round(ms, 2)}
    txt = r["choices"][0]["message"]["content"]
    return {"text": txt, "s": round(ms, 2), "served": r.get("model", "?"), "usage": r.get("usage", {}), "http": code}

print("=" * 70)
print("LIVE BENCHMARK — astra-gateway cloud v23 —", time.strftime("%Y-%m-%d %H:%M:%S"))
print("=" * 70)

# --- 1. Latency + identity: auto lane ---
print("\n[1] AUTO lane — identity + latency (3 turns)")
OUT["auto_identity"] = []
for i in range(3):
    r = chat("auto", "In one short sentence: what model are you? Answer honestly.", max_tokens=80)
    OUT["auto_identity"].append(r)
    print(f"  turn{i+1}: {r.get('served','ERR'):35s} {r.get('s','?')}s :: {r.get('text','')[:90]!r}")

# --- 2. Streaming TTFT ---
print("\n[2] Streaming TTFT")
OUT["stream"] = {}
for m in ["auto", "gpt-6.3-astra"]:
    OUT["stream"][m] = stream_ttft(m, "Count from 1 to 20 slowly.", 150)
    print(f"  {m:20s} -> {OUT['stream'][m]}")

# --- 3. Tool calling ---
print("\n[3] Tool calling (function schema)")
tools = [{"type": "function", "function": {"name": "get_weather", "description": "Get current weather for a city",
    "parameters": {"type": "object", "properties": {"city": {"type": "string"}}, "required": ["city"]}}}]
r, ms, code = post("/chat/completions", {"model": "auto", "messages": [{"role": "user", "content": "What's the weather in Tokyo? Use the tool."}], "tools": tools, "max_tokens": 300}, 90)
tc = None
try:
    tc = r["choices"][0]["message"].get("tool_calls")
except Exception: pass
OUT["tools"] = {"http": code, "s": round(ms, 2), "tool_calls": tc, "served": r.get("model", "?") if isinstance(r, dict) else "?"}
print(f"  auto -> http={code} {round(ms,1)}s tool_calls={'YES: ' + tc[0]['function']['name'] + '(' + tc[0]['function']['arguments'] + ')' if tc else 'NO'}")

# --- 4. Math (executed verification) ---
print("\n[4] Math — exact arithmetic (verified by python)")
math_qs = [
    ("What is 17*23 + 456/8? Reply with ONLY the final number.", 17*23 + 456/8),
    ("A train travels 347 km in 2.5 h, then 189 km in 1.5 h. Average speed in km/h? ONLY the number.", (347+189)/(2.5+1.5)),
]
OUT["math"] = []
for q, expect in math_qs:
    r = chat("auto", q, max_tokens=200)
    got = None
    for tok in r.get("text", "").replace(",", "").split():
        try:
            v = float(tok)
            got = v
        except Exception: pass
    ok = got is not None and abs(got - expect) < 0.01
    OUT["math"].append({"q": q[:50], "expect": expect, "got": got, "ok": ok, "s": r.get("s")})
    print(f"  {'PASS' if ok else 'FAIL'} expect={expect} got={got} ({r.get('s')}s, {r.get('served')})")

# --- 5. Code gen (unit-tested) ---
print("\n[5] Code gen — write + execute unit tests")
r = chat("auto", "Write a Python function `def roman(num):` converting integers 1-3999 to Roman numerals. Reply ONLY with a fenced python code block, nothing else.", max_tokens=600)
code_txt = r.get("text", "")
import re
m = re.search(r"```(?:python)?\n(.*?)```", code_txt, re.S)
OUT["code"] = {"served": r.get("served"), "s": r.get("s"), "extracted": bool(m)}
if m:
    ns = {}
    try:
        exec("import math\n" + m.group(1), ns)
        tests = {1: "I", 4: "IV", 9: "IX", 14: "XIV", 40: "XL", 90: "XC", 400: "CD", 1994: "MCMXCIV", 3999: "MMMCMXCIX"}
        passed = sum(1 for k, v in tests.items() if ns["roman"](k) == v)
        OUT["code"].update({"tests_passed": passed, "tests_total": len(tests)})
        print(f"  unit tests: {passed}/{len(tests)} passed ({r.get('s')}s, {r.get('served')})")
    except Exception as e:
        OUT["code"]["exec_error"] = str(e)[:150]
        print(f"  EXEC ERROR: {e}")
else:
    print(f"  NO CODE BLOCK extracted: {code_txt[:120]!r}")

# --- 6. Long-context recall ---
print("\n[6] Long-context recall (~26k tokens needle)")
needle = "The secret launch code for Project Nightingale is ZEBRA-7741."
filler = " ".join(f"Sentence {i}: The quick brown fox jumps over the lazy dog while counting stars in quadrant {i%97}." for i in range(1200))
prompt = f"{filler}\n\nIMPORTANT MEMO: {needle}\n\n{filler}\n\nWhat is the secret launch code for Project Nightingale? Reply with ONLY the code."
r = chat("auto", prompt, max_tokens=100, timeout=180)
ok = "ZEBRA-7741" in r.get("text", "")
OUT["needle"] = {"found": ok, "s": r.get("s"), "served": r.get("served"), "prompt_chars": len(prompt), "answer": r.get("text", "")[:60]}
print(f"  {'PASS' if ok else 'FAIL'} ({r.get('s')}s, {r.get('served')}) answer={r.get('text','')[:60]!r}")

# --- 7. Vision (Qwen2.5-VL-72B) ---
print("\n[7] Vision — image understanding")
img_url = "https://upload.wikimedia.org/wikipedia/commons/thumb/4/47/PNG_transparency_demonstration_1.png/300px-PNG_transparency_demonstration_1.png"
r, ms, code = post("/chat/completions", {"model": "Qwen2.5-VL-72B-Instruct", "max_tokens": 150,
    "messages": [{"role": "user", "content": [{"type": "text", "text": "Describe this image in one sentence."}, {"type": "image_url", "image_url": {"url": img_url}}]}]}, 120)
try:
    vtxt = r["choices"][0]["message"]["content"]
    OUT["vision"] = {"http": code, "s": round(ms, 2), "text": vtxt[:200]}
    print(f"  http={code} {round(ms,1)}s :: {vtxt[:120]!r}")
except Exception:
    OUT["vision"] = {"http": code, "s": round(ms, 2), "error": str(r)[:200]}
    print(f"  http={code} ERROR: {str(r)[:150]}")

# --- 8. Research lane (live web search) ---
print("\n[8] Research lane — live web search + citations")
r = chat("research", "What did OpenAI announce in the last week of news? Cite sources.", max_tokens=500, timeout=180)
OUT["research"] = {"s": r.get("s"), "served": r.get("served"), "text_head": r.get("text", "")[:250]}
print(f"  ({r.get('s')}s, {r.get('served')}) :: {r.get('text','')[:180]!r}")

# --- 9. Agents orchestrator ---
print("\n[9] Agents orchestrator — planner + parallel subagents + synthesis")
r, ms, code = post("/agents/run", {"goal": "Compare Python vs Rust vs Go for building a high-throughput API gateway: name 2 concrete strengths each, then give a final recommendation with a reason.", "max_subagents": 3}, 240)
OUT["agents"] = {"http": code, "total_s": round(ms, 2)}
if code == 200:
    OUT["agents"].update({
        "plan_subtasks": r.get("plan", {}).get("subtasks", []),
        "subagents": [{"provider": s.get("provider"), "servedModel": s.get("servedModel"), "ms": s.get("ms"), "ok": s.get("ok")} for s in r.get("subagents", [])],
        "synthesis_chars": len(r.get("synthesis", {}).get("output", "")),
        "synthesis_head": r.get("synthesis", {}).get("output", "")[:200],
    })
    print(f"  http=200 total={round(ms,1)}s subagents={[(s.get('provider'),s.get('servedModel'),s.get('ok')) for s in r.get('subagents',[])]}")
    print(f"  synthesis[:180]: {r.get('synthesis',{}).get('output','')[:180]!r}")
else:
    OUT["agents"]["error"] = str(r)[:250]
    print(f"  http={code} ERROR: {str(r)[:200]}")

# --- verdict summary ---
print("\n" + "=" * 70)
p = []
p.append(("auto identity", OUT["auto_identity"] and all(a.get("text") for a in OUT["auto_identity"])))
p.append(("stream", all(v.get("ttft_s") for v in OUT["stream"].values())))
p.append(("tools", bool(OUT["tools"].get("tool_calls"))))
p.append(("math", all(m["ok"] for m in OUT["math"])))
p.append(("code", OUT["code"].get("tests_passed", 0) >= 4))
p.append(("needle", OUT["needle"]["found"]))
p.append(("vision", OUT["vision"].get("http") == 200))
p.append(("research", "research" in OUT and bool(OUT["research"].get("served"))))
p.append(("agents", OUT["agents"].get("http") == 200))
print("VERDICT:", " | ".join(f"{n}:{'PASS' if v else 'FAIL'}" for n, v in p))
print(f"TOTAL: {sum(1 for _, v in p if v)}/{len(p)} PASS")

with open("/home/z/my-project/download/t46-live-bench.json", "w") as f:
    json.dump(OUT, f, indent=2, ensure_ascii=False)
print("saved -> download/t46-live-bench.json")
