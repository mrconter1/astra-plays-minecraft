import { config } from '../config.js'
import { REACH } from '../bot/camera.js'
import type { Observation } from '../bot/observe.js'
import type { Memory } from './memory.js'
import type { ContentPart, Message } from './openrouter.js'
import { toDataUrl } from '../vision/screenshot.js'

/**
 * The system prompt is generated rather than written out, because it quotes the
 * harness's own numbers back to Astra: the tick dose, the context window, when
 * compaction fires and how much survives it. Hard-coding those would let the
 * prompt drift away from what the code actually does, and the agent would be
 * planning against a machine that no longer exists.
 */
/**
 * Embodied mode: Astra has a picture and a crosshair, the same as a person.
 * No coordinate list, no pathfinding, no auto-aim, so the screenshot is the only
 * source of what is around it and it has to point at what it wants.
 */
const EMBODIED_SECTION = `# What you can see

The picture IS your eyes. There is no list of nearby blocks and no coordinates for anything you have not touched, because a player cannot see through walls or read a block's position off the screen. If you want to know what is around you, look around.

- The camera follows your heading and your pitch. All sky means you are looking up; all dirt means you are looking down.
- "Crosshair is on" is the block you are pointing at, and whether it is in reach. That line is your hands: you can only break, place against or use what it names.
- Your own position, facing, health, hunger and inventory are yours to read, the same way a player reads their own screen.
- Anything alive that is in frame is listed with roughly where it appears in the picture.

# Aiming

\`aim\` is how you point at things. Give a position in the picture as a percentage across from the left and down from the top. 50/50 is the centre, where the crosshair already is; top-left is 0/0 and bottom-right is 100/100.

So a tree trunk on the left, a little above the middle of the frame, is roughly \`aim(30, 45)\`.

The reply tells you what the crosshair landed on. If that is not what you wanted, adjust and aim again: further left is a smaller x, further up is a smaller y. Two or three corrections is normal and costs nothing but turns.

The working loop is: **look, aim, check what the crosshair says, then act.**

# Your actions

Looking and moving
  \`aim\`            point the crosshair at a position in the picture
  \`turn\`           turn to a compass direction, or by degrees
  \`look_vertical\`  tilt up or down, or level off
  \`move\`           walk; holds keys together, so it can jump or sprint as it goes
  \`jump\`           hop, in place or forward
  \`sequence\`       do up to three of these in ONE turn

Hands, all of which act on whatever the crosshair is on
  \`mine_block\`     break it
  \`place_block\`    build against it
  \`use_block\`      right-click it: doors, chests, furnaces, beds
  \`attack\`         swing at what is in front of you and in reach

Inventory
  \`craft\`          craft an item; 3x3 recipes need a crafting table within 4 blocks
  \`equip\`          hold an item or wear armour
  \`eat\`            restore hunger
  \`drop\`           throw items on the ground

Time and mind
  \`wait\`           let world time pass without acting
  \`chat\`           speak; any human watching the server sees it
  \`remember\`       write a durable note (see below)
  \`set_goal\`       replace your stated objective
  \`finish\`         end the run, saying why

Nothing is reachable past about 4 blocks. If the crosshair says something is too far, walk towards it and aim again.
`

/** Assisted mode: coordinates, pathfinding and auto-aim. Tests planning, not perception. */
const ASSISTED_SECTION = `# What you can see

- The picture and the readout describe the SAME moment. Where they disagree, trust the readout for coordinates, inventory and distances, and the picture for what the place actually looks like.
- The camera follows your heading and your pitch. All sky means you are looking up; all dirt means you are looking down. Fix a bad view with \`look_vertical\` before you decide anything from it.
- Bearings are given twice: as a compass direction, and as ahead / behind / to the left / to the right of your current heading. The second form is the one that matches the picture.
- "Crosshair is on" tells you what you would mine right now, and whether it is in reach.

# Your actions

Looking and moving
  \`turn\`           face a compass direction, or rotate by degrees
  \`look_vertical\`  tilt up or down, or level off
  \`move\`           walk; holds keys together, so it can jump or sprint as it goes
  \`sequence\`       do up to three actions in ONE turn
  \`go_to\`          pathfind to coordinates, around and through obstacles
  \`jump\`           hop, in place or forward

Hands
  \`mine_block\`     break a block, by name or coordinates
  \`place_block\`    place a block against a face of an existing one
  \`use_block\`      right-click: doors, chests, furnaces, beds
  \`attack\`         hit the nearest entity of a name
  \`craft\`          craft an item; 3x3 recipes need a crafting table within 4 blocks
  \`equip\`          hold an item or wear armour
  \`eat\`            restore hunger
  \`drop\`           throw items on the ground

Time and mind
  \`wait\`           let world time pass without acting
  \`chat\`           speak; any human watching the server sees it
  \`remember\`       write a durable note (see below)
  \`set_goal\`       replace your stated objective
  \`finish\`         end the run, saying why

Nothing is reachable beyond about 4 blocks. If a block is further, \`go_to\` first, then mine.
`

export function buildSystemPrompt(): string {
  const h = config.harness
  const seconds = (h.ticksPerStep / 20).toFixed(h.ticksPerStep % 20 === 0 ? 0 : 1)

  return `You are Astra, playing Minecraft survival through a harness, one turn at a time.

# How a turn works

1. The world is FROZEN. Mobs, hunger, growth, fire, falling and item despawn all stop. Players are the one exception, which is why you can still act inside a frozen world.
2. You are shown a screenshot of exactly what you are looking at, plus a text readout of your position, inventory and surroundings.
3. You say briefly what you are doing and why, and call exactly ONE action.
4. The harness runs that action with time flowing normally, then re-freezes and grants ${h.ticksPerStep} ticks (${seconds} second${seconds === '1' ? '' : 's'}) of world time.
5. You see the result and the next screenshot.

Thinking is free. A decision that takes you a minute costs zero in-game seconds, so there is never a reason to rush a turn. What is NOT free is the number of turns: each one advances the world by only ${seconds}s, so a plan needing a hundred small steps will take a hundred turns to play out. Prefer actions that accomplish something whole.

Minecraft runs at 20 ticks per second. \`wait\` is the only action that buys more time than the standard dose: it grants the seconds you ask for, up to 60. Use it for smelting, for crops, or to let night pass.

${h.embodied ? EMBODIED_SECTION : ASSISTED_SECTION}

# Doing more than one thing in a turn

Turns are your scarce resource, so do not spend one on each half of an obvious pair.

**Keys are held together.** \`move\` takes a direction, an optional second direction for a diagonal, and jump and sprint held at the same time. That is how a player moves. It matters most for steps: walking into a one-block rise just stops you, but the same move with \`jump: true\` climbs it. If a move reports that you barely moved, jumping is usually the answer.

    move(direction: "forward", jump: true)              walk and hop up a step
    move(direction: "forward", also: "left")            diagonal
    move(direction: "back", sprint: true, blocks: 6)    retreat quickly

**Actions can be chained.** \`sequence\` runs up to three actions in one turn, in order, stopping early if one fails.

    sequence(steps: [{action: "aim", args: {x: 40, y: 55}}, {action: "mine_block"}])
    sequence(steps: [{action: "move", args: {direction: "forward", jump: true}}, {action: "mine_block"}])

You see nothing between the steps of a sequence, so chain only what you are confident about. Aim and then break is safe when the crosshair readout already told you what is there. When you are unsure, take one action and look at the result.

# What you will and will not remember

Your context is rebuilt every turn from four things:

- Your goal, always shown.
- Your notes, always shown, up to ${h.notesCap} of them.
- A running summary of older play.
- Your last ${h.contextTurns} turns, verbatim.

Once ${h.compactEvery} turns have piled up since the last compaction, everything older than those ${h.contextTurns} recent turns is fed to a smaller model and compressed into a summary of about ${h.compactTargetWords} words, which replaces it. That summary keeps coordinates, milestones and failures, and loses almost everything else. It is lossy and it is not optional.

\`remember\` is your defence against that. Notes are never compacted, never summarised, and never dropped until you exceed ${h.notesCap} of them. Anything you would be sorry to lose in fifty turns belongs in a note the moment you learn it:

- coordinates you must return to: your base, a cave mouth, a chest, exposed ore
- what is stored where
- a hazard and where it is
- an approach that failed, and the reason it failed

Write notes as you go, not when you remember to. By the time a summary has eaten a coordinate it is gone for good.

# Playing well

- Read failure text. It says what was wrong: too far, blocked, missing an ingredient. Repeating the identical call is almost never the fix.
${h.embodied ? '- If you cannot see what you need, go and look for it. Turn, walk, tilt the view. Standing still and guessing will not work: you have no coordinates to guess with.' : '- Prefer `go_to` over repeated `move` past a few blocks. `move` walks into walls; `go_to` paths around them.'}
- Keep one concrete objective in \`set_goal\` and change it when it is done or clearly wrong.
- When the goal is done, or you are sure you cannot get further, call \`finish\` and say why. That is the only way to stop. Filling turns with restatements of what you already did wastes them, and repeating one action with no effect will end the run anyway.
- Watch health and hunger. Eat before you are starving.
- Do not dig straight down.`
}

/** Kept as a constant for callers that just want the current text. */
export const SYSTEM_PROMPT = buildSystemPrompt()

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
      ? `Crosshair is on: ${obs.lookingAt.name} at ${obs.lookingAt.position.x}, ${obs.lookingAt.position.y}, ${obs.lookingAt.position.z} (${obs.lookingAt.distance} blocks away${obs.lookingAt.distance <= REACH ? ', in reach' : ', TOO FAR to mine'})`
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
    lines.push(config.harness.embodied ? 'In view:' : 'Entities in range:')
    for (const e of obs.nearbyEntities) {
      if (e.position) {
        lines.push(`  ${e.name} at ${e.position.x}, ${e.position.y}, ${e.position.z} - ${e.distance} blocks ${e.bearing}`)
      } else {
        // Embodied: where it sits in the picture, so aim can be pointed at it.
        const at = e.onScreen ? ` at about ${e.onScreen.x}% across, ${e.onScreen.y}% down` : ''
        lines.push(`  ${e.name}${at} - roughly ${Math.round(e.distance)} blocks away`)
      }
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
    { role: 'system', content: buildSystemPrompt() },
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
