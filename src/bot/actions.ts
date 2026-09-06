import pathfinderPkg from 'mineflayer-pathfinder'
import { Vec3 } from 'vec3'
import { config } from '../config.js'
import { aimFromScreen, REACH } from './camera.js'
import { smoothLook } from './look.js'
import type { Astra } from './connect.js'

const { pathfinder, Movements, goals } = pathfinderPkg

/** JSON Schema for one tool, in the shape OpenRouter/OpenAI expect. */
export interface ToolSchema {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: {
      type: 'object'
      properties: Record<string, unknown>
      required?: string[]
      additionalProperties: false
    }
  }
}

export interface ActionContext {
  bot: Astra
  /** Astra's own notebook, persisted across compaction. */
  remember: (note: string) => void
  setGoal: (goal: string) => void
  /** Ends the run after this turn. Optional so one-off callers need not supply it. */
  finish?: (reason: string) => void
}

export interface Action {
  name: string
  description: string
  properties: Record<string, unknown>
  required?: string[]
  /**
   * 'assisted' actions hand Astra coordinates or pathfinding, which a player
   * does not have. 'embodied' ones only exist once it must aim for itself.
   * Anything unmarked is offered in both modes.
   */
  only?: 'assisted' | 'embodied'
  /** Returns a short human-readable account of what happened, good and bad. */
  run: (ctx: ActionContext, args: Record<string, unknown>) => Promise<string>
}

// ------------------------------------------------------------------ helpers

const DEG = Math.PI / 180

/** Yaw for each compass point under mineflayer's forward = (-sin yaw, ., -cos yaw). */
const YAW_BY_COMPASS: Record<string, number> = {
  north: 0,
  northwest: 45 * DEG,
  west: 90 * DEG,
  southwest: 135 * DEG,
  south: 180 * DEG,
  southeast: -135 * DEG,
  east: -90 * DEG,
  northeast: -45 * DEG,
}

function str(args: Record<string, unknown>, key: string, fallback = ''): string {
  const v = args[key]
  return typeof v === 'string' ? v : fallback
}

function num(args: Record<string, unknown>, key: string, fallback: number): number {
  const v = args[key]
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN
  return Number.isFinite(n) ? n : fallback
}

function bool(args: Record<string, unknown>, key: string, fallback = false): boolean {
  const v = args[key]
  return typeof v === 'boolean' ? v : fallback
}

function pos(p: { x: number; y: number; z: number }): string {
  return `${Math.round(p.x)}, ${Math.round(p.y)}, ${Math.round(p.z)}`
}

/** How many actions one `sequence` turn may contain. */
const MAX_SEQUENCE = 3

/**
 * Whether a result reads as a failure, used to abandon the rest of a sequence.
 *
 * Actions report failure in prose rather than by throwing, deliberately, because
 * a sentence teaches the model more than an exception. The cost is that deciding
 * "did that work" means reading the sentence.
 */
function looksLikeFailure(result: string): boolean {
  return /^(could not|cannot|failed|barely moved|no |there is no|you have no|nothing |your crosshair|found no|stopped after)/i.test(
    result.trim(),
  )
}

/** Every action is bounded: a stuck dig must not stall the whole run. */
export function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`${what} timed out after ${ms / 1000}s`)), ms),
    ),
  ])
}

function setControls(bot: Astra, on: Partial<Record<string, boolean>>): void {
  for (const [k, v] of Object.entries(on)) {
    bot.setControlState(k as never, Boolean(v))
  }
}

function clearControls(bot: Astra): void {
  setControls(bot, {
    forward: false,
    back: false,
    left: false,
    right: false,
    jump: false,
    sprint: false,
  })
}

/** What the crosshair is on, or null. Throws while chunks are still streaming. */
function safeCursor(bot: Astra) {
  try {
    return bot.blockAtCursor(6) ?? null
  } catch {
    return null
  }
}

/** Finds an item in the inventory by exact name, then by loose substring. */
function findItem(bot: Astra, query: string) {
  const q = query.toLowerCase().replace(/\s+/g, '_')
  const items = bot.inventory.items()
  return (
    items.find((i) => i.name === q) ??
    items.find((i) => i.name.includes(q)) ??
    items.find((i) => i.displayName.toLowerCase().includes(query.toLowerCase()))
  )
}

let movementsCache: InstanceType<typeof Movements> | null = null

function ensurePathfinder(bot: Astra): void {
  if (!bot.pathfinder) bot.loadPlugin(pathfinder)
  if (!movementsCache) {
    movementsCache = new Movements(bot)
    movementsCache.allowSprinting = true
    movementsCache.canDig = true
  }
  bot.pathfinder.setMovements(movementsCache)
}

// ------------------------------------------------------------------ actions

export const ACTIONS: Action[] = [
  {
    name: 'aim',
    description:
      'Point your crosshair at something you can see in the picture. Give its position as a ' +
      'percentage across from the left and down from the top: 50/50 is dead centre, where the ' +
      'crosshair already points. This is how you line up anything you want to mine, place ' +
      'against or use. The result tells you what the crosshair landed on, so if you miss, ' +
      'adjust and aim again.',
    properties: {
      x: { type: 'number', description: 'Percent across the picture from the left, 0 to 100.' },
      y: { type: 'number', description: 'Percent down the picture from the top, 0 to 100.' },
    },
    required: ['x', 'y'],
    only: 'embodied',
    async run({ bot }, args) {
      const x = num(args, 'x', 50)
      const y = num(args, 'y', 50)
      const next = aimFromScreen(bot.entity.yaw, bot.entity.pitch, x, y)
      // Clamp before sending: the server rejects a pitch past straight up or down.
      const pitch = Math.max(-89 * DEG, Math.min(89 * DEG, next.pitch))
      await smoothLook(bot, next.yaw, pitch)

      const hit = safeCursor(bot)
      if (!hit) return `Aimed at ${Math.round(x)}%, ${Math.round(y)}%. Nothing solid within 6 blocks that way.`

      const distance = hit.position.offset(0.5, 0.5, 0.5).distanceTo(bot.entity.position)
      return (
        `Aimed at ${Math.round(x)}%, ${Math.round(y)}%. Crosshair is now on ${hit.name} ` +
        `${distance.toFixed(1)} blocks away${distance <= REACH ? ', in reach.' : ', too far to touch; get closer.'}`
      )
    },
  },

  {
    name: 'turn',
    description:
      'Turn to face a compass direction, or rotate by a number of degrees. Positive degrees turn left. ' +
      'The next screenshot shows the new view.',
    properties: {
      compass: {
        type: 'string',
        enum: Object.keys(YAW_BY_COMPASS),
        description: 'Absolute direction to face. Use this or degrees, not both.',
      },
      degrees: {
        type: 'number',
        description: 'Relative turn in degrees, positive is left, negative is right.',
      },
    },
    async run({ bot }, args) {
      const compass = str(args, 'compass')
      if (compass && compass in YAW_BY_COMPASS) {
        await smoothLook(bot, YAW_BY_COMPASS[compass]!, bot.entity.pitch)
        return `Turned to face ${compass}.`
      }
      const degrees = num(args, 'degrees', 0)
      if (degrees === 0) return 'No turn requested; give either compass or degrees.'
      await smoothLook(bot, bot.entity.yaw + degrees * DEG, bot.entity.pitch)
      return `Turned ${Math.abs(degrees)} degrees ${degrees > 0 ? 'left' : 'right'}.`
    },
  },

  {
    name: 'look_vertical',
    description:
      'Tilt the view up or down without turning. Use this to look at the sky, at your feet, ' +
      'or at a block above or below you before mining it.',
    properties: {
      direction: {
        type: 'string',
        enum: ['up', 'down', 'level'],
        description: '"level" resets the pitch to the horizon.',
      },
      degrees: {
        type: 'number',
        description: 'How far to tilt, default 30. Ignored for "level". Pitch is clamped to +/-90.',
      },
    },
    required: ['direction'],
    async run({ bot }, args) {
      const direction = str(args, 'direction', 'level')
      const degrees = num(args, 'degrees', 30)

      if (direction === 'level') {
        await smoothLook(bot, bot.entity.yaw, 0)
        return 'Looking level at the horizon.'
      }

      const delta = (direction === 'up' ? degrees : -degrees) * DEG
      const pitch = Math.max(-89 * DEG, Math.min(89 * DEG, bot.entity.pitch + delta))
      await smoothLook(bot, bot.entity.yaw, pitch)
      return `Looking ${direction}; pitch is now ${Math.round(pitch / DEG)} degrees.`
    },
  },

  {
    name: 'move',
    description:
      'Walk, holding several keys at once the way a player does. Give one direction, or two for a ' +
      'diagonal (forward + left). Set jump to hop while walking, which is how you get up a ' +
      'one-block step or out of a hole; walking into a step without jumping just stops you.',
    properties: {
      direction: {
        type: 'string',
        enum: ['forward', 'back', 'left', 'right'],
        description: 'Main direction, relative to where you are facing.',
      },
      also: {
        type: 'string',
        enum: ['forward', 'back', 'left', 'right'],
        description: 'A second direction held at the same time, for a diagonal. Optional.',
      },
      blocks: { type: 'number', description: 'Roughly how many blocks to travel, default 3, max 20.' },
      sprint: { type: 'boolean', description: 'Sprint, which costs hunger. Held with the rest.' },
      jump: { type: 'boolean', description: 'Hold jump while moving, to climb a one-block step.' },
    },
    required: ['direction'],
    async run({ bot }, args) {
      const direction = str(args, 'direction', 'forward')
      const also = str(args, 'also')
      const blocks = Math.max(0.5, Math.min(20, num(args, 'blocks', 3)))
      const start = bot.entity.position.clone()

      // Roughly 4.3 blocks/second walking, 5.6 sprinting, plus a little slack.
      const sprint = bool(args, 'sprint')
      const jump = bool(args, 'jump')
      const budgetMs = Math.min((blocks / (sprint ? 5.6 : 4.3)) * 1000 + 600, config.harness.actionTimeoutMs)

      // Every key is held together, which is what makes forward+jump climb a step
      // rather than walk into it.
      const held: Record<string, boolean> = { [direction]: true, sprint, jump }
      if (also && also !== direction) held[also] = true
      setControls(bot, held)

      const deadline = Date.now() + budgetMs
      while (Date.now() < deadline) {
        if (bot.entity.position.distanceTo(start) >= blocks) break
        await new Promise((r) => setTimeout(r, 50))
      }
      clearControls(bot)

      const how = [direction, also && also !== direction ? `+${also}` : '', jump ? ' jumping' : '', sprint ? ' sprinting' : '']
        .filter(Boolean)
        .join('')
      const travelled = bot.entity.position.distanceTo(start)
      const where = pos(bot.entity.position)

      if (travelled < 0.4) {
        return (
          `Barely moved (${travelled.toFixed(1)} blocks) going ${how} - something is blocking the way. ` +
          `Now at ${where}.` + (jump ? '' : ' If it is a one-block step, try the same move with jump.')
        )
      }
      return `Moved ${how} ${travelled.toFixed(1)} blocks. Now at ${where}.`
    },
  },

  {
    name: 'go_to',
    description:
      'Pathfind to coordinates, walking around and through obstacles. This is the reliable way to ' +
      'reach anything more than a few blocks away, including a block you saw in nearbyBlocks.',
    properties: {
      x: { type: 'number' },
      y: { type: 'number' },
      z: { type: 'number' },
      range: { type: 'number', description: 'How close is close enough, in blocks. Default 1.' },
    },
    required: ['x', 'y', 'z'],
    only: 'assisted',
    async run({ bot }, args) {
      ensurePathfinder(bot)
      const x = num(args, 'x', 0)
      const y = num(args, 'y', 0)
      const z = num(args, 'z', 0)
      const range = Math.max(0, num(args, 'range', 1))

      try {
        await withTimeout(
          bot.pathfinder.goto(new goals.GoalNear(x, y, z, range)),
          config.harness.actionTimeoutMs,
          'pathfinding',
        )
        return `Arrived near ${pos({ x, y, z })}. Now at ${pos(bot.entity.position)}.`
      } catch (e) {
        bot.pathfinder.stop()
        clearControls(bot)
        return `Could not reach ${pos({ x, y, z })}: ${(e as Error).message}. Stopped at ${pos(bot.entity.position)}.`
      }
    },
  },

  {
    name: 'jump',
    description: 'Jump once, in place or while moving forward.',
    properties: {
      forward: { type: 'boolean', description: 'Jump forward rather than straight up.' },
    },
    async run({ bot }, args) {
      setControls(bot, { jump: true, forward: bool(args, 'forward') })
      await new Promise((r) => setTimeout(r, 500))
      clearControls(bot)
      return `Jumped. Now at ${pos(bot.entity.position)}.`
    },
  },

  {
    name: 'mine_block',
    description: config.harness.embodied
      ? 'Break the block your crosshair is on. Aim at it first and check the readout says it is ' +
        'in reach. Takes no arguments: you break what you are looking at, the same as clicking.'
      : 'Break a block. Give coordinates, or a block name to break the nearest one of that kind. ' +
        'You must be within about 4 blocks of it, so go_to first if it is further away. ' +
        'The right tool must be equipped for the drop to be collected.',
    properties: config.harness.embodied
      ? {}
      : {
          name: { type: 'string', description: 'Block name, for example oak_log or stone.' },
          x: { type: 'number' },
          y: { type: 'number' },
          z: { type: 'number' },
        },
    async run({ bot }, args) {
      const name = str(args, 'name')
      let target = null

      if (config.harness.embodied) {
        // Embodied play breaks what you are looking at, nothing else. Naming a
        // block and having the harness find and face it is the auto-aim that
        // made the screenshot pointless.
        target = safeCursor(bot)
        if (!target) return 'Your crosshair is not on anything within reach. Use aim first.'
      } else if (args.x !== undefined && args.z !== undefined) {
        target = bot.blockAt(new Vec3(num(args, 'x', 0), num(args, 'y', 0), num(args, 'z', 0)))
      } else if (name) {
        const id = bot.registry.blocksByName[name]?.id
        if (id === undefined) return `There is no block called "${name}".`
        target = bot.findBlock({ matching: [id], maxDistance: 5 })
      } else {
        target = safeCursor(bot)
      }

      if (!target) return `Found no such block within reach. Move closer with go_to first.`
      if (target.name === 'air') return 'That position is air; there is nothing to break.'
      if (!bot.canDigBlock(target)) {
        return `Cannot break ${target.name} at ${pos(target.position)} - it is out of reach or unbreakable by hand.`
      }

      const before = bot.inventory.items().reduce((n, i) => n + i.count, 0)
      try {
        await withTimeout(bot.dig(target), config.harness.actionTimeoutMs, `digging ${target.name}`)
      } catch (e) {
        try {
          bot.stopDigging()
        } catch {
          // Not digging any more; nothing to stop.
        }
        return `Failed to break ${target.name} at ${pos(target.position)}: ${(e as Error).message}`
      }

      // The drop takes a moment to fly to the player, so counting the instant the
      // block breaks always reports "not collected" even when it is about to be.
      // Give it time to land before judging.
      await new Promise((r) => setTimeout(r, 900))

      const after = bot.inventory.items().reduce((n, i) => n + i.count, 0)
      const picked = after - before
      return (
        `Broke ${target.name} at ${pos(target.position)}.` +
        (picked > 0
          ? ` Picked up ${picked} item(s).`
          : ' The drop is on the ground nearby; walk over it to collect it.')
      )
    },
  },

  {
    name: 'place_block',
    description: config.harness.embodied
      ? 'Place a block from your inventory against whatever your crosshair is on. Aim at the ' +
        'surface you want to build against first, then say which face of it to build on.'
      : 'Place a block from your inventory against a surface. Give the coordinates of an existing ' +
        'block to place against, and which face of it to build on.',
    properties: config.harness.embodied
      ? {
          name: { type: 'string', description: 'Item name to place, for example dirt or crafting_table.' },
          face: {
            type: 'string',
            enum: ['top', 'bottom', 'north', 'south', 'east', 'west'],
            description: 'Which face of the block you are aiming at. Default top.',
          },
        }
      : {
          name: { type: 'string', description: 'Item name to place, for example dirt or crafting_table.' },
          x: { type: 'number', description: 'X of the existing block to place against.' },
          y: { type: 'number' },
          z: { type: 'number' },
          face: {
            type: 'string',
            enum: ['top', 'bottom', 'north', 'south', 'east', 'west'],
            description: 'Which face of the reference block to build on. Default top.',
          },
        },
    required: config.harness.embodied ? ['name'] : ['name', 'x', 'y', 'z'],
    async run({ bot }, args) {
      const name = str(args, 'name')
      const item = findItem(bot, name)
      if (!item) return `You have no ${name} in your inventory.`

      const reference = config.harness.embodied
        ? safeCursor(bot)
        : bot.blockAt(new Vec3(num(args, 'x', 0), num(args, 'y', 0), num(args, 'z', 0)))

      if (!reference || reference.name === 'air') {
        return config.harness.embodied
          ? 'Your crosshair is not on a solid block to build against. Aim at one first.'
          : 'There is no solid block at those coordinates to place against.'
      }

      const faces: Record<string, Vec3> = {
        top: new Vec3(0, 1, 0),
        bottom: new Vec3(0, -1, 0),
        north: new Vec3(0, 0, -1),
        south: new Vec3(0, 0, 1),
        east: new Vec3(1, 0, 0),
        west: new Vec3(-1, 0, 0),
      }
      const face = faces[str(args, 'face', 'top')] ?? faces.top!

      try {
        await bot.equip(item, 'hand')
        await withTimeout(bot.placeBlock(reference, face), config.harness.actionTimeoutMs, 'placing block')
        return `Placed ${item.name} against ${reference.name} at ${pos(reference.position)}.`
      } catch (e) {
        return `Could not place ${item.name}: ${(e as Error).message}`
      }
    },
  },

  {
    name: 'craft',
    description:
      'Craft an item. Anything needing a 3x3 grid requires a crafting table within reach; ' +
      '2x2 recipes can be crafted anywhere. Fails clearly if you lack the ingredients.',
    properties: {
      item: { type: 'string', description: 'Item to craft, for example crafting_table or wooden_pickaxe.' },
      count: { type: 'number', description: 'How many times to run the recipe. Default 1.' },
    },
    required: ['item'],
    async run({ bot }, args) {
      const itemName = str(args, 'item').toLowerCase().replace(/\s+/g, '_')
      const def = bot.registry.itemsByName[itemName]
      if (!def) return `There is no item called "${itemName}".`

      const tableId = bot.registry.blocksByName['crafting_table']?.id
      const table = tableId === undefined ? null : bot.findBlock({ matching: [tableId], maxDistance: 4 })

      const recipes = bot.recipesFor(def.id, null, 1, table)
      if (recipes.length === 0) {
        const why = table
          ? 'you are missing ingredients'
          : 'you are missing ingredients, or this needs a crafting table within 4 blocks and there is none'
        return `Cannot craft ${itemName}: ${why}.`
      }

      const count = Math.max(1, Math.min(64, num(args, 'count', 1)))
      try {
        await withTimeout(bot.craft(recipes[0]!, count, table ?? undefined), config.harness.actionTimeoutMs, 'crafting')
        return `Crafted ${itemName} x${count}${table ? ' at the crafting table' : ''}.`
      } catch (e) {
        return `Crafting ${itemName} failed: ${(e as Error).message}`
      }
    },
  },

  {
    name: 'equip',
    description: 'Hold an item, or wear a piece of armour.',
    properties: {
      item: { type: 'string', description: 'Item name from your inventory.' },
      destination: {
        type: 'string',
        enum: ['hand', 'head', 'torso', 'legs', 'feet', 'off-hand'],
        description: 'Default hand.',
      },
    },
    required: ['item'],
    async run({ bot }, args) {
      const item = findItem(bot, str(args, 'item'))
      if (!item) return `You have no ${str(args, 'item')} in your inventory.`
      const destination = str(args, 'destination', 'hand') as 'hand'
      try {
        await bot.equip(item, destination)
        return `Equipped ${item.displayName} to ${destination}.`
      } catch (e) {
        return `Could not equip ${item.name}: ${(e as Error).message}`
      }
    },
  },

  {
    name: 'use_block',
    description: config.harness.embodied
      ? 'Right-click whatever your crosshair is on: open a door or chest, use a furnace, sleep ' +
        'in a bed. Aim at it first. Takes no arguments.'
      : 'Right-click a block: open a door or chest, use a furnace, sleep in a bed. ' +
        'Must be within about 4 blocks.',
    properties: config.harness.embodied
      ? {}
      : { x: { type: 'number' }, y: { type: 'number' }, z: { type: 'number' } },
    required: config.harness.embodied ? [] : ['x', 'y', 'z'],
    async run({ bot }, args) {
      const block = config.harness.embodied
        ? safeCursor(bot)
        : bot.blockAt(new Vec3(num(args, 'x', 0), num(args, 'y', 0), num(args, 'z', 0)))
      if (!block) {
        return config.harness.embodied
          ? 'Your crosshair is not on anything usable. Aim at it first.'
          : 'No block at those coordinates.'
      }
      try {
        await bot.activateBlock(block)
        return `Used ${block.name} at ${pos(block.position)}.`
      } catch (e) {
        return `Could not use ${block.name}: ${(e as Error).message}`
      }
    },
  },

  {
    name: 'attack',
    description: config.harness.embodied
      ? 'Swing at whatever is in front of you and within reach. Aim at it first. ' +
        'You cannot hit something behind you or across the field.'
      : 'Attack the nearest entity of a given name, or whatever you are looking at.',
    properties: config.harness.embodied
      ? { swings: { type: 'number', description: 'How many times to hit it, default 3.' } }
      : {
          name: { type: 'string', description: 'Entity name, for example zombie, cow, sheep.' },
          swings: { type: 'number', description: 'How many times to hit it, default 3.' },
        },
    async run({ bot }, args) {
      const name = str(args, 'name').toLowerCase()

      // Embodied: you swing at what is in front of you. Picking the nearest
      // creeper anywhere in a 32-block radius is aimbot, not combat.
      const target = config.harness.embodied
        ? bot.nearestEntity((e) => e.id !== bot.entity.id && inFrontOf(bot, e.position, REACH))
        : name
          ? bot.nearestEntity((e) => (e.name ?? '').toLowerCase() === name)
          : bot.nearestEntity((e) => e.id !== bot.entity.id)

      if (!target) {
        return config.harness.embodied
          ? 'Nothing is in front of you and in reach. Aim at it and get closer.'
          : name
            ? `No ${name} is nearby.`
            : 'Nothing is nearby to attack.'
      }
      const distance = target.position.distanceTo(bot.entity.position)
      if (distance > 4) {
        return `The ${target.name} is ${distance.toFixed(1)} blocks away, out of reach. Move closer first.`
      }

      const swings = Math.max(1, Math.min(10, num(args, 'swings', 3)))
      for (let i = 0; i < swings; i++) {
        await bot.lookAt(target.position.offset(0, 1, 0), true)
        bot.attack(target)
        await new Promise((r) => setTimeout(r, 600))
        if (!bot.entities[target.id]) return `Killed the ${target.name} after ${i + 1} hit(s).`
      }
      return `Hit the ${target.name} ${swings} time(s); it is still alive.`
    },
  },

  {
    name: 'eat',
    description: 'Eat a food item from your inventory to restore hunger.',
    properties: { item: { type: 'string', description: 'Food name. Defaults to whatever food you carry.' } },
    async run({ bot }, args) {
      const wanted = str(args, 'item')
      const food = wanted
        ? findItem(bot, wanted)
        : bot.inventory.items().find((i) => Boolean(bot.registry.foodsByName[i.name]))

      if (!food) return wanted ? `You have no ${wanted}.` : 'You are carrying nothing edible.'
      try {
        await bot.equip(food, 'hand')
        await withTimeout(bot.consume(), config.harness.actionTimeoutMs, 'eating')
        return `Ate ${food.displayName}. Hunger is now ${bot.food}/20.`
      } catch (e) {
        return `Could not eat ${food.name}: ${(e as Error).message}`
      }
    },
  },

  {
    name: 'drop',
    description: 'Throw items out of your inventory onto the ground.',
    properties: {
      item: { type: 'string' },
      count: { type: 'number', description: 'How many, default the whole stack.' },
    },
    required: ['item'],
    async run({ bot }, args) {
      const item = findItem(bot, str(args, 'item'))
      if (!item) return `You have no ${str(args, 'item')}.`
      const count = args.count === undefined ? item.count : Math.min(item.count, num(args, 'count', item.count))
      try {
        await bot.toss(item.type, null, count)
        return `Dropped ${count} x ${item.displayName}.`
      } catch (e) {
        return `Could not drop ${item.name}: ${(e as Error).message}`
      }
    },
  },

  {
    name: 'wait',
    description:
      'Do nothing while world time passes. Use this to let a furnace smelt, to wait out the night, ' +
      'or to let items you broke fall and settle.',
    properties: {
      seconds: { type: 'number', description: 'In-game seconds to let pass, default 3, max 60.' },
    },
    async run(_ctx, args) {
      const seconds = Math.max(1, Math.min(60, num(args, 'seconds', 3)))
      // The loop turns this into ticks; nothing to do here but report intent.
      return `Waited ${seconds} in-game second(s).`
    },
  },

  {
    name: 'chat',
    description: 'Say something in chat. Any human watching the server sees it. Also good for thinking out loud.',
    properties: { message: { type: 'string' } },
    required: ['message'],
    async run({ bot }, args) {
      const message = str(args, 'message').slice(0, 250)
      if (!message) return 'Nothing to say.'
      bot.chat(message)
      return `Said: "${message}"`
    },
  },

  {
    name: 'remember',
    description:
      'Write a durable note to your journal. Notes survive context compaction, so put anything here ' +
      'you will still need in a hundred turns: base coordinates, where the ore was, what failed and why.',
    properties: { note: { type: 'string' } },
    required: ['note'],
    async run({ remember }, args) {
      const note = str(args, 'note').trim()
      if (!note) return 'Nothing to remember.'
      remember(note)
      return `Noted: ${note}`
    },
  },

  {
    name: 'sequence',
    description:
      'Do up to three actions in ONE turn, in order, stopping early if one fails. This is how you ' +
      'avoid spending a turn on each half of an obvious pair: aim at a log and break it, or walk ' +
      'forward and mine what is in front. Only worth it when you are confident about the whole ' +
      'chain, because you see nothing in between; when you are unsure, take one action and look.',
    properties: {
      steps: {
        type: 'array',
        description: 'The actions to run in order, up to three.',
        items: {
          type: 'object',
          properties: {
            action: { type: 'string', description: 'Action name, for example aim or mine_block.' },
            args: { type: 'object', description: 'Arguments for that action.' },
          },
          required: ['action'],
        },
      },
    },
    required: ['steps'],
    async run(ctx, args) {
      const raw = Array.isArray(args.steps) ? args.steps : []
      if (raw.length === 0) return 'No steps given.'

      const steps = raw.slice(0, MAX_SEQUENCE)
      const results: string[] = []

      for (const [i, step] of steps.entries()) {
        const entry = step as { action?: unknown; args?: unknown }
        const name = typeof entry.action === 'string' ? entry.action : ''

        // Nesting would let one turn become arbitrarily many actions, which is
        // exactly the budget the turn structure is meant to impose.
        if (name === 'sequence') {
          results.push(`${i + 1}. sequence cannot contain another sequence`)
          break
        }

        const stepArgs = (entry.args && typeof entry.args === 'object' ? entry.args : {}) as Record<string, unknown>
        const result = await runAction(ctx, name, stepArgs)
        results.push(`${i + 1}. ${name}: ${result}`)

        if (looksLikeFailure(result)) {
          results.push(`Stopped after step ${i + 1} because it did not work.`)
          break
        }
      }

      const dropped = raw.length - steps.length
      if (dropped > 0) results.push(`(${dropped} extra step(s) ignored; the limit is ${MAX_SEQUENCE}.)`)
      return results.join('\n')
    },
  },

  {
    name: 'finish',
    description:
      'End the run. Call this when your goal is done, or when you are certain you cannot make ' +
      'further progress. Say why in one sentence. There is no other way to stop, and repeating ' +
      'an action to fill turns wastes them; if there is nothing left worth doing, finish.',
    properties: {
      reason: { type: 'string', description: 'Why you are stopping, in one sentence.' },
    },
    required: ['reason'],
    async run({ finish }, args) {
      const reason = str(args, 'reason').trim() || 'no reason given'
      finish?.(reason)
      return `Finishing: ${reason}`
    },
  },

  {
    name: 'set_goal',
    description:
      'Replace your current stated objective. This is pinned to the top of every future turn, so keep ' +
      'it concrete and achievable, for example "get 3 logs and craft a wooden pickaxe".',
    properties: { goal: { type: 'string' } },
    required: ['goal'],
    async run({ setGoal }, args) {
      const goal = str(args, 'goal').trim()
      if (!goal) return 'No goal given.'
      setGoal(goal)
      return `Goal set: ${goal}`
    },
  },
]

/** Within `reach` blocks and inside a rough forward cone, i.e. swingable. */
function inFrontOf(bot: Astra, target: { x: number; y: number; z: number }, reach: number): boolean {
  const dx = target.x - bot.entity.position.x
  const dy = target.y - bot.entity.position.y
  const dz = target.z - bot.entity.position.z
  if (Math.hypot(dx, dy, dz) > reach) return false

  const forward = [-Math.sin(bot.entity.yaw), 0, -Math.cos(bot.entity.yaw)]
  const flat = Math.hypot(dx, dz) || 1
  const alignment = (forward[0]! * dx + forward[2]! * dz) / flat
  return alignment > 0.5 // within about 60 degrees of straight ahead
}

/** The actions offered in the current mode. */
export function activeActions(): Action[] {
  const mode = config.harness.embodied ? 'embodied' : 'assisted'
  return ACTIONS.filter((a) => !a.only || a.only === mode)
}

export const ACTIONS_BY_NAME = new Map(ACTIONS.map((a) => [a.name, a]))

/** The tool list handed to the model on every turn, for the current mode. */
export function toolSchemas(): ToolSchema[] {
  return activeActions().map((a) => ({
    type: 'function' as const,
    function: {
      name: a.name,
      description: a.description,
      parameters: {
        type: 'object' as const,
        properties: a.properties,
        required: a.required ?? [],
        additionalProperties: false as const,
      },
    },
  }))
}

/** Runs one model-chosen action, converting any throw into a readable result. */
export async function runAction(
  ctx: ActionContext,
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  const action = ACTIONS_BY_NAME.get(name)
  if (!action) return `There is no action called "${name}".`

  const mode = config.harness.embodied ? 'embodied' : 'assisted'
  if (action.only && action.only !== mode) {
    return `The action "${name}" is not available in ${mode} mode.`
  }

  try {
    return await withTimeout(action.run(ctx, args), config.harness.actionTimeoutMs + 5000, name)
  } catch (e) {
    clearControls(ctx.bot)
    return `Action ${name} failed: ${(e as Error).message}`
  }
}
