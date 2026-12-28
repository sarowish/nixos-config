import type { Gtk } from "ags/gtk4"
import Gsk from "gi://Gsk?version=4.0"
import { boltOutlines, lightningAt } from "./lightning"
import { mixed, skyHeight, skyWidth, type Rgb, type Sky } from "./sky"
import { cloudBounds, faded, inCloud, rgba } from "./sky-drawing"
import { point, rect } from "./still"

const boltColor: Rgb = [238, 241, 255]
const branchColor: Rgb = [198, 208, 246]
const litSky: Rgb = [169, 184, 234]
const litTop: Rgb = [127, 142, 186]
const litBottom: Rgb = [188, 200, 238]

// Bolts strike beside the text, at a different place every time.
const targets = [297, 335, 280, 318]

/** Where a cloud is on the sky. */
export type Place = { index: number; x: number; y: number }

/** The lightning of a storm. Every strike lights up the cloud that it comes from. */
export class Lightning {
  private strike = -1
  private cloud = 0
  /** Where the bolt starts, from the middle of its cloud. */
  private offset = 0
  private bolt: { path: Gsk.Path; color: Rgb }[] = []

  /** Finds out how bright the lightning is, and picks a near cloud when a new one strikes. */
  update({ clouds }: Sky, places: Place[], seconds: number) {
    const { strength, strike } = lightningAt(seconds)
    if (strength <= 0 || strike === this.strike) return strength
    const target = targets[strike % targets.length]
    const near = places.filter(({ index }) => clouds[index].depth > 0.7)
    if (!near.length) return 0
    const { index, x, y } = near.reduce((best, place) =>
      Math.abs(place.x - target) < Math.abs(best.x - target) ? place : best,
    )
    this.strike = strike
    this.cloud = index
    // Inside the thick part of the cloud.
    const reach = 62 * clouds[index].scale
    this.offset = Math.max(-reach, Math.min(reach, target - x))
    // It ends behind the sections of the page.
    const { main, branches } = boltOutlines(strike, skyHeight - 32 - y)
    this.bolt = [
      ...branches.map((outline) => ({ path: Gsk.Path.parse(outline)!, color: branchColor })),
      { path: Gsk.Path.parse(main)!, color: boltColor },
    ]
    return strength
  }

  /** The brighter sky and the bolt, which are behind all clouds. */
  drawBolt(snapshot: Gtk.Snapshot, places: Place[], strength: number) {
    const place = places.find(({ index }) => index === this.cloud)
    snapshot.append_color(rgba(litSky, strength * 0.2), rect(0, 0, skyWidth, skyHeight))
    if (!place) return
    snapshot.save()
    snapshot.translate(point(place.x + this.offset, place.y))
    faded(snapshot, strength, () => {
      for (const { path, color } of this.bolt)
        snapshot.append_fill(path, Gsk.FillRule.WINDING, rgba(color))
    })
    snapshot.restore()
  }

  /** Lights up the cloud of the strike, right after it was drawn, without shining past its edge. */
  drawCloud(snapshot: Gtk.Snapshot, { clouds }: Sky, { index, x, y }: Place, strength: number) {
    if (index !== this.cloud) return
    const { scale } = clouds[index]
    const color = (part: number, alpha: number) =>
      rgba(mixed(litTop, litBottom, part), alpha * strength * 0.85)
    // Like the cloud itself, the light melts away towards the base.
    const from = -60
    const to = 26
    const solid = 0.74
    inCloud(snapshot, index, x, y, scale, (path) => {
      snapshot.push_fill(path, Gsk.FillRule.WINDING)
      snapshot.append_linear_gradient(cloudBounds, point(0, from), point(0, to), [
        new Gsk.ColorStop({ offset: 0, color: color(0, 1) }),
        new Gsk.ColorStop({ offset: solid, color: color(0.85, 1) }),
        new Gsk.ColorStop({ offset: 1, color: color(1, 0) }),
      ])
      snapshot.pop()
    })
  }
}
