import { Gtk } from "ags/gtk4"

// A slow frame, such as the first one of a new page, must not skip most of an animation.
const maxFrameStepUs = 24_000

/** Whether the desktop's settings allow animations. */
export function motionAllowed() {
  const settings = Gtk.Settings.get_default()!
  const reduced =
    "gtk_interface_reduced_motion" in settings &&
    settings.gtk_interface_reduced_motion === Gtk.ReducedMotion.REDUCE
  return settings.gtk_enable_animations && !reduced
}

/** Moves a position in milliseconds towards a goal in real time, forwards or backwards. */
export class Motion {
  private position = 0
  private goal = 0
  private lastFrame = 0
  private tick: number | undefined

  constructor(
    private widget: Gtk.Widget,
    private onStep: (ms: number, done: boolean) => void,
  ) {}

  /** The first frame shows `from`. Without animations, `to` is reached before this returns. */
  run(from: number, to: number) {
    this.position = from
    this.goal = to
    this.lastFrame = 0
    if (!this.widget.get_mapped() || !motionAllowed()) {
      this.stop()
      this.position = to
      this.onStep(to, true)
      return
    }
    this.tick ??= this.widget.add_tick_callback((_widget, clock) => {
      const now = clock.get_frame_time()
      const passed = this.lastFrame ? Math.min(now - this.lastFrame, maxFrameStepUs) / 1000 : 0
      this.lastFrame = now
      this.position =
        this.goal > this.position
          ? Math.min(this.goal, this.position + passed)
          : Math.max(this.goal, this.position - passed)
      const done = this.position === this.goal
      if (done) this.tick = undefined
      this.onStep(this.position, done)
      return !done
    })
  }

  /** Continues from the current position towards another goal. */
  turn(to: number) {
    this.run(this.position, to)
  }

  stop() {
    if (this.tick !== undefined) this.widget.remove_tick_callback(this.tick)
    this.tick = undefined
  }
}
