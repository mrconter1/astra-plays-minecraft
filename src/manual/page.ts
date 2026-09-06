import { REACH } from '../bot/camera.js'

/**
 * The cockpit: a live first-person view you can click to aim, with the action
 * layer beside it.
 *
 * The view is prismarine-viewer's own page in an iframe. It renders continuously
 * at 20 Hz, which is the thing the screenshots could never show: the camera
 * actually swinging when you aim, rather than a before and an after.
 *
 * A transparent overlay sits on top of that iframe. The panel cannot read clicks
 * inside a cross-origin frame, but it can read clicks on its own overlay, and the
 * overlay is exactly the same size as the view. So a click maps one-to-one onto a
 * position in the picture, which is precisely what `aim` takes.
 */
export function cockpitPage(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Astra cockpit</title>
<style>
  :root {
    color-scheme: dark;
    --bg: #101216; --panel: #191c21; --ink: #e9e9e4; --muted: #9a9a92;
    --line: #2a2e35; --accent: #6fbf6f; --accent-ink: #0e1f0e; --warn: #e0975f;
    --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; }
  body { background: var(--bg); color: var(--ink);
         font: 14px/1.5 system-ui, -apple-system, Segoe UI, sans-serif;
         display: grid; grid-template-columns: minmax(0,1fr) 380px; }
  @media (max-width: 1000px) { body { grid-template-columns: 1fr; height: auto; } }

  .stage { position: relative; display: flex; flex-direction: column; min-width: 0; }
  .viewwrap { position: relative; flex: 1; min-height: 420px; background: #0a0c0f; }
  iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; }

  /* Sits over the frame so the parent can read clicks the iframe would swallow. */
  #aimlayer { position: absolute; inset: 0; cursor: crosshair; }
  #aimlayer.off { cursor: default; pointer-events: none; }

  .crosshair { position: absolute; left: 50%; top: 50%; width: 18px; height: 18px;
               margin: -9px 0 0 -9px; pointer-events: none; opacity: 0.85; }
  .crosshair::before, .crosshair::after {
    content: ''; position: absolute; background: #fff; box-shadow: 0 0 2px #000; }
  .crosshair::before { left: 8px; top: 0; width: 2px; height: 18px; }
  .crosshair::after { top: 8px; left: 0; height: 2px; width: 18px; }

  #ping { position: absolute; width: 26px; height: 26px; margin: -13px 0 0 -13px;
          border: 2px solid var(--accent); border-radius: 50%; pointer-events: none;
          opacity: 0; transition: opacity .4s, transform .4s; }
  #ping.go { opacity: 1; transform: scale(1.7); }

  .bar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
         padding: 9px 14px; background: var(--panel); border-top: 1px solid var(--line); }
  .bar .grow { flex: 1; }
  .status { font: 12px var(--mono); color: var(--muted); }
  .status b { color: var(--ink); font-weight: 600; }

  aside { background: var(--panel); border-left: 1px solid var(--line);
          overflow-y: auto; padding: 16px 16px 40px; }
  @media (max-width: 1000px) { aside { border-left: 0; border-top: 1px solid var(--line); } }
  h2 { margin: 0 0 10px; font-size: 11px; text-transform: uppercase;
       letter-spacing: 0.07em; color: var(--muted); font-weight: 650; }
  section { margin-bottom: 20px; }

  button, select, input {
    font: inherit; font-size: 13px; padding: 6px 10px; border-radius: 6px;
    border: 1px solid var(--line); background: var(--bg); color: var(--ink);
  }
  button { cursor: pointer; }
  button:hover:not(:disabled) { border-color: var(--muted); }
  button:disabled { opacity: 0.4; cursor: not-allowed; }
  button.primary { background: var(--accent); border-color: var(--accent);
                   color: var(--accent-ink); font-weight: 650; }

  .btnrow { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 10px; }
  textarea { width: 100%; resize: vertical; min-height: 46px; }
  .keys { display: inline-flex; gap: 3px; margin-left: 6px; }
  .keys span { font: 10.5px var(--mono); border: 1px solid var(--line); border-radius: 3px;
               padding: 1px 5px; color: var(--muted); }
  .keys span.on { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); }
  .thought { border-top: 1px solid var(--line); padding: 8px 0; }
  .thought:first-child { border-top: 0; }
  .thought .n { font: 11px var(--mono); color: var(--muted); }

  .args { display: grid; grid-template-columns: auto 1fr; gap: 6px 8px;
          align-items: center; margin-top: 9px; }
  .args label { font-size: 12px; color: var(--muted); }
  .args input, .args select { width: 100%; padding: 5px 8px; font-size: 12.5px; }

  pre.readout { margin: 0; font: 11.5px/1.5 var(--mono); white-space: pre-wrap;
                word-break: break-word; background: var(--bg); border: 1px solid var(--line);
                border-radius: 7px; padding: 10px 11px; max-height: 260px; overflow: auto; }

  .log { max-height: 240px; overflow: auto; }
  .log .e { border-top: 1px solid var(--line); padding: 7px 0; }
  .log .e:first-child { border-top: 0; }
  .log .a { font: 12px var(--mono); color: var(--accent); word-break: break-word; }
  .log .r { font-size: 12.5px; color: var(--muted); }
  .log .r.bad { color: var(--warn); }
  .hint { font-size: 12px; color: var(--muted); margin: 8px 0 0; }
  kbd { font: 11px var(--mono); border: 1px solid var(--line); border-bottom-width: 2px;
        border-radius: 4px; padding: 1px 5px; background: var(--bg); }
</style>
</head>
<body>

<div class="stage">
  <div class="viewwrap">
    <iframe id="view" title="live first-person view"></iframe>
    <div id="aimlayer"><div id="ping"></div></div>
    <div class="crosshair"></div>
  </div>
  <div class="bar">
    <button class="primary" id="b-mine">Mine</button>
    <button id="b-use">Use</button>
    <button id="b-fwd">Forward</button>
    <button id="b-back">Back</button>
    <button id="b-jump">Jump</button>
    <span class="grow"></span>
    <span class="keys" id="keys">
      <span data-k="w">W</span><span data-k="a">A</span><span data-k="s">S</span><span data-k="d">D</span><span data-k=" ">Space</span><span data-k="shift">Shift</span>
    </span>
    <span class="status" id="status">connecting...</span>
    <label class="status"><input type="checkbox" id="frozen" checked style="width:auto"> frozen</label>
  </div>
</div>

<aside>
  <section>
    <h2>Aiming</h2>
    <p class="hint">
      <b>Click anywhere in the view</b> to point the crosshair there. The click position
      becomes <code>aim(x%, y%)</code>, which is the same action Astra calls.<br>
      <kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> walk and <b>hold several together</b>:
      <kbd>W</kbd>+<kbd>Space</kbd> is a jumping step, <kbd>W</kbd>+<kbd>A</kbd> a diagonal,
      <kbd>Shift</kbd> sprints. Arrow keys turn and tilt. <kbd>Q</kbd> mines, <kbd>E</kbd> uses.
    </p>
  </section>

  <section>
    <h2>Give it a goal</h2>
    <textarea id="goal" rows="2" placeholder="find a tree and chop three logs out of it"></textarea>
    <div class="btnrow">
      <button class="primary" id="b-run">Run it</button>
      <button class="danger" id="b-stop">Stop</button>
    </div>
    <p class="hint" id="agent-hint">The model plays here, in this view, until it finishes or you stop it.</p>
    <div class="log" id="thoughts"></div>
  </section>

  <section>
    <h2>Watch it properly</h2>
    <p class="hint">
      This browser view snaps when the camera turns; that is the renderer, not the bot.
      For a truly smooth view, join <code>localhost</code> with a real 1.21.4 client,
      then put your name in here to see through Astra's own eyes.
    </p>
    <input id="specname" placeholder="your Minecraft username">
    <div class="btnrow"><button id="b-spectate">Watch through its eyes</button></div>
    <p class="hint" id="spec-hint"></p>
  </section>

  <section>
    <h2>Crosshair</h2>
    <pre class="readout" id="cross">-</pre>
  </section>

  <section>
    <h2>Do one thing yourself</h2>
    <select id="pick"></select>
    <div class="args" id="args"></div>
    <div style="margin-top:10px"><button id="b-act">Run action</button></div>
  </section>

  <section>
    <h2>What happened</h2>
    <div class="log" id="log"><p class="hint">Nothing yet.</p></div>
  </section>

  <section>
    <h2>Full readout</h2>
    <pre class="readout" id="readout">-</pre>
  </section>
</aside>

<script src="/socket.io/socket.io.js"></script>
<script>
(function () {
  const $ = (id) => document.getElementById(id);
  const socket = io();
  let STATE = null;
  let busy = false;
  const FAIL = /^(could not|cannot|failed|barely moved|no |there is no|you have no|nothing |your crosshair)/i;

  const esc = (s) => String(s == null ? '' : s)
    .replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  async function act(action, args) {
    if (busy) return;
    setBusy(true);
    try {
      const r = await fetch('/api/act', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, args: args || {} }),
      });
      const j = await r.json();
      addLog(action, args || {}, j.ok ? j.result : (j.error || 'failed'));
      if (j.state) apply(j.state);
    } catch (e) {
      addLog(action, args || {}, String(e));
    } finally { setBusy(false); }
  }

  function setBusy(b) {
    busy = b;
    for (const el of document.querySelectorAll('button')) {
      // Stop is the one control that must never be disabled: it is how you take
      // the body back from a model that is mid-turn.
      if (el.id !== 'b-stop') el.disabled = b;
    }
    $('aimlayer').classList.toggle('off', b);
    render();
  }

  // ------------------------------------------------------------ click to aim

  $('aimlayer').addEventListener('click', (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * 100;
    const y = ((e.clientY - r.top) / r.height) * 100;

    const ping = $('ping');
    ping.style.left = (e.clientX - r.left) + 'px';
    ping.style.top = (e.clientY - r.top) + 'px';
    ping.classList.remove('go');
    void ping.offsetWidth; // restart the animation
    ping.classList.add('go');
    setTimeout(() => ping.classList.remove('go'), 420);

    act('aim', { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 });
  });

  // -------------------------------------------------------------- quick keys

  $('b-mine').onclick = () => act('mine_block', {});
  $('b-use').onclick = () => act('use_block', {});
  $('b-fwd').onclick = () => act('move', { direction: 'forward', blocks: 2 });
  $('b-back').onclick = () => act('move', { direction: 'back', blocks: 2 });
  $('b-jump').onclick = () => act('jump', {});

  // Keys are collected while held and sent as ONE combined move on release, so
  // W+Space is a jumping step forward rather than a walk and then a hop. That is
  // the same combining the model gets through the jump and also arguments on move;
  // driving it by hand is the quickest way to feel why it matters.
  const held = new Set();
  let flushTimer = null;

  const DIRECTION = { w: 'forward', s: 'back', a: 'left', d: 'right' };

  function paintKeys() {
    const el = $('keys');
    if (!el) return;
    for (const span of el.children) span.classList.toggle('on', held.has(span.dataset.k));
  }

  function flushKeys() {
    flushTimer = null;

    // An action already running would make act() drop this silently, and the
    // keypress would just vanish. Hold the combination and try again shortly.
    if (busy) {
      flushTimer = setTimeout(flushKeys, 250);
      return;
    }

    const dirs = [...held].filter((k) => DIRECTION[k]).map((k) => DIRECTION[k]);
    const jump = held.has(' ');
    const sprint = held.has('shift');
    held.clear();
    paintKeys();

    if (dirs.length === 0) {
      if (jump) act('jump', {});
      return;
    }
    const args = { direction: dirs[0], blocks: 2 };
    if (dirs[1]) args.also = dirs[1];
    if (jump) args.jump = true;
    if (sprint) args.sprint = true;
    act('move', args);
  }

  document.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA') return;
    const k = e.key === ' ' ? ' ' : e.key.toLowerCase();

    if (k === 'q') { act('mine_block', {}); return; }
    if (k === 'e') { act('use_block', {}); return; }
    if (k === 'arrowleft') { act('turn', { degrees: 25 }); return; }
    if (k === 'arrowright') { act('turn', { degrees: -25 }); return; }
    if (k === 'arrowup') { act('look_vertical', { direction: 'up', degrees: 20 }); return; }
    if (k === 'arrowdown') { act('look_vertical', { direction: 'down', degrees: 20 }); return; }

    if (!DIRECTION[k] && k !== ' ' && k !== 'shift') return;
    e.preventDefault();
    held.add(k);
    paintKeys();

    // A short window so keys pressed together arrive together, rather than one
    // action firing per key.
    if (!flushTimer) flushTimer = setTimeout(flushKeys, 220);
  });

  $('frozen').onchange = async (e) => {
    await fetch('/api/freeze', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ frozen: e.target.checked }),
    });
  };

  // ----------------------------------------------------------- action palette

  function buildPalette() {
    const pick = $('pick');
    const keep = pick.value;
    pick.innerHTML = STATE.actions
      .map((a) => '<option value="' + esc(a.name) + '">' + esc(a.name) + '</option>').join('');
    pick.value = keep || 'aim';
    pick.onchange = buildArgs;
    buildArgs();
  }

  function buildArgs() {
    const a = STATE.actions.find((x) => x.name === $('pick').value);
    const props = (a && a.properties) || {};
    const keys = Object.keys(props);
    $('args').innerHTML = keys.length === 0
      ? '<span class="hint" style="grid-column:1/-1">No arguments.</span>'
      : keys.map((k) => {
          const p = props[k] || {};
          const req = (a.required || []).includes(k) ? ' *' : '';
          const field = p.enum
            ? '<select data-arg="' + esc(k) + '">' + p.enum.map((v) =>
                '<option>' + esc(v) + '</option>').join('') + '</select>'
            : '<input data-arg="' + esc(k) + '" type="' + (p.type === 'number' ? 'number' : 'text') +
              '" placeholder="' + esc((p.description || '').slice(0, 40)) + '">';
          return '<label title="' + esc(p.description || '') + '">' + esc(k) + req + '</label>' + field;
        }).join('');
  }

  $('b-act').onclick = () => {
    const name = $('pick').value;
    const args = {};
    for (const el of $('args').querySelectorAll('[data-arg]')) {
      const v = el.value;
      if (v === '') continue;
      args[el.dataset.arg] = el.type === 'number' ? Number(v) : v;
    }
    act(name, args);
  };

  // ---------------------------------------------------------------- rendering

  function apply(s) {
    const first = !STATE;
    STATE = s;
    if (first) {
      // Same host, whichever interface the page was opened on.
      $('view').src = location.protocol + '//' + location.hostname + ':' + s.viewerPort + '/';
      buildPalette();
    }
    render();
  }

  function render() {
    if (!STATE) return;
    const o = STATE.observation;
    const c = o.lookingAt;

    $('cross').textContent = c
      ? c.name + '\\n' + c.distance + ' blocks away' + (c.distance <= ${REACH} ? ' - in reach' : ' - TOO FAR')
      : 'nothing within 6 blocks';

    $('status').innerHTML =
      'turn <b>' + STATE.turn + '</b> &nbsp; ' +
      'at <b>' + Math.round(o.position.x) + ', ' + Math.round(o.position.y) + ', ' + Math.round(o.position.z) + '</b> &nbsp; ' +
      'hp <b>' + o.vitals.health + '</b> &nbsp; food <b>' + o.vitals.food + '</b> &nbsp; ' +
      '<b>' + STATE.mode + '</b>' + (busy ? ' &nbsp; working...' : '');

    $('frozen').checked = STATE.frozen;
    $('readout').textContent = STATE.readout;
    renderAgent();
  }

  function addLog(action, args, result) {
    const box = $('log');
    if (box.querySelector('.hint')) box.innerHTML = '';
    const div = document.createElement('div');
    div.className = 'e';
    div.innerHTML =
      '<div class="a">' + esc(action) + '(' + esc(JSON.stringify(args)) + ')</div>' +
      '<div class="r' + (FAIL.test(result) ? ' bad' : '') + '">' + esc(result) + '</div>';
    box.prepend(div);
    while (box.children.length > 40) box.lastChild.remove();
  }

  // ------------------------------------------------------------- the model

  $('b-run').onclick = async () => {
    const goal = $('goal').value.trim();
    if (!goal) { $('goal').focus(); return; }
    $('thoughts').innerHTML = '';
    try {
      const r = await fetch('/api/run', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ goal }),
      });
      const j = await r.json();
      if (!j.ok) { $('agent-hint').textContent = j.error; return; }
      $('agent-hint').textContent = 'Starting...';
    } catch (e) { $('agent-hint').textContent = String(e); }
  };

  $('b-stop').onclick = async () => {
    $('agent-hint').textContent = 'Stopping after this turn...';
    await fetch('/api/stop', { method: 'POST' });
  };

  function renderAgent() {
    const a = STATE && STATE.agent;
    const running = Boolean(a && a.running);
    $('b-run').disabled = running || busy;
    $('b-stop').disabled = !running;
    $('goal').disabled = running;
    // Driving by hand while the model has the body would be two hands on one wheel.
    $('b-act').disabled = running || busy;

    if (!a) return;
    $('agent-hint').textContent = running
      ? 'Playing: ' + a.goal + '  (turn ' + a.turns + ', $' + (a.cost || 0).toFixed(3) + ')'
      : 'Ended after ' + a.turns + ' turns, $' + (a.cost || 0).toFixed(3) + ' - ' + (a.ended || '');
  }

  function addThought(t) {
    const box = $('thoughts');
    const div = document.createElement('div');
    div.className = 'thought';
    div.innerHTML =
      '<div class="n">turn ' + t.turn + '</div>' +
      '<div>' + esc(t.thought || '(no reasoning)') + '</div>' +
      '<div class="a">' + esc(t.action) + '(' + esc(JSON.stringify(t.args || {})) + ')</div>' +
      '<div class="r' + (FAIL.test(t.result || '') ? ' bad' : '') + '">' + esc(t.result) + '</div>';
    box.prepend(div);
    while (box.children.length > 40) box.lastChild.remove();
  }

  $('b-spectate').onclick = async () => {
    const player = $('specname').value.trim();
    $('spec-hint').textContent = 'Attaching...';
    try {
      const r = await fetch('/api/spectate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ player }),
      });
      const j = await r.json();
      $('spec-hint').textContent = j.message;
      if (j.ok) localStorage.setItem('astra-spectator', player);
    } catch (e) { $('spec-hint').textContent = String(e); }
  };
  try {
    const saved = localStorage.getItem('astra-spectator');
    if (saved) $('specname').value = saved;
  } catch (e) { /* private window */ }

  socket.on('agent', (m) => { if (m.state) apply(m.state); renderAgent(); });
  socket.on('agent-turn', (t) => { addThought(t); if (t.state) apply(t.state); renderAgent(); });

  socket.on('state', (s) => { if (!busy) apply(s); });
  socket.on('busy', (b) => { if (!b) setBusy(false); });
  socket.on('result', (m) => { if (m.state) apply(m.state); });

  fetch('/api/state').then((r) => r.json()).then(apply);
})();
</script>
</body>
</html>`
}
