import { createWriteStream, existsSync, type WriteStream } from 'node:fs'
import { cp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { serverDir } from '../util/paths.js'
import { log, sleep } from '../util/log.js'
import type { Astra } from '../bot/connect.js'
import type { ServerConsole } from '../world/rcon.js'

/**
 * Records a run so it can be re-enacted later, in Minecraft or in a browser.
 *
 * Three things are needed for that, and the still screenshots are none of them:
 *
 * 1. `world-start/` - the world as it was BEFORE the bot touched anything. Without
 *    it there is nothing to replay into: the live world already has the tree
 *    chopped down.
 * 2. `track.jsonl` - where the body was, at up to 20 Hz. This is what makes the
 *    ghost move like a player rather than teleport between turns.
 * 3. `events.jsonl` - block changes as they happened, and one record per turn
 *    carrying the thought, the action and the two timestamps that let a replay
 *    choose between real time and game time.
 */

export interface TrackSample {
  /** Milliseconds since recording started. */
  t: number
  x: number
  y: number
  z: number
  /** Radians, mineflayer convention. */
  yaw: number
  pitch: number
  onGround: boolean
}

export type RecordedEvent =
  | {
      type: 'block'
      t: number
      x: number
      y: number
      z: number
      from: string
      to: string
    }
  | {
      type: 'turn'
      turn: number
      /** When the harness started looking, i.e. when thinking began. */
      tThinkStart: number
      /** When the chosen action started running. */
      tActStart: number
      /** When the action and its tick dose finished. */
      tActEnd: number
      thought: string
      action: string
      args: Record<string, unknown>
      result: string
    }

const EPSILON_POS = 0.02
const EPSILON_ANGLE = 0.01
/** Never let more than this many ticks pass without a sample, even standing still. */
const KEYFRAME_TICKS = 20

export class Recorder {
  private t0 = Date.now()
  private track: WriteStream | null = null
  private events: WriteStream | null = null
  private last: TrackSample | null = null
  private sinceKeyframe = 0
  private samples = 0
  private blocks = 0
  private onTick: (() => void) | null = null
  private onBlock: ((oldBlock: unknown, newBlock: unknown) => void) | null = null

  constructor(private readonly runDir: string) {}

  private now(): number {
    return Date.now() - this.t0
  }

  /**
   * Copies the world aside before anything touches it.
   *
   * The server is running and holds files open, so this asks it to flush and stop
   * writing first. Copying a live world without `save-off` gives you a torn
   * snapshot that may not load.
   */
  async snapshotWorld(console_: ServerConsole, levelName = 'world'): Promise<string | null> {
    const source = join(serverDir, levelName)
    const dest = join(this.runDir, 'world-start')

    if (!existsSync(source)) {
      log.warn(`no world at ${source}; replay will have nothing to load`)
      return null
    }

    log.info('snapshotting the world before play starts...')
    await console_.send('save-off')
    try {
      await console_.send('save-all flush')
      // save-all returns before the flush has fully settled on disk.
      await sleep(1500)
      if (existsSync(dest)) await rm(dest, { recursive: true, force: true })
      await cp(source, dest, {
        recursive: true,
        // The running server holds session.lock open, so copying it fails with
        // EBUSY. A world loads perfectly well without one; the next server to
        // open the copy writes its own.
        filter: (src) => !src.endsWith('session.lock'),
      })
    } catch (e) {
      // A missing snapshot costs the in-game replay, not the run. Losing a whole
      // session of play to a file-copy error would be a much worse trade.
      log.warn(`world snapshot failed (${(e as Error).message}); this run will not be replayable in-game`)
      return null
    } finally {
      // Leaving a server with saving disabled would lose the whole run.
      await console_.send('save-on')
    }

    log.info(`world snapshot written to ${dest}`)
    return dest
  }

  /** Starts sampling. Call once, after the bot has spawned. */
  start(bot: Astra): void {
    this.t0 = Date.now()
    this.track = createWriteStream(join(this.runDir, 'track.jsonl'), { flags: 'a' })
    this.events = createWriteStream(join(this.runDir, 'events.jsonl'), { flags: 'a' })

    this.onTick = () => this.sample(bot)
    bot.on('physicsTick', this.onTick)

    this.onBlock = (oldBlock: any, newBlock: any) => {
      if (!newBlock?.position) return
      const from = oldBlock?.name ?? 'unknown'
      const to = newBlock?.name ?? 'unknown'
      if (from === to) return
      this.blocks++
      this.write(this.events, {
        type: 'block',
        t: this.now(),
        x: newBlock.position.x,
        y: newBlock.position.y,
        z: newBlock.position.z,
        from,
        to,
      })
    }
    bot.on('blockUpdate' as never, this.onBlock as never)

    // A first sample so the track always has a starting pose.
    this.sample(bot, true)
    log.info('recording track and events')
  }

  /**
   * Writes a sample only when something actually moved, with a keyframe once a
   * second regardless. Most of a run is spent frozen while the model thinks, so
   * this cuts the track by an order of magnitude with no loss of fidelity.
   */
  private sample(bot: Astra, force = false): void {
    const e = bot.entity
    if (!e?.position) return

    const s: TrackSample = {
      t: this.now(),
      x: round3(e.position.x),
      y: round3(e.position.y),
      z: round3(e.position.z),
      yaw: round3(e.yaw),
      pitch: round3(e.pitch),
      onGround: Boolean(e.onGround),
    }

    this.sinceKeyframe++
    const moved =
      !this.last ||
      Math.abs(s.x - this.last.x) > EPSILON_POS ||
      Math.abs(s.y - this.last.y) > EPSILON_POS ||
      Math.abs(s.z - this.last.z) > EPSILON_POS ||
      Math.abs(s.yaw - this.last.yaw) > EPSILON_ANGLE ||
      Math.abs(s.pitch - this.last.pitch) > EPSILON_ANGLE ||
      s.onGround !== this.last.onGround

    if (!force && !moved && this.sinceKeyframe < KEYFRAME_TICKS) return

    this.write(this.track, s)
    this.last = s
    this.sinceKeyframe = 0
    this.samples++
  }

  /** Called once per turn, after the action has run. */
  recordTurn(entry: Omit<Extract<RecordedEvent, { type: 'turn' }>, 'type'>): void {
    this.write(this.events, { type: 'turn', ...entry })
  }

  /** Timestamp helper so the loop can mark phase boundaries. */
  mark(): number {
    return this.now()
  }

  private write(stream: WriteStream | null, value: unknown): void {
    stream?.write(`${JSON.stringify(value)}\n`)
  }

  async stop(bot: Astra): Promise<void> {
    if (this.onTick) bot.removeListener('physicsTick', this.onTick)
    if (this.onBlock) bot.removeListener('blockUpdate' as never, this.onBlock as never)
    this.onTick = null
    this.onBlock = null

    await Promise.all([closeStream(this.track), closeStream(this.events)])
    this.track = null
    this.events = null

    log.info(`recorded ${this.samples} track samples and ${this.blocks} block change(s)`)
  }
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000
}

function closeStream(s: WriteStream | null): Promise<void> {
  if (!s) return Promise.resolve()
  return new Promise((resolve) => s.end(() => resolve()))
}
