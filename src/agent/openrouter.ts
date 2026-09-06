import { config } from '../config.js'
import { log, sleep } from '../util/log.js'
import type { ToolSchema } from '../bot/actions.js'

/**
 * OpenRouter speaks the OpenAI chat-completions dialect, so this is deliberately
 * a thin fetch wrapper rather than an SDK: one endpoint, one shape, no surprises
 * when swapping between Anthropic, Google and OpenAI models mid-experiment.
 */

const ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions'

export type TextPart = { type: 'text'; text: string }
export type ImagePart = { type: 'image_url'; image_url: { url: string } }
export type ContentPart = TextPart | ImagePart

export interface ToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

export type Message =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | ContentPart[] }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string }

export interface Usage {
  promptTokens: number
  completionTokens: number
  cost: number
}

export interface Completion {
  text: string
  /**
   * Separate reasoning trace, for models that return one. Reasoning models often
   * answer with `content: null` and put everything here, so a harness that only
   * reads `text` records a blank thought on every turn.
   */
  reasoning: string
  toolCalls: ToolCall[]
  usage: Usage
  model: string
  finishReason: string
}

/**
 * Pulls the reasoning trace out of a message, whichever shape the provider used.
 * OpenRouter normalises most models to a `reasoning` string, but some return
 * structured `reasoning_details` blocks instead, and summary-only models return
 * neither.
 */
function extractReasoning(message: any): string {
  if (typeof message?.reasoning === 'string' && message.reasoning.trim()) {
    return message.reasoning.trim()
  }

  const details = message?.reasoning_details
  if (Array.isArray(details)) {
    const parts = details
      .map((d: any) => (typeof d?.text === 'string' ? d.text : typeof d?.summary === 'string' ? d.summary : ''))
      .filter(Boolean)
    if (parts.length) return parts.join('\n').trim()
  }

  return ''
}

export class OpenRouter {
  readonly totals: Usage = { promptTokens: 0, completionTokens: 0, cost: 0 }

  constructor(private readonly apiKey = config.openrouter.apiKey) {
    if (!this.apiKey) {
      throw new Error('OPENROUTER_API_KEY is not set. Copy .env.example to .env and fill it in.')
    }
  }

  async chat(opts: {
    model?: string
    messages: Message[]
    tools?: ToolSchema[]
    toolChoice?: 'auto' | 'required' | 'none'
    maxTokens?: number
    temperature?: number
  }): Promise<Completion> {
    const model = opts.model ?? config.openrouter.model

    const body: Record<string, unknown> = {
      model,
      messages: opts.messages,
      max_tokens: opts.maxTokens ?? 1500,
      // OpenRouter returns the real credit cost here, which is the only honest
      // way to know what an experiment ran to.
      usage: { include: true },
    }
    if (opts.temperature !== undefined) body.temperature = opts.temperature
    if (opts.tools?.length) {
      body.tools = opts.tools
      body.tool_choice = opts.toolChoice ?? 'auto'
    }

    const raw = await this.post(body)

    const choice = raw.choices?.[0]
    if (!choice) throw new Error(`OpenRouter returned no choices: ${JSON.stringify(raw).slice(0, 400)}`)

    const usage: Usage = {
      promptTokens: raw.usage?.prompt_tokens ?? 0,
      completionTokens: raw.usage?.completion_tokens ?? 0,
      cost: raw.usage?.cost ?? 0,
    }
    this.totals.promptTokens += usage.promptTokens
    this.totals.completionTokens += usage.completionTokens
    this.totals.cost += usage.cost

    return {
      text: typeof choice.message?.content === 'string' ? choice.message.content : '',
      reasoning: extractReasoning(choice.message),
      toolCalls: choice.message?.tool_calls ?? [],
      usage,
      model: raw.model ?? model,
      finishReason: choice.finish_reason ?? 'unknown',
    }
  }

  /** POST with backoff on the failures that are actually worth retrying. */
  private async post(body: unknown, attempt = 1): Promise<any> {
    const maxAttempts = 4

    let response: Response
    try {
      response = await fetch(ENDPOINT, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
          ...(config.openrouter.siteUrl ? { 'HTTP-Referer': config.openrouter.siteUrl } : {}),
          ...(config.openrouter.siteName ? { 'X-Title': config.openrouter.siteName } : {}),
        },
        body: JSON.stringify(body),
      })
    } catch (e) {
      if (attempt >= maxAttempts) throw e
      const wait = 2 ** attempt * 1000
      log.warn(`OpenRouter network error (${(e as Error).message}), retrying in ${wait / 1000}s`)
      await sleep(wait)
      return this.post(body, attempt + 1)
    }

    if (response.ok) {
      const json = (await response.json()) as any
      // OpenRouter tunnels upstream provider errors inside a 200 response.
      if (json.error) {
        const message = json.error.message ?? JSON.stringify(json.error)
        if (attempt < maxAttempts && /rate|overload|timeout|unavailable/i.test(message)) {
          const wait = 2 ** attempt * 1000
          log.warn(`OpenRouter provider error (${message}), retrying in ${wait / 1000}s`)
          await sleep(wait)
          return this.post(body, attempt + 1)
        }
        throw new Error(`OpenRouter error: ${message}`)
      }
      return json
    }

    const text = await response.text()

    const retryable = response.status === 429 || response.status >= 500
    if (retryable && attempt < maxAttempts) {
      const header = Number(response.headers.get('retry-after'))
      const wait = Number.isFinite(header) && header > 0 ? header * 1000 : 2 ** attempt * 1000
      log.warn(`OpenRouter ${response.status}, retrying in ${wait / 1000}s`)
      await sleep(wait)
      return this.post(body, attempt + 1)
    }

    throw new Error(`OpenRouter ${response.status}: ${text.slice(0, 500)}`)
  }

  summary(): string {
    return (
      `${this.totals.promptTokens.toLocaleString()} prompt + ` +
      `${this.totals.completionTokens.toLocaleString()} completion tokens, ` +
      `$${this.totals.cost.toFixed(4)}`
    )
  }
}
