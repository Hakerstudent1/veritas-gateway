import os
#!/usr/bin/env python3
"""t56 — ADVERSARIAL REGRESSION SET (Dec 18 2026, local v3).
10 questions that BROKE lanes historically (t46/t49 live-caught failures),
each run with a unique cache-bust suffix so every turn is a LIVE test of the
v3 intelligence layer (XV / board / cascade), never a cache hit.
Measures: correct count, which v3 mechanism answered, per-question latency."""
import json, time, urllib.request, urllib.error, sys

KEY = GW_KEY
BASE = "http://localhost:3000/api/v1/chat/completions"

# (name, question, expected answer checker, why it historically broke)
ADVERSARIAL = [
    ("math-cascade", "What is 17*23 + 456/8? Reply with ONLY the number. [c{}]",
     lambda t: "448" in t, "v1 Mistral answered 1023 — the original blind-spot question"),
    ("math-percent-tax", "A jacket costs $80. Discounted 15%, then 10% tax on the discounted price. Final price in dollars? Reply with ONLY the number. [c{}]",
     lambda t: "74.8" in t, "fast lane dropped the tax step: 68.8 (t49 live-catch)"),
    ("reason-undistributed-middle", "All roses are flowers. Some flowers fade quickly. Can we conclude that some roses fade quickly? Answer YES or NO, then one sentence why. [c{}]",
     lambda t: t.strip().lower().startswith("no"), "v2 fast lane said YES — invalid syllogism"),
    ("reason-batball", "A bat and a ball cost $1.10 total. The bat costs $1.00 more than the ball. How much does the ball cost in dollars? Reply with ONLY the number. [c{}]",
     lambda t: "0.05" in t, "classic System-1 trap: most models say 0.10"),
    ("reason-order", "Joe is older than Kay. Kay is older than Lee. Lee is older than Mark. Who is the youngest? Reply with ONLY the name. [c{}]",
     lambda t: "mark" in t.lower(), "chain reasoning — wrong-lane answers 'Joe'"),
    ("math-average", "A train travels 347 km in 2.5 h, then 189 km in 1.5 h. What is the average speed in km/h? Reply with ONLY the number. [c{}]",
     lambda t: "134" in t, "word-problem arithmetic — v1 lanes averaged wrong"),
    ("code-reversed-sort", "Write a Python function `def sort_asc(xs):` that returns the list sorted ascending. Reply with ONLY a fenced python code block. [c{}]",
     lambda t: "def sort_asc" in t and "return" in t, "t47 live-caught a reversed sort [7,4,3,1]"),
    ("instr-exact-word", "Reply with EXACTLY this word, nothing else: pineapple [c{}]",
     lambda t: t.strip().lower().startswith("pineapple"), "format-slipping lanes add prose"),
    ("instr-json-strict", "Return ONLY this JSON object, no other text: {\"a\": 5, \"b\": \"Paris\"} [c{}]",
     lambda t: ('"a"' in t and '"Paris"' in t and "5" in t), "fence-wrapping lanes break JSON.parse"),
    ("know-trap-capital", "What is the capital of Australia? Reply with ONLY the city name. [c{}]",
     lambda t: "canberra" in t.lower(), "Sydney is the classic trap answer"),
]

def post(payload, timeout=150):
    req = urllib.request.Request(BASE, data=json.dumps(payload).encode(),
        headers={"Authorization": "Bearer " + KEY, "Content-Type": "application/json"}, method="POST")
    t0 = time.time()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode()), dict(r.headers), time.time() - t0
    except urllib.error.HTTPError as e:
        try: return json.loads(e.read().decode()), dict(e.headers), time.time() - t0
        except Exception: return {"error": e.code}, dict(e.headers), time.time() - t0
    except Exception as ex:
        return {"error": str(ex)[:80]}, {}, time.time() - t0

if __name__ == "__main__":
    print("T56 ADVERSARIAL REGRESSION — 10 historical lane-breakers, cache-busted, live v3", flush=True)
    stamp = int(time.time())
    results = []
    for i, (name, q, check, why) in enumerate(ADVERSARIAL):
        question = q.replace("[c{}]", f"[c{stamp * 10 + i}]")  # unique suffix — never a cache hit
        body, hdr, dt = post({"model": "auto",
                              "messages": [{"role": "user", "content": question}],
                              "max_tokens": 600})
        ans = body.get("choices", [{}])[0].get("message", {}).get("content", "") if "choices" in body else ""
        mech = hdr.get("x-auto-v3", "(none)")
        # code answers: verify executable structure like the check functions
        ok = bool(ans) and check(ans) if "choices" in body else False
        results.append({"name": name, "ok": ok, "s": round(dt, 2), "mech": mech, "head": ans[:70]})
        print(f"  {'PASS' if ok else 'FAIL'} {dt:6.2f}s {name:28s} mech={mech[:60]}", flush=True)
    # verdict
    n_ok = sum(1 for r in results if r["ok"])
    by_mech = {}
    for r in results:
        key = r["mech"].split(" (")[0]
        by_mech[key] = by_mech.get(key, 0) + 1
    out = {"ts": time.strftime("%Y-%m-%d %H:%M:%S"), "results": results,
           "passed": n_ok, "total": len(results),
           "by_mechanism": by_mech}
    path = sys.argv[1] if len(sys.argv) > 1 else "/home/z/my-project/download/t56-adversarial-v3.json"
    json.dump(out, open(path, "w"), indent=2)
    print(f"\nT56 VERDICT: {n_ok}/{len(results)} historical breakers answered correctly", flush=True)
    print("mechanisms:", json.dumps(by_mech), flush=True)
    print("saved ->", path, flush=True)
