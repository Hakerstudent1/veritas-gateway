import os
#!/usr/bin/env python3
"""t53 — LOCAL CONCURRENCY/STRESS BENCHMARK (Dec 18 2026, local v2 only).
Measures what a real user hammers: concurrent auto-turns through the gateway.
Metrics: success rate, p50/p95/max latency, answers-correct rate (sampled),
TTFT under load, error taxonomy (429/5xx/timeout = 0).
Levels: 5 parallel, 10 parallel, 20 parallel."""
import json, time, re, threading, queue, sys
import urllib.request, urllib.error

BASE = "http://localhost:3000/api/v1"
KEY = GW_KEY

# mixed real workload: quick facts, math (verifiable), code, instruction
TASKS = [
    ("What is 17*23 + 456/8? Reply with ONLY the number.", "448"),
    ("What is the capital of Japan? Reply with ONLY the city name.", "tokyo"),
    ("A bat and ball cost 1.10. The bat costs 1.00 more. Ball price in dollars? ONLY the number.", "0.05"),
    ("What is the chemical symbol for iron? ONLY the symbol.", "fe"),
    ("Reply with EXACTLY this word, nothing else: pineapple", "pineapple"),
    ("What is 10% of 250? Reply with ONLY the number.", "25"),
    ("What planet is known as the Red Planet? ONLY the name.", "mars"),
    ("How many days in a leap year? ONLY the number.", "366"),
]

def one_turn(idx, out_q):
    prompt, expect = TASKS[idx % len(TASKS)]
    payload = json.dumps({"model": "auto", "messages": [{"role": "user", "content": prompt}],
                          "max_tokens": 200, "stream": False}).encode()
    req = urllib.request.Request(BASE + "/chat/completions", data=payload,
        headers={"Authorization": "Bearer " + KEY, "Content-Type": "application/json"}, method="POST")
    t0 = time.time()
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            d = json.loads(r.read().decode())
        dt = time.time() - t0
        text = (d.get("choices", [{}])[0].get("message", {}).get("content") or "").strip().lower()
        correct = expect in text
        out_q.put({"ok": True, "correct": correct, "s": round(dt, 2), "http": 200})
    except urllib.error.HTTPError as e:
        out_q.put({"ok": False, "correct": False, "s": round(time.time() - t0, 2), "http": e.code})
    except Exception as e:
        out_q.put({"ok": False, "correct": False, "s": round(time.time() - t0, 2), "http": 0, "err": str(e)[:60]})

def run_level(n_parallel, rounds):
    results = []
    for r in range(rounds):
        q = queue.Queue()
        threads = [threading.Thread(target=one_turn, args=(r * n_parallel + i, q)) for i in range(n_parallel)]
        t0 = time.time()
        for t in threads: t.start()
        for t in threads: t.join()
        wall = time.time() - t0
        batch = [q.get() for _ in range(n_parallel)]
        results.extend(batch)
        print(f"    round {r+1}: {sum(1 for b in batch if b['ok'])}/{len(batch)} ok, wall {wall:.1f}s", flush=True)
    ok = [r for r in results if r["ok"]]
    lat = sorted(r["s"] for r in ok)
    p50 = lat[len(lat)//2] if lat else 0
    p95 = lat[int(len(lat)*0.95)] if lat else 0
    lvl = {
        "level": n_parallel, "turns": len(results),
        "success": sum(1 for r in results if r["ok"]),
        "success_rate": round(100 * sum(1 for r in results if r["ok"]) / len(results), 1),
        "correct_rate": round(100 * sum(1 for r in ok if r["correct"]) / max(len(ok), 1), 1),
        "p50_s": round(p50, 2), "p95_s": round(p95, 2),
        "max_s": round(max(lat) if lat else 0, 2),
        "http_errors": {str(r.get("http")): sum(1 for x in results if x.get("http") == r.get("http") and not x["ok"])
                        for r in results if not r["ok"]},
    }
    print(f"  LEVEL {n_parallel}x: success {lvl['success_rate']}% | correct {lvl['correct_rate']}% | p50 {lvl['p50_s']}s p95 {lvl['p95_s']}s max {lvl['max_s']}s", flush=True)
    return lvl

if __name__ == "__main__":
    print("T53 LOCAL CONCURRENCY/STRESS — auto lane", flush=True)
    levels = [run_level(5, 2), run_level(10, 2), run_level(20, 1)]
    allturns = sum(l["turns"] for l in levels)
    allok = sum(l["success"] for l in levels)
    out = {"ts": time.strftime("%Y-%m-%d %H:%M:%S"), "levels": levels,
           "total_turns": allturns, "total_success": allok,
           "overall_success_rate": round(100 * allok / allturns, 1),
           "overall_correct_rate": round(sum(l["correct_rate"] * l["turns"] for l in levels) / allturns, 1)}
    json.dump(out, open(sys.argv[1] if len(sys.argv) > 1 else "download/t53-stress-local.json", "w"), indent=2)
    print(f"\nT53 VERDICT: {allok}/{allturns} answered ({out['overall_success_rate']}%), correctness-weighted {out['overall_correct_rate']}%", flush=True)
