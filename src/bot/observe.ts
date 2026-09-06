import type { Block } from 'prismarine-block'
import type { Entity } from 'prismarine-entity'
import { config } from '../config.js'
import { projectToScreen } from './camera.js'
import type { Astra } from './connect.js'

export interface InventorySlot {
  slot: number
  name: string
  displayName: string
  count: number
}

export interface NearbyEntity {
  name: string
  kind: string
  distance: number
  bearing: string
  /** Omitted in embodied mode: a player cannot read an entity's coordinates. */
  position?: { x: number; y: number; z: number }
  /** Roughly where it sits in the picture, as a percentage across and down. */
  onScreen?: { x: number; y: number }
}

export interface NearbyBlock {
  name: string
  distance: number
  bearing: string
  position: { x: number; y: number; z: number }
}

export interface Observation {
  turn: number
  position: { x: number; y: number; z: number }
  facing: { yawDeg: number; pitchDeg: number; compass: string; verticalLook: string }
  vitals: { health: number; food: number; saturation: number; oxygen: number; xpLevel: number }
  world: { dimension: string; timeOfDay: number; phase: string; raining: boolean; day: number }
  heldItem: string | null
  inventory: InventorySlot[]
  emptySlots: number
  lookingAt: { name: string; position: { x: number; y: number; z: number }; distance: number } | null
  standingOn: string
  nearbyBlocks: NearbyBlock[]
  nearbyEntities: NearbyEntity[]
  recentChat: string[]
}

/** Blocks worth surfacing in the text observation because they drive decisions. */
const NOTABLE = [
  'crafting_table', 'furnace', 'blast_furnace', 'chest', 'trapped_chest', 'barrel',
  'white_bed', 'red_bed', 'torch', 'water', 'lava',
  'coal_ore', 'deepslate_coal_ore', 'iron_ore', 'deepslate_iron_ore',
  'copper_ore', 'deepslate_copper_ore', 'gold_ore', 'deepslate_gold_ore',
  'diamond_ore', 'deepslate_diamond_ore', 'redstone_ore', 'deepslate_redstone_ore',
  'lapis_ore', 'deepslate_lapis_ore', 'emerald_ore', 'deepslate_emerald_ore',
  'ancient_debris', 'oak_log', 'birch_log', 'spruce_log', 'jungle_log',
  'acacia_log', 'dark_oak_log', 'mangrove_log', 'cherry_log',
]

const COMPASS = ['north', 'northwest', 'west', 'southwest', 'south', 'southeast', 'east', 'northeast']

/**
 * Mineflayer's forward vector is (-sin yaw, sin pitch, -cos yaw), so yaw 0 faces
 * north and yaw grows counter-clockwise. Positive pitch is upward, matching
 * bot.lookAt.
 */
export function compassFromYaw(yaw: number): string {
  const idx = Math.round(yaw / (Math.PI / 4)) & 7
  return COMPASS[idx] ?? 'north'
}

function normalizeAngle(a: number): number {
  let x = a
  while (x > Math.PI) x -= 2 * Math.PI
  while (x < -Math.PI) x += 2 * Math.PI
  return x
}

function bearingTo(bot: Astra, target: { x: number; y: number; z: number }): string {
  const dx = target.x - bot.entity.position.x
  const dz = target.z - bot.entity.position.z
  const yawToTarget = Math.atan2(-dx, -dz)
  const absolute = compassFromYaw(yawToTarget)

  // Also say where it sits relative to where Astra is looking right now, which is
  // what the screenshot shows and therefore what the model can cross-check.
  const relative = normalizeAngle(yawToTarget - bot.entity.yaw)
  const side =
    Math.abs(relative) < Math.PI / 4
      ? 'ahead'
      : Math.abs(relative) > (3 * Math.PI) / 4
        ? 'behind'
        : relative > 0
          ? 'to the left'
          : 'to the right'

  return `${absolute}, ${side}`
}

function verticalLook(pitchDeg: number): string {
  if (pitchDeg > 60) return 'straight up'
  if (pitchDeg > 20) return 'upward'
  if (pitchDeg < -60) return 'straight down'
  if (pitchDeg < -20) return 'downward'
  return 'level'
}

function dayPhase(timeOfDay: number): string {
  if (timeOfDay < 6000) return 'morning'
  if (timeOfDay < 12000) return 'afternoon'
  if (timeOfDay < 13000) return 'sunset'
  if (timeOfDay < 23000) return 'night'
  return 'sunrise'
}

const round2 = (n: number) => Math.round(n * 100) / 100

/** Everything Astra learns about the frozen world this turn, minus the picture. */
export function observe(bot: Astra, turn: number, recentChat: string[]): Observation {
  const pos = bot.entity.position
  const pitchDeg = (bot.entity.pitch * 180) / Math.PI
  const cursor = safeBlockAtCursor(bot)
  const below = bot.blockAt(pos.offset(0, -1, 0))

  return {
    turn,
    position: { x: round2(pos.x), y: round2(pos.y), z: round2(pos.z) },
    facing: {
      yawDeg: Math.round((bot.entity.yaw * 180) / Math.PI),
      pitchDeg: Math.round(pitchDeg),
      compass: compassFromYaw(bot.entity.yaw),
      verticalLook: verticalLook(pitchDeg),
    },
    vitals: {
      health: Math.round(bot.health ?? 20),
      food: Math.round(bot.food ?? 20),
      saturation: Math.round(bot.foodSaturation ?? 0),
      oxygen: bot.oxygenLevel ?? 20,
      xpLevel: bot.experience?.level ?? 0,
    },
    world: {
      dimension: String(bot.game.dimension),
      timeOfDay: bot.time.timeOfDay,
      phase: dayPhase(bot.time.timeOfDay),
      raining: bot.isRaining,
      day: Math.floor(bot.time.age / 24000),
    },
    heldItem: bot.heldItem ? `${bot.heldItem.displayName} x${bot.heldItem.count}` : null,
    inventory: readInventory(bot),
    emptySlots: bot.inventory.emptySlotCount(),
    lookingAt: cursor
      ? {
          name: cursor.displayName ?? cursor.name,
          position: { x: cursor.position.x, y: cursor.position.y, z: cursor.position.z },
          distance: round2(cursor.position.offset(0.5, 0.5, 0.5).distanceTo(pos)),
        }
      : null,
    standingOn: below?.name ?? 'air',
    // In embodied mode the picture is the only source of what is around you.
    // A list of every ore within 24 blocks, through solid rock, is x-ray vision
    // and it makes the screenshot decorative: the model just reads coordinates.
    nearbyBlocks: config.harness.embodied ? [] : findNotableBlocks(bot),
    nearbyEntities: config.harness.embodied ? visibleEntities(bot) : findEntities(bot),
    recentChat,
  }
}

export function readInventory(bot: Astra): InventorySlot[] {
  return bot.inventory.items().map((item) => ({
    slot: item.slot,
    name: item.name,
    displayName: item.displayName,
    count: item.count,
  }))
}

function safeBlockAtCursor(bot: Astra): Block | null {
  try {
    return bot.blockAtCursor(6) ?? null
  } catch {
    // Throws while the chunks around the cursor are still streaming in.
    return null
  }
}

function findNotableBlocks(bot: Astra): NearbyBlock[] {
  const ids = NOTABLE.map((n) => bot.registry.blocksByName[n]?.id).filter(
    (id): id is number => typeof id === 'number',
  )
  if (ids.length === 0) return []

  const found = bot.findBlocks({ matching: ids, maxDistance: 24, count: 40 })
  const closest = new Map<string, NearbyBlock>()

  for (const p of found) {
    const block = bot.blockAt(p)
    if (!block) continue
    const distance = round2(p.offset(0.5, 0.5, 0.5).distanceTo(bot.entity.position))
    const existing = closest.get(block.name)
    // One entry per block type: only the nearest example is worth acting on, and
    // 40 raw hits would drown the rest of the observation.
    if (!existing || distance < existing.distance) {
      closest.set(block.name, {
        name: block.name,
        distance,
        bearing: bearingTo(bot, p),
        position: { x: p.x, y: p.y, z: p.z },
      })
    }
  }

  return [...closest.values()].sort((a, b) => a.distance - b.distance).slice(0, 12)
}

function findEntities(bot: Astra): NearbyEntity[] {
  const out: NearbyEntity[] = []

  for (const entity of Object.values(bot.entities) as Entity[]) {
    if (!entity || entity.id === bot.entity.id) continue
    const distance = round2(entity.position.distanceTo(bot.entity.position))
    if (distance > 32) continue

    out.push({
      name: entity.displayName ?? entity.name ?? String(entity.type),
      kind: String(entity.type),
      distance,
      bearing: bearingTo(bot, entity.position),
      position: {
        x: round2(entity.position.x),
        y: round2(entity.position.y),
        z: round2(entity.position.z),
      },
    })
  }

  return out.sort((a, b) => a.distance - b.distance).slice(0, 12)
}

/**
 * Entities Astra could actually see: inside the camera frame, and close enough
 * to make out. No coordinates, because a player reading a mob's exact position
 * off the screen is not a thing that happens.
 *
 * This is the one deliberate concession in embodied mode. The renderer draws
 * mobs, but small and often against busy foliage, and a model that cannot tell
 * a sheep from a leaf block is being tested on the renderer rather than on
 * playing. Naming what is in frame keeps the aiming honest while not making
 * perception impossible.
 */
function visibleEntities(bot: Astra): NearbyEntity[] {
  const eye = bot.entity.position.offset(0, bot.entity.height ?? 1.62, 0)
  const out: NearbyEntity[] = []

  for (const entity of Object.values(bot.entities) as Entity[]) {
    if (!entity || entity.id === bot.entity.id) continue

    const distance = round2(entity.position.distanceTo(bot.entity.position))
    if (distance > 40) continue

    const centre = entity.position.offset(0, (entity.height ?? 1) / 2, 0)
    const onScreen = projectToScreen(eye, bot.entity.yaw, bot.entity.pitch, centre)
    if (!onScreen) continue

    out.push({
      name: entity.displayName ?? entity.name ?? String(entity.type),
      kind: String(entity.type),
      distance,
      bearing: bearingTo(bot, entity.position),
      onScreen,
    })
  }

  return out.sort((a, b) => a.distance - b.distance).slice(0, 10)
}
