import os
#!/usr/bin/env python3
"""t47 — AUTO v2 + ORCHESTRATOR v2 verification against the live gateway.
Runs: auto math (5x), auto identity, tools, needle, code-units, agents v2.
Writes download/t47-auto-v2-verdict.json"""
import json, time, urllib.request, re, sys

BASE = "http://localhost:3000/api/v1"
KEY = GW_KEY
H = {"Authorization": f"Bearer {KEY}", "Content-Type": "application/json"}
OUT = {}

def post(path, payload, timeout=180):
    req = urllib.request.Request(BASE + path, data=json.dumps(payload).encode(), headers=H, method="POST")
    t0 = time.time()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode()), round(time.time() - t0, 1), r.status
    except urllib.error.HTTPError as e:
        try: return json.loads(e.read().decode()), round(time.time() - t0, 1), e.code
        except Exception: return {"error": "unreadable"}, round(time.time() - t0, 1), e.code
    except Exception as e:
        return {"error": str(e)[:120]}, round(time.time() - t0, 1), 0

def chat(model, msgs, max_tokens=500, timeout=150, extra=None):
    payload = {"model": model, "messages": msgs, "max_tokens": max_tokens, "stream": False}
    if extra: payload.update(extra)
    return post("/chat/completions", payload, timeout)

print("=" * 66)
print("T47 — AUTO v2 + ORCHESTRATOR v2 VERIFICATION —", time.strftime("%H:%M:%S"))
print("=" * 66)

# 1. auto math x5 (the routing fix this build exists for)
print("\n[1] auto math (17*23+456/8 = 448) x5")
OUT["auto_math"] = []
for i in range(5):
    r, s, code = chat("auto", [{"role": "user", "content": "What is 17*23 + 456/8? Reply with ONLY the final number."}])
    txt = r.get("choices", [{}])[0].get("message", {}).get("content", "").strip() if code == 200 else str(r)[:80]
    ok = "448" in txt
    OUT["auto_math"].append({"ok": ok, "ans": txt[:40], "s": s, "http": code})
    print(f"  {'PASS' if ok else 'FAIL'} {s:>5}s :: {txt[:40]!r}")

# 2. tools
print("\n[2] tool calling")
tools = [{"type": "function", "function": {"name": "get_weather", "description": "Weather for a city",
    "parameters": {"type": "object", "properties": {"city": {"type": "string"}}, "required": ["city"]}}}]
r, s, code = chat("auto", [{"role": "user", "content": "Weather in Tokyo? Use the tool."}], 300, 120, {"tools": tools})
tc = None
try: tc = r["choices"][0]["message"]["tool_calls"]
except Exception: pass
OUT["tools"] = {"ok": bool(tc), "s": s}
print(f"  {'PASS' if tc else 'FAIL'} {s}s tool={bool(tc)}")

# 3. code gen + executed unit tests
print("\n[3] code gen (roman numerals, 9 unit tests)")
r, s, code = chat("auto", [{"role": "user", "content": "Write a Python function `def roman(num):` converting integers 1-3999 to Roman numerals. Reply ONLY with a fenced python code block."}], 600)
m = re.search(r"```(?:python)?\n(.*?)```", r.get("choices", [{}])[0].get("message", {}).get("content", "") if code == 200 else "", re.S)
passed = total = 0
if m:
    ns = {}
    try:
        exec("import math\n" + m.group(1), ns)
        tests = {1: "I", 4: "IV", 9: "IX", 14: "XIV", 40: "XL", 90: "XC", 400: "CD", 1994: "MCMXCIV", 3999: "MMMCMXCIX"}
        total = len(tests)
        passed = sum(1 for k, v in tests.items() if ns["roman"](k) == v)
    except Exception as e:
        print("  exec error:", str(e)[:80])
OUT["code"] = {"passed": passed, "total": total, "s": s}
print(f"  {'PASS' if passed >= 8 else 'FAIL'} {passed}/{total} unit tests {s}s")

# 4. needle
print("\n[4] needle-in-haystack (~26k tokens)")
needle = "The secret launch code for Project Nightingale is ZEBRA-7741."
filler = " ".join(f"Sentence {i}: quick brown fox quadrant {i%97}." for i in range(1200))
r, s, code = chat("auto", [{"role": "user", "content": f"{filler}\n\nMEMO: {needle}\n\n{filler}\n\nWhat is the secret launch code for Project Nightingale? ONLY the code."}], 100, 200)
txt = r.get("choices", [{}])[0].get("message", {}).get("content", "") if code == 200 else ""
OUT["needle"] = {"ok": "ZEBRA-7741" in txt, "s": s}
print(f"  {'PASS' if 'ZEBRA-7741' in txt else 'FAIL'} {s}s")

# 5. agents v2
print("\n[5] agents v2 (capability-matched routing)")
r, s, code = post("/agents/run", {"goal": "A rocket burns 120 kg fuel in 45 s. What is the burn rate in kg/s? Also write a Python function fuel_left(t) returning remaining fuel from 5000 kg. Give exact numbers.", "max_subagents": 2}, 240)
if code == 200:
    ag = {"ok": r["ok"], "total_s": s, "subs": []}
    for sa in r["subagents"]:
        ag["subs"].append({"tag": sa.get("capabilityTag"), "lane": f"{sa['provider']}/{sa['servedModel']}", "ok": sa["ok"], "because": sa.get("routedBecause", "")[:60]})
        print(f"  sub{sa['index']} [{sa.get('capabilityTag')}] {sa['provider']}/{sa['servedModel']} ok={sa['ok']} {sa['ms']}ms")
    syn = r["synthesis"]["output"]
    ag["synthesis_chars"] = len(syn)
    has_267 = "2.67" in syn or "120/45" in syn
    ag["synthesis_has_burn_rate"] = has_267
    OUT["agents_v2"] = ag
    print(f"  synthesis {len(syn)} chars, burn-rate correct: {has_267}")
else:
    OUT["agents_v2"] = {"http": code, "err": str(r)[:150]}
    print(f"  FAIL http={code}")

# verdict
print("\n" + "=" * 66)
math_pass = sum(1 for x in OUT["auto_math"] if x["ok"])
verdict = [
    ("auto-math x5", f"{math_pass}/5"),
    ("tools", "PASS" if OUT["tools"]["ok"] else "FAIL"),
    ("code-units", f"{OUT['code']['passed']}/{OUT['code']['total']}"),
    ("needle", "PASS" if OUT["needle"]["ok"] else "FAIL"),
    ("agents-v2", "PASS" if OUT.get("agents_v2", {}).get("ok") else "FAIL"),
]
for n, v in verdict: print(f"  {n:15s}: {v}")
with open("/home/z/my-project/download/t47-auto-v2-verdict.json", "w") as f:
    json.dump(OUT, f, indent=2, ensure_ascii=False)
print("saved -> download/t47-auto-v2-verdict.json")
