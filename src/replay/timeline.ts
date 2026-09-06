import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { RecordedEvent, TrackSample } from '../record/recorder.js'

export type TurnEvent = Extract<RecordedEvent, { type: 'turn' }>
export type BlockEvent = Extract<RecordedEvent, { type: 'block' }>

export type Clock = 'game' | 'real'

export interface Pose {
  x: number
  y: number
  z: number
  yaw: number
  pitch: number
  onGround: boolean
}

/**
 * A recorded run, addressable by time.
 *
 * Two clocks, because a run has two honest durations. **Real** time is what a
 * watcher would have sat through, thinking pauses and all. **Game** time skips
 * those pauses and plays the actions back to back, which is what you actually
 * want to watch: the same events, minus several minutes of a motionless bot
 * while a model thinks.
 *
 * Game time is built by mapping each turn's [tActStart, tActEnd] window onto a
 * contiguous timeline, so seeking, speed changes and progress bars all work in
 * whichever clock is selected without the caller caring which.
 */
export class Timeline {
  readonly samples: TrackSample[] = []
  readonly turns: TurnEvent[] = []
  readonly blocks: BlockEvent[] = []

  /** Game-time segments, each mapping [gameStart, gameEnd) onto [realStart, realEnd). */
  private segments: { gameStart: number; realStart: number; length: number }[] = []
  private gameDuration = 0

  constructor(readonly runDir: string) {
    this.samples = readJsonl<TrackSample>(join(runDir, 'track.jsonl'))
    const events = readJsonl<RecordedEvent>(join(runDir, 'events.jsonl'))

    for (const e of events) {
      if (e.type === 'turn') this.turns.push(e)
      else if (e.type === 'block') this.blocks.push(e)
    }

    this.samples.sort((a, b) => a.t - b.t)
    this.turns.sort((a, b) => a.turn - b.turn)
    this.blocks.sort((a, b) => a.t - b.t)

    this.buildGameSegments()
  }

  get isEmpty(): boolean {
    return this.samples.length === 0
  }

  get realDuration(): number {
    return this.samples.length ? (this.samples[this.samples.length - 1]?.t ?? 0) : 0
  }

  duration(clock: Clock): number {
    return clock === 'real' ? this.realDuration : this.gameDuration
  }

  private buildGameSegments(): void {
    let cursor = 0
    for (const turn of this.turns) {
      // A turn's visible part is the action, plus the tick dose that followed it.
      const length = Math.max(0, turn.tActEnd - turn.tActStart)
      if (length === 0) continue
      this.segments.push({ gameStart: cursor, realStart: turn.tActStart, length })
      cursor += length
    }
    this.gameDuration = cursor

    // A run with no turn records (interrupted before the first) still has a
    // track, so fall back to real time rather than a zero-length replay.
    if (this.segments.length === 0 && this.samples.length > 0) {
      this.segments.push({ gameStart: 0, realStart: 0, length: this.realDuration })
      this.gameDuration = this.realDuration
    }
  }

  /** Converts a position on the chosen clock into a real recording timestamp. */
  toReal(t: number, clock: Clock): number {
    if (clock === 'real') return t
    if (this.segments.length === 0) return t

    for (const s of this.segments) {
      if (t < s.gameStart + s.length) {
        return s.realStart + Math.max(0, t - s.gameStart)
      }
    }
    const last = this.segments[this.segments.length - 1]!
    return last.realStart + last.length
  }

  /** Interpolated pose at a real timestamp. */
  poseAt(realT: number): Pose | null {
    const n = this.samples.length
    if (n === 0) return null

    const first = this.samples[0]!
    if (realT <= first.t) return toPose(first)
    const last = this.samples[n - 1]!
    if (realT >= last.t) return toPose(last)

    // Binary search for the sample pair straddling realT.
    let lo = 0
    let hi = n - 1
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (this.samples[mid]!.t <= realT) lo = mid
      else hi = mid
    }

    const a = this.samples[lo]!
    const b = this.samples[hi]!
    const span = b.t - a.t
    const f = span <= 0 ? 0 : (realT - a.t) / span

    return {
      x: lerp(a.x, b.x, f),
      y: lerp(a.y, b.y, f),
      z: lerp(a.z, b.z, f),
      // Angles wrap, so interpolate along the shorter arc or a turn past north
      // spins the ghost the long way round.
      yaw: lerpAngle(a.yaw, b.yaw, f),
      pitch: lerp(a.pitch, b.pitch, f),
      onGround: f < 0.5 ? a.onGround : b.onGround,
    }
  }

  /** The turn in progress at a real timestamp, for the caption. */
  turnAt(realT: number): TurnEvent | null {
    let found: TurnEvent | null = null
    for (const turn of this.turns) {
      if (turn.tThinkStart <= realT) found = turn
      else break
    }
    return found
  }

  /** Every block change at or before a real timestamp, oldest first. */
  blocksUpTo(realT: number): BlockEvent[] {
    return this.blocks.filter((b) => b.t <= realT)
  }

  /** Block changes strictly inside a window, for incremental playback. */
  blocksBetween(fromExclusive: number, toInclusive: number): BlockEvent[] {
    return this.blocks.filter((b) => b.t > fromExclusive && b.t <= toInclusive)
  }

  summary(): string {
    const real = (this.realDuration / 1000).toFixed(0)
    const game = (this.gameDuration / 1000).toFixed(0)
    return (
      `${this.turns.length} turns, ${this.samples.length} track samples, ` +
      `${this.blocks.length} block changes; ${game}s of game time out of ${real}s real`
    )
  }
}

function toPose(s: TrackSample): Pose {
  return { x: s.x, y: s.y, z: s.z, yaw: s.yaw, pitch: s.pitch, onGround: s.onGround }
}

function lerp(a: number, b: number, f: number): number {
  return a + (b - a) * f
}

function lerpAngle(a: number, b: number, f: number): number {
  let d = b - a
  while (d > Math.PI) d -= 2 * Math.PI
  while (d < -Math.PI) d += 2 * Math.PI
  return a + d * f
}

function readJsonl<T>(path: string): T[] {
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T)
}
