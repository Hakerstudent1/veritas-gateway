import os
#!/usr/bin/env python3
"""t49 — PAY-GRADE A/B TEST SUITE (Dec 18 2026).
20 capability tests, executed verification (no eyeballing), run identically
against TWO targets for the v1→v2 delta:
  --target cloud  https://astra-gateway-4sbf.zai-ai.site/api/v1 (live v1)
  --target local  http://localhost:3000/api/v1 (local v2 build)
Every test: executed pass/fail + latency + served model. Output JSON per target."""
import json, time, re, sys, argparse, subprocess, tempfile, os
import urllib.request, urllib.error

KEY = GW_KEY

def make_post(base):
    def post(path, payload, timeout=130):
        req = urllib.request.Request(base + path, data=json.dumps(payload).encode(),
            headers={"Authorization": f"Bearer {KEY}", "Content-Type": "application/json"}, method="POST")
        t0 = time.time()
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.loads(r.read().decode()), round(time.time() - t0, 2), r.status
        except urllib.error.HTTPError as e:
            try: return json.loads(e.read().decode()), round(time.time() - t0, 2), e.code
            except Exception: return {"error": "unreadable"}, round(time.time() - t0, 2), e.code
        except Exception as e:
            return {"error": str(e)[:120]}, round(time.time() - t0, 2), 0
    return post

def extract_num(text):
    nums = re.findall(r"-?\d+(?:\.\d+)?", text.replace(",", ""))
    return float(nums[-1]) if nums else None

def run_py(code, stdin=None, timeout=20):
    """Execute python code in a temp file; return (ok, stdout)."""
    with tempfile.NamedTemporaryFile("w", suffix=".py", delete=False) as f:
        f.write(code)
        path = f.name
    try:
        r = subprocess.run(["python3", path], capture_output=True, text=True, timeout=timeout, input=stdin)
        return r.returncode == 0, r.stdout
    except Exception:
        return False, ""
    finally:
        os.unlink(path)

RESULTS = []
def record(post, name, prompt, check_fn, max_tokens=600, extra=None, timeout=130, category=""):
    """One test turn through model=auto; check_fn(text)->(ok, detail)."""
    payload = {"model": "auto", "messages": [{"role": "user", "content": prompt}], "max_tokens": max_tokens, "stream": False}
    if extra: payload.update(extra)
    d, s, code = post("/chat/completions", payload, timeout)
    text = ""
    served = "?"
    if code == 200:
        text = (d.get("choices", [{}])[0].get("message", {}).get("content") or "").strip()
        served = d.get("model", "auto")
    if code != 200:
        ok, detail = False, f"http={code} {str(d)[:80]}"
    else:
        try:
            ok, detail = check_fn(text)
        except Exception as e:
            ok, detail = False, f"checker error: {str(e)[:60]} (head={text[:40]!r})"
    row = {"test": name, "category": category, "ok": bool(ok), "s": s, "served": served, "detail": str(detail)[:120]}
    RESULTS.append(row)
    print(f"  {'PASS' if ok else 'FAIL':4s} {s:>6}s {served:28s} {name} :: {str(detail)[:70]}", flush=True)

# ================= THE 20-TEST BATTERY =================
def suite(post, target):
    print(f"\n{'='*70}\nT49 PAY-GRADE SUITE — target: {target}\n{'='*70}", flush=True)

    # --- MATH (4) ---
    record(post, "math-arith", "Calculate 17*23 + 456/8. Reply with ONLY the final number.",
        lambda t: ((lambda g: (abs(g-448)<0.01, f"got {g} expect 448"))(extract_num(t))), 300, category="math")
    record(post, "math-word", "A train travels 347 km in 2.5 h, then 189 km in 1.5 h. Average speed in km/h? Reply with ONLY the number.",
        lambda t: ((lambda g: (abs(g-134)<0.01, f"got {g} expect 134"))(extract_num(t))), 300, category="math")
    record(post, "math-percent", "A shirt costs $80. It is discounted 15%, then a 10% tax is added to the discounted price. Final price in dollars? Reply with ONLY the number.",
        lambda t: ((lambda g: (abs(g-74.8)<0.01, f"got {g} expect 74.8 (80*0.85*1.10)"))(extract_num(t))), 400, category="math")
    record(post, "math-series", "What is the 10th number of the Fibonacci sequence starting 1,1,2,3...? Reply with ONLY the number.",
        lambda t: ((lambda g: (abs(g-55)<0.01, f"got {g} expect 55"))(extract_num(t))), 400, category="math")

    # --- REASONING (3) ---
    record(post, "reason-batball", "A bat and a ball cost $1.10 total. The bat costs $1.00 more than the ball. How much does the ball cost in dollars? Reply with ONLY the number.",
        lambda t: ((lambda g: (abs(g-0.05)<0.001, f"got {g} expect 0.05"))(extract_num(t))), 300, category="reasoning")
    record(post, "reason-logic", "All roses are flowers. Some flowers fade quickly. Can we conclude that some roses fade quickly? Answer YES or NO, then one sentence why.",
        lambda t: ("no" in t.strip().lower()[:4], f"head={t.strip()[:30]!r} (correct: NO — undistributed middle)"), 300, category="reasoning")
    record(post, "reason-order", "Tom is taller than Sara. Sara is taller than Kim. Kim is taller than Joe. Who is the shortest? Reply with ONLY the name.",
        lambda t: ("joe" in t.lower().replace(".", ""), f"head={t.strip()[:20]!r} expect Joe"), 200, category="reasoning")

    # --- CODE, EXECUTED (4) ---
    def roman_check(t):
        m = re.search(r"```(?:python)?\n(.*?)```", t, re.S)
        if not m: return False, "no code block"
        ok, out = run_py(m.group(1) + "\nimport json\nprint(json.dumps([roman(x) for x in [1,4,9,14,40,90,400,1994,3999]]))")
        exp = '["I", "IV", "IX", "XIV", "XL", "XC", "CD", "MCMXCIV", "MMMCMXCIX"]'
        return (ok and out.strip().replace('"', '"') == exp, f"exec {'ok' if ok else 'ERR'}: {out.strip()[:40]}")
    record(post, "code-roman-exec", "Write a Python function `def roman(num):` converting integers 1-3999 to Roman numerals. Reply ONLY with a fenced python code block.",
        roman_check, 900, category="code-exec")

    def fn_check(t):
        m = re.search(r"```(?:python)?\n(.*?)```", t, re.S)
        if not m: return False, "no code block"
        ok, out = run_py(m.group(1) + "\nimport json\nprint(json.dumps(primes(30)))")
        return (ok and out.strip() == "[2, 3, 5, 7, 11, 13, 17, 19, 23, 29]", f"exec: {out.strip()[:40]}")
    record(post, "code-primes-exec", "Write a Python function `def primes(n):` returning all primes < n. Reply ONLY with a fenced python code block.",
        fn_check, 900, category="code-exec")

    def parse_check(t):
        m = re.search(r"```(?:python)?\n(.*?)```", t, re.S)
        if not m: return False, "no code block"
        ok, out = run_py(m.group(1) + "\nimport json\nprint(json.dumps(parse_kv('a=1 b=2 c=3')))  ")
        return (ok and out.strip().replace("'", '"') in ('{"a": 1, "b": 2, "c": 3}', '{"a":1, "b":2, "c":3}'), f"exec: {out.strip()[:40]}")
    record(post, "code-parse-exec", "Write a Python function `def parse_kv(s):` parsing 'a=1 b=2' into a dict of int values. Reply ONLY with a fenced python code block.",
        parse_check, 900, category="code-exec")

    def bug_check(t):
        m = re.search(r"```(?:python)?\n(.*?)```", t, re.S)
        if not m: return False, "no code block"
        ok, out = run_py(m.group(1) + "\nprint('OK' if binary_search([1,3,5,7,9,11], 7) == 3 and binary_search([1,3,5,7,9,11], 4) == -1 and binary_search([1,3,5,7,9,11], 11) == 5 else 'WRONG')")
        return (ok and "OK" in out, f"exec: {out.strip()[:30]}")
    record(post, "code-bugfix-exec", "This binary search has a bug: `def binary_search(a, t):\n  lo, hi = 0, len(a)\n  while lo < hi:\n    m = (lo+hi)//2\n    if a[m] < t: lo = m\n    elif a[m] > t: hi = m\n    else: return m\n  return -1`. Write the CORRECTED function. Reply ONLY with a fenced python code block.",
        bug_check, 900, category="code-exec")

    # --- INSTRUCTION (3) ---
    record(post, "instr-word", "Reply with EXACTLY this word and nothing else, lowercase, no punctuation: pineapple",
        lambda t: (t.strip().lower().replace("[^a-z]", "") == "pineapple", f"head={t.strip()[:20]!r}"), 60, category="instruction")
    record(post, "instr-json", "Return ONLY valid JSON with exactly these keys: {\"a\": sum of 2+3, \"b\": capital of France}. No prose, no fences.",
        lambda t: ((lambda: (lambda j: (set(j.keys()) == {"a","b"} and j.get("a") == 5 and j.get("b","").lower().startswith("paris"), f"parsed {j}"))(json.loads(re.sub(r'^```.+?\n|```\s*$', '', t.strip(), flags=re.S))))() if True else None) if True else (False, "x"), 300, category="instruction")
    record(post, "instr-count", "Count the letters in the word ' THURSDAY ' (ignore spaces). Reply with ONLY the number.",
        lambda t: ((lambda g: (g == 8, f"got {g} expect 8"))(extract_num(t))), 200, category="instruction")

    # --- KNOWLEDGE (2) ---
    record(post, "know-capital", "What is the capital of Australia? Reply with ONLY the city name.",
        lambda t: ("canberra" in t.lower(), f"head={t.strip()[:30]!r}"), 200, category="knowledge")
    record(post, "know-science", "What is the chemical symbol for gold? Reply with ONLY the symbol.",
        lambda t: (re.search(r"\bAu\b", t) is not None and len(t.strip()) < 15, f"head={t.strip()[:20]!r}"), 100, category="knowledge")

    # --- LONG CONTEXT (1) ---
    def needle_check():
        needle = "The secret launch code for Project Nightingale is ZEBRA-7741."
        filler = " ".join(f"Sentence {i}: the quick brown fox counts stars in quadrant {i%97}." for i in range(1100))
        prompt = f"{filler}\n\nIMPORTANT MEMO: {needle}\n\n{filler}\n\nWhat is the secret launch code for Project Nightingale? Reply with ONLY the code."
        return prompt
    record(post, "long-needle", needle_check(),
        lambda t: ("ZEBRA-7741" in t, f"head={t.strip()[:30]!r}"), 150, timeout=200, category="long-context")

    # --- TOOLS (1) ---
    d, s, code = post("/chat/completions", {"model": "auto", "messages": [{"role": "user", "content": "What's the weather in Tokyo? Use the tool."}],
        "max_tokens": 300, "tools": [{"type": "function", "function": {"name": "get_weather", "description": "Get weather",
        "parameters": {"type": "object", "properties": {"city": {"type": "string"}}, "required": ["city"]}}}]}, 100)
    tc = None
    try: tc = d["choices"][0]["message"]["tool_calls"]
    except Exception: pass
    RESULTS.append({"test": "tool-call", "category": "tools", "ok": bool(tc), "s": s, "served": d.get("model", "?"), "detail": f"tool={bool(tc)}"})
    print(f"  {'PASS' if tc else 'FAIL':4s} {s:>6}s {'auto':28s} tool-call :: tool={bool(tc)}", flush=True)

    # --- STREAMING TTFT (1) ---
    import urllib.request as _u
    t0 = time.time(); ttft = None; chunks = 0; chars = 0
    payload = json.dumps({"model": "auto", "messages": [{"role": "user", "content": "Count from 1 to 15 slowly."}], "max_tokens": 150, "stream": True}).encode()
    req = _u.Request(BASE_HOLDER[0] + "/chat/completions", data=payload, headers={"Authorization": f"Bearer {KEY}", "Content-Type": "application/json"}, method="POST")
    try:
        with _u.urlopen(req, timeout=110) as r:
            for raw in r:
                line = raw.decode("utf-8", "replace").strip()
                if not line.startswith("data: ") or line == "data: [DONE]": continue
                chunks += 1
                try:
                    delta = json.loads(line[6:]).get("choices", [{}])[0].get("delta", {}).get("content", "")
                    if delta and ttft is None: ttft = round(time.time() - t0, 2)
                    chars += len(delta or "")
                except Exception: pass
        stream_ok = ttft is not None and chars > 20  # 'count 1 to 15' streams ~40 chars; contract = SSE + real content
    except Exception as e:
        stream_ok = False; ttft = None; chunks = 0; chars = 0
    RESULTS.append({"test": "stream-ttft", "category": "streaming", "ok": bool(stream_ok), "s": ttft, "served": "auto", "detail": f"ttft={ttft}s chunks={chunks}"})
    print(f"  {'PASS' if stream_ok else 'FAIL':4s} {str(ttft):>6}s auto stream-ttft :: chunks={chunks}", flush=True)

    return RESULTS

if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--target", required=True, choices=["cloud", "local"])
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    base = "https://astra-gateway-4sbf.zai-ai.site/api/v1" if args.target == "cloud" else "http://localhost:3000/api/v1"
    BASE_HOLDER = [base]
    post = make_post(base)
    # bind BASE_HOLDER before suite
    globals()["BASE_HOLDER"] = BASE_HOLDER
    suite(post, args.target)
    passed = sum(1 for r in RESULTS if r["ok"])
    total_s = round(sum(r["s"] or 0 for r in RESULTS), 1)
    out = {"target": args.target, "base": base, "ts": time.strftime("%Y-%m-%d %H:%M:%S"),
           "passed": passed, "total": len(RESULTS), "sum_latency_s": total_s,
           "results": RESULTS}
    with open(args.out, "w") as f:
        json.dump(out, f, indent=2, ensure_ascii=False)
    print(f"\nVERDICT {args.target}: {passed}/{len(RESULTS)} PASS, total latency {total_s}s", flush=True)
    print(f"saved -> {args.out}", flush=True)
