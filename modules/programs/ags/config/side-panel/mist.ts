import type { Gtk } from "ags/gtk4"
import Gsk from "gi://Gsk?version=4.0"
import { mix } from "./easing"
import { random } from "./precipitation"
import { skyHeight, skyWidth, type Sky } from "./sky"
import { rgba, smooth } from "./sky-drawing"
import { point, rect } from "./still"

// Soft puffs of mist that slowly drift to the right and come back on the left.
const roundTrip = 950
const puffs = Array.from({ length: 16 }, (_, index) => ({
  x: (index * 61) % roundTrip,
  y: 174 + ((index * 47) % 130),
  width: 150 + random(index + 3) * 90,
  height: 26 + random(index + 9) * 24,
  speed: 2.4 + random(index) * 3,
}))
// How much of the mist is left behind the text, and from where to where it gets clear.
const behindText = 0.09
const clearing = [168, 384]

/** Mist in front of the clouds, which gets thicker towards the bottom. */
export function drawMist(snapshot: Gtk.Snapshot, { mist }: Sky, seconds: number) {
  const area = rect(0, 0, skyWidth, skyHeight)
  const parts = [0, 0.2, 0.4, 0.6, 0.8, 1]
  snapshot.push_mask(Gsk.MaskMode.ALPHA)
  snapshot.append_linear_gradient(
    area,
    point(clearing[0], 0),
    point(clearing[1], 0),
    parts.map(
      (offset) =>
        new Gsk.ColorStop({
          offset,
          color: rgba([255, 255, 255], mix(behindText, 1, smooth(offset))),
        }),
    ),
  )
  snapshot.pop()
  snapshot.append_linear_gradient(area, point(0, 83), point(0, 262), [
    new Gsk.ColorStop({ offset: 0, color: rgba(mist.low, 0) }),
    new Gsk.ColorStop({ offset: 1, color: rgba(mist.low, 0.62) }),
  ])
  puffs.forEach(({ x, y, width, height, speed }, index) => {
    const across = ((x + seconds * speed) % roundTrip) - 275
    const up = y + Math.sin(seconds * 0.18 + index * 2.3) * 1.6
    if (across - width > skyWidth || across + width < 0) return
    snapshot.append_radial_gradient(
      rect(across - width, up - height, width * 2, height * 2),
      point(across, up),
      width,
      height,
      0,
      1,
      [
        new Gsk.ColorStop({ offset: 0, color: rgba(mist.puff, 0.5) }),
        new Gsk.ColorStop({ offset: 0.5, color: rgba(mist.puff, 0.24) }),
        new Gsk.ColorStop({ offset: 1, color: rgba(mist.puff, 0) }),
      ],
    )
  })
  snapshot.pop()
}
