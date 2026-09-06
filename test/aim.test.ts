// Checks the camera maths that ties a point in the screenshot to a camera
// rotation. The round-trip case is the one that matters: it is what breaks if
// yaw and pitch are treated as independent offsets instead of a rotated ray.
//
//   npm test

import { aimFromScreen, projectToScreen, horizontalFov, verticalFov } from '../src/bot/camera.js'

const DEG = 180 / Math.PI
let fails = 0
const ok = (cond: boolean, label: string, detail = '') => {
  if (!cond) fails++
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? '  ' + detail : ''}`)
}

console.log(`FOV: vertical ${(verticalFov() * DEG).toFixed(1)}deg, horizontal ${(horizontalFov() * DEG).toFixed(1)}deg\n`)

// 1. Centre of frame must not move the camera at all.
for (const [yaw, pitch] of [[0, 0], [1.2, 0.4], [-2.0, -0.7]] as const) {
  const r = aimFromScreen(yaw, pitch, 50, 50)
  ok(Math.abs(r.yaw - yaw) < 1e-6 && Math.abs(r.pitch - pitch) < 1e-6,
     `centre is a no-op at yaw ${yaw} pitch ${pitch}`)
}

// 2. Right of frame must turn right. Mineflayer yaw grows counter-clockwise
//    (left), so aiming right must DECREASE yaw.
{
  const r = aimFromScreen(0, 0, 100, 50)
  ok(r.yaw < 0, 'aiming at the right edge turns right (yaw decreases)', `yaw ${(r.yaw * DEG).toFixed(1)}deg`)
  ok(Math.abs(Math.abs(r.yaw) - horizontalFov() / 2) < 1e-6,
     'right edge equals exactly half the horizontal FOV', `${(Math.abs(r.yaw) * DEG).toFixed(2)}deg`)
}

// 3. Top of frame must look up. Mineflayer pitch is positive upward.
{
  const r = aimFromScreen(0, 0, 50, 0)
  ok(r.pitch > 0, 'aiming at the top edge looks up', `pitch ${(r.pitch * DEG).toFixed(1)}deg`)
  ok(Math.abs(r.pitch - verticalFov() / 2) < 1e-6, 'top edge equals exactly half the vertical FOV')
}

// 4. Round trip: project a point, aim at where it appeared, and the camera
//    should end up pointing at it. This is the property that actually matters.
{
  const eye = { x: 0, y: 70, z: 0 }
  for (const [yaw, pitch] of [[0, 0], [0.9, 0.35], [-1.7, -0.5], [2.9, 0.2]] as const) {
    const f = [-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)]
    // A target off to one side of wherever we are looking.
    const target = {
      x: eye.x + f[0]! * 8 + 2.0,
      y: eye.y + f[1]! * 8 + 1.2,
      z: eye.z + f[2]! * 8 - 1.4,
    }
    const screen = projectToScreen(eye, yaw, pitch, target)
    if (!screen) { ok(false, `round trip at yaw ${yaw}`, 'target projected off screen'); continue }

    const aimed = aimFromScreen(yaw, pitch, screen.x, screen.y)
    // Where does the camera point now, and does that ray hit the target?
    const d = [-Math.sin(aimed.yaw) * Math.cos(aimed.pitch), Math.sin(aimed.pitch), -Math.cos(aimed.yaw) * Math.cos(aimed.pitch)]
    const tv = [target.x - eye.x, target.y - eye.y, target.z - eye.z]
    const len = Math.hypot(tv[0]!, tv[1]!, tv[2]!)
    const cos = (d[0]! * tv[0]! + d[1]! * tv[1]! + d[2]! * tv[2]!) / len
    const errDeg = Math.acos(Math.min(1, cos)) * DEG
    // Rounding the screen position to whole percent is worth about 1 degree.
    ok(errDeg < 1.5, `round trip at yaw ${yaw.toFixed(1)} pitch ${pitch.toFixed(1)}`, `off by ${errDeg.toFixed(2)}deg`)
  }
}

// 5. Behind the camera must not project into the frame.
{
  const eye = { x: 0, y: 70, z: 0 }
  ok(projectToScreen(eye, 0, 0, { x: 0, y: 70, z: 10 }) === null, 'a target behind the camera is off screen')
}

console.log(fails === 0 ? '\nall aim maths checks passed' : `\n${fails} CHECK(S) FAILED`)
process.exit(fails === 0 ? 0 : 1)
