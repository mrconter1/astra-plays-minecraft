/**
 * Notices when a run has stopped going anywhere.
 *
 * The failure this exists for: Astra finished its goal on turn 1, had no way to
 * say so, and spent turns 4 to 9 announcing "task complete" six different ways.
 * `tool_choice` is `required`, so every turn must produce an action; with nothing
 * left to do, chatting is the only harmless thing available. That is a harness
 * problem, not a model one, and `finish` is half the fix. This is the other half,
 * for when the model does not take it.
 *
 * Repetition is judged on the action name plus its arguments, with free text
 * normalised rather than compared exactly. Six differently-worded restatements of
 * the same sentence are the exact case that matters, and they are not equal
 * strings.
 */

export interface Verdict {
  /** Injected into the next observation so the model can see itself looping. */
  warning: string | null
  /** True once repetition has gone past arguing with. */
  stop: boolean
}

const WARN_AT = 3
const STOP_AT = 5
/** Two free-text arguments sharing this much of their vocabulary are one move. */
const SAME_ENOUGH = 0.6
/** Free text below this length is compared exactly; above it, by word overlap. */
const LONG_TEXT = 24

interface Move {
  action: string
  /** Everything that is not long free text, compared exactly. */
  key: string
  /** Word sets for the long free-text arguments, compared by overlap. */
  texts: Set<string>[]
}

const FILLER = new Set([
  'a', 'an', 'and', 'the', 'to', 'of', 'in', 'on', 'at', 'is', 'it', 'my', 'i',
  'now', 'so', 'for', 'with', 'that', 'this', 'have', 'has', 'am', 'was',
])

function words(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 1 && !FILLER.has(w)),
  )
}

function overlap(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1
  let shared = 0
  for (const w of a) if (b.has(w)) shared++
  return shared / (a.size + b.size - shared)
}

/**
 * Splits a call into the part that must match exactly and the parts that only
 * have to mean the same thing.
 */
function toMove(action: string, args: Record<string, unknown>): Move {
  const parts: string[] = []
  const texts: Set<string>[] = []

  for (const key of Object.keys(args).sort()) {
    const v = args[key]
    if (typeof v === 'string' && v.length > LONG_TEXT) {
      texts.push(words(v))
    } else if (typeof v === 'string') {
      parts.push(`${key}:${v.toLowerCase().trim()}`)
    } else {
      parts.push(`${key}:${JSON.stringify(v)}`)
    }
  }

  return { action, key: parts.join('|'), texts }
}

/**
 * Whether two calls are the same move.
 *
 * Long free text is compared by shared vocabulary rather than exactly, because
 * the failure this guard exists for was six differently-worded restatements of
 * one sentence. Comparing strings would have missed every one of them.
 */
function sameMove(a: Move, b: Move): boolean {
  if (a.action !== b.action || a.key !== b.key) return false
  if (a.texts.length !== b.texts.length) return false
  return a.texts.every((t, i) => overlap(t, b.texts[i]!) >= SAME_ENOUGH)
}

export class LoopGuard {
  private recent: Move[] = []

  /** Records a turn and says whether the run has started spinning. */
  check(action: string, args: Record<string, unknown>): Verdict {
    // finish is the way out; never let the guard fight it.
    if (action === 'finish') return { warning: null, stop: false }

    this.recent.push(toMove(action, args))
    if (this.recent.length > STOP_AT) this.recent.shift()

    const run = this.trailingRun()

    if (run >= STOP_AT) return { warning: null, stop: true }

    if (run >= WARN_AT) {
      return {
        warning:
          `You have now called ${action} ${run} times in a row to the same effect, and nothing has ` +
          `changed. Either do something different, or call finish and say why you are stopping. ` +
          `Repeating this will end the run.`,
        stop: false,
      }
    }

    return { warning: null, stop: false }
  }

  /** How many turns back the current move has been repeating. */
  private trailingRun(): number {
    let n = 1
    for (let i = this.recent.length - 1; i > 0; i--) {
      if (!sameMove(this.recent[i]!, this.recent[i - 1]!)) break
      n++
    }
    return Math.min(n, this.recent.length)
  }

  reset(): void {
    this.recent = []
  }
}

export function describeGuard(): string {
  return `loop guard: warns at ${WARN_AT} identical actions in a row, stops the run at ${STOP_AT}`
}
