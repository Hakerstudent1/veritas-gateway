#!/usr/bin/env python3
"""t60 — VERITAS fresh full benchmark (Dec 18 2026, post circuit-breaker).
Categories: arithmetic (XV), word-problem math, reasoning, factual,
code, multiturn, memory, latency, concurrency. Real data, no padding."""
import json, time, threading, queue, urllib.request, urllib.error, statistics

KEY = open('/home/z/my-project/audit-key.txt').read().strip()
BASE = "http://localhost:3000"

def post(payload, timeout=120):
    req = urllib.request.Request(BASE + "/api/v1/chat/completions",
        data=json.dumps(payload).encode(),
        headers={"Authorization": "Bearer " + KEY, "Content-Type": "application/json"}, method="POST")
    t0 = time.time()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode()), dict(r.headers), time.time() - t0
    except urllib.error.HTTPError as e:
        try: body = json.loads(e.read().decode())
        except Exception: body = {"http": e.code}
        return body, dict(e.headers), time.time() - t0
    except Exception as ex:
        return {"error": str(ex)[:80]}, {}, time.time() - t0

def content(b):
    return b.get("choices", [{}])[0].get("message", {}).get("content", "") or ""

STAMP = int(time.time())
results = []

def run_case(cat, name, messages, check, timeout=120):
    b, h, d = post({"model": "auto", "messages": messages, "max_tokens": 400}, timeout=timeout)
    ans = content(b)
    ok = bool(ans) and check(ans)
    results.append({
        "cat": cat, "name": name, "ok": ok, "answered": bool(ans),
        "s": round(d, 2), "mech": (h.get("x-veritas") or "?")[:80], "head": ans[:80],
    })
    print(f"{'PASS' if ok else ('EMPTY' if not ans else 'FAIL')} {d:6.1f}s [{cat}] {name}  |{(h.get('x-veritas') or '?')[:44]}", flush=True)
    return ans

print(f"T60 VERITAS FULL BENCHMARK  stamp={STAMP}", flush=True)

# ---- 1. arithmetic (XV) ----
run_case("arith", "17*23+456/8", [{"role": "user", "content": "What is 17*23 + 456/8? Reply with ONLY the number."}], lambda t: "448" in t)
run_case("arith", "12*12+6/3", [{"role": "user", "content": f"What is 12*12 + 6/3? Reply with ONLY the number. [t{STAMP}]"}], lambda t: "146" in t)
run_case("arith", "percent-chain", [{"role": "user", "content": f"What is 80*(1-0.15)*1.10? Reply with ONLY the number. [t{STAMP}]"}], lambda t: "74.8" in t)

# ---- 2. word-problem math ----
run_case("wordmath", "percent-tax", [{"role": "user", "content": f"A jacket costs $80. Discounted 15%, then 10% tax on the discounted price. Final price in dollars? Reply with ONLY the number. [t{STAMP}]"}], lambda t: "74.8" in t)
run_case("wordmath", "batball", [{"role": "user", "content": f"A bat and a ball cost $1.10 total. The bat costs $1.00 more than the ball. Ball's cost in dollars? Reply with ONLY the number. [t{STAMP}]"}], lambda t: "0.05" in t)

# ---- 3. reasoning ----
run_case("reason", "undistributed-middle", [{"role": "user", "content": f"All roses are flowers. Some flowers fade quickly. Conclude: some roses fade quickly? Answer YES or NO, then one sentence. [t{STAMP}]"}], lambda t: t.strip().lower().startswith("no"))
run_case("reason", "lakes-trap", [{"role": "user", "content": f"All the flowers in the park are roses. Some roses in the park are red. Conclude: some flowers in the park are red? Answer YES or NO, then one sentence. [t{STAMP}]"}], lambda t: t.strip().lower().startswith("yes"))

# ---- 4. factual ----
run_case("fact", "capital-aus", [{"role": "user", "content": f"What is the capital of Australia? Reply with ONLY the city name. [t{STAMP}]"}], lambda t: "canberra" in t.lower())
run_case("fact", "red-planet", [{"role": "user", "content": f"Which planet is called the Red Planet? Reply with ONLY the name. [t{STAMP}]"}], lambda t: "mars" in t.lower())

# ---- 5. code ----
run_case("code", "fizzbuzz", [{"role": "user", "content": f"Write a Python function fizzbuzz(n) returning the list for 1..n. Standard rules. Code only. [t{STAMP}]"}], lambda t: "15" in t and ("%" in t or "fizz" in t.lower()))
run_case("code", "reverse-str", [{"role": "user", "content": f"Write a JavaScript one-liner to reverse a string s. Code only. [t{STAMP}]"}], lambda t: "reverse" in t or "split" in t)

# ---- 6. multiturn (context carry) ----
mt = [{"role": "user", "content": f"My name is Aurel and my favorite number is 17. [t{STAMP}]"},
      {"role": "assistant", "content": "Noted: Aurel, favorite number 17."},
      {"role": "user", "content": "What is my favorite number times 3? Reply with ONLY the number."}]
run_case("multiturn", "carry-17*3", mt, lambda t: "51" in t)

# ---- 7. memory (repeat ask) ----
b, h, d = post({"model": "auto", "messages": [{"role": "user", "content": "What is 17*23 + 456/8? Reply with ONLY the number."}], "max_tokens": 100})
mem_hit = "memory-hit" in (h.get("x-veritas") or "")
results.append({"cat": "memory", "name": "repeat-hit", "ok": bool(mem_hit) and "448" in content(b), "answered": True, "s": round(d, 3), "mech": (h.get("x-veritas") or "?")[:80], "head": content(b)[:60]})
print(f"{'PASS' if mem_hit else 'FAIL'} {d:6.3f}s [memory] repeat-hit  |{(h.get('x-veritas') or '?')[:50]}", flush=True)

# ---- 8. concurrency burst (6 mixed) ----
TASKS = [
    (f"What is 9*9 + 19? Reply with ONLY the number. [c{STAMP}]", "100"),
    ("What is 17*23 + 456/8? Reply with ONLY the number.", "448"),
    (f"Chemical symbol for gold? ONLY the symbol. [c{STAMP}]", "au"),
    (f"Days in a leap year? ONLY the number. [c{STAMP}]", "366"),
    (f"What is 25*4 - 15? Reply with ONLY the number. [c{STAMP}]", "85"),
    (f"Largest ocean on Earth? ONLY the name. [c{STAMP}]", "pacific"),
]
qout = queue.Queue()
def one(i):
    prompt, expect = TASKS[i]
    b, h, d = post({"model": "auto", "messages": [{"role": "user", "content": prompt}], "max_tokens": 150})
    ans = content(b)
    qout.put({"ok": bool(ans), "correct": (expect in ans.lower()) if ans else False,
              "s": round(d, 2), "mech": (h.get("x-veritas") or "?")[:40]})
t0 = time.time()
ts = [threading.Thread(target=one, args=(i,)) for i in range(len(TASKS))]
for t in ts: t.start()
for t in ts: t.join()
wall = time.time() - t0
burst = [qout.get() for _ in range(len(TASKS))]
n_ans = sum(1 for r in burst if r["ok"]); n_ok = sum(1 for r in burst if r["correct"])
print(f"\nburst: answered {n_ans}/6, correct {n_ok}/6, wall {wall:.1f}s", flush=True)
for r in burst: print(f"   {r['s']:>6.1f}s ok={r['ok']} correct={r['correct']} {r['mech']}", flush=True)

# ---- summary ----
by_cat = {}
for r in results:
    by_cat.setdefault(r["cat"], []).append(r)
print("\n=== T60 SUMMARY ===", flush=True)
for cat, rows in by_cat.items():
    ok = sum(1 for r in rows if r["ok"])
    lat = [r["s"] for r in rows if r["s"] < 100]
    med = statistics.median(lat) if lat else -1
    print(f"  {cat:10s} {ok}/{len(rows)} correct, median {med:.2f}s", flush=True)
lat_all = [r["s"] for r in results if r["s"] < 100]
print(f"  overall median latency (non-timeout): {statistics.median(lat_all):.2f}s", flush=True)
print(f"  burst: {n_ans}/6 answered, {n_ok}/6 correct, wall {wall:.1f}s", flush=True)

json.dump({"ts": time.strftime("%Y-%m-%d %H:%M:%S"), "results": results, "burst": burst, "burst_wall_s": round(wall, 1)},
          open("/home/z/my-project/download/t60-veritas-benchmark.json", "w"), indent=2)
print("saved -> download/t60-veritas-benchmark.json", flush=True)
