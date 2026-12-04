import { createState, onCleanup } from "ags"
import Gio from "gi://Gio?version=2.0"
import GLib from "gi://GLib?version=2.0"
import { isTemperature } from "./mired-temperature"

export type MiredState = {
  owner: string | null
  available: boolean
  temperature: number | null
  identity: boolean
}

const busName = "io.github.sarowish.Mired1"
const objectPath = "/io/github/sarowish/Mired1"

function formatError(cause: unknown) {
  if (cause instanceof GLib.Error) {
    if (Gio.DBusError.is_remote_error(cause)) Gio.DBusError.strip_remote_error(cause)
    return cause.message || "Could not update colour temperature."
  }
  if (cause instanceof Error && cause.message) return cause.message
  return String(cause)
}

export function createMired() {
  const [state, setState] = createState<MiredState>({
    owner: null,
    available: false,
    temperature: null,
    identity: true,
  })
  const [error, setError] = createState("")
  const lifetime = new Gio.Cancellable()
  let writes = new Gio.Cancellable()
  let proxy: Gio.DBusProxy | undefined
  let revision = 0
  let dragInFlight = false
  let pendingDrag: number | null = null
  let dragWaiters: Array<(settled: boolean) => void> = []
  const handlers: number[] = []

  function finishDragWaiters(settled: boolean) {
    const waiters = dragWaiters
    dragWaiters = []
    for (const resolve of waiters) resolve(settled)
  }

  function resetWrites() {
    revision++
    writes.cancel()
    writes = new Gio.Cancellable()
    dragInFlight = false
    pendingDrag = null
    finishDragWaiters(false)
    setError("")
  }

  function update() {
    const previous = state.peek()
    const owner = proxy?.g_name_owner ?? null
    if (owner !== previous.owner) resetWrites()

    const temperature = proxy?.get_cached_property("Temperature")?.deep_unpack()
    const identity = proxy?.get_cached_property("Identity")?.deep_unpack()
    const available = Boolean(owner && isTemperature(temperature) && typeof identity === "boolean")
    const nextTemperature = available ? (temperature as number) : previous.temperature
    const nextIdentity = available ? (identity as boolean) : previous.identity

    if (
      available &&
      (nextTemperature !== previous.temperature || nextIdentity !== previous.identity)
    )
      setError("")

    setState({
      owner,
      available,
      temperature: nextTemperature,
      identity: nextIdentity,
    })
  }

  Gio.DBusProxy.new_for_bus(
    Gio.BusType.SESSION,
    Gio.DBusProxyFlags.DO_NOT_AUTO_START | Gio.DBusProxyFlags.GET_INVALIDATED_PROPERTIES,
    null,
    busName,
    objectPath,
    busName,
    lifetime,
    (_source, result) => {
      try {
        const ready = Gio.DBusProxy.new_for_bus_finish(result)
        if (lifetime.is_cancelled()) return
        proxy = ready
        handlers.push(proxy.connect("g-properties-changed", update))
        handlers.push(proxy.connect("notify::g-name-owner", update))
        update()
      } catch (cause) {
        if (!lifetime.is_cancelled()) console.error("Connecting to mired:", cause)
      }
    },
  )

  function call(
    method: string,
    parameters: GLib.Variant,
    requestedRevision: number,
    owner: string | null,
    cancellable: Gio.Cancellable,
  ) {
    return new Promise<boolean>((resolve) => {
      if (!proxy || cancellable.is_cancelled() || state.peek().owner !== owner) {
        resolve(false)
        return
      }
      proxy.call(
        method,
        parameters,
        Gio.DBusCallFlags.NO_AUTO_START,
        -1,
        cancellable,
        (source, result) => {
          try {
            source!.call_finish(result)
            resolve(!cancellable.is_cancelled() && state.peek().owner === owner)
          } catch (cause) {
            if (
              !cancellable.is_cancelled() &&
              requestedRevision === revision &&
              state.peek().owner === owner
            ) {
              console.error(`Calling mired ${method}:`, cause)
              setError(formatError(cause))
            }
            resolve(false)
          }
        },
      )
    })
  }

  async function drainDrag(initialKelvin: number) {
    const owner = state.peek().owner
    const cancellable = writes
    let current: number | null = initialKelvin
    let ok = true
    let lastRevision = revision
    while (current !== null) {
      lastRevision = revision
      ok = await call(
        "ApplyTemperature",
        new GLib.Variant("(ui)", [current, 0]),
        lastRevision,
        owner,
        cancellable,
      )
      if (cancellable.is_cancelled() || state.peek().owner !== owner) {
        dragInFlight = false
        pendingDrag = null
        finishDragWaiters(false)
        return
      }
      current = pendingDrag
      pendingDrag = null
    }
    dragInFlight = false
    finishDragWaiters(ok && lastRevision === revision)
  }

  function applyTemperature(kelvin: number, durationMs = -1) {
    if (!isTemperature(kelvin) || !state.peek().available || !proxy || lifetime.is_cancelled())
      return Promise.resolve(false)
    pendingDrag = null
    setError("")
    const requestedRevision = ++revision
    return call(
      "ApplyTemperature",
      new GLib.Variant("(ui)", [kelvin, durationMs]),
      requestedRevision,
      state.peek().owner,
      writes,
    )
  }

  function scrubTemperature(kelvin: number) {
    if (!isTemperature(kelvin) || !state.peek().available || !proxy || lifetime.is_cancelled())
      return Promise.resolve(false)
    setError("")
    revision++
    const settled = new Promise<boolean>((resolve) => dragWaiters.push(resolve))
    if (dragInFlight) {
      pendingDrag = kelvin
      return settled
    }
    dragInFlight = true
    void drainDrag(kelvin)
    return settled
  }

  function applyIdentity(identity: boolean, durationMs = -1) {
    if (!state.peek().available || !proxy || lifetime.is_cancelled()) return Promise.resolve(false)
    pendingDrag = null
    setError("")
    const requestedRevision = ++revision
    return call(
      "ApplyIdentity",
      new GLib.Variant("(bi)", [identity, durationMs]),
      requestedRevision,
      state.peek().owner,
      writes,
    )
  }

  onCleanup(() => {
    lifetime.cancel()
    writes.cancel()
    dragInFlight = false
    pendingDrag = null
    finishDragWaiters(false)
    for (const id of handlers) proxy?.disconnect(id)
  })

  return {
    state,
    error,
    applyTemperature,
    scrubTemperature,
    applyIdentity,
  }
}
