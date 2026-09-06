import { config } from './config.js'
import { log } from './util/log.js'
import { newRunDir } from './util/paths.js'
import { connect, disconnect, type Astra } from './bot/connect.js'
import { observe } from './bot/observe.js'
import { Eyes } from './vision/screenshot.js'
import { ServerConsole } from './world/rcon.js'
import { TickControl } from './world/tick.js'
import { Hud } from './world/hud.js'
import { Memory } from './agent/memory.js'
import { OpenRouter } from './agent/openrouter.js'
import { describeSetup } from './agent/prompt.js'
import { describeGuard } from './agent/loop-guard.js'
import { runTurns } from './agent/turns.js'
import { Recorder } from './record/recorder.js'

export interface PlayOptions {
  /** Existing run directory to continue, instead of starting fresh. */
  resume?: string
  /** Objective handed to Astra on turn 1, if it has none yet. */
  goal?: string
  maxTurns?: number
}

/**
 * Stands up a whole session and plays it.
 *
 * The turn loop itself lives in `agent/turns.ts`, because the cockpit runs the
 * same loop against a session it already has rather than building another one.
 * What is left here is the assembly: connect, snapshot, open the eyes, attach
 * the HUD, and take it all down again afterwards.
 */
export async function play(opts: PlayOptions = {}): Promise<void> {
  const runDir = opts.resume ?? newRunDir()
  log.info(`run directory: ${runDir}`)
  log.info(describeSetup())
  log.info(describeGuard())

  const llm = new OpenRouter()
  const memory = new Memory(runDir, llm)
  if (opts.resume) memory.load()
  if (opts.goal) memory.setGoal(opts.goal)

  const console_ = new ServerConsole()
  await console_.connect()
  const ticks = new TickControl(console_)
  await ticks.assertSupported()

  // The snapshot has to happen before the bot joins, or the "before" world
  // already has Astra's first footprints in it.
  const recorder = new Recorder(runDir)
  if (!opts.resume) await recorder.snapshotWorld(console_)

  const bot = await connect()
  recorder.start(bot)

  const recentChat: string[] = []
  bot.on('chat', (username, message) => {
    if (username === bot.username) return
    recentChat.push(`<${username}> ${message}`)
    if (recentChat.length > 6) recentChat.shift()
  })
  bot.on('death', () => {
    recentChat.push('*** You died and respawned. ***')
    log.warn('Astra died')
  })

  const eyes = new Eyes(bot)
  await eyes.open()

  // Anyone spectating the server can now read Astra's reasoning over its head.
  const hud = new Hud(console_)
  await hud.attach(bot.username, 'waking up...')

  let stopping = false
  process.once('SIGINT', () => {
    if (stopping) return
    stopping = true
    log.info('stopping after this turn...')
  })

  try {
    log.info('world frozen; Astra is on the clock')
    await runTurns(
      { bot, eyes, ticks, hud, recorder, memory, llm, runDir, recentChat: () => [...recentChat] },
      { maxTurns: opts.maxTurns ?? config.harness.maxTurns, shouldStop: () => stopping },
    )
  } finally {
    await recorder.stop(bot)
    try {
      await hud.detach()
    } catch {
      // Server may already be gone; the caption dies with it.
    }
    await eyes.close()
    try {
      await ticks.unfreeze()
    } catch (e) {
      log.warn('could not unfreeze the world:', (e as Error).message)
    }
    await console_.end()
    disconnect(bot)
  }
}

/** One-shot: connect, print an observation, leave. Useful for checking the setup. */
export async function observeOnce(): Promise<void> {
  const console_ = new ServerConsole()
  await console_.connect()
  const ticks = new TickControl(console_)
  await ticks.assertSupported()

  const bot: Astra = await connect()
  await new Promise((r) => setTimeout(r, 2000))

  const { renderObservation } = await import('./agent/prompt.js')
  console.log('\n' + renderObservation(observe(bot, 0, [])) + '\n')

  await console_.end()
  disconnect(bot)
}

/** One-shot: connect, render one screenshot to runs/, leave. */
export async function shotOnce(): Promise<void> {
  const bot = await connect()
  const eyes = new Eyes(bot)
  await eyes.open()

  const runDir = newRunDir()
  const { path } = await eyes.captureTo(runDir, 0, 1500)
  log.info(`screenshot written to ${path}`)

  await eyes.close()
  disconnect(bot)
}
