// The loop guard exists because of a real run: Astra finished its goal on turn 1
// and then spent six turns saying "task complete" in six different wordings. The
// case that matters is therefore rephrasing, not repetition of identical strings.
//
//   npm test

import { LoopGuard } from '../src/agent/loop-guard.js'

let fails = 0
const ok = (cond: boolean, label: string, detail = '') => {
  if (!cond) fails++
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? '  ' + detail : ''}`)
}

// 1. The actual failure: six restatements of one sentence.
{
  const g = new LoopGuard()
  const said = [
    'Task complete: collected one oak log, now in my inventory.',
    'Complete: one oak log collected and held in inventory.',
    'Task complete: one oak log collected and kept in inventory.',
    'Task complete: one oak log collected and retained in inventory.',
    'Task complete: one oak log collected and retained in inventory.',
  ]
  const verdicts = said.map((message) => g.check('chat', { message }))
  ok(verdicts[0]!.warning === null, 'one chat is not a loop')
  ok(verdicts[1]!.warning === null, 'two chats are not a loop')
  ok(verdicts[2]!.warning !== null, 'three rephrased chats warn', verdicts[2]!.warning ? 'warned' : '')
  ok(!verdicts[3]!.stop, 'four does not stop yet')
  ok(verdicts[4]!.stop, 'five stops the run')
}

// 2. Genuinely different work must never trip it.
{
  const g = new LoopGuard()
  const mixed = [
    ['aim', { x: 30, y: 40 }],
    ['mine_block', {}],
    ['move', { direction: 'forward', blocks: 2 }],
    ['aim', { x: 55, y: 60 }],
    ['craft', { item: 'stick' }],
    ['move', { direction: 'forward', blocks: 2 }],
  ] as const
  const any = mixed.map(([a, args]) => g.check(a, args as Record<string, unknown>))
  ok(any.every((v) => v.warning === null && !v.stop), 'varied play never trips the guard')
}

// 3. Aiming at a different spot each time is progress, not a loop.
{
  const g = new LoopGuard()
  const aims = [10, 20, 30, 40, 50].map((x) => g.check('aim', { x, y: 50 }))
  ok(aims.every((v) => !v.stop), 'aiming somewhere new each turn is not a loop')
}

// 4. But the same aim over and over is.
{
  const g = new LoopGuard()
  const same = [1, 2, 3, 4, 5].map(() => g.check('aim', { x: 50, y: 50 }))
  ok(same[4]!.stop, 'the identical aim five times stops the run')
}

// 5. finish must always be allowed through, even after a warning.
{
  const g = new LoopGuard()
  for (let i = 0; i < 4; i++) g.check('chat', { message: 'again' })
  const v = g.check('finish', { reason: 'done' })
  ok(!v.stop && v.warning === null, 'finish is never blocked by the guard')
}

// 6. Breaking the streak clears it.
{
  const g = new LoopGuard()
  g.check('chat', { message: 'a' })
  g.check('chat', { message: 'b' })
  g.check('mine_block', {})
  const after = [1, 2].map(() => g.check('chat', { message: 'c' }))
  ok(after.every((v) => v.warning === null), 'a different action resets the streak')
}

console.log(fails === 0 ? '\nall loop guard checks passed' : `\n${fails} CHECK(S) FAILED`)
process.exit(fails === 0 ? 0 : 1)
