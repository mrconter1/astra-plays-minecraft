import { config } from '../config.js'
import { log } from '../util/log.js'
import type { ServerConsole } from './rcon.js'

/**
 * World-time control.
 *
 * `/tick freeze` (1.20.3+) stops mob AI, block ticks, growth, weather, hunger and
 * item despawn, but deliberately leaves players running. That exemption is what
 * makes this harness fair: Astra can spend a minute deciding while the world
 * stands still, then the harness advances time in a measured dose.
 */
export class TickControl {
  private frozen = false

  constructor(private readonly console_: ServerConsole) {}

  get isFrozen(): boolean {
    return this.frozen
  }

  async freeze(): Promise<void> {
    // 'live' never freezes: the world runs normally and the model simply thinks
    // while it does. Costs the fairness the freeze buys, gains a world that
    // keeps moving for anyone watching.
    if (config.harness.tickMode === 'live') return
    if (this.frozen) return
    await this.console_.send('tick freeze')
    this.frozen = true
  }

  async unfreeze(): Promise<void> {
    if (!this.frozen) return
    await this.console_.send('tick unfreeze')
    this.frozen = false
  }

  /** Runs exactly `ticks` ticks of the frozen world. 20 ticks = 1 second. */
  async step(ticks = config.harness.ticksPerStep): Promise<void> {
    if (config.harness.tickMode === 'live') return
    if (ticks <= 0) return
    if (!this.frozen) await this.freeze()
    await this.console_.send(`tick step ${Math.round(ticks)}`)
    // /tick step returns immediately; the ticks run over the following real
    // milliseconds, so wait out the wall-clock cost before observing again.
    await new Promise((r) => setTimeout(r, Math.ceil(ticks * 50) + 100))
  }

  /**
   * Runs `fn` with world time advancing, then restores the freeze.
   *
   * In `think` mode the world simply runs at normal speed for the duration of
   * the action, which is what digging and pathfinding expect. In `strict` mode
   * the freeze is never lifted and only `/tick step` advances anything, so long
   * actions will hit their timeout. Both re-freeze on the way out, including
   * when `fn` throws.
   */
  async duringAction<T>(fn: () => Promise<T>): Promise<T> {
    const strict = config.harness.tickMode === 'strict'
    if (!strict) await this.unfreeze()
    try {
      return await fn()
    } finally {
      await this.freeze()
    }
  }

  /** Query the server's view of the tick state, for diagnostics. */
  async query(): Promise<string> {
    return (await this.console_.send('tick query')).trim()
  }

  /** Verifies the server actually understands /tick before the run starts. */
  async assertSupported(): Promise<void> {
    const reply = await this.console_.send('tick query')
    if (/Unknown or incomplete command/i.test(reply)) {
      throw new Error(
        `This server has no /tick command, so the world cannot be paused. ` +
          `Use Minecraft 1.20.3 or newer (MC_VERSION is currently ${config.mc.version}).`,
      )
    }
    log.info(`tick control available: ${reply.split('\n')[0]}`)
  }
}
