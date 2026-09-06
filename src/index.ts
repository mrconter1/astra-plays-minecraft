import { log } from './util/log.js'
import { observeOnce, play, shotOnce } from './loop.js'

const USAGE = `astra-plays-minecraft

  npm run play                       start a new run
  npm run play -- --goal "..."       start with an objective
  npm run play -- --turns 50         stop after 50 turns
  npm run play -- --resume runs/...  continue a previous run

  npm run observe                    print one observation and exit
  npm run shot                       render one screenshot and exit

The server must already be running (npm run server:start).`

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
