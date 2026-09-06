import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { config } from './config.js'
import { log, sleep } from './util/log.js'
import { repoRoot, serverDir } from './util/paths.js'

/**
 * One command that gets you from a cold machine to a playable cockpit.
 *
 * It drives the control panel's own API rather than spawning the server and the
 * cockpit itself. That matters: the panel owns its children, cleans them up on
 * exit, and its UI shows what is running. Starting things behind its back would
 * give you a panel insisting nothing is running while a server hums away.
 */

const PANEL = 3020
const COCKPIT = 3030

interface Step {
  what: string
  run: () => Promise<void>
}

async function post(action: string, body: Record<string, unknown> = {}): Promise<any> {
  const res = await fetch(`http://127.0.0.1:${PANEL}/api/action`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...body }),
  })
  const json = await res.json()
  if (!json.ok) throw new Error(json.error ?? `${action} failed`)
  return json
}

async function panelLogs(id: string): Promise<string[]> {
  try {
    const res = await fetch(`http://127.0.0.1:${PANEL}/api/logs/${id}`)
    return (await res.json()).lines ?? []
  } catch {
    return []
  }
}

/** Polls until `check` passes, or gives up with a message worth reading. */
async function until(check: () => Promise<boolean>, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await sleep(1000)
  }
  throw new Error(`Timed out waiting for ${what} after ${Math.round(timeoutMs / 1000)}s.`)
}

function openBrowser(url: string): void {
  const [cmd, args] =
    process.platform === 'win32'
      ? ['cmd', ['/c', 'start', '""', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]]
  execFile(cmd, args, () => {
    // No browser is not a failure; the URL is printed either way.
  })
}

/** Things that are cheaper to catch now than halfway through starting a server. */
function preflight(): void {
  const problems: string[] = []

  if (!existsSync(join(serverDir, 'jar-path.txt'))) {
    problems.push('The Minecraft server is not installed.\n    Run: npm run server:install -- -AcceptEula')
  } else if (!existsSync(join(serverDir, 'eula.txt'))) {
    problems.push("Mojang's EULA has not been accepted.\n    Run: npm run server:install -- -AcceptEula")
  }

  if (!existsSync(join(repoRoot, '.env'))) {
    problems.push('There is no .env yet.\n    Copy .env.example to .env and put your OpenRouter key in it.')
  } else if (!config.openrouter.apiKey || config.openrouter.apiKey.startsWith('sk-or-v1-...')) {
    // Driving by hand still works without a key, so this is a warning, not a stop.
    log.warn('OPENROUTER_API_KEY is not set: you can drive by hand, but giving it a goal will fail.')
  }

  if (problems.length > 0) {
    throw new Error(`Not ready to start:\n\n  - ${problems.join('\n\n  - ')}\n`)
  }
}

export async function startEverything(): Promise<void> {
  preflight()

  const { ProcessManager } = await import('./console/processes.js')
  const procs = new ProcessManager()

  const tsxCli = join(repoRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs')

  const steps: Step[] = [
    {
      what: 'control panel',
      run: async () => {
        procs.start('panel', process.execPath, [tsxCli, join('src', 'index.ts'), 'console'], 'control panel')
        await until(
          async () => {
            try {
              const res = await fetch(`http://127.0.0.1:${PANEL}/api/state`)
              return res.ok
            } catch {
              return false
            }
          },
          60_000,
          'the control panel',
        )
      },
    },
    {
      what: 'Minecraft server',
      run: async () => {
        await post('server-start')
        // "Done (Ns)" is the server saying the world is loaded and joinable.
        await until(
          async () => (await panelLogs('server')).some((l) => l.includes('Done (')),
          180_000,
          'the world to finish loading',
        )
      },
    },
    {
      what: 'cockpit',
      run: async () => {
        await post('manual-start')
        await until(
          async () => {
            try {
              const res = await fetch(`http://127.0.0.1:${COCKPIT}/api/state`)
              return res.ok
            } catch {
              return false
            }
          },
          90_000,
          'the cockpit',
        )
      },
    },
  ]

  try {
    for (const [i, step] of steps.entries()) {
      log.info(`(${i + 1}/${steps.length}) starting the ${step.what}...`)
      await step.run()
    }
  } catch (e) {
    log.error((e as Error).message)
    await procs.stopAll()
    throw e
  }

  const url = `http://127.0.0.1:${COCKPIT}`
  log.info('')
  log.info(`  cockpit        ${url}`)
  log.info(`  control panel  http://127.0.0.1:${PANEL}`)
  log.info(`  minecraft      localhost:${config.mc.port}  (join with a ${config.mc.version} client, any name but ${config.mc.username})`)
  log.info('')
  log.info('  Give it a goal in the cockpit, or drive it yourself. Ctrl-C here stops everything.')
  log.info('')
  openBrowser(url)

  await new Promise<void>((resolve) => {
    let closing = false
    const shutdown = async () => {
      if (closing) return
      closing = true
      log.info('shutting down...')
      await procs.stopAll()
      resolve()
    }
    process.once('SIGINT', () => void shutdown())
    process.once('SIGTERM', () => void shutdown())
  })
}
