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
    }
  }

  app.get('/api/state', (_req, res) => res.json(snapshot()))

  app.post('/api/act', async (req, res) => {
    const { action, args } = (req.body ?? {}) as { action?: string; args?: Record<string, unknown> }
    if (!action) return res.status(400).json({ ok: false, error: 'no action given' })
    if (busy) return res.status(409).json({ ok: false, error: 'still running the last action' })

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
