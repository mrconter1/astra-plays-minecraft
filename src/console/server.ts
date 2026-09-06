import { createServer } from 'node:http'
import { join } from 'node:path'
import express from 'express'
import { Server as SocketServer } from 'socket.io'
import { config } from '../config.js'
import { listenOrExplain, log } from '../util/log.js'
import { repoRoot, runsDir } from '../util/paths.js'
import { ProcessManager, type ProcId } from './processes.js'
import { isSafeRunId, listRuns, runDetail } from './runs.js'
import { deleteArchived, newWorld, serverInstalled, worldInfo } from './worlds.js'
import { hotModule } from '../util/hot.js'

/**
 * Node refuses to spawn a .cmd without a shell (CVE-2024-27980), so `npx.cmd`
 * fails with EINVAL on Windows. Running tsx's own entry point under the current
 * node binary sidesteps both the shell and the wrapper.
 */
const TSX_CLI = join(repoRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs')
const NODE = process.execPath
const PWSH = 'powershell'

/** Args for running one of this repo's own CLI commands. */
function harness(...args: string[]): string[] {
  return [TSX_CLI, join('src', 'index.ts'), ...args]
}

export interface ConsoleOptions {
  port?: number
}

/**
 * A local control panel for the harness.
 *
 * Everything here is something you could do from a terminal; the point is not
 * capability but visibility. Runs, their status, the world, and the four ways to
 * watch are all in one place, and a run's live log streams to the page instead of
 * living in whichever terminal happened to launch it.
 *
 * It binds to loopback only. It starts processes and deletes worlds on request,
 * which is exactly the kind of thing that should never be reachable from the
 * network.
 */
export async function serveConsole(opts: ConsoleOptions = {}): Promise<void> {
  const port = opts.port ?? 3020
  const procs = new ProcessManager()

  const app = express()
  app.use(express.json())

  // Re-read on change so editing the UI does not mean restarting a server that
  // owns the Minecraft process and any run in flight.
  const page = hotModule<() => string>(
    new URL('./page.js', import.meta.url).href,
    (m) => m.consolePage,
  )
  app.get('/', async (_req, res) => res.type('html').send((await page())()))

  // Screenshots and built replay pages, so a run's own artefacts are browsable.
  app.use('/runs', express.static(runsDir))

  app.get('/api/state', (_req, res) => res.json(snapshot()))

  app.get('/api/run/:id', (req, res) => {
    const id = req.params.id
    if (!isSafeRunId(id)) return res.status(400).json({ error: 'bad run id' })
    const detail = runDetail(id)
    if (!detail) return res.status(404).json({ error: 'no such run' })
    return res.json(detail)
  })

  app.get('/api/logs/:id', (req, res) => {
    const id = req.params.id as ProcId
    res.json({ lines: procs.logs(id) })
  })

  app.post('/api/action', async (req, res) => {
    try {
      const result = await handle(req.body ?? {})
      broadcast()
      res.json({ ok: true, ...result })
    } catch (e) {
      res.status(400).json({ ok: false, error: (e as Error).message })
    }
  })

  const http = createServer(app)
  const io = new SocketServer(http, { path: '/socket.io' })

  io.on('connection', (socket) => {
    socket.emit('state', snapshot())
    socket.on('watch', (id: ProcId) => socket.emit('logs', { id, lines: procs.logs(id) }))
  })

  procs.on('line', (id: ProcId, line: string) => io.emit('line', { id, line }))
  procs.on('state', () => broadcast())

  // The runs list changes as a live run writes turns, and polling one directory
  // is cheaper than watching it.
  setInterval(broadcast, 3000)

  function snapshot() {
    return {
      processes: procs.allStates(),
      runs: listRuns(),
      world: worldInfo(),
      installed: serverInstalled(),
      defaults: {
        model: config.openrouter.model,
        compactModel: config.openrouter.compactModel,
        ticksPerStep: config.harness.ticksPerStep,
        contextTurns: config.harness.contextTurns,
        compactEvery: config.harness.compactEvery,
        version: config.mc.version,
      },
      ports: { game: config.mc.port, replayGame: 25566, replayWeb: 3010, console: port, cockpit: 3030, viewer: 3007 },
    }
  }

  function broadcast() {
    io.emit('state', snapshot())
  }

  async function handle(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const action = String(body.action ?? '')

    switch (action) {
      case 'server-start':
        if (!serverInstalled()) {
          throw new Error('The server is not installed. Run: npm run server:install -- -AcceptEula')
        }
        procs.start('server', PWSH, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'server/start.ps1'], 'main world')
        return {}

      case 'server-stop':
        await procs.stop('server')
        return {}

      case 'new-world': {
        const seed = String(body.seed ?? '')
        const out = await newWorld(seed, procs.isRunning('server'))
        return out
      }

      case 'delete-archived':
        await deleteArchived(String(body.name ?? ''))
        return {}

      case 'play-start': {
        if (!procs.isRunning('server')) {
          throw new Error('Start the Minecraft server first; the harness has nothing to join.')
        }
        if (procs.isRunning('manual')) {
          throw new Error('A manual session is running. Stop it before starting a model run.')
        }
        const args = harness('play')

        const goal = String(body.goal ?? '').trim()
        if (goal) args.push('--goal', goal)

        const turns = Number(body.turns ?? 0)
        if (Number.isFinite(turns) && turns > 0) args.push('--turns', String(Math.floor(turns)))

        const resume = String(body.resume ?? '').trim()
        if (resume) {
          if (!isSafeRunId(resume)) throw new Error('bad run id')
          args.push('--resume', join('runs', resume))
        }

        procs.start('play', NODE, args, goal || (resume ? `resuming ${resume}` : 'no goal'))
        return {}
      }

      case 'manual-start': {
        if (!procs.isRunning('server')) {
          throw new Error('Start the Minecraft server first; there is nothing to join.')
        }
        if (procs.isRunning('play')) {
          // Two bots called Astra cannot both be on the server.
          throw new Error('A model run is in progress. Stop it before taking the controls yourself.')
        }
        procs.start('manual', NODE, harness('manual'), 'you have the controls')
        await new Promise((r) => setTimeout(r, 3000))
        return { url: 'http://127.0.0.1:3030' }
      }

      case 'manual-stop':
        await procs.stop('manual')
        return {}

      case 'play-stop':
        // The loop traps SIGINT and finishes the turn in flight, so the run ends
        // with its journal and usage written rather than truncated.
        await procs.stop('play', 40_000)
        return {}

      case 'replay-game': {
        const id = String(body.run ?? '')
        if (!isSafeRunId(id)) throw new Error('bad run id')

        if (!procs.isRunning('replay-server')) {
          procs.start(
            'replay-server',
            PWSH,
            ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'server/replay.ps1', '-Run', join('runs', id), '-Rebuild'],
            id,
          )
          // The ghost cannot join before the world has finished loading.
          await new Promise((r) => setTimeout(r, 12_000))
        }

        procs.start('replay-ghost', NODE, harness('replay-game', '--run', join('runs', id)), id)
        return {}
      }

      case 'replay-game-stop':
        await procs.stop('replay-ghost')
        await procs.stop('replay-server')
        return {}

      case 'replay-web': {
        const id = String(body.run ?? '')
        if (!isSafeRunId(id)) throw new Error('bad run id')
        if (procs.isRunning('replay-web')) await procs.stop('replay-web')
        procs.start('replay-web', NODE, harness('replay-web', '--run', join('runs', id)), id)
        await new Promise((r) => setTimeout(r, 2500))
        return { url: 'http://127.0.0.1:3010' }
      }

      case 'replay-web-stop':
        await procs.stop('replay-web')
        return {}

      case 'build-slideshow': {
        const id = String(body.run ?? '')
        if (!isSafeRunId(id)) throw new Error('bad run id')
        const { execFile } = await import('node:child_process')
        await new Promise<void>((resolve, reject) => {
          execFile(
            process.execPath,
            [join(repoRoot, 'scripts', 'replay.mjs'), join('runs', id)],
            { cwd: repoRoot },
            (err) => (err ? reject(err) : resolve()),
          )
        })
        return { url: `/runs/${id}/replay.html` }
      }

      default:
        throw new Error(`unknown action "${action}"`)
    }
  }

  const shutdown = async () => {
    log.info('shutting down; stopping everything it started')
    await procs.stopAll()
    process.exit(0)
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)

  // Loopback only: this endpoint starts processes and can retire worlds.
  await listenOrExplain(http, port, '127.0.0.1', 'control panel')
  log.info(`control panel on http://127.0.0.1:${port}`)
}
