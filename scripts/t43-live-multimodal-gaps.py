import os
#!/usr/bin/env python3
"""t43 live multimodal gap probe — fires the 4 untested surfaces on the public
gateway (audio input, video input, tools, stream) and prints the honest results."""
import json, urllib.request, time, sys

BASE = "https://astra-gateway-4sbf.zai-ai.site/api/v1"
KEY = GW_KEY

def post(path, body, timeout=150):
    req = urllib.request.Request(
        BASE + path,
        data=json.dumps(body).encode(),
        headers={"Authorization": "Bearer " + KEY, "Content-Type": "application/json"},
        method="POST",
    )
    t0 = time.time()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read().decode(), dict(r.headers), time.time() - t0
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode(), dict(e.headers), time.time() - t0
    except Exception as e:
        return 0, str(e), {}, time.time() - t0

wav_b64 = open("/tmp/wav.b64").read().strip()
vid_b64 = open("/tmp/vid.b64").read().strip()

def report(name, status, body, headers, dt):
    info = ""
    try:
        j = json.loads(body)
        ch = j.get("choices", [{}])[0]
        content = str(ch.get("message", {}).get("content", ""))[:160]
        info = f"content={content!r}"
        for h in ("x-audio-input", "x-video-input", "x-served-model"):
            if h in {k.lower() for k in headers}:
                info += f" | {h}={headers.get(h, headers.get(h.title(), ''))!r}"
    except Exception:
        info = body[:200]
    print(f"[{name}] HTTP {status} {dt:.1f}s {info}")
    return status

# 1. audio input on astra
s1 = report("audio-input", *post("/chat/completions", {
    "model": "gpt-6.3-astra",
    "messages": [{"role": "user", "content": [
        {"type": "text", "text": "Listen to the attached audio and tell me: what kind of sound is this? Answer in max 15 words."},
        {"type": "input_audio", "input_audio": {"data": wav_b64, "format": "wav"}},
    ]}],
    "max_tokens": 60,
}))
time.sleep(8)

# 2. video input on astra
s2 = report("video-input", *post("/chat/completions", {
    "model": "gpt-6.3-astra",
    "messages": [{"role": "user", "content": [
        {"type": "text", "text": "Watch the attached video. What color sequence do the frames show? Answer in max 20 words."},
        {"type": "input_video", "video_url": {"url": "data:video/mp4;base64," + vid_b64}},
    ]}],
    "max_tokens": 60,
}))
time.sleep(8)

# 3. tools on astra
s3 = report("tools", *post("/chat/completions", {
    "model": "gpt-6.3-astra",
    "messages": [{"role": "user", "content": "What is the weather in Paris? Use the tool."}],
    "tools": [{"type": "function", "function": {"name": "get_weather", "description": "Get current weather",
        "parameters": {"type": "object", "properties": {"city": {"type": "string"}}, "required": ["city"]}}}],
    "tool_choice": "auto",
    "max_tokens": 200,
}))
time.sleep(8)

# 4. stream on astra
st = post("/chat/completions", {
    "model": "gpt-6.3-astra", "stream": True,
    "messages": [{"role": "user", "content": "Count 1 to 5 with commas."}], "max_tokens": 40,
})
status4, body4, headers4, dt4 = st
first_chunk_t = None
content_acc = ""
if status4 == 200:
    for line in body4.split("\n"):
        if line.startswith("data: ") and first_chunk_t is None and "[DONE]" not in line:
            first_chunk_t = "seen"
        if line.startswith("data: ") and "[DONE]" not in line:
            try:
                j = json.loads(line[6:])
                d = j.get("choices", [{}])[0].get("delta", {}).get("content")
                if d: content_acc += d
            except Exception:
                pass
print(f"[stream] HTTP {status4} {dt4:.1f}s content={content_acc[:100]!r}")
print("SUMMARY:", {"audio": s1, "video": s2, "tools": s3, "stream": status4})
