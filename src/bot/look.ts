import { config } from '../config.js'
import type { Astra } from './connect.js'

/**
 * Turning the head over time instead of snapping it.
 *
 * `bot.look()` sets `bot.entity.yaw` and `bot.entity.pitch` immediately, in both
 * its force and non-force modes; the flag only changes how fast the new angle is
 * reported to the server. Anything watching, including prismarine-viewer, reads
 * those entity fields, so every aim and every turn arrived as a hard snap.
 *
 * This walks the angles across several ticks instead. The camera sweeps to where
 * it is going, which is both nicer to watch and closer to what a person does with
 * a mouse: nobody rotates ninety degrees in a single frame.
 *
 * The cost is real time, not game time. Turning is normally done under freeze, so
 * a third of a second of sweep costs nothing in game and is invisible next to a
 * ten-second model call.
 */

/** Roughly a tick, which is as often as the viewer can act on a change anyway. */
const STEP_MS = 50

function shortestDelta(from: number, to: number): number {
  let d = to - from
  while (d > Math.PI) d -= 2 * Math.PI
  while (d < -Math.PI) d += 2 * Math.PI
  return d
}

/** Ease in and out, so the sweep starts and stops gently rather than clipping. */
function ease(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2
}

export async function smoothLook(bot: Astra, targetYaw: number, targetPitch: number): Promise<void> {
  const startYaw = bot.entity.yaw
  const startPitch = bot.entity.pitch
  const dYaw = shortestDelta(startYaw, targetYaw)
  const dPitch = targetPitch - startPitch

  // A nudge is not worth a sweep, and sweeping zero would still cost the time.
  const magnitude = Math.max(Math.abs(dYaw), Math.abs(dPitch))
  if (config.harness.lookMs <= 0 || magnitude < 0.02) {
    await bot.look(targetYaw, targetPitch, true)
    return
  }

  // Duration scales with the angle, so turning has one speed rather than one
  // duration. A fixed duration makes a small glance crawl and a half-turn blur;
  // constant angular speed is what a hand on a mouse actually does.
  const perQuarterTurn = config.harness.lookMs
  const ms = clamp((magnitude / (Math.PI / 2)) * perQuarterTurn, 120, 900)

  const steps = Math.max(2, Math.round(ms / STEP_MS))
  for (let i = 1; i <= steps; i++) {
    const f = ease(i / steps)
    // force:true on each small step, because the pacing is ours now; letting
    // mineflayer also rate-limit on top would fight this and stutter.
    await bot.look(startYaw + dYaw * f, startPitch + dPitch * f, true)
    if (i < steps) await new Promise((r) => setTimeout(r, STEP_MS))
  }
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n))
}
