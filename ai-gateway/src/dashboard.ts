// Serves the gateway dashboard: a single self-contained HTML page with
// free-upstream-lane adding and live lane health. Keyless by design — the
// gateway runs open on the local network. Responsive (works at 375px).
export const DASHBOARD_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Never-429 Gateway</title>
<style>
  :root { --bg:#0b0f14; --card:#131a22; --line:#1f2a36; --fg:#e6edf3; --mut:#8b98a5; --acc:#3fb950; --warn:#d29922; --err:#f85149; }
  * { box-sizing:border-box; margin:0; padding:0; }
  body { background:var(--bg); color:var(--fg); font:16px/1.5 system-ui,-apple-system,sans-serif; min-height:100vh; }
  .wrap { max-width:880px; margin:0 auto; padding:clamp(12px,3vw,32px); }
  header { display:flex; flex-wrap:wrap; gap:10px; align-items:baseline; justify-content:space-between; margin-bottom:clamp(14px,3vw,28px); }
  h1 { font-size:clamp(1.15rem,3.5vw,1.6rem); }
  h1 .n429 { color:var(--acc); }
  .sub { color:var(--mut); font-size:.85rem; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:clamp(14px,3vw,22px); margin-bottom:14px; }
  .card h2 { font-size:1rem; margin-bottom:12px; color:var(--fg); }
  label { display:block; font-size:.8rem; color:var(--mut); margin:10px 0 4px; }
  input { width:100%; padding:10px 12px; background:var(--bg); color:var(--fg); border:1px solid var(--line); border-radius:8px; font-size:.95rem; }
  input:focus { outline:1px solid var(--acc); }
  button { padding:10px 16px; border:none; border-radius:8px; background:var(--acc); color:#04140a; font-weight:600; cursor:pointer; font-size:.95rem; }
  button:hover { filter:brightness(1.1); }
  .row { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
  .msg { margin-top:10px; font-size:.85rem; padding:8px 12px; border-radius:8px; display:none; word-break:break-word; }
  .msg.ok { display:block; color:var(--acc); background:rgba(63,185,80,.08); }
  .msg.err { display:block; color:var(--err); background:rgba(248,81,73,.08); }
  table { width:100%; border-collapse:collapse; font-size:.85rem; }
  th,td { text-align:left; padding:8px 6px; border-bottom:1px solid var(--line); }
  th { color:var(--mut); font-weight:500; font-size:.75rem; text-transform:uppercase; letter-spacing:.04em; }
  .pill { display:inline-block; padding:2px 8px; border-radius:99px; font-size:.72rem; }
  .pill.ok { background:rgba(63,185,80,.15); color:var(--acc); }
  .pill.warn { background:rgba(210,153,34,.15); color:var(--warn); }
  .pill.err { background:rgba(248,81,73,.15); color:var(--err); }
  code { font-family:ui-monospace,monospace; font-size:.8rem; background:var(--bg); padding:2px 6px; border-radius:6px; border:1px solid var(--line); word-break:break-all; }
  .hint { font-size:.78rem; color:var(--mut); margin-top:8px; line-height:1.6; }
  ul { list-style:none; }
  ul li { padding:6px 0; border-bottom:1px solid var(--line); font-size:.85rem; display:flex; justify-content:space-between; gap:8px; flex-wrap:wrap; }
  a { color:var(--acc); }
  @media (max-width:640px) {
    table { font-size:.75rem; }
    th,td { padding:6px 4px; }
    .wrap { padding:12px; }
  }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1>Never-<span class="n429">429</span> Gateway</h1>
      <div class="sub">rate limits get absorbed — clients only ever see 200 / 400 / 503+Retry-After · keyless</div>
    </div>
    <div class="row">
      <span class="pill ok" id="enginePill">engine: ?</span>
    </div>
  </header>

  <div class="card">
    <h2>Free upstream lanes</h2>
    <p class="hint" style="margin-bottom:8px">Paste any free API key — it is live-probed, then auto-becomes a lane the engine paces and fails over across. Recognized: <code>gsk_…</code> Groq, <code>ghp_…/github_pat_…</code> GitHub Models, <code>AIza…</code> Gemini, <code>sk-or-v1-…</code> OpenRouter, other opaque tokens → Pollinations.</p>
    <form onsubmit="addUpstream(event)">
      <label>Upstream API key</label><input id="upKey" placeholder="gsk_… / AIza… / ghp_… / sk-or-v1-…" required>
      <label>Label (optional)</label><input id="upLabel" placeholder="my groq key">
      <div class="row" style="margin-top:14px"><button type="submit">Add lane</button></div>
    </form>
    <div class="msg" id="upMsg"></div>
    <ul id="upList"></ul>
    <p class="hint">Env vars work too: <code>GROQ_API_KEY</code>, <code>GITHUB_TOKEN</code>, <code>GEMINI_API_KEY</code>, <code>OPENROUTER_API_KEY</code>, <code>POLLINATIONS_TOKEN</code>. Keys are stored hashed, never in plaintext. Pasted keys are live for this boot; for persistence across restarts set the env var or re-paste after boot.</p>
  </div>

  <div class="card">
    <h2>Lane health</h2>
    <div style="overflow-x:auto">
      <table id="laneTable"><thead><tr><th>Lane</th><th>Status</th><th>Cooling</th><th>Consecutive fails</th><th>In flight</th></tr></thead><tbody></tbody></table>
    </div>
    <div class="hint">Refreshes every 5s from <code>/health</code>.</div>
  </div>

  <div class="card">
    <h2>Throughput (v4.2)</h2>
    <div style="overflow-x:auto">
      <table id="metricsTable"><tbody><tr><td colspan="2" class="hint">set the operator key below to load live metrics…</td></tr></tbody></table>
    </div>
    <label>Operator key (from <code>audit-key.txt</code> — required for <code>/api/v1/metrics</code>)</label>
    <input id="opKey" type="password" placeholder="sk-play-…">
    <div class="hint">p50/p95 latency, tok/s, time-to-first-token, races won and per-lane served counts. Stored in this browser only; nothing leaves this page except the Authorization header.</div>
  </div>

  <div class="card">
    <h2>Model picker — full spec sheet (v4.4)</h2>
    <p class="hint" style="margin-bottom:8px">Select any advertised model → its complete sheet: modalities (text / see / watch / listen / speak), context window, <b>live tok/s</b> (rolling ring, read at request time; honest floor = the cadence-parked worst case), benchmarks, and the honest <b>matched real-world model class</b>. Numbers are live-measured or labeled unknown — never invented.</p>
    <label>Model id</label>
    <input id="sheetModel" list="sheetModels" placeholder="gpt-6.3-astra">
    <datalist id="sheetModels"></datalist>
    <div class="row" style="margin-top:14px">
      <button type="button" onclick="loadSheet()">Show spec sheet</button>
      <button type="button" id="benchBtn" onclick="runBench()">Run live micro-bench</button>
      <button type="button" onclick="loadCompare()" style="background:var(--mut)">Which model is each like? (compare all)</button>
    </div>
    <label>Operator key (required for both)</label>
    <input id="sheetKey" type="password" placeholder="sk-play-…">
    <div class="msg" id="sheetMsg"></div>
    <div id="sheetBody" style="margin-top:10px"></div>
  </div>

  <div class="card">
    <h2>How to use with OpenCode</h2>
    <p class="hint" style="line-height:1.7">
      Point <code>baseURL</code> at <code>http://&lt;this-machine&gt;:3000/api/v1</code> — no key needed (keyless mode).
      Pick any advertised model, e.g. <code>gpt-6.3-astra</code>. The engine queues, backs off, and fails over so the client never sees 429/402.
      Optional: send <code>x-patience-ms: 60000</code> to raise/lower how long a request may be parked (<code>0</code> = fail fast).
      If you exposed this port beyond localhost, set <code>GATEWAY_KEY=&lt;your-key&gt;</code> before boot to require it as a Bearer token.
    </p>
  </div>
</div>
<script>
'use strict';
function $(id){ return document.getElementById(id); }
function showMsg(id, text, ok){ const el=$(id); el.textContent=text; el.className='msg '+(ok?'ok':'err'); }
async function api(path, body){
  const res = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type':'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(()=>({}));
  return { status: res.status, data };
}
async function addUpstream(e){
  e.preventDefault();
  const r = await api('/admin/lanes', { key: $('upKey').value, label: $('upLabel').value });
  if (r.status===200) { showMsg('upMsg', r.data.message, true); $('upKey').value=''; $('upLabel').value=''; refreshUpstreams(); refreshHealth(); }
  else showMsg('upMsg', r.data.error||'failed', false);
}
async function refreshUpstreams(){
  const r = await api('/admin/lanes');
  if (r.status!==200) return;
  const ul = $('upList');
  ul.innerHTML = (r.data.lanes||[]).map(l => '<li><span>' + l.provider + ' — ' + l.label + '</span><span class="pill ' + (l.live ? 'ok' : 'warn') + '">' + (l.live ? 'live' : 'saved') + '</span></li>').join('');
}
async function refreshHealth(){
  try {
    const r = await fetch('/health'); const h = await r.json();
    $('enginePill').textContent = 'engine: ' + h.status + ' (' + (h.engine.lanes||[]).length + ' lanes, racing ' + (h.engine.racing?'on':'off') + ')';
    const tb = $('laneTable').querySelector('tbody');
    tb.innerHTML = (h.engine.lanes||[]).map(l => {
      const st = l.cooling>0 ? ['warn','cooling '+Math.ceil(l.cooling/1000)+'s'] : (l.consecutiveFailures>0 ? ['err', l.consecutiveFailures+' fails'] : ['ok','ready']);
      return '<tr><td>' + l.name + '</td><td><span class="pill ' + st[0] + '">' + st[1] + '</span></td><td>' + (l.cooling>0? Math.ceil(l.cooling/1000)+'s':'—') + '</td><td>' + l.consecutiveFailures + '</td><td>' + l.laneInFlight + '</td></tr>';
    }).join('');
  } catch(e) { $('enginePill').textContent = 'engine: down'; }
}
async function refreshMetrics(){
  const k = $('opKey').value.trim(); if (!k) return;
  try {
    const r = await fetch('/api/v1/metrics', { headers: { Authorization: 'Bearer ' + k } });
    if (!r.ok) { $('metricsTable').querySelector('tbody').innerHTML = '<tr><td colspan="2" class="hint">metrics: HTTP ' + r.status + ' (wrong key?)</td></tr>'; return; }
    const m = await r.json();
    const t = m.throughput, fmt = (v,u) => v===null||v===undefined ? '—' : v + ' ' + u;
    $('metricsTable').querySelector('tbody').innerHTML = [
      ['requests / streams / errors', m.requests + ' / ' + m.streams + ' / ' + m.errors],
      ['served', m.served],
      ['latency p50 / p95', fmt(t.latency_ms.p50, 'ms') + ' / ' + fmt(t.latency_ms.p95, 'ms')],
      ['tok/s p50 / p95 / mean', fmt(t.tok_per_sec.p50, '') + ' / ' + fmt(t.tok_per_sec.p95, '') + ' / ' + fmt(t.tok_per_sec.mean, '')],
      ['time-to-first-token p50 / p95', fmt(t.ttft_ms.p50, 'ms') + ' / ' + fmt(t.ttft_ms.p95, 'ms')],
      ['races won (patience saved)', m.engine.races_won + ' (' + Math.round((m.engine.races_saved_ms||0)/1000) + 's saved)'],
      ['interventions', Object.entries(m.interventions||{}).map(([k2,v]) => k2 + '×' + v).join(', ') || 'none yet'],
    ].map(row => '<tr><th style="width:44%">' + row[0] + '</th><td>' + row[1] + '</td></tr>').join('');
  } catch(e) { /* metrics are best-effort */ }
}
async function loadSheet(){
  const k = $('sheetKey').value.trim();
  const m = $('sheetModel').value.trim();
  if (!k || !m) { showMsg('sheetMsg', 'model id + operator key required', false); return; }
  showMsg('sheetMsg', 'loading…', true);
  try {
    const r = await fetch('/api/v1/models/' + encodeURIComponent(m), { headers: { Authorization: 'Bearer ' + k } });
    const d = await r.json();
    if (!r.ok) { showMsg('sheetMsg', d.error?.message || ('HTTP ' + r.status), false); return; }
    showMsg('sheetMsg', '', true);
    const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
    const pill = (s) => s === 'live-free' ? 'ok' : (s === 'local-free' ? 'ok' : (s === 'adapter' ? 'warn' : 'err'));
    let h = '<div style="overflow-x:auto"><table><tbody>';
    h += '<tr><th>' + esc(d.label) + '</th><td><span class="pill ok">' + esc(d.id) + '</span></td></tr>';
    h += '<tr><th>Matched class</th><td><b>' + esc(d.matchedClass.verdict) + '</b><div class="hint">' + esc(d.matchedClass.reasoning) + '</div></td></tr>';
    h += '<tr><th>Context window</th><td>' + d.contextWindow.tokens.toLocaleString() + ' tok — <span class="hint">' + esc(d.contextWindow.source) + '</span></td></tr>';
    // throughput: LIVE rolling ring + measured t79 range + the honest floor
    const tp = d.throughput;
    const liveTxt = tp.live && tp.live.mean !== null && tp.live.mean !== undefined
      ? 'live now: p50 ' + tp.live.p50 + ' / p95 ' + tp.live.p95 + ' / mean ' + tp.live.mean + ' tok/s'
      : 'live now: no calls yet this boot (null)';
    const rangeTxt = tp.measuredRange ? 'measured range: ' + tp.measuredRange.low + '–' + tp.measuredRange.high + ' tok/s' : '';
    const floorTxt = tp.floor && tp.floor.tokSec ? 'floor: ' + tp.floor.tokSec + ' tok/s — ' + tp.floor.cause : '';
    h += '<tr><th>Throughput</th><td><b>' + liveTxt + '</b><div class="hint">' + esc(rangeTxt) + ' (' + esc(tp.measuredRange?.basis || '') + ')</div>' + (floorTxt ? '<div class="hint">' + esc(floorTxt) + '</div>' : '') + '</td></tr>';
    h += '<tr><th>Price</th><td>$' + d.price.input + ' in / $' + d.price.output + ' out — <span class="hint">' + esc(d.price.note) + '</span></td></tr>';
    h += '<tr><th>Modalities</th><td><ul style="width:100%">' + d.modalities.map((x) => '<li><span>' + esc(x.capability) + '<div class="hint">' + esc(x.how) + '</div></span><span class="pill ' + pill(x.status) + '">' + esc(x.status) + '</span></li>').join('') + '</ul></td></tr>';
    h += '<tr><th>Benchmarks</th><td><ul style="width:100%">' + d.benchmarks.map((b) => '<li><span>' + esc(b.name) + ': ' + esc(b.score) + '</span><span class="pill ' + (b.kind === 'measured' ? 'ok' : 'warn') + '">' + esc(b.kind) + '</span></li>').join('') + '</ul></td></tr>';
    h += '<tr><th>Honesty</th><td class="hint">' + esc(d.honesty) + '</td></tr>';
    h += '</tbody></table></div>';
    $('sheetBody').innerHTML = h;
  } catch (e) { showMsg('sheetMsg', String(e), false); }
}
async function runBench(){
  const k = $('sheetKey').value.trim();
  const m = $('sheetModel').value.trim();
  if (!k || !m) { showMsg('sheetMsg', 'model id + operator key required', false); return; }
  showMsg('sheetMsg', 'running live bench (real upstream calls, can take a minute)…', true);
  $('benchBtn').disabled = true;
  try {
    const r = await fetch('/api/v1/models/' + encodeURIComponent(m) + '/bench', { headers: { Authorization: 'Bearer ' + k } });
    const d = await r.json();
    if (!r.ok) { showMsg('sheetMsg', d.error?.message || ('HTTP ' + r.status), false); return; }
    showMsg('sheetMsg', 'bench complete — ' + new Date(d.ranAt).toLocaleTimeString(), true);
    let h = '<div style="overflow-x:auto"><table><thead><tr><th>Bench row</th><th>ms</th><th>Result</th></tr></thead><tbody>';
    h += d.rows.map((row) => '<tr><td>' + esc2(row.name) + '</td><td>' + row.ms + '</td><td>' + esc2(row.result) + '</td></tr>').join('');
    h += '</tbody></table></div>';
    $('sheetBody').innerHTML = h;
  } catch (e) { showMsg('sheetMsg', String(e), false); }
  $('benchBtn').disabled = false;
}
async function loadCompare(){
  const k = $('sheetKey').value.trim();
  if (!k) { showMsg('sheetMsg', 'operator key required', false); return; }
  showMsg('sheetMsg', 'loading compare table…', true);
  try {
    const r = await fetch('/api/v1/models/compare', { headers: { Authorization: 'Bearer ' + k } });
    const d = await r.json();
    if (!r.ok) { showMsg('sheetMsg', d.error?.message || ('HTTP ' + r.status), false); return; }
    showMsg('sheetMsg', d.basis || '', true);
    let h = '<div style="overflow-x:auto"><table><thead><tr><th>Model</th><th>tok/s</th><th>Price</th><th>Matched class</th><th>Real-world peer</th></tr></thead><tbody>';
    h += d.table.map((row) => '<tr><td><code>' + esc2(row.id) + '</code></td><td>' + esc2(String(row.tokSec)) + '</td><td>' + esc2(row.price) + '</td><td>' + esc2(row.matchedClass).slice(0, 80) + '</td><td>' + esc2(row.realWorldPeer) + '</td></tr>').join('');
    h += '</tbody></table></div><p class="hint">' + esc2(d.question) + ' — ' + esc2(d.basis) + '</p>';
    $('sheetBody').innerHTML = h;
  } catch (e) { showMsg('sheetMsg', String(e), false); }
}
function esc2(s){ return String(s).replace(/[&<>"]/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])); }

(async function boot(){
  refreshUpstreams(); refreshHealth(); setInterval(refreshHealth, 5000);
  setInterval(refreshMetrics, 5000);
  $('opKey').addEventListener('change', refreshMetrics);
  // populate the model picker datalist from /v1/models (unauthed request
  // gets 401 → try with the sheet key when the user types it; best-effort)
  try {
    const r = await fetch('/api/v1/models');
    if (r.ok) {
      const d = await r.json();
      $('sheetModels').innerHTML = d.data.map((m) => '<option value="' + m.id + '">').join('');
    }
  } catch (e) { /* best-effort only */ }
  $('sheetKey').addEventListener('change', async () => {
    try {
      const r = await fetch('/api/v1/models', { headers: { Authorization: 'Bearer ' + $('sheetKey').value.trim() } });
      if (r.ok) {
        const d = await r.json();
        $('sheetModels').innerHTML = d.data.map((m) => '<option value="' + m.id + '">').join('');
        if (!$('sheetModel').value && d.data.length) $('sheetModel').value = 'gpt-6.3-astra';
      }
    } catch (e) { /* best-effort only */ }
  });
})();
</script>
</body>
</html>`
