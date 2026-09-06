import { createServer } from 'node:http'
import express from 'express'
import { Server as SocketServer } from 'socket.io'
import { mineflayer as mineflayerViewer } from 'prismarine-viewer'
import { config } from '../config.js'
import { listenOrExplain, log } from '../util/log.js'
import { connect, disconnect, type Astra } from '../bot/connect.js'
import { observe } from '../bot/observe.js'
import { activeActions, runAction, type ActionContext } from '../bot/actions.js'
import { renderObservation } from '../agent/prompt.js'
import { ServerConsole } from '../world/rcon.js'
import { TickControl } from '../world/tick.js'
import { Hud } from '../world/hud.js'
import { spectateBot } from '../world/spectate.js'
import { Eyes } from '../vision/screenshot.js'
import { Memory } from '../agent/memory.js'
import { OpenRouter } from '../agent/openrouter.js'
import { runTurns } from '../agent/turns.js'
import { Recorder } from '../record/recorder.js'
import { newRunDir } from '../util/paths.js'
import { hotModule } from '../util/hot.js'

export interface ManualOptions {
  /** Control API and socket for the cockpit. */
  port?: number
  /** Where prismarine-viewer serves the live first-person render. */
  viewerPort?: number
  /** Leave the world running rather than frozen between actions. */
  live?: boolean
}

/**
 * A session with no model attached: you drive.
 *
 * This exists because the fastest way to understand what the action layer
 * actually does is to use it yourself. It costs nothing, it never calls
 * OpenRouter, and it runs the same `runAction` the agent runs, so what you feel
 * here is exactly what Astra feels.
 *
 * It also answers a question the screenshots could not. The stills are only what
 * the model is shown once per turn; the viewer is a continuous render at 20 Hz.
 * Watching it live is the difference between a flipbook and seeing the camera
 * actually swing when you aim.
 */
export async function serveManual(opts: ManualOptions = {}): Promise<void> {
  const port = opts.port ?? 3030
  const viewerPort = opts.viewerPort ?? 3007

  const console_ = new ServerConsole()
  await console_.connect()
  const ticks = new TickControl(console_)
  await ticks.assertSupported()

  const bot = await connect()
  log.info('manual session: no model attached, nothing will be spent')

  // The same live view the harness screenshots from, served for a human instead.
  mineflayerViewer(bot, { port: viewerPort, firstPerson: true, viewDistance: 6 })

  const hud = new Hud(console_, 'astra_manual_hud')
  await hud.attach(bot.username, 'you have the controls')

  const chat: string[] = []
  bot.on('chat', (username, message) => {
    if (username === bot.username) return
    chat.push(`<${username}> ${message}`)
    if (chat.length > 6) chat.shift()
  })

  // Frozen by default, the same contract the agent plays under. Unfreezing is a
  // toggle rather than the default because a frozen world is what makes a single
  // action legible: nothing else moves while you look at the result.
  let frozen = !opts.live
  if (frozen) await ticks.freeze()

  const ctx: ActionContext = {
    bot,
    remember: (note) => log.info(`note: ${note}`),
    setGoal: (goal) => log.info(`goal: ${goal}`),
  }

  const app = express()
  app.use(express.json())

  // Same reason as the panel: the cockpit owns a live bot and a viewer.
  const page = hotModule<() => string>(
    new URL('./page.js', import.meta.url).href,
    (m) => m.cockpitPage,
  )
  app.get('/', async (_req, res) => res.type('html').send((await page())()))

  const http = createServer(app)
  const io = new SocketServer(http, { path: '/socket.io' })

  let turn = 0
  let busy = false

  /** Set while the model is playing, so the cockpit can show and stop it. */
  let agent: {
    runDir: string
    goal: string
    stop: boolean
    turns: number
    cost: number
    ended: string | null
  } | null = null

  function snapshot() {
    const obs = observe(bot, turn, [...chat])
    return {
      turn,
      frozen,
      busy,
      viewerPort,
      observation: obs,
      readout: renderObservation(obs),
      actions: activeActions().map((a) => ({
        name: a.name,
        description: a.description,
        properties: a.properties,
        required: a.required ?? [],
      })),
      mode: config.harness.embodied ? 'embodied' : 'assisted',
      agent: agent
        ? {
            running: agent.ended === null,
            goal: agent.goal,
            turns: agent.turns,
            cost: agent.cost,
            ended: agent.ended,
            runDir: agent.runDir.split(/[\/]/).pop(),
          }
        : null,
    }
  }

  app.get('/api/state', (_req, res) => res.json(snapshot()))

  app.post('/api/act', async (req, res) => {
    const { action, args } = (req.body ?? {}) as { action?: string; args?: Record<string, unknown> }
    if (!action) return res.status(400).json({ ok: false, error: 'no action given' })
    if (busy) return res.status(409).json({ ok: false, error: 'still running the last action' })
    if (agent && agent.ended === null) {
      return res.status(409).json({ ok: false, error: 'the model has the controls; stop it first' })
    }

    busy = true
    io.emit('busy', true)
    turn++

    try {
      // Same path the agent takes: unfreeze for the action, refreeze, then let a
      // measured slice of world time pass.
      const result = frozen
        ? await ticks.duringAction(() => runAction(ctx, action, args ?? {}))
        : await runAction(ctx, action, args ?? {})

      if (frozen) await ticks.step(config.harness.ticksPerStep)

      await hud.setThought(`${action}(${JSON.stringify(args ?? {})})`, turn)
      log.info(`${action}(${JSON.stringify(args ?? {})}) -> ${result}`)

      const state = snapshot()
      io.emit('result', { turn, action, args: args ?? {}, result, state })
      return res.json({ ok: true, result, state })
    } catch (e) {
      const message = (e as Error).message
      io.emit('result', { turn, action, args: args ?? {}, result: `failed: ${message}`, state: snapshot() })
      return res.status(500).json({ ok: false, error: message })
    } finally {
      busy = false
      io.emit('busy', false)
    }
  })

  /**
   * Hands the controls to the model.
   *
   * The loop runs against this session's own bot, viewer and HUD, so the live
   * view keeps working and you watch it play in the same window you were just
   * driving in. It runs until the model calls finish, the loop guard gives up,
   * or you press stop.
   */
  app.post('/api/run', async (req, res) => {
    const goal = String((req.body ?? {}).goal ?? '').trim()
    if (!goal) return res.status(400).json({ ok: false, error: 'give it a goal' })
    if (agent && agent.ended === null) return res.status(409).json({ ok: false, error: 'already running' })
    if (busy) return res.status(409).json({ ok: false, error: 'an action is still running' })

    const maxTurns = Number((req.body ?? {}).maxTurns ?? 0)
    const runDir = newRunDir()

    const llm = new OpenRouter()
    const memory = new Memory(runDir, llm)
    memory.setGoal(goal)

    const recorder = new Recorder(runDir)
    await recorder.snapshotWorld(console_)
    recorder.start(bot)

    // The cockpit's viewer is already serving the live view; a second one would
    // just fail to bind.
    const eyes = new Eyes(bot, { reuseViewer: true, port: viewerPort })
    await eyes.open()

    if (!frozen) {
      frozen = true
      await ticks.freeze()
    }

    agent = { runDir, goal, stop: false, turns: 0, cost: 0, ended: null }
    io.emit('agent', { running: true, goal, turns: 0 })
    log.info(`cockpit: model playing "${goal}"`)

    // Deliberately not awaited: the browser gets its answer now and watches the
    // turns arrive over the socket.
    void runTurns(
      { bot, eyes, ticks, hud, recorder, memory, llm, runDir, recentChat: () => [...chat] },
      { maxTurns: Number.isFinite(maxTurns) && maxTurns > 0 ? maxTurns : 0, shouldStop: () => agent?.stop ?? false },
      {
        onTurn: (record) => {
          if (!agent) return
          agent.turns = record.turn
          agent.cost += record.cost
          turn = record.turn
          io.emit('agent-turn', { ...record, state: snapshot() })
        },
        onEnd: (reason) => {
          if (agent) agent.ended = reason
          log.info(`cockpit: model stopped (${reason})`)
          io.emit('agent', { running: false, ended: reason, state: snapshot() })
        },
      },
    )
      .catch((e) => {
        const message = (e as Error).message
        if (agent) agent.ended = `failed: ${message}`
        log.error(`cockpit run failed: ${message}`)
        io.emit('agent', { running: false, ended: `failed: ${message}`, state: snapshot() })
      })
      .finally(() => {
        void eyes.close()
        void recorder.stop(bot)
      })

    return res.json({ ok: true, runDir })
  })

  app.post('/api/stop', (_req, res) => {
    if (!agent || agent.ended !== null) return res.json({ ok: true, running: false })
    agent.stop = true
    log.info('cockpit: stopping the model after this turn')
    return res.json({ ok: true, stopping: true })
  })

  app.post('/api/spectate', async (req, res) => {
    const player = String((req.body ?? {}).player ?? '').trim()
    const out = await spectateBot(console_, player, bot.username)
    return res.status(out.ok ? 200 : 400).json(out)
  })

  app.post('/api/freeze', async (req, res) => {
    const want = Boolean((req.body ?? {}).frozen)
    if (want === frozen) return res.json({ ok: true, frozen })
    frozen = want
    if (frozen) await ticks.freeze()
    else await ticks.unfreeze()
    io.emit('state', snapshot())
    return res.json({ ok: true, frozen })
  })

  io.on('connection', (socket) => {
    socket.emit('state', snapshot())
  })

  // A steady pulse so the cockpit's readout tracks the world even when the world
  // is what changed rather than the player.
  setInterval(() => {
    if (!busy) io.emit('state', snapshot())
  }, 1000)

  const shutdown = async () => {
    log.info('manual session closing')
    try {
      await hud.detach()
      await ticks.unfreeze()
    } catch {
      // Server already gone.
    }
    await console_.end()
    disconnect(bot as Astra)
    process.exit(0)
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)

  await listenOrExplain(http, port, '127.0.0.1', 'cockpit')
  log.info(`cockpit on http://127.0.0.1:${port}`)
  log.info(`live view on http://127.0.0.1:${viewerPort}`)
}
