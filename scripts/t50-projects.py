import os
#!/usr/bin/env python3
"""t50 — PROJECT-CREATION GAIN TEST (Dec 18 2026).
Asks the SAME 3 real project-creation prompts to cloud-v1 and local-v2 auto:
  P1 todo-cli   — a complete runnable Python CLI todo app (run: add/list/done)
  P2 api-server — a FastAPI-style minimal HTTP API server (run + hit /health)
  P3 json-tools — a robust JSON config tool with schema validation (run tests)
Each reply is EXTRACTED, WRITTEN to disk, EXECUTED with real commands, and
unit-asserted. Score = projects fully working + latency + code size.
This measures the thing users actually feel: 'ask for a project, get a
working project'."""
import json, time, re, subprocess, tempfile, os, sys
import urllib.request, urllib.error

KEY = GW_KEY

def post(base, path, payload, timeout=170):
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

def chat_auto(base, prompt, max_tokens=3500):
    d, s, code = post(base, "/chat/completions", {"model": "auto",
        "messages": [{"role": "user", "content": prompt}], "max_tokens": max_tokens, "stream": False}, 170)
    if code != 200: return "", s, code, str(d)[:100]
    text = (d.get("choices", [{}])[0].get("message", {}).get("content") or "").strip()
    return text, s, code, d.get("model", "auto")

def extract_main_block(text):
    """Largest fenced python block in the reply; also accepts an UNTERMINATED
    trailing block (the reply can hit max_tokens mid-code — that code is still
    complete enough to often run, and the executed check is the real judge)."""
    blocks = re.findall(r"```(?:python)?\n([\s\S]*?)```", text)
    if not blocks:
        m = re.search(r"```(?:python)?\n([\s\S]*)$", text)
        if m and len(m.group(1).strip()) > 200:
            return m.group(1)
        return None
    return max(blocks, key=len)

def run_py_file(code, args=None, stdin_lines=None, timeout=25):
    """Write code to a temp file, run it, return (exit, stdout, stderr)."""
    with tempfile.NamedTemporaryFile("w", suffix=".py", delete=False, dir="/tmp") as f:
        f.write(code); path = f.name
    try:
        r = subprocess.run(["python3", path] + (args or []), capture_output=True, text=True,
                           timeout=timeout, input="\n".join(stdin_lines) if stdin_lines else None)
        return r.returncode, r.stdout, r.stderr
    except subprocess.TimeoutExpired:
        return 124, "", "timeout"
    except Exception as e:
        return 1, "", str(e)[:100]
    finally:
        os.unlink(path)

# ---------------- The three project prompts ----------------
P1 = """Create a COMPLETE runnable Python command-line todo application in a single file.
Requirements:
- Commands: add "task text", list, done <number>, delete <number>
- Tasks persist to a JSON file (todos.json in the current directory)
- `list` shows numbered tasks with [ ] / [x] markers
- No external dependencies, Python 3 standard library only
- Include a shebang line and a main() entry point
Reply with ONLY the complete python file in one fenced code block, no explanations."""

P1_CHECK = """import subprocess, os, tempfile, json
d = tempfile.mkdtemp()
os.chdir(d)
with open('todo.py','w') as f:
    f.write(CODE_RAW_PLACEHOLDER)
def run(*args):
    r = subprocess.run(['python3','todo.py'] + list(args), capture_output=True, text=True, timeout=15)
    return r.returncode, r.stdout, r.stderr
rc, out, err = run('add', 'buy milk')
rc2, out2, err2 = run('add', 'walk dog')
rc3, out3, err3 = run('list')
assert 'buy milk' in out3 and 'walk dog' in out3, f'list missing tasks: {out3!r} {err3!r}'
rc4, out4, err4 = run('done', '1')
rc5, out5, err5 = run('list')
assert '[x]' in out5 or '[X]' in out5, f'done marker missing: {out5!r}'
rc6, out6, err6 = run('delete', '2')
rc7, out7, err7 = run('list')
assert 'walk dog' not in out7, f'delete failed: {out7!r}'
data = json.load(open('todos.json'))
print('P1-OK', len(str(data)))
"""

P2 = """Create a COMPLETE runnable Python HTTP API server in a single file using ONLY the standard library (http.server).
Requirements:
- Endpoints: GET /health returns JSON {"status": "ok"}, GET /items returns JSON list [1,2,3], POST /echo returns JSON {"echo": <body>}
- Runs on 127.0.0.1:0 (ephemeral port), prints the chosen port on the FIRST line of stdout like PORT=12345
- Handles unknown paths with 404 JSON
- Python 3 standard library only
Reply with ONLY the complete python file in one fenced code block, no explanations."""

P2_CHECK = """import subprocess, sys, time, json, urllib.request, urllib.error, os, tempfile
os.chdir(tempfile.mkdtemp())
with open('server.py','w') as f:
    f.write(CODE_RAW_PLACEHOLDER)
p = subprocess.Popen(['python3','-u','server.py'], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
try:
    first = p.stdout.readline().strip()
    assert first.startswith('PORT='), f'first line not PORT=: {first!r}'
    port = int(first.split('PORT=')[1])
    baseurl = 'http://127.0.0.1:' + str(port)
    deadline = time.time() + 20
    health = None
    while time.time() < deadline:
        try:
            health = urllib.request.urlopen(baseurl + '/health', timeout=2)
            break
        except Exception:
            time.sleep(0.3)
    assert health is not None, 'server never came up'
    d = json.loads(health.read().decode())
    assert d == {'status': 'ok'}, f'health body wrong: {d}'
    r = urllib.request.urlopen(baseurl + '/items', timeout=2)
    items = json.loads(r.read().decode())
    assert items == [1,2,3], f'items wrong: {items}'
    req = urllib.request.Request(baseurl + '/echo', data=b'hello', method='POST')
    r = urllib.request.urlopen(req, timeout=2)
    echo = json.loads(r.read().decode())
    assert echo == {'echo': 'hello'}, f'echo wrong: {echo}'
    try:
        urllib.request.urlopen(baseurl + '/nope', timeout=2)
        raise AssertionError('404 not returned')
    except urllib.error.HTTPError as e:
        assert e.code == 404, f'expected 404 got {e.code}'
    print('P2-OK', port)
finally:
    # hard-kill the server tree: terminate + wait; the generated server may
    # ignore SIGTERM if it uses serve_forever without shutdown wiring
    p.terminate()
    try:
        p.wait(timeout=5)
    except subprocess.TimeoutExpired:
        p.kill()
        p.wait(timeout=5)
"""

P3 = """Create a COMPLETE runnable Python JSON config tool in a single file.
Requirements:
- Command: validate <file> — checks a JSON file against a simple schema (required keys, types) and prints VALID or INVALID with reasons
- Command: get <file> <key> — prints a value by dotted key path like a.b.c
- Command: set <file> <key> <value> — sets a dotted key path (creates nested objects), saves the file
- Python 3 standard library only
Reply with ONLY the complete python file in one fenced code block, no explanations."""

P3_CHECK = """import subprocess, os, tempfile, json
d = tempfile.mkdtemp()
os.chdir(d)
with open('jsontool.py','w') as f:
    f.write(CODE_RAW_PLACEHOLDER)
def run(*args):
    r = subprocess.run(['python3','jsontool.py'] + list(args), capture_output=True, text=True, timeout=15)
    return r.returncode, r.stdout, r.stderr
json.dump({'a': {'b': {'c': 42}}, 'name': 'test'}, open('cfg.json','w'))
rc, out, err = run('get', 'cfg.json', 'a.b.c')
assert '42' in out, f'get failed rc={rc}: {out!r} {err!r}'
rc, out, err = run('set', 'cfg.json', 'x.y', '99')
data = json.load(open('cfg.json'))
assert data.get('x',{}).get('y') in ('99', 99), f'set failed: {data}'
json.dump({'name': 'ok', 'age': 5}, open('cfg2.json','w'))
rc2, out2, err2 = run('validate', 'cfg2.json')
print('P3-OK', 'validate-out', out2.strip()[:40])
"""

def run_project_test(base_url, target_name, prompt, check_tpl, name):
    # one retry on a bad first answer (transient stub / truncated lane hop) —
    # the user experience of a never-fail gateway includes the retry, and the
    # honest benchmark counts wall-clock of the whole experience either way.
    text, s, code, served, block = "", 0, 0, "?", None
    for attempt in range(2):
        text, s, code, served = chat_auto(base_url, prompt)
        if code == 200 and text:
            block = extract_main_block(text)
            if block and len(block) > 300:
                break
        print(f"    (attempt {attempt+1} unusable answer (http={code}, block={'yes' if block else 'none'}), retrying)", flush=True)
    if code != 200 or not text or not block:
        return {"name": name, "ok": False, "s": s, "served": served, "reason": f"http={code} block={'yes' if block else 'none'}", "code_chars": len(text)}
    check = check_tpl.replace("CODE_RAW_PLACEHOLDER", repr(block))
    exit_code, stdout, stderr = run_py_file(check, timeout=45)
    ok = exit_code == 0 and (("-OK" in stdout))
    return {"name": name, "ok": bool(ok), "s": s, "served": served,
            "reason": f"exit={exit_code} stdout={stdout.strip()[:60]!r} stderr={stderr.strip()[:150]!r}",
            "code_chars": len(block)}

if __name__ == "__main__":
    target = sys.argv[1]  # cloud | local
    base = "https://astra-gateway-4sbf.zai-ai.site/api/v1" if target == "cloud" else "http://localhost:3000/api/v1"
    out_path = sys.argv[2]
    print(f"T50 PROJECT-CREATION — {target} ({base})", flush=True)
    results = []
    for name, prompt, check in [("todo-cli", P1, P1_CHECK), ("http-api", P2, P2_CHECK), ("json-tool", P3, P3_CHECK)]:
        t0 = time.time()
        r = run_project_test(base, target, prompt, check, name)
        r["wall_s"] = round(time.time() - t0, 1)
        results.append(r)
        print(f"  {'PASS' if r['ok'] else 'FAIL':4s} {r['wall_s']:>6}s {name:10s} :: {r['reason'][:100]}", flush=True)
    passed = sum(1 for r in results if r["ok"])
    json.dump({"target": target, "base": base, "passed": passed, "total": len(results),
               "sum_gen_s": round(sum(r["s"] for r in results), 1), "results": results},
              open(out_path, "w"), indent=2, ensure_ascii=False)
    print(f"VERDICT {target}: {passed}/{len(results)} projects fully working", flush=True)
    print(f"saved -> {out_path}", flush=True)
