import mineflayer, { type Bot } from 'mineflayer'
import { Vec3 } from 'vec3'
import { config } from '../config.js'
import { log, sleep } from '../util/log.js'
import { Hud } from '../world/hud.js'
import { ServerConsole } from '../world/rcon.js'
import { Timeline, type BlockEvent, type Clock, type Pose } from './timeline.js'

/** Mineflayer's own conversion, replicated: its yaw is PI-relative and its pitch is inverted. */
const toNotchianYaw = (yaw: number) => ((Math.PI - yaw) * 180) / Math.PI
const toNotchianPitch = (pitch: number) => (-pitch * 180) / Math.PI

const GHOST_NAME = 'AstraGhost'
const FRAME_MS = 50

export interface GhostOptions {
  runDir: string
  host?: string
  port?: number
  rconPort?: number
  rconPassword?: string
  clock?: Clock
  speed?: number
  autoplay?: boolean
}

/**
 * Re-enacts a recorded run inside Minecraft.
 *
 * The ghost is a real player entity, driven frame by frame along the recorded
 * track, so from a spectator's seat it walks and looks around exactly as Astra
 * did. Its caption carries the thought it had at that moment.
 *
 * Two deliberate limits, worth knowing before you watch:
 *
 * - It replays the AGENT, not the world. Sheep will not wander the way they did,
 *   because their paths were never recorded. Block changes are re-applied, so
 *   everything Astra actually did to the world is faithful.
 * - Seeking backwards rebuilds the world by undoing block changes in reverse.
 *   That is exact for breaks and places, which is all a run normally produces.
 */
export class Ghost {
  private bot: Bot | null = null
  private console_ = new ServerConsole()
  private hud: Hud | null = null
  private timeline: Timeline

  private clock: Clock
  private speed: number
  private playing: boolean
  private playhead = 0
  private appliedThrough = -1
  private lastTurnShown = -1
  private timer: NodeJS.Timeout | null = null
  private stopped = false

  constructor(private readonly opts: GhostOptions) {
    this.timeline = new Timeline(opts.runDir)
    this.clock = opts.clock ?? 'game'
    this.speed = opts.speed ?? 1
    this.playing = opts.autoplay ?? true
  }

  async start(): Promise<void> {
    if (this.timeline.isEmpty) {
      throw new Error(
        `${this.opts.runDir} has no track.jsonl, so there is nothing to replay. ` +
          `Runs recorded before the recorder existed cannot be replayed in-game.`,
      )
    }

    log.info(`replaying ${this.opts.runDir}`)
    log.info(this.timeline.summary())

    await this.connectConsole()
    await this.connectGhost()
    await this.prepareWorld()

    this.hud = new Hud(this.console_, 'astra_ghost_hud')
    await this.hud.attach(GHOST_NAME, 'replay ready')

    await this.announce()
    this.loop()
  }

  private async connectConsole(): Promise<void> {
    // The replay server is a second instance on its own ports.
    const original = { ...config.rcon }
    config.rcon.host = this.opts.host ?? '127.0.0.1'
    config.rcon.port = this.opts.rconPort ?? 25576
    config.rcon.password = this.opts.rconPassword ?? original.password
    await this.console_.connect()
  }

  private connectGhost(): Promise<void> {
    return new Promise((resolve, reject) => {
      const bot = mineflayer.createBot({
        host: this.opts.host ?? '127.0.0.1',
        port: this.opts.port ?? 25566,
        username: GHOST_NAME,
        version: config.mc.version,
        auth: 'offline',
        // The ghost is driven from the track, so mineflayer must not also be
        // simulating gravity and collisions and fighting it for control.
        physicsEnabled: false,
      })

      const fail = (e: unknown) => reject(e instanceof Error ? e : new Error(String(e)))
      bot.once('error', fail)
      bot.once('kicked', (r) => fail(new Error(`ghost kicked: ${JSON.stringify(r)}`)))

      bot.once('spawn', () => {
        bot.removeListener('error', fail)
        bot.on('error', (e) => log.warn('ghost error:', e.message))
        bot.on('end', () => {
          if (!this.stopped) log.warn('ghost disconnected')
        })
        bot.on('chat', (username, message) => {
          if (username !== GHOST_NAME) void this.command(username, message)
        })
        this.bot = bot
        log.info(`${GHOST_NAME} joined the replay server`)
        resolve()
      })
    })
  }

  private async prepareWorld(): Promise<void> {
    // Spectators are invisible and the whole point is watching the ghost, so it
    // needs a visible mode. Creative rather than adventure, because the server
    // movement-validates adventure players: it rejects anything that looks like
    // flying or clipping and teleports them back, which shreds a replayed track
    // the moment it passes through a block Astra had already broken. Creative
    // players look identical to other clients and are not second-guessed.
    await this.console_.send(`gamemode creative ${GHOST_NAME}`)
    // Command output would otherwise spam every watcher's chat once per setblock.
    await this.console_.send('gamerule sendCommandFeedback false')
    await this.console_.send('gamerule doDaylightCycle false')
    await this.console_.send('gamerule doWeatherCycle false')
    await this.console_.send('gamerule doMobSpawning false')
    // The recorded world is a still set; nothing in it should drift on its own.
    await this.console_.send('tick freeze')

    const first = this.timeline.poseAt(0)
    if (first) {
      await this.console_.send(
        `tp ${GHOST_NAME} ${first.x.toFixed(2)} ${first.y.toFixed(2)} ${first.z.toFixed(2)}`,
      )
    }
    await sleep(500)
  }

  private async announce(): Promise<void> {
    const lines = [
      `§6Astra replay§r  ${this.timeline.turns.length} turns`,
      `§7Controls: §f!play §7| §f!pause §7| §f!speed 4 §7| §f!goto 12 §7| §f!restart §7| §f!clock game|real §7| §f!where`,
      `§7Clock: §f${this.clock}§7 (game skips the thinking pauses)`,
    ]
    for (const l of lines) await this.console_.send(`tellraw @a ${JSON.stringify({ text: l })}`)
  }

  // ------------------------------------------------------------- chat controls

  private async command(who: string, raw: string): Promise<void> {
    const msg = raw.trim()
    if (!msg.startsWith('!')) return
    const [cmd, arg] = msg.slice(1).split(/\s+/, 2)

    switch ((cmd ?? '').toLowerCase()) {
      case 'play':
        this.playing = true
        await this.say(`§aplaying§r at ${this.speed}x on the ${this.clock} clock`)
        break

      case 'pause':
        this.playing = false
        await this.say('§epaused')
        break

      case 'speed': {
        const n = Number(arg)
        if (!Number.isFinite(n) || n <= 0 || n > 32) {
          await this.say('§cspeed takes a number between 0.1 and 32')
          break
        }
        this.speed = n
        await this.say(`§aspeed§r ${n}x`)
        break
      }

      case 'goto': {
        const turn = Number(arg)
        const target = this.timeline.turns.find((t) => t.turn === turn)
        if (!target) {
          await this.say(`§cno turn ${arg}; this run has turns 1 to ${this.timeline.turns.length}`)
          break
        }
        await this.seekToReal(target.tActStart)
        await this.say(`§ajumped§r to turn ${turn}`)
        break
      }

      case 'restart':
        await this.seekToReal(0)
        this.playing = true
        await this.say('§arestarted')
        break

      case 'clock': {
        const mode = (arg ?? '').toLowerCase()
        if (mode !== 'game' && mode !== 'real') {
          await this.say('§cclock takes "game" or "real"')
          break
        }
        // Keep the same moment on screen while swapping the ruler under it.
        const real = this.currentReal()
        this.clock = mode
        this.playhead = this.realToClock(real)
        await this.say(`§aclock§r ${mode}`)
        break
      }

      case 'where': {
        const turn = this.timeline.turnAt(this.currentReal())
        const total = this.timeline.duration(this.clock) / 1000
        await this.say(
          `§7turn §f${turn?.turn ?? '-'}§7 | §f${(this.playhead / 1000).toFixed(1)}s§7 of §f${total.toFixed(1)}s§7 (${this.clock})`,
        )
        break
      }

      default:
        await this.say(`§cunknown command "${cmd}"`)
    }

    log.info(`${who}: ${msg}`)
  }

  private async say(text: string): Promise<void> {
    await this.console_.send(`tellraw @a ${JSON.stringify({ text })}`)
  }

  // ------------------------------------------------------------------ playback

  private currentReal(): number {
    return this.timeline.toReal(this.playhead, this.clock)
  }

  /** Inverse of toReal, needed only when swapping clocks mid-playback. */
  private realToClock(real: number): number {
    if (this.clock === 'real') return real
    let cursor = 0
    for (const turn of this.timeline.turns) {
      const length = Math.max(0, turn.tActEnd - turn.tActStart)
      if (real < turn.tActStart) return cursor
      if (real <= turn.tActEnd) return cursor + (real - turn.tActStart)
      cursor += length
    }
    return cursor
  }

  private loop(): void {
    this.timer = setInterval(() => {
      void this.frame()
    }, FRAME_MS)
  }

  private async frame(): Promise<void> {
    if (!this.bot || this.stopped) return

    if (this.playing) {
      this.playhead += FRAME_MS * this.speed
      const end = this.timeline.duration(this.clock)
      if (this.playhead >= end) {
        this.playhead = end
        this.playing = false
        await this.say('§7replay finished. §f!restart§7 to watch again.')
      }
    }

    const real = this.currentReal()
    this.drive(real)
    await this.applyBlocks(real)
    await this.updateCaption(real)
  }

  /**
   * Places the ghost's body. Setting the entity rather than writing packets lets
   * mineflayer send the movement itself, which keeps its own view of the world
   * consistent and gives clients the smooth interpolation they expect.
   */
  private drive(real: number): void {
    const pose = this.timeline.poseAt(real)
    if (!pose || !this.bot) return

    const e = this.bot.entity
    if (!e) return
    e.position = new Vec3(pose.x, pose.y, pose.z)
    e.yaw = pose.yaw
    e.pitch = pose.pitch
    e.onGround = pose.onGround
  }

  /** Applies block changes forwards, or undoes them when the playhead moved back. */
  private async applyBlocks(real: number): Promise<void> {
    if (real > this.appliedThrough) {
      for (const b of this.timeline.blocksBetween(this.appliedThrough, real)) {
        await this.setBlock(b, b.to)
      }
      this.appliedThrough = real
    }
  }

  private async setBlock(b: BlockEvent, name: string): Promise<void> {
    const block = name === 'unknown' ? 'air' : name
    await this.console_.send(`setblock ${b.x} ${b.y} ${b.z} ${block} replace`)
  }

  /**
   * Rewinds by undoing every block change after the target, newest first, then
   * teleports rather than sliding the ghost there. A long slide would look like
   * a speed hack to the server and stutter for watchers.
   */
  private async seekToReal(real: number): Promise<void> {
    const undo = this.timeline.blocksUpTo(this.appliedThrough).filter((b) => b.t > real).reverse()
    for (const b of undo) await this.setBlock(b, b.from)

    // Forward-fill anything between the new point and what is already applied.
    const redo = this.timeline.blocksUpTo(real).filter((b) => b.t > Math.min(this.appliedThrough, real))
    for (const b of redo) await this.setBlock(b, b.to)

    this.appliedThrough = real
    this.playhead = this.realToClock(real)
    this.lastTurnShown = -1

    const pose = this.timeline.poseAt(real)
    if (pose) {
      await this.console_.send(
        `tp ${GHOST_NAME} ${pose.x.toFixed(2)} ${pose.y.toFixed(2)} ${pose.z.toFixed(2)}`,
      )
      this.drive(real)
    }
  }

  private async updateCaption(real: number): Promise<void> {
    const turn = this.timeline.turnAt(real)
    if (!turn || !this.hud) return
    if (turn.turn === this.lastTurnShown) return
    this.lastTurnShown = turn.turn

    await this.hud.setThought(turn.thought || '(no reasoning given)', turn.turn)
    const total = this.timeline.duration(this.clock) / 1000
    await this.hud.status(
      `turn ${turn.turn}  |  ${turn.action}  |  ${(this.playhead / 1000).toFixed(0)}s / ${total.toFixed(0)}s  |  ${this.speed}x ${this.clock}`,
    )
  }

  async stop(): Promise<void> {
    this.stopped = true
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    try {
      await this.hud?.detach()
    } catch {
      // Server already gone.
    }
    await this.console_.end()
    try {
      this.bot?.quit('replay stopped')
    } catch {
      // Already disconnected.
    }
  }
}
