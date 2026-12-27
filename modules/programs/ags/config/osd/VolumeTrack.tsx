import { createComputed, createEffect, createState, onCleanup, This, type Accessor } from "ags"
import { Gtk } from "ags/gtk4"
import Cairo from "cairo"
import GLib from "gi://GLib?version=2.0"
import type { createVolumeOsd } from "../services/volume-osd"
import { FillLayer } from "./FillLayer"

const MAX_VOLUME = 1.5
const TRACK_HEIGHT = 338
const ICON_HEIGHT = 30
const ICON_TOP_INSET = 8
const GAP = 8
const PERCENTAGE_HEIGHT = 20
const VOLUME_DURATION_US = 280_000

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value))
}

type VolumeOsd = ReturnType<typeof createVolumeOsd>

/** The icon with the percentage below it, near the top of the fill. */
function Reading({
  volumeOsd,
  fillHeight,
}: {
  volumeOsd: VolumeOsd
  fillHeight: Accessor<number>
}) {
  // They stay at the bottom while the fill is too short for them.
  const percentageOffset = fillHeight.as((height) =>
    Math.max(GAP, height - ICON_TOP_INSET - ICON_HEIGHT - GAP - PERCENTAGE_HEIGHT),
  )
  const percentage = createComputed(() => `${Math.round(volumeOsd.volume() * 100)}%`)

  const icon = new Gtk.DrawingArea({
    css_classes: ["volume-icon"],
    height_request: ICON_HEIGHT,
    hexpand: true,
  })
  let muted = volumeOsd.mute()
  let iconVolume = volumeOsd.volume()
  icon.set_draw_func((widget, cr, width, height) => {
    const color = widget.get_color()
    cr.translate((width - 32) / 2, (height - 32) / 2)
    const ink = (alpha = 1) =>
      cr.setSourceRGBA(color.red, color.green, color.blue, color.alpha * alpha)
    ink()
    cr.moveTo(3, 12)
    cr.lineTo(8, 12)
    cr.lineTo(15, 6)
    cr.curveTo(16, 5, 17, 6, 17, 7)
    cr.lineTo(17, 25)
    cr.curveTo(17, 26, 16, 27, 15, 26)
    cr.lineTo(8, 20)
    cr.lineTo(3, 20)
    cr.closePath()
    cr.fill()
    cr.setLineWidth(2.8)
    cr.setLineCap(Cairo.LineCap.ROUND)
    if (muted) {
      cr.moveTo(22, 12)
      cr.lineTo(29, 20)
      cr.moveTo(29, 12)
      cr.lineTo(22, 20)
      cr.stroke()
    } else {
      ink(iconVolume >= 1 / 3 ? 1 : 0.4)
      cr.arc(16, 16, 8, -Math.PI / 4, Math.PI / 4)
      cr.stroke()
      // Match the displayed percentage, including rounding near 100%.
      if (Math.round(iconVolume * 100) > 100) {
        cr.moveTo(29, 7)
        cr.lineTo(29, 18)
        cr.stroke()
        cr.arc(29, 24, 1.6, 0, 2 * Math.PI)
        cr.fill()
      } else {
        ink(iconVolume >= 2 / 3 ? 1 : 0.4)
        cr.arc(16, 16, 14, -Math.PI / 4, Math.PI / 4)
        cr.stroke()
      }
    }
  })
  createEffect(() => {
    muted = volumeOsd.mute()
    iconVolume = volumeOsd.volume()
    icon.queue_draw()
  })

  return (
    <box
      orientation={Gtk.Orientation.VERTICAL}
      spacing={GAP}
      valign={Gtk.Align.END}
      marginBottom={percentageOffset}
    >
      {icon}
      <label class="percentage" label={percentage} heightRequest={PERCENTAGE_HEIGHT} />
    </box>
  )
}

function createFillLayer(child: Gtk.Widget, level: Accessor<number>) {
  const layer = new FillLayer()
  layer.setup(child)
  createEffect(() => layer.set_level(level()))
  onCleanup(() => layer.teardown())
  return layer
}

export default function VolumeTrack({ volumeOsd }: { volumeOsd: VolumeOsd }) {
  const targetVolume = createComputed(() => clamp(volumeOsd.volume(), 0, MAX_VOLUME))
  const [animatedVolume, setAnimatedVolume] = createState(targetVolume())
  const fillHeight = animatedVolume.as((volume) => Math.round(clamp(volume, 0, 1) * TRACK_HEIGHT))
  const overflowHeight = animatedVolume.as((volume) =>
    Math.round(clamp((volume - 1) / (MAX_VOLUME - 1), 0, 1) * TRACK_HEIGHT),
  )
  // The fill has a second reading in the opposite colour, exactly over the one behind it. That way
  // each part of the reading has the right colour, wherever the fill ends.
  const fill = createFillLayer(
    (
      <overlay class="fill">
        <box />
        <This
          this={createFillLayer((<box class="overflow" />) as Gtk.Box, overflowHeight)}
          $type="overlay"
        />
        <Reading $type="overlay" volumeOsd={volumeOsd} fillHeight={fillHeight} />
      </overlay>
    ) as Gtk.Overlay,
    fillHeight,
  )

  return (
    <box
      class="track-edge SoftCard"
      $={(widget: Gtk.Box) => {
        let current = targetVolume()
        let from = current
        let target = current
        let started = 0
        let tickId: number | undefined

        function frame(now: number) {
          const progress = clamp((now - started) / VOLUME_DURATION_US, 0, 1)
          current = from + (target - from) * (1 - (1 - progress) ** 3)
          setAnimatedVolume(current)
          return progress < 1
        }

        createEffect(() => {
          const next = targetVolume()
          if (next === target) return
          const now = GLib.get_monotonic_time()
          if (tickId !== undefined) frame(now)
          from = current
          target = next
          started = now
          if (tickId === undefined)
            tickId = widget.add_tick_callback((_widget, clock) => {
              const running = frame(clock.get_frame_time())
              if (!running) tickId = undefined
              return running
            })
        })
        onCleanup(() => {
          if (tickId !== undefined) widget.remove_tick_callback(tickId)
        })
      }}
    >
      <overlay
        class={volumeOsd.mute.as((mute) => (mute ? "track muted" : "track"))}
        widthRequest={48}
        heightRequest={TRACK_HEIGHT}
        overflow={Gtk.Overflow.HIDDEN}
      >
        <box />
        <Reading $type="overlay" volumeOsd={volumeOsd} fillHeight={fillHeight} />
        <This this={fill} $type="overlay" />
      </overlay>
    </box>
  ) as Gtk.Box
}
