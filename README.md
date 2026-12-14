# astra-plays-minecraft

A harness that lets a vision LLM play survival Minecraft turn by turn, with world
time frozen while it thinks.

## What it is

"Astra" is any vision + tool-calling model on OpenRouter, playing as an ordinary
player on a vanilla Minecraft Java server running on your own machine. Each turn
it gets a first-person screenshot and a text readout, and answers with one
action.

The core idea, borrowed from an earlier experiment called `claude-flies-a-plane`:
**world time is decoupled from thinking time.** The server sits under
`/tick freeze` while Astra looks at a screenshot and decides what to do. The
harness then runs the action and advances exactly the time it means to. A
40-second model call costs zero in-game seconds, so the agent is never punished
for thinking, and a slow model and a fast one play the same game.

By default the model plays embodied: no block coordinates and no pathfinding. It
has to find things in the picture and point at them, the way a person does.

A sibling experiment in LLM embodiment is
[block-grid](https://github.com/mrconter1/block-grid), where the model controls
its body by writing small Python programs instead.

## Status

Written in September 2026. It is a working harness, not a benchmark: there are
no published results yet. Run output (screenshots, journals, replays) is written
to `runs/`, which is not checked in, so the run behaviour quoted further down is
from the author's own runs and cannot be checked against files in this repo.

What is in place:

- the freeze, look, decide, act, step turn loop, in three tick modes
- embodied and assisted play modes
- a browser control panel and a cockpit where you can drive the same body by hand
- per-run recording, and three kinds of replay (slideshow, in-game ghost, browser)
- journal, summary and notes memory, with cost tracking per run
- `npm test` covers the aim geometry and the loop guard

## Requirements

- Windows. The server scripts are PowerShell (`server/*.ps1`).
- Node.js 20 or newer.
- An OpenRouter API key.
- Optional: a Minecraft Java 1.21.4 client, if you want to join and watch.

**The Minecraft server jar is not included in this repo.**
`npm run server:install` downloads the official server jar for `MC_VERSION` from
Mojang's version manifest and checks its SHA1. It also downloads a Temurin 21 JRE
into `server/jre` if no Java 21 or newer is on PATH. Mojang's EULA is not
accepted for you: read https://aka.ms/MinecraftEULA and pass `-AcceptEula`, or
write `server/eula.txt` yourself.

## The turn

```
  freeze  ->  screenshot + observation  ->  model call  ->  unfreeze
                                                              |
        <-  /tick step N  <-  freeze  <-  run one action  <---+
```

Everything Astra gets each turn:

| | |
|---|---|
| **A picture** | First-person render of exactly what it is looking at, heading and pitch included. |
| **A readout** | Position, facing, health, hunger, full inventory, the block under the crosshair and whether it is in reach, notable blocks and entities nearby with distance and bearing, recent chat. |
| **Its goal** | One concrete objective it set itself, pinned to every turn. |
| **Its notes** | Whatever it chose to write down. Never compacted away. |
| **Its history** | The last dozen turns verbatim, and a running summary of everything before that. |

It answers with a sentence of reasoning and exactly one action.

## Setup

```powershell
npm install
npm run setup                            # canvas prebuild + Playwright chromium
npm run server:install -- -AcceptEula    # JRE if needed, Mojang jar, server.properties
cp .env.example .env                     # then put your OpenRouter key in it
```

## Start it

```powershell
npm start
```

That is the whole thing. It starts the control panel, has the panel start the
Minecraft server, waits for the world to load, opens a cockpit session and
launches your browser at it.
Ctrl-C in that terminal stops everything it started.

It checks first, so a missing jar, an unaccepted EULA or a missing `.env` fails
with the command that fixes it rather than halfway through booting a server.

| | |
|---|---|
| **cockpit** | http://127.0.0.1:3030 - give it a goal, or drive it yourself |
| **control panel** | http://127.0.0.1:3020 - runs, replays, worlds, server |
| **minecraft** | `localhost:25565` - join with a 1.21.4 client, any name but `Astra` |

## The control panel

If you would rather start pieces yourself:

```powershell
npm run console
```

Then open **http://127.0.0.1:3020**.

From there you can start and stop the Minecraft server, generate a new world
(with a seed if you want one), give Astra a goal and launch a run, watch the live
first-person view and the streamed output, take the controls yourself in the
cockpit, browse every past run with its notes and turns, and open any of the
three replays. It binds to loopback only, because it starts processes and
retires worlds.

Everything it started dies with it, deliberately. Ctrl-C the panel and the
Minecraft server, the run and any replay servers all stop too.

## Driving it yourself

```powershell
npm run manual
```

Then **http://127.0.0.1:3030**, or hit **Open cockpit** in the panel.

Two things in one window.

**Give it a goal** and watch the model play, right there in the live view. It
runs until it calls `finish` or you press Stop. Its reasoning for each turn
appears beside the view as it goes.

**Or take the controls.** With no goal running it costs nothing, never calls
OpenRouter, and runs the same `runAction` the agent runs through the same
freeze, act, step cycle. What you feel there is what Astra feels, which makes it
the fastest way to understand why a run went the way it did.

Only one of you can have the body at a time, so manual actions are refused while
the model is playing, and Stop is the one button that never greys out.

**Click anywhere in the view to aim there.** The click position becomes
`aim(x%, y%)`, the same action Astra calls, so you are pointing at things exactly
the way it does.

**Hold keys together.** `W`/`A`/`S`/`D` walk, and pressing several at once sends
one combined move: `W`+`Space` is a jumping step, `W`+`A` a diagonal, `Shift`
sprints. Arrow keys turn and tilt, `Q` mines, `E` uses. There is also a palette
for every other action with its real arguments.

The view itself is prismarine-viewer's live render at 20 Hz, not the still
screenshots. That is the answer to "can I see the movement between states": there
never were discrete states, only discrete screenshots. Watching the render shows
the camera actually swinging when you aim.

The same live view appears in the control panel whenever a bot is driving, so you
can watch a model run without a Minecraft client. Give it ten to twenty seconds
on first load; the embedded scene has to receive chunks and build meshes before
it shows anything but black.

A model run and a manual session both join as `Astra`, so only one can be active
at a time. The panel disables whichever you are not using.

## Or from the terminal

```powershell
npm run server:start        # leave running
npm run play -- --goal "survive the first night"
```

Check the plumbing before spending tokens:

```powershell
npm run observe    # prints one text observation and exits
npm run shot       # renders one screenshot into runs/ and exits
```

## Watching

Four ways, in increasing order of how much it feels like Minecraft.

### 1. Over its shoulder, live

Join `localhost` with your own 1.21.4 client while a run is going and Astra's
reasoning floats above its head, updating each turn, with turn / action / running
cost on your action bar. It is a vanilla `text_display` entity, so this needs no
client mod. Use any username other than `Astra`.

Because `/tick freeze` exempts players, you can fly around the frozen world while
the model is still thinking.

### 2. The slideshow

```powershell
npm run replay                        # newest run
npm run replay -- runs/2026-09-06...  # a specific one
npm run replay -- --inline            # embed the frames, one portable file
```

Writes `replay.html` into the run folder: every frame Astra saw, scrubbable, next
to what it was thinking, the action it chose, and what came back. Arrow keys step,
space plays. The strip under the vitals is health per turn with failed actions in
orange, so a run's shape - a long safe stretch, then a cliff - is visible at a
glance, and clicking it jumps there.

Frames are referenced from `shots/` rather than embedded, because a 400-turn run
inlines to several hundred megabytes. Keep the HTML next to its `shots/` folder,
or pass `--inline` for a single file you can send someone.

### 3. Back inside Minecraft, with a ghost

```powershell
npm run server:replay -- -Run runs/2026-09-06T13-43-40   # terminal A
npm run replay:game -- --run runs/2026-09-06T13-43-40    # terminal B
```

Stands up a **second** server on port 25566 holding the run's starting world, so
the replay never touches the world Astra is playing in and both can run at once.
Join `localhost:25566` and you spawn as a spectator: fly freely, pass through
blocks, orbit the ghost as it re-enacts the run with its thoughts overhead.

Control it from chat:

| | |
|---|---|
| `!play` / `!pause` | transport |
| `!speed 4` | 0.1x to 32x |
| `!goto 12` | jump to a turn |
| `!restart` | back to the beginning |
| `!clock game` / `!clock real` | which duration to play |
| `!where` | current turn and position in the timeline |

`-Rebuild` resets the replay world back to the snapshot.

### 4. In a browser, no client at all

```powershell
npm run replay:web -- --run runs/2026-09-06T13-43-40
```

Reads the world straight out of the run's own snapshot, so it needs no server
running. Drag to orbit, scroll to zoom, and switch the camera to first person to
ride behind Astra's own eyes. Same transport as the in-game replay, plus clickable
turn markers and a live caption.

## Watching it smoothly

Two things make a run look jerky, and one of them was a bug.

**The bug:** `bot.look()` sets the entity's rotation instantly, in both its force
and non-force modes, and everything watching reads that field. So every aim and
every turn arrived as a hard snap. Rotation is now swept across several ticks at
a constant angular speed, `LOOK_MS` per quarter turn. Measured at the browser, a
90 degree turn went from 2 delivered frames to 10.

**The design:** with `TICK_MODE=think`, the world is frozen for the eight to
fifteen seconds the model spends thinking, then runs while the action plays out.
Nothing moves during a think, by design. `TICK_MODE=live` never freezes, so the
world keeps running while the model thinks: the nicest to watch, at the cost of
the fairness the freeze buys, because the agent is then punished for thinking
slowly.

**The honest limit, and the fix.** `prismarine-viewer` tweens the camera's
*position* between updates but sets its *rotation* directly:

```js
new TWEEN.Tween(this.camera.position).to({ x, y, z }, 50).start()  // smoothed
this.camera.rotation.set(pitch, yaw, 0, 'ZYX')                     // snaps
```

So looking around in the browser will always step, however many updates we send.
Issue #35 asked for camera interpolation and PR #146 delivered it for position
only; 1.33.0 is the newest release, so there is no upgrade that fixes it, and the
bundle exposes no global to patch at runtime.

**So watch it through a real Minecraft client instead**, which costs nothing and
looks perfect:

1. Join `localhost` with a 1.21.4 client, any username except `Astra`
2. Put your username into the cockpit's **Watch it properly** box

That runs `/spectate` for you over RCON, which is a vanilla command and needs no
operator rights because the console already runs at permission level 4. You get a
true first-person view through Astra's eyes, interpolated by the vanilla client
and drawn at your monitor's rate. Press shift in game to detach and fly free.

The browser view remains what it is: convenient, clickable, and good enough to
see what is happening. It is not the pretty one.

## Two clocks

A run has two honest durations, and both replays let you pick.

- **Real** time is what a watcher would have sat through, thinking pauses and all.
- **Game** time skips those pauses and plays the actions back to back.

A five-turn run is 27 seconds of game time out of 89 real. Game time is the
default, because several minutes of a motionless bot is not a replay.

## Embodied or assisted

`EMBODIED=true` (the default) makes Astra play the way a person does: it gets a
picture and a crosshair, and it has to point at what it wants.

|  | Embodied | Assisted |
|---|---|---|
| Nearby blocks | Not listed. Look for them. | Every notable block within 24, with coordinates, through walls |
| Aiming | `aim(x%, y%)` at a position in the picture | Automatic; name a block and it is found and faced |
| Mining | Breaks whatever the crosshair is on | `mine_block(name)` or coordinates |
| Travel | `move` and `turn` | `go_to(x, y, z)` pathfinds around obstacles |
| Entities | Only what is in frame, with a screen position | Everything within 32, with coordinates |

The reason for the default is that assisted mode makes the screenshot
decorative. Given both a picture and a coordinate list, the coordinates are
always easier to act on, so the model never has to look - and then you are not
testing whether it can play Minecraft, you are testing whether it can plan.

`aim` takes a position in the rendered image as a percentage across and down.
The harness converts that to a real camera rotation using the renderer's field
of view (75 degrees vertical, 98 horizontal at the default size), building the
ray in camera space and rotating it into the world, so it stays correct when the
camera is pitched. `npm test` checks that, including a project-then-aim round
trip.

A real embodied run, ten turns: it aimed at a trunk it could see, was told the
trunk was 6.5 blocks away and out of reach, walked, was blocked, walked again
with a jump, broke the log with an argument-less `mine_block`, crafted a table,
aimed at the ground, placed the table and crafted sticks on it. Set
`EMBODIED=false` to get the assisted behaviour back for comparison.

## Configuration

All of it in `.env`, see `.env.example`. The ones that matter:

| Variable | What it changes |
|---|---|
| `ASTRA_MODEL` | Which model plays. Needs vision **and** tool calling. |
| `ASTRA_COMPACT_MODEL` | Cheap text model that writes the running summary. |
| `TICKS_PER_STEP` | World time granted after each action. 20 ticks = 1 second. |
| `TICK_MODE` | `think` freezes across observation and the model call, `strict` never unfreezes, `live` never freezes at all. |
| `LOOK_MS` | How long a quarter turn of the head takes. Bigger is smoother to watch, 0 snaps. |
| `CONTEXT_TURNS` | Turns kept verbatim before compaction takes over. |
| `COMPACT_EVERY` | How many turns accumulate before the older ones are folded into the summary. |
| `EMBODIED` | `true` plays by looking and aiming; `false` restores coordinates, pathfinding and auto-aim. |
| `NOTES_CAP` | How many `remember` notes are kept. Quoted to Astra in its prompt. |
| `COMPACT_TARGET_WORDS` | Word budget the compactor is asked to hit. Also quoted to Astra. |
| `MC_VERSION` | Pinned to 1.21.4 for a reason, see below. |

## What a run leaves behind

Each run gets `runs/<timestamp>/`:

```
shots/turn-0001.png ...   every frame Astra saw
journal.jsonl             append-only, one line per turn, never compacted
transcript.md             the same thing, readable
summary.md                the current compacted narrative
notes.md                  what Astra chose to remember
state.json                goal, summary, compaction point
usage.json                tokens and real credit cost for the run
replay.html               built on demand, see Watching

world-start/              the world BEFORE the bot touched it
track.jsonl               where the body was, up to 20 Hz
events.jsonl              block changes, and one record per turn
```

The last three are what make a run replayable rather than merely readable.
`world-start/` is the one that cannot be reconstructed afterwards: by the time a
run ends, the live world already has the tree chopped down. Runs recorded before
the recorder existed have no snapshot and cannot be replayed in-game.

`npm run play -- --resume runs/<timestamp>` picks a run back up: goal, notes and
summary are restored, turn numbering continues.

## Doing more than one thing in a turn

Turns are the scarce resource, so the harness lets one turn do more than one
thing, and the prompt says so explicitly with worked examples. A model will not
discover this on its own.

**Keys are held together.** `move` takes a direction, an optional second
direction for a diagonal, and `jump` and `sprint` held at the same time, exactly
as a player would. This matters most for steps: walking into a one-block rise
just stops you, but the same move with `jump: true` climbs it. When a move
reports barely moving, it now says so and suggests jumping.

**Actions can be chained.** `sequence` runs up to three actions in one turn, in
order, stopping early if one fails. Aiming and then breaking is the obvious pair:

```
sequence(steps: [{action: "aim", args: {x: 40, y: 55}}, {action: "mine_block"}])
```

Nothing is observed between the steps, so it is only worth chaining what you are
confident about; sequences cannot nest, which would otherwise turn one turn into
arbitrarily many actions.

## Knowing when to stop

`tool_choice` is `required`, so every turn must produce an action. Without a way
to say "done", a model that has finished its goal does the only harmless thing
left: it talks. One real run finished its goal on turn 1 and then spent turns 4
to 9 announcing "task complete" in six different wordings, which was most of the
run and most of its cost. That is a harness problem, not a model one.

`finish(reason)` is the way out, and the prompt says so plainly. The reason is
written to `usage.json` and shown in the panel, so you can see why a run stopped
without reading the journal.

The loop guard is the other half, for when the model does not take it. It warns
after three equivalent actions in a row and ends the run at five. Equivalence is
judged on shared vocabulary rather than string equality, because those six
restatements were six different strings; comparing them exactly would have caught
none of them. `npm test` covers exactly that case.

## Memory, in three layers that fail differently

1. **The journal** is append-only on disk and never compacted. It is the record of
   what actually happened, for you rather than for the model.
2. **The summary** is the model's own compressed account of everything older than
   the recent window, rewritten every `COMPACT_EVERY` turns by the cheap model. It
   is lossy on purpose.
3. **The notes** are what Astra explicitly wrote down with `remember`. Compaction
   can never touch them, because a base coordinate written on turn 12 has to still
   be there on turn 900.

Each turn builds its request from scratch rather than appending to one growing
conversation. Cost therefore stays roughly flat however long the run gets, and only
the current and previous screenshots are ever paid for.

## What Astra is told about its own harness

The system prompt is generated from config rather than written out, so its
numbers cannot drift from what the code does. It tells Astra:

- that thinking is free but turns are not, and each one advances the world by
  only `TICKS_PER_STEP` ticks
- that Minecraft runs at 20 ticks per second, and `wait` is the only action that
  buys more than the standard dose
- every action it has, grouped by what it is for, and the 4-block reach limit
- that `CONTEXT_TURNS` turns stay verbatim, that compaction fires once
  `COMPACT_EVERY` turns have piled up, and that it compresses to roughly
  `COMPACT_TARGET_WORDS` words
- that notes are the only thing compaction cannot eat, and what to write down

That last point changed behaviour immediately: on the very next run Astra wrote
its starting coordinates to a note on turn 3, unprompted.

## Actions

`aim`, `turn`, `look_vertical`, `move`, `jump`, `mine_block`, `place_block`,
`use_block`, `attack`, `craft`, `equip`, `eat`, `drop`, `wait`, `chat`,
`remember`, `set_goal`, `finish`, and `go_to` in assisted mode only.

The tool list is built per mode, so Astra is never shown an action it cannot use.

Actions never throw at the model. A failure comes back as a sentence explaining what
went wrong, because "you are 7 blocks away, that is out of reach" is a far better
teacher than a stack trace.

## Constraints worth knowing

- **`MC_VERSION` must be 1.21.4.** Not because mineflayer cares, but because
  `prismarine-viewer` renders up to exactly 1.21.4 and no further. Bump it and the
  bot still plays while the screenshots go blank.
- **`/tick` needs 1.20.3 or newer.** Below that there is no way to pause, and the
  premise collapses. The harness refuses to start if the command is missing.
- **`/tick freeze` deliberately exempts players.** That exemption is the whole
  trick: the bot can look, walk and mine inside a frozen world while mobs, hunger
  and physics stand still.
- **`TICK_MODE=strict` is the purist option and the brittle one.** Digging and
  pathfinding lean on server-side timers that behave oddly under a hard freeze, so
  long actions hit their timeout. `think` is the default for a reason.
- **Where npm blocks package install scripts**, `npm install` alone leaves
  node-canvas without its binary and Playwright without a browser. That is what
  `npm run setup` is for.
- **The server is `online-mode=false`** so the bot can join without a Mojang
  account. Keep it on localhost and do not port-forward it.

## Layout

```
src/
  index.ts          CLI
  start.ts          npm start: brings the whole stack up in order
  console/          the control panel: processes, runs, worlds, page
  manual/           the cockpit: a session you drive, and its page
  loop.ts           the turn loop
  config.ts         .env into one typed object
  world/rcon.ts     RCON connection
  world/tick.ts     freeze / step / unfreeze
  bot/connect.ts    joining the server
  bot/observe.ts    the text half of a turn
  bot/actions.ts    the tools and their mineflayer implementations
  bot/camera.ts     screen position to camera rotation, and back
  bot/look.ts       sweeping the head instead of snapping it
  world/spectate.ts putting a real client behind Astra's eyes
  vision/screenshot.ts  prismarine-viewer + headless Chromium
  agent/openrouter.ts   chat completions, retries, cost tracking
  agent/memory.ts       journal, summary, notes, compaction
  agent/prompt.ts       system prompt and per-turn request builder
  agent/turns.ts        the turn loop, runnable against any live session
  record/recorder.ts    world snapshot, movement track, event log
  replay/timeline.ts    a recorded run, addressable by either clock
  replay/ghost.ts       re-enacts a run inside Minecraft
  replay/web.ts         re-enacts a run in a browser
  world/hud.ts          the caption above the head
scripts/
  setup.mjs         the install steps npm install may skip
  replay.mjs        builds the slideshow page from a run directory
server/             install.ps1, start.ps1, replay.ps1, and why the settings are what they are
```
