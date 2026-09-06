import { config } from '../config.js'
import { log } from '../util/log.js'
import type { ServerConsole } from './rcon.js'

/**
 * Putting a real Minecraft client behind Astra's eyes.
 *
 * This is the answer to wanting a genuinely smooth view, and it needs no
 * rendering work from us at all. `prismarine-viewer` tweens the camera's
 * position between updates but sets its rotation directly, so looking around in
 * the browser snaps no matter how many updates we send. The vanilla client has
 * no such problem: it interpolates other players properly and draws at your
 * monitor's rate.
 *
 * `/spectate` is vanilla, and the RCON console runs at permission level 4, so
 * this works without giving anyone operator rights.
 */

export interface SpectateResult {
  ok: boolean
  message: string
}

function looksLikeUsername(name: string): boolean {
  return /^[A-Za-z0-9_]{3,16}$/.test(name)
}

/** Puts `player` into spectator mode and locks their view to the bot's. */
export async function spectateBot(
  console_: ServerConsole,
  player: string,
  bot = config.mc.username,
): Promise<SpectateResult> {
  if (!looksLikeUsername(player)) {
    return { ok: false, message: `"${player}" is not a Minecraft username.` }
  }
  if (player.toLowerCase() === bot.toLowerCase()) {
    return { ok: false, message: `${bot} cannot spectate itself.` }
  }

  const online = await console_.send(`execute if entity ${player}`)
  if (!/passed/i.test(online)) {
    return {
      ok: false,
      message: `${player} is not on the server. Join localhost:${config.mc.port} first, then try again.`,
    }
  }

  // Spectator first: /spectate refuses to attach a player who is not spectating.
  await console_.send(`gamemode spectator ${player}`)
  const result = await console_.send(`spectate ${bot} ${player}`)

  if (/error|unable|cannot|incorrect/i.test(result)) {
    return { ok: false, message: `Could not attach: ${result.trim()}` }
  }

  log.info(`${player} is now watching through ${bot}`)
  return {
    ok: true,
    message: `${player} is now seeing through ${bot}'s eyes. Press shift in game to detach and fly free.`,
  }
}

/** Detaches a spectator and leaves them flying, still in spectator mode. */
export async function stopSpectating(console_: ServerConsole, player: string): Promise<SpectateResult> {
  if (!looksLikeUsername(player)) {
    return { ok: false, message: `"${player}" is not a Minecraft username.` }
  }
  await console_.send(`spectate`)
  return { ok: true, message: `${player} detached; still in spectator, free to fly.` }
}
