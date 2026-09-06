import type { Clock, Timeline } from './timeline.js'

/**
 * The page served for a web replay.
 *
 * It loads prismarine-viewer's own bundle unchanged, which brings the terrain
 * renderer and the orbit controls, and layers the replay transport and the
 * caption on top. The bundle opens its own socket for world data; the overlay
 * opens a second one for control, so neither has to know about the other.
 */
export function replayPage(timeline: Timeline, clock: Clock, speed: number): string {
  const turns = timeline.turns.map((t) => ({
    turn: t.turn,
    action: t.action,
    at: t.tActStart,
  }))

  const boot = JSON.stringify({
    clock,
    speed,
    duration: timeline.duration(clock),
    turns,
    runName: timeline.runDir.split(/[\\/]/).pop() ?? 'run',
  }).replace(/</g, '\\u003c')

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Astra replay</title>
<style>
  :root {
    color-scheme: dark;
    --ink: #e9e9e4;
    --muted: #9c9c94;
    --panel: rgba(18, 20, 24, 0.86);
    --line: rgba(255, 255, 255, 0.12);
    --accent: #7fbf7f;
    --warn: #e0975f;
    --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; overflow: hidden; background: #0d0f12; }
  body { font: 14px/1.5 system-ui, -apple-system, Segoe UI, sans-serif; color: var(--ink); }
  canvas { display: block; width: 100%; height: 100%; }

  .overlay { position: fixed; inset: 0; pointer-events: none; }
  .overlay > * { pointer-events: auto; }

  #caption {
    position: absolute; top: 16px; left: 16px; max-width: min(460px, 40vw);
    background: var(--panel); border: 1px solid var(--line); border-radius: 10px;
    padding: 13px 15px; backdrop-filter: blur(8px);
  }
  #caption .turn {
    font: 11px/1 var(--mono); text-transform: uppercase; letter-spacing: 0.08em;
    color: var(--muted); margin-bottom: 7px;
  }
  #caption .thought { margin: 0 0 9px; }
  #caption .action { font: 12.5px var(--mono); color: var(--accent); word-break: break-word; }
  #caption .result { margin: 7px 0 0; padding-left: 10px; border-left: 2px solid var(--line); color: var(--muted); font-size: 13px; }
  #caption .result.bad { border-left-color: var(--warn); color: var(--warn); }

  #transport {
    position: absolute; left: 50%; transform: translateX(-50%); bottom: 16px;
    width: min(860px, calc(100vw - 32px));
    background: var(--panel); border: 1px solid var(--line); border-radius: 10px;
    padding: 11px 14px; backdrop-filter: blur(8px);
    display: flex; flex-direction: column; gap: 9px;
  }
  .row { display: flex; align-items: center; gap: 10px; }
  button, select {
    font: inherit; font-size: 13px; padding: 5px 11px; border-radius: 6px;
    border: 1px solid var(--line); background: rgba(255,255,255,0.06); color: var(--ink); cursor: pointer;
  }
  button:hover { background: rgba(255,255,255,0.12); }
  button.primary { background: var(--accent); border-color: var(--accent); color: #10240f; font-weight: 600; min-width: 76px; }
  input[type=range] { flex: 1; accent-color: var(--accent); }
  .counter { font: 12.5px var(--mono); color: var(--muted); white-space: nowrap; }

  .marks { display: flex; gap: 2px; height: 20px; }
  .marks button {
    flex: 1 1 0; min-width: 0; padding: 0; height: 20px; border-radius: 3px;
    background: rgba(255,255,255,0.09); border: none; font: 10px var(--mono); color: var(--muted);
  }
  .marks button.here { background: var(--accent); color: #10240f; }

  #hint {
    position: absolute; top: 16px; right: 16px;
    background: var(--panel); border: 1px solid var(--line); border-radius: 10px;
    padding: 10px 13px; font-size: 12.5px; color: var(--muted); max-width: 240px;
  }
  #hint b { color: var(--ink); font-weight: 600; }
</style>
</head>
<body>

<div class="overlay">
  <div id="caption">
    <div class="turn" id="cap-turn">waiting</div>
    <p class="thought" id="cap-thought">Connecting to the replay...</p>
    <div class="action" id="cap-action"></div>
    <p class="result" id="cap-result"></p>
  </div>

  <div id="hint">
    <b>Drag</b> to orbit, <b>scroll</b> to zoom, <b>right-drag</b> to pan.<br>
    Switch to <b>first person</b> to ride along behind Astra's own eyes.
  </div>

  <div id="transport">
    <div class="marks" id="marks"></div>
    <div class="row">
      <button id="restart" title="Back to the start">&#8634;</button>
      <button id="play" class="primary">Pause</button>
      <input type="range" id="scrub" min="0" max="1000" value="0" step="1">
      <span class="counter" id="counter">0s / 0s</span>
      <select id="speed">
        <option value="0.5">0.5x</option>
        <option value="1" selected>1x</option>
        <option value="2">2x</option>
        <option value="4">4x</option>
        <option value="8">8x</option>
      </select>
      <select id="clock">
        <option value="game" selected>game clock</option>
        <option value="real">real clock</option>
      </select>
      <select id="camera">
        <option value="orbit" selected>orbit</option>
        <option value="first">first person</option>
      </select>
    </div>
  </div>
</div>

<!-- socket.io serves its own client from this path; the viewer bundle keeps its
     copy internal and exposes no global, so the overlay needs its own. -->
<script src="/socket.io/socket.io.js"></script>
<script src="index.js"></script>
<script>
(function () {
  const BOOT = ${boot};
  const $ = (id) => document.getElementById(id);
  // A second socket, separate from the one the viewer bundle opens for world data.
  const control = io();

  let duration = BOOT.duration;
  let playing = true;
  let scrubbing = false;

  const FAIL = /^(could not|cannot|failed|barely moved|no |there is no|you have no|nothing )/i;

  $('marks').innerHTML = BOOT.turns
    .map((t) => '<button data-turn="' + t.turn + '" title="turn ' + t.turn + ': ' + esc(t.action) + '">' + t.turn + '</button>')
    .join('');
  $('marks').addEventListener('click', (e) => {
    const n = e.target && e.target.dataset ? e.target.dataset.turn : null;
    if (n) control.emit('control', { type: 'turn', value: Number(n) });
  });

  $('play').onclick = () => control.emit('control', { type: playing ? 'pause' : 'play' });
  $('restart').onclick = () => control.emit('control', { type: 'restart' });
  $('speed').onchange = (e) => control.emit('control', { type: 'speed', value: Number(e.target.value) });
  $('clock').onchange = (e) => control.emit('control', { type: 'clock', value: e.target.value });
  $('camera').onchange = (e) => control.emit('control', { type: 'camera', value: e.target.value });

  $('scrub').addEventListener('input', () => { scrubbing = true; });
  $('scrub').addEventListener('change', (e) => {
    scrubbing = false;
    control.emit('control', { type: 'seek', value: (Number(e.target.value) / 1000) * duration });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === ' ') { e.preventDefault(); control.emit('control', { type: playing ? 'pause' : 'play' }); }
  });

  control.on('replayState', (s) => {
    duration = s.duration;
    playing = s.playing;
    $('play').textContent = s.playing ? 'Pause' : 'Play';
    $('counter').textContent = (s.playhead / 1000).toFixed(0) + 's / ' + (s.duration / 1000).toFixed(0) + 's';
    if (!scrubbing) $('scrub').value = String(Math.round((s.playhead / Math.max(1, s.duration)) * 1000));

    const marks = $('marks').children;
    for (const m of marks) m.classList.toggle('here', s.turn && Number(m.dataset.turn) === s.turn.turn);

    if (s.turn) {
      $('cap-turn').textContent = 'turn ' + s.turn.turn + ' - ' + BOOT.runName;
      $('cap-thought').textContent = s.turn.thought || 'No reasoning given.';
      const args = JSON.stringify(s.turn.args || {});
      $('cap-action').textContent = s.turn.action + '(' + (args === '{}' ? '' : args) + ')';
      $('cap-result').textContent = s.turn.result || '';
      $('cap-result').className = 'result' + (FAIL.test(s.turn.result || '') ? ' bad' : '');
    }
  });

  function esc(s) {
    return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  // Nudge the server into sending a first state so the panel is not blank.
  control.emit('control', { type: 'noop' });
})();
</script>
</body>
</html>`
}
