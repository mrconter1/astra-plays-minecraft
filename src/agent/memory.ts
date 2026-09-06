import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { config } from '../config.js'
import { log } from '../util/log.js'
import type { OpenRouter } from './openrouter.js'

export interface TurnRecord {
  turn: number
  at: string
  thought: string
  action: string
  args: Record<string, unknown>
  result: string
  position: { x: number; y: number; z: number }
  health: number
  food: number
  cost: number
}

interface PersistedState {
  goal: string
  summary: string
  compactedThrough: number
  notes: string[]
  lastTurn: number
}

/**
 * Astra's memory, in three layers that fail differently.
 *
 * 1. `journal.jsonl` on disk is append-only and never compacted. It is the record
 *    of what actually happened, for you to read afterwards.
 * 2. `summary` is the model's own compacted narrative of everything older than
 *    the recent window. It is lossy on purpose.
 * 3. `notes` are what Astra explicitly chose to keep with the `remember` action.
 *    These are never compacted away, because a base coordinate written down on
 *    turn 12 has to survive to turn 900.
 */
export class Memory {
  private turns: TurnRecord[] = []
  private state: PersistedState = {
    goal: '',
    summary: '',
    compactedThrough: 0,
    notes: [],
    lastTurn: 0,
  }

  constructor(
    private readonly runDir: string,
    private readonly llm: OpenRouter,
  ) {}

  get goal(): string {
    return this.state.goal
  }

  get notes(): string[] {
    return this.state.notes
  }

  get summary(): string {
    return this.state.summary
  }

  get lastTurn(): number {
    return this.state.lastTurn
  }

  /** Reloads a previous run so a session can be continued rather than restarted. */
  load(): boolean {
    const statePath = join(this.runDir, 'state.json')
    if (!existsSync(statePath)) return false

    this.state = JSON.parse(readFileSync(statePath, 'utf8')) as PersistedState

    const journalPath = join(this.runDir, 'journal.jsonl')
    if (existsSync(journalPath)) {
      this.turns = readFileSync(journalPath, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as TurnRecord)
    }

    log.info(`resumed run at turn ${this.state.lastTurn} with ${this.state.notes.length} note(s)`)
    return true
  }

  setGoal(goal: string): void {
    this.state.goal = goal
    this.persist()
  }

  remember(note: string): void {
    // Notes are the one thing compaction must never lose, so they are also the
    // one thing worth capping, or a chatty model will fill the prompt with them.
    this.state.notes.push(note)
    const cap = config.harness.notesCap
    if (this.state.notes.length > cap) this.state.notes.splice(0, this.state.notes.length - cap)
    writeFileSync(join(this.runDir, 'notes.md'), this.state.notes.map((n) => `- ${n}`).join('\n'), 'utf8')
    this.persist()
  }

  record(turn: TurnRecord): void {
    this.turns.push(turn)
    this.state.lastTurn = turn.turn
    appendFileSync(join(this.runDir, 'journal.jsonl'), `${JSON.stringify(turn)}\n`, 'utf8')
    appendFileSync(
      join(this.runDir, 'transcript.md'),
      `\n### Turn ${turn.turn}\n\n` +
        `${turn.thought || '_(no reasoning given)_'}\n\n` +
        `**${turn.action}**(${JSON.stringify(turn.args)})\n\n` +
        `> ${turn.result}\n`,
      'utf8',
    )
    this.persist()
  }

  /** The turns still shown verbatim, newest last. */
  recentTurns(): TurnRecord[] {
    const window = this.turns.filter((t) => t.turn > this.state.compactedThrough)
    return window.slice(-config.harness.contextTurns)
  }

  private uncompactedCount(): number {
    return this.turns.filter((t) => t.turn > this.state.compactedThrough).length
  }

  /**
   * Folds the older turns into the running summary once enough of them have piled
   * up, so the prompt stays a roughly constant size however long the run gets.
   * Uses the cheap model: this is summarisation, not play.
   */
  async compactIfNeeded(): Promise<boolean> {
    const { compactEvery, contextTurns } = config.harness
    if (this.uncompactedCount() < compactEvery) return false

    const uncompacted = this.turns.filter((t) => t.turn > this.state.compactedThrough)
    // Leave the recent window alone; fold in everything older than it.
    const toFold = uncompacted.slice(0, uncompacted.length - contextTurns)
    if (toFold.length === 0) return false

    const from = toFold[0]!.turn
    const to = toFold[toFold.length - 1]!.turn
    log.info(`compacting turns ${from}-${to} into the running summary`)

    const rendered = toFold
      .map((t) => `Turn ${t.turn} at (${Math.round(t.position.x)}, ${Math.round(t.position.y)}, ${Math.round(t.position.z)}): ${t.action}(${JSON.stringify(t.args)}) -> ${t.result}`)
      .join('\n')

    const completion = await this.llm.chat({
      model: config.openrouter.compactModel,
      maxTokens: 900,
      temperature: 0.2,
      messages: [
        {
          role: 'system',
          content:
            'You compress a Minecraft agent\'s play history so it can keep playing without the raw log. ' +
            'Write in second person, addressed to the agent, as a factual account of what happened. ' +
            'Preserve, above all else: coordinates of anything worth returning to, what is in storage and where, ' +
            'crafting and tool milestones reached, hazards met, and approaches that failed and why they failed. ' +
            'Drop repetition and routine movement. No preamble, no headings, no advice about what to do next. ' +
            `Aim for under ${config.harness.compactTargetWords} words.`,
        },
        {
          role: 'user',
          content:
            (this.state.summary
              ? `Summary of play up to turn ${this.state.compactedThrough}:\n${this.state.summary}\n\n`
              : '') + `Turns ${from} to ${to} to fold in:\n${rendered}`,
        },
      ],
    })

    this.state.summary = completion.text.trim()
    this.state.compactedThrough = to
    this.persist()

    writeFileSync(join(this.runDir, 'summary.md'), this.state.summary, 'utf8')
    log.info(`summary is now ${this.state.summary.length} chars (compaction cost $${completion.usage.cost.toFixed(4)})`)
    return true
  }

  private persist(): void {
    writeFileSync(join(this.runDir, 'state.json'), JSON.stringify(this.state, null, 2), 'utf8')
  }
}
