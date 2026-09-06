import { log } from './util/log.js'
import { observeOnce, play, shotOnce } from './loop.js'
import { newestRun } from './util/paths.js'

const USAGE = `astra-plays-minecraft

  npm start                          start everything and open the cockpit

  npm run play                       start a new run
  npm run play -- --goal "..."       start with an objective
  npm run play -- --turns 50         stop after 50 turns
  npm run play -- --resume runs/...  continue a previous run

  npm run observe                    print one observation and exit
  npm run shot                       render one screenshot and exit

  npm run server:replay -- -Run runs/...   start the replay server (own window)
  npm run replay:game                drive the ghost on the replay server
  npm run replay:game -- --run runs/... --clock real --speed 2
  npm run replay:web                 orbit replay in a browser, no client needed

  npm run console                    control panel at http://127.0.0.1:3020
  npm run manual                     drive the bot yourself, no model, no cost

The server must already be running (npm run server:start), except for the
control panel, which can start it for you.`

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`)
  if (i === -1) return undefined
  return argv[i + 1]
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  const command = argv[0] ?? 'play'

  switch (command) {
    case 'play': {
      const turns = flag(argv, 'turns')
      await play({
        goal: flag(argv, 'goal'),
        resume: flag(argv, 'resume'),
        maxTurns: turns ? Number(turns) : undefined,
      })
      break
    }
    case 'observe':
      await observeOnce()
      break
    case 'shot':
      await shotOnce()
      break

    case 'replay-game': {
      const { Ghost } = await import('./replay/ghost.js')
      const speed = flag(argv, 'speed')
      const clockArg = flag(argv, 'clock')
      const ghost = new Ghost({
        runDir: flag(argv, 'run') ?? newestRun(),
        port: Number(flag(argv, 'port') ?? 25566),
        rconPort: Number(flag(argv, 'rcon') ?? 25576),
        clock: clockArg === 'real' ? 'real' : 'game',
        speed: speed ? Number(speed) : 1,
        autoplay: !argv.includes('--paused'),
      })
      await ghost.start()
      // The ghost lives until interrupted; the loop is its own timer. Both
      // signals are handled, because a SIGTERM that skipped cleanup would leave
      // an orphaned caption entity floating in the replay world.
      await new Promise<void>((resolve) => {
        let closing = false
        const shutdown = () => {
          if (closing) return
          closing = true
          void ghost.stop().then(resolve)
        }
        process.once('SIGINT', shutdown)
        process.once('SIGTERM', shutdown)
      })
      break
    }
    case 'replay-web': {
      const { serveWebReplay } = await import('./replay/web.js')
      const speed = flag(argv, 'speed')
      const clockArg = flag(argv, 'clock')
      await serveWebReplay({
        runDir: flag(argv, 'run') ?? newestRun(),
        port: Number(flag(argv, 'port') ?? 3010),
        clock: clockArg === 'real' ? 'real' : 'game',
        speed: speed ? Number(speed) : 1,
      })
      await new Promise<void>((resolve) => {
        process.once('SIGINT', resolve)
        process.once('SIGTERM', resolve)
      })
      break
    }

    case 'manual': {
      const { serveManual } = await import('./manual/session.js')
      await serveManual({
        port: Number(flag(argv, 'port') ?? 3030),
        viewerPort: Number(flag(argv, 'viewer') ?? 3007),
        live: argv.includes('--live'),
      })
      await new Promise<void>(() => {
        // serveManual installs its own signal handlers for cleanup.
      })
      break
    }

    case 'start': {
      const { startEverything } = await import('./start.js')
      await startEverything()
      break
    }

    case 'console': {
      const { serveConsole } = await import('./console/server.js')
      await serveConsole({ port: Number(flag(argv, 'port') ?? 3020) })
      await new Promise<void>(() => {
        // serveConsole installs its own signal handlers so it can stop whatever
        // it started; this just keeps the process alive until then.
      })
      break
    }

    default:
      console.log(USAGE)
      process.exitCode = 1
  }
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    log.error((e as Error).stack ?? String(e))
    process.exit(1)
  })
