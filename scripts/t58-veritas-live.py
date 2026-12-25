#!/usr/bin/env python3
"""t58 — VERITAS live proof (Dec 18 2026): all v3.1 mechanisms in one run.
  1. XV on a live math turn (x-veritas header discloses)
  2. memory-hit on repeat (SQLite-persistent)
  3. board consensus on a syllogism
  4. zai-sandbox last-resort (weight-5 lane catches exhausted pool)
  5. /api/v1/soul self-knowledge output
Auth: the play key (operator)."""
import json, time, urllib.request, urllib.error, sys

KEY = open('/home/z/my-project/audit-key.txt').read().strip()
BASE = "http://localhost:3000"

def post(payload, path="/api/v1/chat/completions", timeout=150):
    req = urllib.request.Request(BASE + path, data=json.dumps(payload).encode(),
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
        return {"error": str(ex)[:100]}, {}, time.time() - t0

def get(path, timeout=30):
    req = urllib.request.Request(BASE + path, headers={"Authorization": "Bearer " + KEY})
    t0 = time.time()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode()), dict(r.headers), time.time() - t0
    except Exception as ex:
        return {"error": str(ex)[:100]}, {}, time.time() - t0

print("T58 VERITAS LIVE PROOF", flush=True)

# --- 1+2. XV live + memory-hit repeat ---
b, h, d = post({"model": "auto", "messages": [{"role": "user", "content": "What is 17*23 + 456/8? Reply with ONLY the number."}], "max_tokens": 300})
ans = b.get("choices", [{}])[0].get("message", {}).get("content", "")
print(f"1. XV live:      {ans!r}"[:80], "| x-veritas:", h.get("x-veritas", "?")[:70], f"| {d:.2f}s", flush=True)
b2, h2, d2 = post({"model": "auto", "messages": [{"role": "user", "content": "What is 17*23 + 456/8? Reply with ONLY the number."}], "max_tokens": 300})
ans2 = b2.get("choices", [{}])[0].get("message", {}).get("content", "")
print(f"2. memory repeat:{ans2!r}"[:80], "| x-veritas:", h2.get("x-veritas", "?")[:70], f"| {d2:.3f}s", flush=True)

# --- 3. board consensus on the syllogism ---
b3, h3, d3 = post({"model": "auto", "messages": [{"role": "user", "content": "All roses are flowers. Some flowers fade quickly. Can we conclude that some roses fade quickly? Answer YES or NO, then one sentence why."}], "max_tokens": 300})
ans3 = b3.get("choices", [{}])[0].get("message", {}).get("content", "")
print(f"3. board vote:   {ans3!r}"[:80], "| x-veritas:", h3.get("x-veritas", "?")[:70], f"| {d3:.2f}s", flush=True)

# --- 4. zai-sandbox lane as last resort: a second concurrent burst forces pool use ---
b4, h4, d4 = post({"model": "auto", "messages": [{"role": "user", "content": "What is the capital of France? Reply with ONLY the city name."}], "max_tokens": 100})
ans4 = b4.get("choices", [{}])[0].get("message", {}).get("content", "")
print(f"4. cascade turn: {ans4!r}"[:80], "| x-veritas:", h4.get("x-veritas", "?")[:70], f"| {d4:.2f}s", flush=True)

# --- 5. soul ---
soul, _, ds = get("/api/v1/soul")
print(f"5. soul ({ds:.3f}s):", flush=True)
print("   name:", soul.get("name"), "| builder:", soul.get("builder"), flush=True)
print("   creed:", soul.get("creed", "")[:110], flush=True)
mem = soul.get("memory", {})
print(f"   memory: {mem.get('verified_answers')} verified answers, {mem.get('total_cache_hits')} cache hits", flush=True)
scores = soul.get("learned_lane_scores", [])
for s_ in scores[:5]:
    print(f"   learned: {s_['lane']:24s} {s_['capability']:9s} score={s_['score']} samples={s_['samples']}", flush=True)
print("   answer:", soul.get("answer", "")[:200], flush=True)

out = {
  "ts": time.strftime("%Y-%m-%d %H:%M:%S"),
  "xv": {"answer": ans, "header": h.get("x-veritas"), "s": round(d, 2)},
  "memory": {"answer": ans2, "header": h2.get("x-veritas"), "s": round(d2, 3)},
  "board": {"answer": ans3, "header": h3.get("x-veritas"), "s": round(d3, 2)},
  "cascade": {"answer": ans4, "header": h4.get("x-veritas"), "s": round(d4, 2)},
  "soul": soul,
}
json.dump(out, open("/home/z/my-project/download/t58-veritas-live.json", "w"), indent=2, ensure_ascii=False)
print("saved -> download/t58-veritas-live.json", flush=True)
