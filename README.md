# astra-plays-minecraft

A harness that lets an LLM ("Astra", any vision + tool-calling model on OpenRouter)
play Minecraft on a single local server, turn by turn.

The core idea, borrowed from `claude-flies-a-plane`: **world time is decoupled from
thinking time.** The server sits under `/tick freeze` while Astra looks at a
screenshot and decides what to do. The harness then runs the action and advances
exactly the time it means to. A 40-second model call costs zero in-game seconds,
so the agent is never punished for thinking, and a slow model and a fast one play
the same game.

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

Then, in two terminals:

```powershell
npm run server:start        # leave running
npm run play -- --goal "survive the first night"
```

Check the plumbing before spending tokens:

```powershell
npm run observe    # prints one text observation and exits
npm run shot       # renders one screenshot into runs/ and exits
```

## Watching it back

```powershell
npm run replay                        # newest run
npm run replay -- runs/2026-09-06...  # a specific one
npm run replay -- --inline            # embed the frames, one portable file
```

This writes `replay.html` into the run folder: every frame Astra saw, scrubbable,
next to what it was thinking, the action it chose, and what came back. Arrow keys
step, space plays. The strip under the vitals is health per turn with failed
actions in orange, so a run's shape - a long safe stretch, then a cliff - is
visible at a glance, and clicking it jumps there.

Frames are referenced from `shots/` rather than embedded, because a 400-turn run
inlines to several hundred megabytes. Keep the HTML next to its `shots/` folder,
or pass `--inline` for a single file you can send someone.

## Configuration

All of it in `.env`, see `.env.example`. The ones that matter:

| Variable | What it changes |
|---|---|
| `ASTRA_MODEL` | Which model plays. Needs vision **and** tool calling. |
| `ASTRA_COMPACT_MODEL` | Cheap text model that writes the running summary. |
| `TICKS_PER_STEP` | World time granted after each action. 20 ticks = 1 second. |
| `TICK_MODE` | `think` (freeze across observation and the model call only) or `strict` (never unfreeze). |
| `CONTEXT_TURNS` | Turns kept verbatim before compaction takes over. |
| `COMPACT_EVERY` | How many turns accumulate before the older ones are folded into the summary. |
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
replay.html               built on demand, see below
```

`npm run play -- --resume runs/<timestamp>` picks a run back up: goal, notes and
summary are restored, turn numbering continues.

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

## Actions

`turn`, `look_vertical`, `move`, `go_to`, `jump`, `mine_block`, `place_block`,
`craft`, `equip`, `use_block`, `attack`, `eat`, `drop`, `wait`, `chat`, `remember`,
`set_goal`.

`go_to` uses `mineflayer-pathfinder`, which is a real assist: it walks around
obstacles and digs through them. Without it an agent spends twenty turns failing to
reach a tree ten blocks away. `move` is the honest low-level alternative if you want
to test navigation itself.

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
- **npm here blocks package install scripts**, so `npm install` alone leaves
  node-canvas without its binary and Playwright without a browser. That is what
  `npm run setup` is for.
- **The server is `online-mode=false`** so the bot can join without a Mojang
  account. Keep it on localhost and do not port-forward it.

## Watching it play

Join `localhost` with your own Minecraft 1.21.4 client and spectate. Use any
username other than `Astra`. It can talk to you: `chat` is one of its actions, and
anything you say in chat comes back in its next observation.

## Layout

```
src/
  index.ts          CLI
  loop.ts           the turn loop
  config.ts         .env into one typed object
  world/rcon.ts     RCON connection
  world/tick.ts     freeze / step / unfreeze
  bot/connect.ts    joining the server
  bot/observe.ts    the text half of a turn
  bot/actions.ts    the 17 tools and their mineflayer implementations
  vision/screenshot.ts  prismarine-viewer + headless Chromium
  agent/openrouter.ts   chat completions, retries, cost tracking
  agent/memory.ts       journal, summary, notes, compaction
  agent/prompt.ts       system prompt and per-turn request builder
scripts/
  setup.mjs         the install steps npm install cannot do here
  replay.mjs        builds the replay page from a run directory
server/             install.ps1, start.ps1, and why the settings are what they are
```
