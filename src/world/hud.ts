import { log } from '../util/log.js'
import type { ServerConsole } from './rcon.js'

/**
 * A floating caption above a player's head, showing what the model was thinking.
 *
 * Built from a vanilla `text_display` entity mounted on the player, so it follows
 * smoothly and needs no client mod: join as a spectator and you can read Astra's
 * reasoning as it plays. The replay ghost uses exactly the same class, which is
 * the main reason it is worth building before the replay itself.
 */
export class Hud {
  private attached = false

  constructor(
    private readonly console_: ServerConsole,
    private readonly tag = 'astra_hud',
  ) {}

  /** Summons the caption and mounts it on the named player. */
  async attach(playerName: string, initial = 'waking up...'): Promise<void> {
    await this.detach()

    const nbt = [
      `Tags:["${this.tag}"]`,
      'billboard:"center"',
      'see_through:1b',
      'shadow:0b',
      // Dark translucent plate behind the text, so it reads against sky or stone.
      'background:1610612736',
      'alignment:"center"',
      'line_width:220',
      'view_range:2.0f',
      // Lift it clear of the head; a mounted display otherwise sits in the face.
      'transformation:{translation:[0f,0.9f,0f],scale:[1f,1f,1f],left_rotation:[0f,0f,0f,1f],right_rotation:[0f,0f,0f,1f]}',
      `text:${quote(component(initial))}`,
    ].join(',')

    await this.console_.send(`execute at ${playerName} run summon text_display ~ ~2.2 ~ {${nbt}}`)

    // Mounting is what makes it follow during movement rather than lag a turn
    // behind. If the server refuses, the caption still works, just parked.
    const ride = await this.console_.send(`ride @e[tag=${this.tag},limit=1] mount ${playerName}`)
    if (/cannot|failed|error|Unknown/i.test(ride)) {
      log.warn(`HUD could not mount on ${playerName} (${ride.trim()}); it will be teleported instead`)
    }

    this.attached = true
    log.info(`HUD attached above ${playerName}`)
  }

  /** Replaces the caption text. Long thoughts are wrapped and trimmed. */
  async setThought(text: string, turn?: number): Promise<void> {
    if (!this.attached) return
    const header = turn === undefined ? '' : `§7turn ${turn}§r\n`
    const body = wrap(text.replace(/\s+/g, ' ').trim(), 46, 7)
    await this.console_.send(
      `data merge entity @e[tag=${this.tag},limit=1] {text:${quote(component(header + body))}}`,
    )
  }

  /**
   * Keeps the caption over the player when mounting was refused. Cheap enough to
   * call every turn regardless.
   */
  async follow(playerName: string): Promise<void> {
    if (!this.attached) return
    await this.console_.send(
      `execute at ${playerName} run tp @e[tag=${this.tag},limit=1] ~ ~2.2 ~`,
    )
  }

  /** One-line status on every spectator's action bar. */
  async status(line: string): Promise<void> {
    await this.console_.send(`title @a actionbar ${JSON.stringify({ text: line })}`)
  }

  async detach(): Promise<void> {
    await this.console_.send(`kill @e[tag=${this.tag}]`)
    this.attached = false
  }
}

/** A minimal text component. Minecraft wants JSON, and the NBT wants it quoted. */
function component(text: string): string {
  return JSON.stringify({ text })
}

function quote(s: string): string {
  return JSON.stringify(s)
}

/** Greedy wrap, capped at `maxLines` with an ellipsis rather than a wall of text. */
export function wrap(text: string, width: number, maxLines: number): string {
  const words = text.split(' ')
  const lines: string[] = []
  let current = ''

  for (const word of words) {
    if (current.length === 0) {
      current = word
    } else if (current.length + 1 + word.length <= width) {
      current += ` ${word}`
    } else {
      lines.push(current)
      current = word
      if (lines.length === maxLines) break
    }
  }
  if (lines.length < maxLines && current) lines.push(current)

  if (lines.length === maxLines && words.join(' ').length > lines.join(' ').length) {
    lines[maxLines - 1] = `${(lines[maxLines - 1] ?? '').slice(0, width - 3)}...`
  }
  return lines.join('\n')
}
