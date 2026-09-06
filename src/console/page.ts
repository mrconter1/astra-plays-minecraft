/** The control panel page: one file, no build step, no framework. */
export function consolePage(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Astra control panel</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: #f5f5f2; --panel: #fff; --ink: #1a1a18; --muted: #6b6b64;
    --line: #e2e2dc; --accent: #3f7d3f; --accent-ink: #fff;
    --warn: #a8501f; --live: #2f7d31;
    --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #16171a; --panel: #1e2024; --ink: #e8e8e4; --muted: #9a9a92;
      --line: #2d3037; --accent: #5f9f5f; --accent-ink: #f2fff2;
      --warn: #e0975f; --live: #7fbf7f;
    }
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--ink);
         font: 14px/1.55 system-ui, -apple-system, Segoe UI, sans-serif; }

  header { display: flex; align-items: center; gap: 14px; flex-wrap: wrap;
           padding: 13px 22px; background: var(--panel); border-bottom: 1px solid var(--line);
           position: sticky; top: 0; z-index: 10; }
  header h1 { margin: 0; font-size: 15px; font-weight: 650; letter-spacing: -0.01em; }
  .pill { font: 11.5px var(--mono); padding: 3px 9px; border-radius: 999px;
          border: 1px solid var(--line); color: var(--muted); white-space: nowrap; }
  .pill.on { color: var(--accent-ink); background: var(--accent); border-color: var(--accent); }
  .spacer { flex: 1; }

  main { max-width: 1180px; margin: 0 auto; padding: 20px 22px 60px;
         display: grid; grid-template-columns: minmax(0, 1fr) minmax(330px, 400px); gap: 20px; align-items: start; }
  @media (max-width: 940px) { main { grid-template-columns: 1fr; } }

  .card { background: var(--panel); border: 1px solid var(--line); border-radius: 10px;
          padding: 16px 18px; margin-bottom: 18px; }
  .card h2 { margin: 0 0 12px; font-size: 11px; text-transform: uppercase;
             letter-spacing: 0.07em; color: var(--muted); font-weight: 650; }

  label { display: block; font-size: 12.5px; color: var(--muted); margin: 11px 0 4px; }
  input, select, textarea, button {
    font: inherit; border-radius: 7px; border: 1px solid var(--line);
    background: var(--bg); color: var(--ink); padding: 7px 10px;
  }
  input, select, textarea { width: 100%; }
  textarea { resize: vertical; min-height: 62px; }
  button { cursor: pointer; padding: 7px 13px; font-size: 13px; background: var(--panel); }
  button:hover:not(:disabled) { border-color: var(--muted); }
  button:disabled { opacity: 0.45; cursor: not-allowed; }
  button.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); font-weight: 600; }
  button.danger { color: var(--warn); border-color: var(--warn); }
  .btnrow { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 13px; }
  .hint { font-size: 12px; color: var(--muted); margin: 7px 0 0; }

  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th { text-align: left; font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em;
       color: var(--muted); font-weight: 600; padding: 0 8px 7px 0; }
  td { padding: 8px 8px 8px 0; border-top: 1px solid var(--line); vertical-align: top; }
  tr.run { cursor: pointer; }
  tr.run:hover td { background: rgba(127,127,127,0.07); }
  tr.run.sel td { background: rgba(63,125,63,0.12); }
  .id { font: 12px var(--mono); }
  .goal { color: var(--muted); font-size: 12.5px; }
  .num { font: 12.5px var(--mono); text-align: right; white-space: nowrap; }
  .tag { font: 10.5px var(--mono); border: 1px solid var(--line); border-radius: 4px;
         padding: 1px 5px; color: var(--muted); }

  pre.log { margin: 0; max-height: 340px; overflow: auto; font: 11.5px/1.5 var(--mono);
            background: var(--bg); border: 1px solid var(--line); border-radius: 7px;
            padding: 10px 12px; white-space: pre-wrap; word-break: break-word; }
  .tabs { display: flex; gap: 5px; margin-bottom: 10px; flex-wrap: wrap; }
  .tabs button { font-size: 12px; padding: 4px 10px; }
  .tabs button.on { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); }

  .dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%;
         background: var(--muted); margin-right: 6px; vertical-align: middle; }
  .dot.live { background: var(--live); box-shadow: 0 0 0 3px rgba(63,125,63,0.2); }

  #toast { position: fixed; right: 18px; bottom: 18px; background: var(--panel);
           border: 1px solid var(--line); border-left: 3px solid var(--accent);
           border-radius: 8px; padding: 11px 15px; max-width: 380px; font-size: 13px;
           box-shadow: 0 6px 24px rgba(0,0,0,0.18); display: none; }
  #toast.bad { border-left-color: var(--warn); color: var(--warn); }

  .turnlist { max-height: 400px; overflow: auto; }
  .turnlist .t { border-top: 1px solid var(--line); padding: 9px 0; }
  .turnlist .t:first-child { border-top: 0; }
  .turnlist .n { font: 11px var(--mono); color: var(--muted); }
  .turnlist .a { font: 12px var(--mono); color: var(--accent); word-break: break-word; }
  .turnlist .r { font-size: 12.5px; color: var(--muted); }
  .turnlist .r.bad { color: var(--warn); }

  .liveframe { position: relative; width: 100%; aspect-ratio: 3 / 2;
               background: #0a0c0f; border: 1px solid var(--line); border-radius: 7px; overflow: hidden; }
  .liveframe iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; }
</style>
</head>
<body>

<header>
  <h1>Astra control panel</h1>
  <span class="pill" id="p-server">server</span>
  <span class="pill" id="p-play">run</span>
  <span class="pill" id="p-replay">replay</span>
  <span class="spacer"></span>
  <span class="pill" id="p-world">world</span>
</header>

<main>
  <div>
    <div class="card">
      <h2>Runs</h2>
      <table>
        <thead><tr>
          <th>Run</th><th>Goal</th><th class="num">Turns</th><th class="num">Cost</th><th></th>
        </tr></thead>
        <tbody id="runs"><tr><td colspan="5" class="goal">Loading...</td></tr></tbody>
      </table>
      <p class="hint" id="runs-hint"></p>
    </div>

    <div class="card" id="detail-card" hidden>
      <h2>Run detail - <span id="detail-id" class="id"></span></h2>
      <div class="btnrow">
        <button id="b-replay-game">Replay in Minecraft</button>
        <button id="b-replay-web">Replay in browser</button>
        <button id="b-slideshow">Build slideshow</button>
        <button class="danger" id="b-replay-stop">Stop replays</button>
      </div>
      <p class="hint" id="detail-note"></p>
      <div id="detail-notes"></div>
      <div class="turnlist" id="detail-turns"></div>
    </div>

    <div class="card" id="live-card" hidden>
      <h2>Live view</h2>
      <div class="liveframe"><iframe id="live" title="live first-person view"></iframe></div>
      <p class="hint" id="live-hint"></p>
    </div>

    <div class="card">
      <h2>Output</h2>
      <div class="tabs" id="logtabs"></div>
      <pre class="log" id="log">Nothing yet.</pre>
    </div>
  </div>

  <div>
    <div class="card">
      <h2>Minecraft server</h2>
      <p class="hint" id="server-line"><span class="dot"></span>stopped</p>
      <div class="btnrow">
        <button class="primary" id="b-server-start">Start server</button>
        <button class="danger" id="b-server-stop">Stop</button>
      </div>
      <p class="hint">Join <code>localhost</code> with a <span id="mcver">1.21.4</span> client to watch live.
      Use any name except <code>Astra</code>.</p>
    </div>

    <div class="card">
      <h2>World</h2>
      <p class="hint" id="world-line"></p>
      <label for="seed">Seed for the next world (blank = random)</label>
      <input id="seed" placeholder="e.g. 12345 or anything">
      <div class="btnrow">
        <button id="b-new-world">New world</button>
      </div>
      <p class="hint">The current world is renamed, not deleted. Stop the server first.</p>
      <div id="archived"></div>
    </div>

    <div class="card">
      <h2>New run</h2>
      <label for="goal">Goal for Astra</label>
      <textarea id="goal" placeholder="survive the first night"></textarea>
      <label for="turns">Stop after this many turns (0 = until you stop it)</label>
      <input id="turns" type="number" min="0" value="10">
      <label for="resume">Or continue an existing run</label>
      <select id="resume"><option value="">start a new run</option></select>
      <div class="btnrow">
        <button class="primary" id="b-play-start">Start run</button>
        <button class="danger" id="b-play-stop">Stop run</button>
      </div>
      <p class="hint" id="play-hint"></p>
    </div>

    <div class="card">
      <h2>Cockpit</h2>
      <p class="hint">
        The live view, close up. Give it a goal and watch it play, or take the controls
        yourself: click to aim, hold W and Space together to jump a step. No cost until
        you give it a goal.
      </p>
      <div class="btnrow">
        <button class="primary" id="b-manual-start">Open cockpit</button>
        <button class="danger" id="b-manual-stop">Stop</button>
      </div>
      <p class="hint" id="manual-hint"></p>
    </div>
  </div>
</main>

<div id="toast"></div>

<script src="/socket.io/socket.io.js"></script>
<script>
(function () {
  const $ = (id) => document.getElementById(id);
  const socket = io();
  let STATE = null;
  let selected = null;
  let logTab = 'server';
  let wasRunning = {};
  const FAIL = /^(could not|cannot|failed|barely moved|no |there is no|you have no|nothing )/i;

  const esc = (s) => String(s == null ? '' : s)
    .replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function toast(msg, bad) {
    const t = $('toast');
    t.textContent = msg;
    t.className = bad ? 'bad' : '';
    t.style.display = 'block';
    clearTimeout(t._h);
    t._h = setTimeout(() => { t.style.display = 'none'; }, 6000);
  }

  async function act(action, extra) {
    const body = Object.assign({ action }, extra || {});
    try {
      const r = await fetch('/api/action', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const j = await r.json();
      if (!j.ok) { toast(j.error || 'failed', true); return null; }
      return j;
    } catch (e) { toast(String(e), true); return null; }
  }

  // ---------------------------------------------------------------- rendering

  function proc(id) {
    return (STATE.processes || []).find((p) => p.id === id) || { running: false };
  }

  function render() {
    if (!STATE) return;

    // A process that dies on its own is the failure mode worth shouting about:
    // a server that failed to start looks identical to one that was never
    // started unless you happen to have its log tab open.
    for (const p of STATE.processes) {
      if (wasRunning[p.id] && !p.running) {
        const how = p.exitCode === 0 || p.exitCode === null ? 'stopped' : 'failed (exit ' + p.exitCode + ')';
        toast(p.id + ' ' + how + '. Check its Output tab.', p.exitCode !== 0 && p.exitCode !== null);
      }
      wasRunning[p.id] = p.running;
    }

    const s = proc('server'), p = proc('play');
    const rg = proc('replay-ghost'), rs = proc('replay-server'), rw = proc('replay-web');

    setPill('p-server', s.running, 'server ' + (s.running ? 'up' : 'down'));
    setPill('p-play', p.running, p.running ? 'run active' : 'no run');
    const anyReplay = rg.running || rs.running || rw.running;
    setPill('p-replay', anyReplay, anyReplay ? 'replay live' : 'replay idle');
    setPill('p-world', false, 'world: ' + (STATE.world.exists ? STATE.world.levelName : 'not generated'));

    $('server-line').innerHTML = '<span class="dot' + (s.running ? ' live' : '') + '"></span>' +
      (s.running ? 'running, pid ' + s.pid : 'stopped') +
      (STATE.installed ? '' : ' &mdash; not installed yet');
    $('b-server-start').disabled = s.running;
    $('b-server-stop').disabled = !s.running;
    $('mcver').textContent = STATE.defaults.version;

    $('world-line').textContent = STATE.world.exists
      ? 'Current: ' + STATE.world.levelName + (STATE.world.seed ? ' (seed ' + STATE.world.seed + ')' : '')
      : 'No world yet; it is generated when the server first starts.';
    $('b-new-world').disabled = s.running;

    $('archived').innerHTML = (STATE.world.archived || []).length
      ? '<p class="hint">Retired worlds: ' + STATE.world.archived.map((a) =>
          '<span class="tag">' + esc(a.replace('world.retired-', '')) + '</span>').join(' ') + '</p>'
      : '';

    // A model run and a manual session both join as Astra, so only one at a time.
    const manual = proc('manual');
    $('b-play-start').disabled = p.running || manual.running || !s.running;
    $('b-play-stop').disabled = !p.running;
    $('play-hint').textContent = p.running
      ? 'Running: ' + p.detail
      : manual.running
        ? 'A manual session has the controls. Stop it first.'
        : s.running ? 'Model: ' + STATE.defaults.model : 'Start the Minecraft server first.';

    $('b-manual-start').disabled = manual.running || p.running || !s.running;
    $('b-manual-stop').disabled = !manual.running;
    $('manual-hint').textContent = manual.running
      ? 'Cockpit at http://127.0.0.1:' + STATE.ports.cockpit
      : p.running ? 'Stop the model run first.' : s.running ? '' : 'Start the Minecraft server first.';

    // Both a model run and a manual session serve the same live render, so the
    // one card covers watching and driving.
    const driving = p.running || manual.running;
    $('live-card').hidden = !driving;
    if (driving) {
      const url = 'http://' + location.hostname + ':' + STATE.ports.viewer + '/';
      if ($('live').src !== url) $('live').src = url;
      // The embedded scene needs to receive chunks and build meshes before it
      // shows anything but black, which takes a good ten seconds. Saying so
      // beats leaving a black rectangle with no explanation.
      $('live-hint').innerHTML = '<span id="warm">Warming up the renderer, this takes a few seconds. </span>' + (manual.running
        ? 'Cockpit session live. <a href="http://127.0.0.1:' + STATE.ports.cockpit + '" target="_blank">Open it</a> to give it a goal or take the controls.'
        : 'Astra is playing. This is the same render the harness screenshots each turn.');
      // Drop the warm-up note once it has plausibly finished.
      setTimeout(() => { const w = $('warm'); if (w) w.remove(); }, 15000);
    } else if ($('live').src) {
      $('live').removeAttribute('src');
    }

    renderRuns();
    renderTabs();
  }

  function setPill(id, on, text) {
    const el = $(id);
    el.textContent = text;
    el.className = 'pill' + (on ? ' on' : '');
  }

  function renderRuns() {
    const runs = STATE.runs || [];
    const playing = proc('play');

    $('runs').innerHTML = runs.length === 0
      ? '<tr><td colspan="5" class="goal">No runs yet. Start one on the right.</td></tr>'
      : runs.map((r) => {
          // The newest run is the live one whenever a run process is up.
          const live = playing.running && r.id === runs[0].id;
          return '<tr class="run' + (selected === r.id ? ' sel' : '') + '" data-id="' + esc(r.id) + '">' +
            '<td class="id">' + (live ? '<span class="dot live"></span>' : '') + esc(r.id) + '</td>' +
            '<td class="goal">' + esc((r.goal || '-').slice(0, 70)) + '</td>' +
            '<td class="num">' + r.turns + '</td>' +
            '<td class="num">$' + (r.cost || 0).toFixed(3) + '</td>' +
            '<td>' + (r.replayable ? '<span class="tag">replayable</span>' : '') + '</td>' +
            '</tr>';
        }).join('');

    for (const tr of $('runs').querySelectorAll('tr.run')) {
      tr.onclick = () => selectRun(tr.dataset.id);
    }

    const sel = $('resume');
    const keep = sel.value;
    sel.innerHTML = '<option value="">start a new run</option>' +
      runs.map((r) => '<option value="' + esc(r.id) + '">' + esc(r.id) + ' (' + r.turns + ' turns)</option>').join('');
    sel.value = keep;

    $('runs-hint').textContent = runs.length
      ? runs.length + ' run(s). Click one for detail and replay.'
      : '';
  }

  function renderTabs() {
    const ids = ['server', 'play', 'replay-server', 'replay-ghost', 'replay-web'];
    $('logtabs').innerHTML = ids.map((id) => {
      const p = proc(id);
      return '<button data-tab="' + id + '" class="' + (logTab === id ? 'on' : '') + '">' +
        (p.running ? '&#9679; ' : '') + id + '</button>';
    }).join('');
    for (const b of $('logtabs').querySelectorAll('button')) {
      b.onclick = () => { logTab = b.dataset.tab; renderTabs(); loadLog(); };
    }
  }

  async function loadLog() {
    const r = await fetch('/api/logs/' + logTab);
    const j = await r.json();
    const el = $('log');
    el.textContent = (j.lines || []).join('\\n') || 'Nothing yet.';
    el.scrollTop = el.scrollHeight;
  }

  async function selectRun(id) {
    selected = id;
    renderRuns();
    const r = await fetch('/api/run/' + id);
    if (!r.ok) return;
    const d = await r.json();

    $('detail-card').hidden = false;
    $('detail-id').textContent = d.id;
    $('detail-note').textContent =
      d.turns + ' turns, $' + (d.cost || 0).toFixed(4) + ', ' + d.shots + ' frames' +
      (d.endedBecause ? ' - ended: ' + d.endedBecause : '') +
      (d.replayable ? '' : ' - no world snapshot, so it cannot be replayed in Minecraft');
    $('b-replay-game').disabled = !d.replayable;
    $('b-replay-web').disabled = !d.hasTrack;

    $('detail-notes').innerHTML = (d.noteList || []).length
      ? '<p class="hint"><b>Notes it kept:</b></p><ul class="hint">' +
        d.noteList.map((n) => '<li>' + esc(n) + '</li>').join('') + '</ul>'
      : '';

    $('detail-turns').innerHTML = (d.turnList || []).slice().reverse().map((t) =>
      '<div class="t"><div class="n">turn ' + t.turn + '</div>' +
      '<div>' + esc(t.thought || '(no reasoning)') + '</div>' +
      '<div class="a">' + esc(t.action) + '(' + esc(JSON.stringify(t.args || {})) + ')</div>' +
      '<div class="r' + (FAIL.test(t.result || '') ? ' bad' : '') + '">' + esc(t.result) + '</div></div>'
    ).join('');
  }

  // ----------------------------------------------------------------- controls

  $('b-server-start').onclick = () => act('server-start');
  $('b-server-stop').onclick = () => act('server-stop');
  $('b-new-world').onclick = async () => {
    const r = await act('new-world', { seed: $('seed').value });
    if (r) toast(r.archived ? 'Old world retired as ' + r.archived + '. Start the server to generate the new one.'
                            : 'Seed set. Start the server to generate the world.');
  };
  $('b-play-start').onclick = async () => {
    const r = await act('play-start', {
      goal: $('goal').value, turns: Number($('turns').value || 0), resume: $('resume').value,
    });
    if (r) { logTab = 'play'; renderTabs(); loadLog(); toast('Run started.'); }
  };
  $('b-play-stop').onclick = async () => {
    toast('Stopping after the turn in flight...');
    if (await act('play-stop')) toast('Run stopped.');
  };
  $('b-manual-start').onclick = async () => {
    toast('Starting a manual session...');
    const r = await act('manual-start');
    if (r && r.url) { toast('Cockpit ready.'); window.open(r.url, '_blank'); }
  };
  $('b-manual-stop').onclick = async () => { if (await act('manual-stop')) toast('Manual session stopped.'); };

  $('b-replay-game').onclick = async () => {
    if (!selected) return;
    toast('Starting the replay server, this takes a few seconds...');
    const r = await act('replay-game', { run: selected });
    if (r) { logTab = 'replay-ghost'; renderTabs(); loadLog();
             toast('Ghost running. Join localhost:25566 to watch.'); }
  };
  $('b-replay-web').onclick = async () => {
    if (!selected) return;
    const r = await act('replay-web', { run: selected });
    if (r && r.url) { toast('Opening the browser replay...'); window.open(r.url, '_blank'); }
  };
  $('b-slideshow').onclick = async () => {
    if (!selected) return;
    const r = await act('build-slideshow', { run: selected });
    if (r && r.url) window.open(r.url, '_blank');
  };
  $('b-replay-stop').onclick = async () => {
    await act('replay-game-stop'); await act('replay-web-stop'); toast('Replays stopped.');
  };

  // -------------------------------------------------------------------- wiring

  socket.on('state', (s) => { STATE = s; render(); });
  socket.on('line', (m) => {
    if (m.id !== logTab) return;
    const el = $('log');
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    if (el.textContent === 'Nothing yet.') el.textContent = '';
    el.textContent += (el.textContent ? '\\n' : '') + m.line;
    if (atBottom) el.scrollTop = el.scrollHeight;
  });

  fetch('/api/state').then((r) => r.json()).then((s) => { STATE = s; render(); loadLog(); });
})();
</script>
</body>
</html>`
}
