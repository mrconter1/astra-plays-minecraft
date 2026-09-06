import { config } from '../config.js'
import type { Observation } from '../bot/observe.js'
import type { Memory } from './memory.js'
import type { ContentPart, Message } from './openrouter.js'
import { toDataUrl } from '../vision/screenshot.js'

export const SYSTEM_PROMPT = `You are Astra, playing Minecraft survival through a harness, one turn at a time.

How a turn works:
- The world is FROZEN while you think. Mobs, hunger, growth, fire and falling all stop. Take the time you need; it costs you nothing in game.
- You get a screenshot of exactly what you are looking at, plus a text readout of your position, inventory and surroundings.
- You call exactly ONE action. The harness runs it, lets a short slice of world time pass, then freezes again and shows you the result.
- Both the picture and the readout describe the same moment. Where they seem to disagree, trust the readout for coordinates and inventory, and the picture for what the place actually looks like.

Reading the view:
- The camera is your eyes, so it follows both your heading and your pitch. If the screenshot is all sky you are looking up; all dirt means you are looking down. Use look_vertical to fix it before deciding anything from a bad view.
- The readout's "bearing" for a block or entity is given both as a compass direction and as ahead / behind / to the left / to the right of your current heading, so you can match the text against what you see.

Playing well:
- Say what you are doing and why in a sentence or two before you act. Short, concrete, no ceremony.
- Prefer go_to over repeated move when the target is more than a few blocks off; move stumbles into walls, go_to paths around them.
- You cannot reach a block more than about 4 blocks away. Approach first, then mine.
- Use remember for anything you will still need in a hundred turns: base coordinates, where you left a chest, an approach that failed and why. Everything else you did will eventually be compressed into a summary and the details will be gone.
- Use set_goal to keep one concrete objective in front of you, and change it when it is done or clearly wrong.
- When something fails, read the failure text. Repeating the identical call is almost never the fix.

Survival matters. Watch health and hunger, eat before you are starving, and do not dig straight down.`

const RECENT_TURN_LIMIT = 400

function renderInventory(obs: Observation): string {
  if (obs.inventory.length === 0) return 'empty'
  return obs.inventory.map((i) => `${i.name} x${i.count}`).join(', ')
}

/** The text half of a turn: everything the picture cannot tell you precisely. */
export function renderObservation(obs: Observation): string {
  const lines: string[] = []

  lines.push(`Turn ${obs.turn}`)
  lines.push(
    `Position: ${obs.position.x}, ${obs.position.y}, ${obs.position.z} in the ${obs.world.dimension}`,
  )
  lines.push(
    `Facing: ${obs.facing.compass} (yaw ${obs.facing.yawDeg}), looking ${obs.facing.verticalLook} (pitch ${obs.facing.pitchDeg})`,
  )
  lines.push(
    `Vitals: health ${obs.vitals.health}/20, hunger ${obs.vitals.food}/20, oxygen ${obs.vitals.oxygen}/20, xp level ${obs.vitals.xpLevel}`,
  )
  lines.push(
    `World: day ${obs.world.day}, ${obs.world.phase} (time ${obs.world.timeOfDay})${obs.world.raining ? ', raining' : ''}`,
  )
  lines.push(`Standing on: ${obs.standingOn}`)
  lines.push(
    obs.lookingAt
      ? `Crosshair is on: ${obs.lookingAt.name} at ${obs.lookingAt.position.x}, ${obs.lookingAt.position.y}, ${obs.lookingAt.position.z} (${obs.lookingAt.distance} blocks away${obs.lookingAt.distance <= 4 ? ', in reach' : ', TOO FAR to mine'})`
      : 'Crosshair is on: nothing within 6 blocks',
  )
  lines.push(`Holding: ${obs.heldItem ?? 'nothing'}`)
  lines.push(`Inventory (${obs.emptySlots} free slots): ${renderInventory(obs)}`)

  if (obs.nearbyBlocks.length > 0) {
    lines.push('')
    lines.push('Notable blocks in range (nearest of each kind):')
    for (const b of obs.nearbyBlocks) {
      lines.push(`  ${b.name} at ${b.position.x}, ${b.position.y}, ${b.position.z} - ${b.distance} blocks ${b.bearing}`)
    }
  }

  if (obs.nearbyEntities.length > 0) {
    lines.push('')
    lines.push('Entities in range:')
    for (const e of obs.nearbyEntities) {
      lines.push(`  ${e.name} at ${e.position.x}, ${e.position.y}, ${e.position.z} - ${e.distance} blocks ${e.bearing}`)
    }
  }

  if (obs.recentChat.length > 0) {
    lines.push('')
    lines.push('Recent chat:')
    for (const line of obs.recentChat) lines.push(`  ${line}`)
  }

  return lines.join('\n')
}

/**
 * Builds the whole request from scratch every turn rather than growing one
 * conversation. That keeps cost flat as the run gets long, makes compaction
 * trivially correct, and means only the newest screenshots are ever paid for.
 */
export function buildMessages(
  memory: Memory,
  obs: Observation,
  shots: { current: Buffer; previous?: Buffer },
): Message[] {
  const sections: string[] = []

  sections.push(
    memory.goal
      ? `## Your current goal\n${memory.goal}`
      : '## Your current goal\nNone set yet. Decide one and call set_goal.',
  )

  if (memory.notes.length > 0) {
    sections.push(`## Your notes\n${memory.notes.map((n) => `- ${n}`).join('\n')}`)
  }

  if (memory.summary) {
    sections.push(`## What has happened so far\n${memory.summary}`)
  }

  const recent = memory.recentTurns()
  if (recent.length > 0) {
    const rendered = recent
      .map((t) => {
        const thought = t.thought ? `${t.thought.slice(0, RECENT_TURN_LIMIT)}\n  ` : ''
        return `Turn ${t.turn}: ${thought}${t.action}(${JSON.stringify(t.args)})\n  -> ${t.result}`
      })
      .join('\n')
    sections.push(`## Your last ${recent.length} turns\n${rendered}`)
  }

  sections.push(`## Right now\n${renderObservation(obs)}`)

  const content: ContentPart[] = []

  if (shots.previous) {
    content.push({ type: 'text', text: 'The view at the START of your previous turn, for comparison:' })
    content.push({ type: 'image_url', image_url: { url: toDataUrl(shots.previous) } })
  }

  content.push({ type: 'text', text: sections.join('\n\n') })
  content.push({ type: 'text', text: 'What you can see right now:' })
  content.push({ type: 'image_url', image_url: { url: toDataUrl(shots.current) } })
  content.push({
    type: 'text',
    text: 'Say briefly what you are doing and why, then call exactly one action.',
  })

  return [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content },
  ]
}

export function describeSetup(): string {
  return (
    `model ${config.openrouter.model}, compaction by ${config.openrouter.compactModel}, ` +
    `${config.harness.contextTurns} turns in context, compacting every ${config.harness.compactEvery}, ` +
    `${config.harness.ticksPerStep} ticks per step, tick mode ${config.harness.tickMode}`
  )
}
