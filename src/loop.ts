import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { config } from './config.js'
import { log } from './util/log.js'
import { newRunDir } from './util/paths.js'
import { connect, disconnect, type Astra } from './bot/connect.js'
import { observe } from './bot/observe.js'
import { runAction, toolSchemas, type ActionContext } from './bot/actions.js'
import { Eyes } from './vision/screenshot.js'
import { ServerConsole } from './world/rcon.js'
import { TickControl } from './world/tick.js'
import { Hud } from './world/hud.js'
import { Memory } from './agent/memory.js'
import { OpenRouter } from './agent/openrouter.js'
import { buildMessages, describeSetup } from './agent/prompt.js'
import { describeGuard, LoopGuard } from './agent/loop-guard.js'
import { Recorder } from './record/recorder.js'

export interface PlayOptions {
  /** Existing run directory to continue, instead of starting fresh. */
  resume?: string
  /** Objective handed to Astra on turn 1, if it has none yet. */
  goal?: string
  maxTurns?: number
}

/**
 * One turn of play:
 *
 *   freeze -> screenshot + observe -> model call -> unfreeze -> act -> freeze -> step ticks
 *
 * The freeze is the whole point. Thinking is slow and the model call is the slow
 * part of it, so the world must not be running while it happens. Time only moves
 * when the harness says so.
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

  const guard = new LoopGuard()
  let finishedBecause: string | null = null
  /** Carried into the next turn's observation when the guard has something to say. */
  let nudge: string | null = null

  const ctx: ActionContext = {
    bot,
    remember: (note) => memory.remember(note),
    setGoal: (goal) => memory.setGoal(goal),
    finish: (reason) => {
      finishedBecause = reason
    },
  }

  let stopping = false
  const stop = () => {
    if (stopping) return
    stopping = true
    log.info('stopping after this turn...')
  }
  process.once('SIGINT', stop)

  const maxTurns = opts.maxTurns ?? config.harness.maxTurns
  let turn = memory.lastTurn
  let previousShot: Buffer | undefined

  try {
    // Start frozen: nothing should move between joining and the first decision.
    await ticks.freeze()
    log.info('world frozen; Astra is on the clock')

    while (!stopping && (maxTurns === 0 || turn < maxTurns)) {
      turn++

      // ---- look ------------------------------------------------------------
      const tThinkStart = recorder.mark()
      const { png } = await eyes.captureTo(runDir, turn)
      const obs = observe(bot, turn, nudge ? [...recentChat, `*** ${nudge} ***`] : [...recentChat])
      nudge = null

      // ---- think -----------------------------------------------------------
      const messages = buildMessages(memory, obs, { current: png, previous: previousShot })
      const completion = await llm.chat({
        messages,
        tools: toolSchemas(),
        toolChoice: 'required',
        temperature: 0.7,
      })

      const call = completion.toolCalls[0]
      // Reasoning models answer with content:null and put everything in the
      // reasoning field, so take whichever the model actually filled in.
      const thought = (completion.text.trim() || completion.reasoning.trim()).slice(0, 4000)

      if (!call) {
        // The model answered without choosing an action. Record it and move on
        // rather than burning the turn silently.
        log.step(turn, `no action chosen (finish: ${completion.finishReason})`)
        memory.record({
          turn,
          at: new Date().toISOString(),
          thought,
          action: 'none',
          args: {},
          result: 'No action was chosen this turn.',
          position: obs.position,
          health: obs.vitals.health,
          food: obs.vitals.food,
          cost: completion.usage.cost,
        })
        previousShot = png
        continue
      }

      let args: Record<string, unknown> = {}
      try {
        args = call.function.arguments ? (JSON.parse(call.function.arguments) as Record<string, unknown>) : {}
      } catch {
        args = {}
      }

      if (thought) log.step(turn, thought.split('\n')[0]?.slice(0, 140) ?? '')
      log.step(turn, `-> ${call.function.name}(${JSON.stringify(args)})`)

      // Put the thought overhead before the action runs, so a spectator reads the
      // reasoning and then watches it play out.
      await hud.setThought(thought || '(no reasoning given)', turn)
      await hud.status(`turn ${turn}  |  ${call.function.name}  |  $${llm.totals.cost.toFixed(4)}`)

      // ---- act -------------------------------------------------------------
      const tActStart = recorder.mark()
      const result = await ticks.duringAction(() => runAction(ctx, call.function.name, args))

      // ---- let time pass ---------------------------------------------------
      // `wait` is the one action whose whole purpose is elapsed time, so it sets
      // its own, longer dose.
      const waitSeconds = call.function.name === 'wait' ? Number(args.seconds ?? 3) : 0
      const stepTicks = waitSeconds > 0 ? Math.round(waitSeconds * 20) : config.harness.ticksPerStep
      await ticks.step(stepTicks)
      const tActEnd = recorder.mark()

      recorder.recordTurn({ turn, tThinkStart, tActStart, tActEnd, thought, action: call.function.name, args, result })

      log.step(turn, `<- ${result}  [$${llm.totals.cost.toFixed(4)} total]`)

      const verdict = guard.check(call.function.name, args)
      if (verdict.warning) {
        nudge = verdict.warning
        log.warn(`turn ${turn}: repeating; nudging`)
      }
      if (verdict.stop) {
        finishedBecause = `stopped by the loop guard: ${call.function.name} repeated with no effect`
        log.warn(finishedBecause)
      }

      memory.record({
        turn,
        at: new Date().toISOString(),
        thought,
        action: call.function.name,
        args,
        result,
        position: obs.position,
        health: obs.vitals.health,
        food: obs.vitals.food,
        cost: completion.usage.cost,
      })

      await hud.follow(bot.username)

      if (finishedBecause) {
        log.info(`run ending: ${finishedBecause}`)
        previousShot = png
        break
      }

      // ---- compact ---------------------------------------------------------
      await memory.compactIfNeeded()

      previousShot = png
    }
  } finally {
    log.info(`run finished at turn ${turn}. Usage: ${llm.summary()}`)
    writeFileSync(
      join(runDir, 'usage.json'),
      JSON.stringify(
        {
          turns: turn,
          ...llm.totals,
          model: config.openrouter.model,
          endedBecause: finishedBecause ?? (stopping ? 'interrupted' : 'reached the turn limit'),
        },
        null,
        2,
      ),
      'utf8',
    )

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
