const t0 = Date.now()

function stamp(): string {
  const s = ((Date.now() - t0) / 1000).toFixed(1).padStart(7)
  return `[${s}s]`
}

export const log = {
  info: (...a: unknown[]) => console.log(stamp(), ...a),
  step: (turn: number, ...a: unknown[]) => console.log(stamp(), `turn ${String(turn).padStart(4)}`, ...a),
  warn: (...a: unknown[]) => console.warn(stamp(), 'WARN', ...a),
  error: (...a: unknown[]) => console.error(stamp(), 'ERROR', ...a),
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}
