import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { config } from '../config.js'
import { log } from '../util/log.js'
import { observe } from '../bot/observe.js'
import { runAction, toolSchemas, type ActionContext } from '../bot/actions.js'
import type { Astra } from '../bot/connect.js'
import type { Eyes } from '../vision/screenshot.js'
import type { TickControl } from '../world/tick.js'
import type { Hud } from '../world/hud.js'
import type { Recorder } from '../record/recorder.js'
import type { Memory, TurnRecord } from './memory.js'
import type { OpenRouter } from './openrouter.js'
import { buildMessages } from './prompt.js'
import { LoopGuard } from './loop-guard.js'

/**
 * The turn loop, separated from the job of building a session.
 *
 * It was inlined in `play`, which meant the only way to run the agent was to
 * stand up an entire session first: connect a bot, open a viewer, attach a HUD.
 * The cockpit already has all of those and a live view pointed at them, so
 * running a goal from there needs the loop to accept an existing session rather
 * than insist on making its own.
 */

export interface TurnDeps {
  bot: Astra
  eyes: Eyes
  ticks: TickControl
  hud: Hud
  recorder: Recorder
  memory: Memory
  llm: OpenRouter
  runDir: string
  /** Chat Astra has heard, newest last. */
  recentChat: () => string[]
}

export interface TurnOptions {
  maxTurns?: number
  /** Consulted before each turn, so a caller can stop the run from outside. */
  shouldStop?: () => boolean
}

export interface TurnHooks {
  onTurn?: (record: TurnRecord) => void
  onEnd?: (reason: string, turns: number) => void
}

export interface TurnOutcome {
  turns: number
  endedBecause: string
}

/**
 * Plays until the model calls `finish`, the loop guard gives up, the turn cap is
 * reached, or the caller asks it to stop.
 */
export async function runTurns(
  deps: TurnDeps,
  opts: TurnOptions = {},
  hooks: TurnHooks = {},
): Promise<TurnOutcome> {
  const { bot, eyes, ticks, hud, recorder, memory, llm, runDir } = deps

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

  const maxTurns = opts.maxTurns ?? config.harness.maxTurns
  let turn = memory.lastTurn
  let previousShot: Buffer | undefined
  let interrupted = false

  try {
    // Start frozen: nothing should move between joining and the first decision.
    await ticks.freeze()

    while (maxTurns === 0 || turn < maxTurns) {
      if (opts.shouldStop?.()) {
        interrupted = true
        break
      }
      turn++

      // ---- look ------------------------------------------------------------
      const tThinkStart = recorder.mark()
      const { png } = await eyes.captureTo(runDir, turn)
      const chat = deps.recentChat()
      const obs = observe(bot, turn, nudge ? [...chat, `*** ${nudge} ***`] : chat)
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
        const record: TurnRecord = {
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
        }
        memory.record(record)
        hooks.onTurn?.(record)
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

      const record: TurnRecord = {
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
      }
      memory.record(record)
      hooks.onTurn?.(record)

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
    // The while condition already stopped us; say so accurately.
    if (!finishedBecause && !interrupted && maxTurns !== 0 && turn >= maxTurns) {
      finishedBecause = `reached the turn limit of ${maxTurns}`
    }
  }

  const endedBecause = finishedBecause ?? (interrupted ? 'stopped by you' : 'ran out of turns')

  log.info(`run finished at turn ${turn}. Usage: ${llm.summary()}`)
  writeFileSync(
    join(runDir, 'usage.json'),
    JSON.stringify(
      { turns: turn, ...llm.totals, model: config.openrouter.model, endedBecause },
      null,
      2,
    ),
    'utf8',
  )

  hooks.onEnd?.(endedBecause, turn)
  return { turns: turn, endedBecause }
}
