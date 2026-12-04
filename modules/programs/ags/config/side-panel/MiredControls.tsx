import { createComputed, createEffect, createState, onCleanup } from "ags"
import { Gtk } from "ags/gtk4"
import GLib from "gi://GLib?version=2.0"
import type { createMired } from "../services/mired"
import { parseTemperatureInput } from "../services/mired-temperature"
import MiredSlider from "./MiredSlider"
import { createReadoutEntry } from "./ReadoutEntry"

const validationMessage = "Enter a whole number from 1000 to 25000 K."

export function createMiredControls(mired: ReturnType<typeof createMired>) {
  const [validation, setValidation] = createState("")
  const [previewKelvin, setPreviewKelvin] = createState<number | null>(null)
  let syncing = false
  let draft = false
  let dragging = false
  let owner: string | null = null
  let lastDragPromise: Promise<boolean> | null = null
  let reconcileToken = 0
  let reconcileTimer: number | undefined

  function cancelReconcileTimer() {
    if (reconcileTimer !== undefined) GLib.Source.remove(reconcileTimer)
    reconcileTimer = undefined
  }

  function clearPreview() {
    reconcileToken++
    dragging = false
    lastDragPromise = null
    cancelReconcileTimer()
    setPreviewKelvin(null)
  }

  const displayedKelvin = createComputed(() => previewKelvin() ?? mired.state().temperature)
  const filterActive = createComputed(
    () => mired.state().available && (previewKelvin() !== null || !mired.state().identity),
  )

  const toggle = (
    <button
      class="mired-toggle"
      tooltipText={createComputed(() =>
        !mired.state().available
          ? "mired isn't running"
          : filterActive()
            ? "Turn filter off"
            : "Turn filter on",
      )}
      sensitive={mired.state((value) => value.available)}
      onClicked={() => {
        const state = mired.state.peek()
        if (!state.available) return
        clearPreview()
        restore()
        void mired.applyIdentity(!state.identity, -1)
      }}
    >
      <image
        pixelSize={20}
        iconName={filterActive((active) =>
          active ? "night-light-symbolic" : "night-light-disabled-symbolic",
        )}
      />
    </button>
  ) as Gtk.Button
  toggle.update_property([Gtk.AccessibleProperty.LABEL], ["Toggle colour temperature filter"])

  const entry = createReadoutEntry({
    css_classes: ["mired-value"],
    width_chars: 5,
    max_width_chars: 5,
    xalign: 1,
    input_purpose: Gtk.InputPurpose.DIGITS,
    placeholder_text: "—",
    tooltip_text: "Colour temperature in kelvins · 1000–25000",
  })
  entry.update_property([Gtk.AccessibleProperty.LABEL], ["Colour temperature in kelvins"])

  function restore() {
    draft = false
    setValidation("")
    syncing = true
    entry.text = displayedKelvin.peek()?.toString() ?? ""
    syncing = false
  }

  function commit() {
    if (!draft || !mired.state.peek().available) return
    const kelvin = parseTemperatureInput(entry.text)
    if (kelvin === null) {
      setValidation(validationMessage)
      return
    }
    clearPreview()
    restore()
    void mired.applyTemperature(kelvin, -1)
  }

  const changed = entry.connect("changed", () => {
    if (syncing) return
    draft = true
    setValidation("")
  })
  const activated = entry.connect("activate", commit)
  const focus = new Gtk.EventControllerFocus()
  const focusLeave = focus.connect("leave", commit)
  entry.add_controller(focus)

  function beginInteraction(kelvin: number, isDrag: boolean) {
    reconcileToken++
    cancelReconcileTimer()
    restore()
    dragging = true
    setPreviewKelvin(kelvin)
    lastDragPromise = isDrag ? mired.scrubTemperature(kelvin) : mired.applyTemperature(kelvin, -1)
  }

  function finishDrag() {
    if (!dragging && previewKelvin.peek() === null) return
    dragging = false
    const pending = lastDragPromise
    const target = previewKelvin.peek()
    const token = ++reconcileToken
    if (!pending) {
      setPreviewKelvin(null)
      return
    }
    void pending.then((ok) => {
      if (token !== reconcileToken) return
      const state = mired.state.peek()
      if (!ok || !state.available || (state.temperature === target && !state.identity)) {
        setPreviewKelvin(null)
        return
      }
      // Wait briefly for the matching PropertiesChanged signal right after the method reply.
      cancelReconcileTimer()
      reconcileTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 150, () => {
        reconcileTimer = undefined
        if (token === reconcileToken) setPreviewKelvin(null)
        return GLib.SOURCE_REMOVE
      })
    })
  }

  const slider = MiredSlider({
    temperature: displayedKelvin,
    active: filterActive,
    available: mired.state((value) => value.available),
    onJump: (kelvin, pointerHeld) => {
      if (pointerHeld) beginInteraction(kelvin, false)
      else {
        clearPreview()
        restore()
        void mired.applyTemperature(kelvin, -1)
      }
    },
    onScrub: (kelvin) => beginInteraction(kelvin, true),
    onStep: (kelvin) => {
      clearPreview()
      restore()
      void mired.applyTemperature(kelvin, -1)
    },
    onDragEnd: finishDrag,
  })

  createEffect(() => {
    const state = mired.state()
    if (state.owner !== owner || !state.available) {
      owner = state.owner
      clearPreview()
      restore()
    } else if (!dragging && previewKelvin.peek() !== null) {
      // Reconcile immediately once daemon state updates after drag/click release.
      cancelReconcileTimer()
      setPreviewKelvin(null)
    }
    entry.sensitive = state.available
  })

  createEffect(() => {
    const kelvin = displayedKelvin()
    if (draft) return
    syncing = true
    entry.text = kelvin === null ? "" : `${kelvin}`
    syncing = false
  })

  const message = createComputed(() => {
    const state = mired.state()
    if (!state.available) return "mired isn't running"
    if (validation()) return validation()
    if (mired.error()) return mired.error()
    if (state.identity && previewKelvin() === null) return "Filter off · Original colours"
    return ""
  })

  const widget = (
    <box
      class={createComputed(
        () =>
          `panel-card mired-card${!filterActive() ? " mired-off" : ""}${!mired.state().available ? " mired-unavailable" : ""}${validation() ? " mired-invalid" : ""}`,
      )}
      orientation={Gtk.Orientation.VERTICAL}
      spacing={14}
      onUnmap={() => {
        clearPreview()
        restore()
      }}
    >
      <box spacing={12} sensitive={mired.state((value) => value.available)}>
        {toggle}
        <label class="section-title" xalign={0} hexpand label="Colour temperature" />
        <box class="mired-readout" spacing={3} valign={Gtk.Align.CENTER}>
          {entry}
          <label class="mired-unit" label="K" valign={Gtk.Align.CENTER} />
        </box>
      </box>
      <box sensitive={mired.state((value) => value.available)}>{slider}</box>
      <label
        class={createComputed(
          () =>
            `mired-status ${mired.state().available && (validation() || mired.error()) ? "error" : "muted"}`,
        )}
        xalign={0}
        wrap
        label={message}
        visible={message((value) => Boolean(value))}
      />
    </box>
  ) as Gtk.Box

  onCleanup(() => {
    cancelReconcileTimer()
    entry.disconnect(changed)
    entry.disconnect(activated)
    focus.disconnect(focusLeave)
    entry.remove_controller(focus)
  })

  return {
    widget,
    cancelEdit() {
      const focused = entry.get_root()?.get_focus()
      if (!focused || (focused !== entry && !focused.is_ancestor(entry))) return false
      restore()
      if (toggle.sensitive) toggle.grab_focus()
      return true
    },
  }
}
