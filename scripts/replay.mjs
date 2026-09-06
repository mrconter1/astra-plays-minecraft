// Builds a self-contained replay of a run: every frame Astra saw, next to what it
// was thinking, what it did, and what came back.
//
//   node scripts/replay.mjs                  newest run
//   node scripts/replay.mjs runs/2026-09-06  a specific run
//   node scripts/replay.mjs --inline         embed the PNGs, one portable file
//
// By default the images are referenced relatively rather than embedded, because a
// 400-turn run inlines to several hundred megabytes. Relative paths work fine over
// file://; the journal itself is always inlined, because fetch() over file:// is not.

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const runsDir = join(root, 'runs')

const argv = process.argv.slice(2)
const inline = argv.includes('--inline')
const explicit = argv.find((a) => !a.startsWith('--'))

function newestRun() {
  if (!existsSync(runsDir)) throw new Error('No runs/ directory yet. Play a run first.')
  const candidates = readdirSync(runsDir)
    .map((name) => join(runsDir, name))
    .filter((p) => statSync(p).isDirectory() && existsSync(join(p, 'journal.jsonl')))
    .sort()
  const newest = candidates[candidates.length - 1]
  if (!newest) throw new Error('No run in runs/ has a journal.jsonl yet.')
  return newest
}

const runDir = explicit ? resolve(root, explicit) : newestRun()
const journalPath = join(runDir, 'journal.jsonl')
if (!existsSync(journalPath)) throw new Error(`No journal.jsonl in ${runDir}`)

const turns = readFileSync(journalPath, 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((line) => JSON.parse(line))

if (turns.length === 0) throw new Error('The journal is empty; there is nothing to replay.')

const readIfPresent = (name) => (existsSync(join(runDir, name)) ? readFileSync(join(runDir, name), 'utf8') : '')
const state = existsSync(join(runDir, 'state.json'))
  ? JSON.parse(readFileSync(join(runDir, 'state.json'), 'utf8'))
  : { goal: '', notes: [], summary: '' }
const usage = existsSync(join(runDir, 'usage.json'))
  ? JSON.parse(readFileSync(join(runDir, 'usage.json'), 'utf8'))
  : null

// Attach each turn's frame, either as a relative path or as an embedded data URI.
let embeddedBytes = 0
for (const turn of turns) {
  const file = `turn-${String(turn.turn).padStart(4, '0')}.png`
  const abs = join(runDir, 'shots', file)
  if (!existsSync(abs)) {
    turn.shot = null
    continue
  }
  if (inline) {
    const png = readFileSync(abs)
    embeddedBytes += png.length
    turn.shot = `data:image/png;base64,${png.toString('base64')}`
  } else {
    turn.shot = `shots/${file}`
  }
}

const data = {
  run: basename(runDir),
  goal: state.goal ?? '',
  notes: state.notes ?? [],
  summary: state.summary ?? readIfPresent('summary.md'),
  usage,
  turns,
}

const html = render(data)
const outPath = join(runDir, inline ? 'replay-standalone.html' : 'replay.html')
writeFileSync(outPath, html, 'utf8')

const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`
console.log(`Replay written: ${outPath}`)
console.log(`  ${turns.length} turns${inline ? `, ${mb(embeddedBytes)} of frames embedded` : ', frames referenced from shots/'}`)
if (!inline) console.log('  Keep it next to shots/ , or re-run with --inline for one portable file.')

// ---------------------------------------------------------------------------

function render(payload) {
  const json = JSON.stringify(payload).replace(/</g, '\\u003c')

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Astra plays Minecraft - ${payload.run}</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: #f6f6f4;
    --panel: #ffffff;
    --ink: #1a1a18;
    --muted: #6b6b64;
    --line: #e2e2dc;
    --accent: #3f7d3f;
    --warn: #a8501f;
    --mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #16171a;
      --panel: #1e2024;
      --ink: #e8e8e4;
      --muted: #9a9a92;
      --line: #2d3037;
      --accent: #7fbf7f;
      --warn: #e0975f;
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--ink);
    font: 14px/1.55 system-ui, -apple-system, Segoe UI, sans-serif;
  }
  header {
    display: flex; align-items: baseline; gap: 16px; flex-wrap: wrap;
    padding: 14px 20px; border-bottom: 1px solid var(--line); background: var(--panel);
  }
  header h1 { font-size: 15px; margin: 0; font-weight: 600; letter-spacing: -0.01em; }
  header .meta { color: var(--muted); font-size: 12.5px; }
  header .goal { color: var(--ink); font-size: 12.5px; }
  header .goal b { color: var(--muted); font-weight: 500; }

  main {
    display: grid; grid-template-columns: minmax(0, 1.55fr) minmax(300px, 1fr);
    gap: 18px; padding: 18px 20px; align-items: start;
  }
  @media (max-width: 900px) { main { grid-template-columns: 1fr; } }

  .stage { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
  .frame {
    display: block; width: 100%; aspect-ratio: 3 / 2; object-fit: contain;
    background: #0d0f12; image-rendering: pixelated;
  }
  .frame-missing {
    display: grid; place-items: center; width: 100%; aspect-ratio: 3 / 2;
    background: #0d0f12; color: #6b6b64; font-size: 13px;
  }

  .controls { display: flex; align-items: center; gap: 10px; padding: 10px 12px; border-top: 1px solid var(--line); }
  button {
    font: inherit; font-size: 13px; padding: 5px 11px; border-radius: 6px;
    border: 1px solid var(--line); background: var(--bg); color: var(--ink); cursor: pointer;
  }
  button:hover { border-color: var(--muted); }
  button.primary { background: var(--accent); border-color: var(--accent); color: #fff; min-width: 74px; }
  input[type=range] { flex: 1; accent-color: var(--accent); min-width: 80px; }
  select { font: inherit; font-size: 12.5px; padding: 4px 6px; border-radius: 6px;
           border: 1px solid var(--line); background: var(--bg); color: var(--ink); }
  .counter { font: 12.5px var(--mono); color: var(--muted); white-space: nowrap; }

  .side { display: flex; flex-direction: column; gap: 14px; }
  .card { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 14px 16px; }
  .card h2 {
    margin: 0 0 9px; font-size: 11px; text-transform: uppercase;
    letter-spacing: 0.07em; color: var(--muted); font-weight: 600;
  }
  .thought { margin: 0; white-space: pre-wrap; }
  .thought.empty { color: var(--muted); font-style: italic; }
  .action { font: 13px var(--mono); word-break: break-word; }
  .action .name { color: var(--accent); font-weight: 600; }
  .result { margin: 9px 0 0; padding-left: 11px; border-left: 2px solid var(--line); color: var(--muted); white-space: pre-wrap; }
  .result.bad { border-left-color: var(--warn); color: var(--warn); }

  .vitals { display: flex; gap: 18px; flex-wrap: wrap; font: 12.5px var(--mono); color: var(--muted); }
  .vitals b { color: var(--ink); font-weight: 600; }

  .track { display: flex; gap: 1px; height: 34px; align-items: flex-end; margin-top: 2px; }
  .track div { flex: 1 1 0; min-width: 1px; background: var(--accent); opacity: 0.42; cursor: pointer; border-radius: 1px 1px 0 0; }
  .track div.bad { background: var(--warn); opacity: 0.75; }
  .track div.here { opacity: 1; }
  .legend { display: flex; justify-content: space-between; font-size: 11.5px; color: var(--muted); margin-top: 5px; }

  ul.notes { margin: 0; padding-left: 17px; }
  ul.notes li { margin-bottom: 5px; }
  .summary { white-space: pre-wrap; color: var(--muted); }
  .hint { color: var(--muted); font-size: 12px; }
  kbd {
    font: 11px var(--mono); border: 1px solid var(--line); border-bottom-width: 2px;
    border-radius: 4px; padding: 1px 5px; background: var(--bg);
  }
</style>
</head>
<body>
<header>
  <h1>Astra plays Minecraft</h1>
  <span class="meta" id="meta"></span>
  <span class="goal" id="goal"></span>
</header>

<main>
  <section class="stage">
    <div id="frame-host"></div>
    <div class="controls">
      <button id="prev" title="Previous turn">&larr;</button>
      <button id="play" class="primary">Play</button>
      <button id="next" title="Next turn">&rarr;</button>
      <input type="range" id="scrub" min="0" value="0" step="1">
      <span class="counter" id="counter"></span>
      <select id="speed">
        <option value="1600">0.6x</option>
        <option value="1000" selected>1x</option>
        <option value="500">2x</option>
        <option value="200">5x</option>
        <option value="60">16x</option>
      </select>
    </div>
  </section>

  <section class="side">
    <div class="card">
      <h2>Turn <span id="turn-no"></span> - reasoning</h2>
      <p class="thought" id="thought"></p>
    </div>

    <div class="card">
      <h2>Action</h2>
      <div class="action" id="action"></div>
      <p class="result" id="result"></p>
    </div>

    <div class="card">
      <h2>State</h2>
      <div class="vitals" id="vitals"></div>
      <div class="track" id="track"></div>
      <div class="legend">
        <span>health per turn, orange where the action failed</span>
        <span class="hint"><kbd>&larr;</kbd><kbd>&rarr;</kbd> step, <kbd>space</kbd> play</span>
      </div>
    </div>

    <div class="card" id="notes-card" hidden>
      <h2>What it wrote down</h2>
      <ul class="notes" id="notes"></ul>
    </div>

    <div class="card" id="summary-card" hidden>
      <h2>Compacted history</h2>
      <div class="summary" id="summary"></div>
    </div>
  </section>
</main>

<script>
const DATA = ${json};
const turns = DATA.turns;
let i = 0, playing = false, timer = null;

const $ = (id) => document.getElementById(id);
const FAIL = /^(could not|cannot|failed|barely moved|no |there is no|you have no|nothing )/i;
const failed = (t) => FAIL.test(t.result || '');

// --- static chrome ---------------------------------------------------------
$('meta').textContent =
  DATA.run + ' - ' + turns.length + ' turns' +
  (DATA.usage && DATA.usage.cost ? ' - $' + DATA.usage.cost.toFixed(4) : '');
if (DATA.goal) $('goal').innerHTML = '<b>goal:</b> ' + escapeHtml(DATA.goal);

if (DATA.notes && DATA.notes.length) {
  $('notes-card').hidden = false;
  $('notes').innerHTML = DATA.notes.map((n) => '<li>' + escapeHtml(n) + '</li>').join('');
}
if (DATA.summary) {
  $('summary-card').hidden = false;
  $('summary').textContent = DATA.summary;
}

$('scrub').max = String(turns.length - 1);

// The health track doubles as a clickable timeline: failures stand out, and a
// run's shape (a long safe stretch, then a cliff) is visible at a glance.
$('track').innerHTML = turns
  .map((t, n) => {
    const h = Math.max(4, Math.round(((t.health ?? 20) / 20) * 100));
    return '<div data-n="' + n + '" class="' + (failed(t) ? 'bad' : '') +
           '" style="height:' + h + '%" title="turn ' + t.turn + ': ' + escapeHtml(t.action) + '"></div>';
  })
  .join('');
$('track').addEventListener('click', (e) => {
  const n = e.target && e.target.dataset ? e.target.dataset.n : null;
  if (n !== null && n !== undefined) show(Number(n));
});

// --- rendering -------------------------------------------------------------
function show(n) {
  i = Math.max(0, Math.min(turns.length - 1, n));
  const t = turns[i];

  $('frame-host').innerHTML = t.shot
    ? '<img class="frame" alt="Turn ' + t.turn + '" src="' + t.shot + '">'
    : '<div class="frame-missing">no frame captured for this turn</div>';

  $('turn-no').textContent = t.turn;
  const thought = (t.thought || '').trim();
  $('thought').textContent = thought || 'No reasoning given.';
  $('thought').className = 'thought' + (thought ? '' : ' empty');

  const args = JSON.stringify(t.args || {});
  $('action').innerHTML = '<span class="name">' + escapeHtml(t.action) + '</span>(' +
                          escapeHtml(args === '{}' ? '' : args) + ')';

  $('result').textContent = t.result || '';
  $('result').className = 'result' + (failed(t) ? ' bad' : '');

  const p = t.position || { x: 0, y: 0, z: 0 };
  $('vitals').innerHTML =
    '<span>at <b>' + Math.round(p.x) + ', ' + Math.round(p.y) + ', ' + Math.round(p.z) + '</b></span>' +
    '<span>health <b>' + (t.health ?? '?') + '</b>/20</span>' +
    '<span>hunger <b>' + (t.food ?? '?') + '</b>/20</span>' +
    (t.cost ? '<span>cost <b>$' + t.cost.toFixed(4) + '</b></span>' : '');

  $('counter').textContent = (i + 1) + ' / ' + turns.length;
  $('scrub').value = String(i);

  const bars = $('track').children;
  for (let k = 0; k < bars.length; k++) bars[k].classList.toggle('here', k === i);
}

// --- transport -------------------------------------------------------------
function setPlaying(on) {
  playing = on;
  $('play').textContent = on ? 'Pause' : 'Play';
  clearInterval(timer);
  if (!on) return;
  timer = setInterval(() => {
    if (i >= turns.length - 1) return setPlaying(false);
    show(i + 1);
  }, Number($('speed').value));
}

$('play').onclick = () => setPlaying(!playing);
$('prev').onclick = () => { setPlaying(false); show(i - 1); };
$('next').onclick = () => { setPlaying(false); show(i + 1); };
$('scrub').oninput = (e) => { setPlaying(false); show(Number(e.target.value)); };
$('speed').onchange = () => { if (playing) setPlaying(true); };

document.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowLeft') { setPlaying(false); show(i - 1); }
  else if (e.key === 'ArrowRight') { setPlaying(false); show(i + 1); }
  else if (e.key === ' ') { e.preventDefault(); setPlaying(!playing); }
  else if (e.key === 'Home') { setPlaying(false); show(0); }
  else if (e.key === 'End') { setPlaying(false); show(turns.length - 1); }
});

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

show(0);
</script>
</body>
</html>
`
}
