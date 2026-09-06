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

/**
 * Turns EADDRINUSE into a sentence instead of a stack trace.
 *
 * The usual cause is a second copy of the same thing, which is worth saying out
 * loud: the raw error names a port number and nothing about what to do.
 */
export async function listenOrExplain(
  server: import('node:http').Server,
  port: number,
  host: string,
  what: string,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', (e: NodeJS.ErrnoException) => {
      if (e.code === 'EADDRINUSE') {
        reject(
          new Error(
            `Port ${port} is already in use, so the ${what} cannot start. ` +
              `Another copy is probably still running: close it, or pass --port to use a different one.`,
          ),
        )
      } else {
        reject(e)
      }
    })
    server.listen(port, host, resolve)
  })
}
