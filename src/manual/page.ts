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

  .quick { display: flex; flex-wrap: wrap; gap: 6px; }
  .quick button { padding: 5px 9px; font-size: 12.5px; }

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
    <span class="status" id="status">connecting...</span>
    <label class="status"><input type="checkbox" id="frozen" checked style="width:auto"> frozen</label>
  </div>
</div>

<aside>
  <section>
    <h2>Aiming</h2>
    <p class="hint">
      <b>Click anywhere in the view</b> to point the crosshair there. The click position
      becomes <code>aim(x%, y%)</code>, which is the same action Astra calls.
      <kbd>W</kbd><kbd>S</kbd> walk, <kbd>Space</kbd> jump, <kbd>Q</kbd> mine.
    </p>
  </section>

  <section>
    <h2>Crosshair</h2>
    <pre class="readout" id="cross">-</pre>
  </section>

  <section>
    <h2>Any action</h2>
    <select id="pick"></select>
    <div class="args" id="args"></div>
    <div style="margin-top:10px"><button class="primary" id="b-run">Run action</button></div>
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
    for (const el of document.querySelectorAll('button')) el.disabled = b;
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

  document.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
    const k = e.key.toLowerCase();
    if (k === 'w') act('move', { direction: 'forward', blocks: 2 });
    else if (k === 's') act('move', { direction: 'back', blocks: 2 });
    else if (k === 'a') act('turn', { degrees: 25 });
    else if (k === 'd') act('turn', { degrees: -25 });
    else if (k === 'q') act('mine_block', {});
    else if (e.key === ' ') { e.preventDefault(); act('jump', {}); }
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

  $('b-run').onclick = () => {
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

  socket.on('state', (s) => { if (!busy) apply(s); });
  socket.on('busy', (b) => { if (!b) setBusy(false); });
  socket.on('result', (m) => { if (m.state) apply(m.state); });

  fetch('/api/state').then((r) => r.json()).then(apply);
})();
</script>
</body>
</html>`
}
