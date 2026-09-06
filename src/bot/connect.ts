import mineflayer, { type Bot } from 'mineflayer'
import { config } from '../config.js'
import { log } from '../util/log.js'

export type Astra = Bot

/**
 * Joins the local server and resolves once the bot has spawned. Anything that
 * runs before `spawn` sees an empty world with no chunks loaded.
 */
export function connect(): Promise<Astra> {
  return new Promise((resolve, reject) => {
    const bot = mineflayer.createBot({
      host: config.mc.host,
      port: config.mc.port,
      username: config.mc.username,
      version: config.mc.version,
      auth: 'offline',
    })

    const fail = (e: unknown) => reject(e instanceof Error ? e : new Error(String(e)))

    bot.once('error', fail)
    bot.once('kicked', (reason) => fail(new Error(`kicked from server: ${JSON.stringify(reason)}`)))

    bot.once('spawn', () => {
      bot.removeListener('error', fail)
      bot.on('error', (e) => log.warn('bot error:', e.message))
      bot.on('kicked', (r) => log.warn('kicked:', JSON.stringify(r)))
      bot.on('end', (r) => log.warn('connection ended:', r))
      const p = bot.entity.position
      log.info(
        `${bot.username} spawned at ${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)} ` +
          `on ${bot.game.dimension}`,
      )
      resolve(bot)
    })
  })
}

export function disconnect(bot: Astra): void {
  try {
    bot.quit('harness stopped')
  } catch {
    // Already disconnected.
  }
}
