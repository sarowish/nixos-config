import { createState, onCleanup } from "ags"
import Gio from "gi://Gio?version=2.0"
import GLib from "gi://GLib?version=2.0"
import {
  formatVidPid,
  hotplugRetryDelaysMs,
  pollIntervalMs,
  reconcileRazerDevices,
  wakeSettleDelayMs,
  type RazerBatteryDevice,
  type RazerBatterySample,
} from "./razer-battery-state"

const busName = "org.razer"
const managerPath = "/org/razer"
const managerInterface = "razer.devices"
const devicePathPrefix = "/org/razer/device/"
const miscInterface = "razer.device.misc"
const powerInterface = "razer.device.power"
const hidDriversPath = "/sys/bus/hid/drivers"

type DeviceMeta = {
  name: string
  deviceType: string
  vidPid: string | null
}

type WakeWatch = {
  id: number
  channel: GLib.IOChannel
}

function isUnknownMethodError(cause: unknown): boolean {
  if (cause instanceof GLib.Error) {
    const remote = Gio.DBusError.is_remote_error(cause)
      ? Gio.DBusError.get_remote_error(cause)
      : null
    if (remote === "org.freedesktop.DBus.Error.UnknownMethod") return true
    if (cause.message.includes("UnknownMethod")) return true
  }
  return cause instanceof Error && cause.message.includes("UnknownMethod")
}

function callConnection<T>(
  connection: Gio.DBusConnection,
  objectPath: string,
  interfaceName: string,
  methodName: string,
  cancellable: Gio.Cancellable,
): Promise<T> {
  return new Promise((resolve, reject) => {
    connection.call(
      busName,
      objectPath,
      interfaceName,
      methodName,
      null,
      null,
      Gio.DBusCallFlags.NO_AUTO_START,
      -1,
      cancellable,
      (source, result) => {
        try {
          const reply = source!.call_finish(result)
          const unpacked = reply.deep_unpack() as [T]
          resolve(unpacked[0])
        } catch (cause) {
          reject(cause)
        }
      },
    )
  })
}

function listChildNames(directory: string): string[] {
  const names: string[] = []
  try {
    const files = Gio.File.new_for_path(directory).enumerate_children(
      "standard::name",
      Gio.FileQueryInfoFlags.NONE,
      null,
    )
    try {
      for (let info = files.next_file(null); info; info = files.next_file(null)) {
        names.push(info.get_name())
      }
    } finally {
      files.close(null)
    }
  } catch {
    return []
  }
  return names
}

function findWakeEventPaths(vidPids: ReadonlySet<string>): string[] {
  if (vidPids.size === 0) return []
  const paths = new Set<string>()
  for (const driver of listChildNames(hidDriversPath)) {
    if (!driver.startsWith("razer")) continue
    const driverDir = `${hidDriversPath}/${driver}`
    for (const entry of listChildNames(driverDir)) {
      const upper = entry.toUpperCase()
      let matched = false
      for (const vidPid of vidPids) {
        if (upper.includes(`:${vidPid}.`)) {
          matched = true
          break
        }
      }
      if (!matched) continue
      const inputDir = `${driverDir}/${entry}/input`
      for (const input of listChildNames(inputDir)) {
        if (!input.startsWith("input")) continue
        for (const node of listChildNames(`${inputDir}/${input}`)) {
          if (/^event\d+$/.test(node)) paths.add(`/dev/input/${node}`)
        }
      }
    }
  }
  return [...paths].sort()
}

type RefreshTrigger = "poll" | "retry" | "hotplug"

const triggerRank: Record<RefreshTrigger, number> = {
  poll: 0,
  retry: 1,
  hotplug: 2,
}

export function createRazerBattery() {
  const [devices, setDevices] = createState<RazerBatteryDevice[]>([])
  const lifetime = new Gio.Cancellable()
  const deviceMeta = new Map<string, DeviceMeta | null>()
  const handlers: number[] = []
  let wakeWatches: WakeWatch[] = []
  let requests = new Gio.Cancellable()
  let proxy: Gio.DBusProxy | undefined
  let owner: string | null = null
  let generation = 0
  let pollTimer: number | undefined
  let wakeTimer: number | undefined
  let hotplugRetryStep = 0
  let inFlight = false
  let pendingTrigger: RefreshTrigger | null = null
  let waiters: Array<() => void> = []

  function clearTimer() {
    if (pollTimer === undefined) return
    GLib.Source.remove(pollTimer)
    pollTimer = undefined
  }

  function clearWakeTimer() {
    if (wakeTimer === undefined) return
    GLib.Source.remove(wakeTimer)
    wakeTimer = undefined
  }

  function closeWatch(watch: WakeWatch, skipSourceRemove = false) {
    if (!skipSourceRemove) GLib.Source.remove(watch.id)
    try {
      watch.channel.shutdown(false)
    } catch {}
  }

  function clearWakeWatches(skipId?: number) {
    const active = wakeWatches
    wakeWatches = []
    for (const watch of active) closeWatch(watch, watch.id === skipId)
  }

  function resolveWaiters() {
    const pending = waiters
    waiters = []
    for (const resolve of pending) resolve()
  }

  function resetSession() {
    generation++
    clearTimer()
    clearWakeTimer()
    clearWakeWatches()
    requests.cancel()
    requests = new Gio.Cancellable()
    deviceMeta.clear()
    hotplugRetryStep = 0
    inFlight = false
    pendingTrigger = null
    setDevices([])
    resolveWaiters()
  }

  function schedulePoll(delayMs: number, trigger: "poll" | "retry") {
    clearTimer()
    if (lifetime.is_cancelled() || !owner) return
    pollTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
      pollTimer = undefined
      void runRefresh(trigger)
      return GLib.SOURCE_REMOVE
    })
  }

  function armWakeWatches(unreadableSerials: readonly string[]) {
    clearWakeWatches()
    if (lifetime.is_cancelled() || !owner || unreadableSerials.length === 0) return

    const vidPids = new Set<string>()
    for (const serial of unreadableSerials) {
      const vidPid = deviceMeta.get(serial)?.vidPid
      if (vidPid) vidPids.add(vidPid)
    }

    const condition = GLib.IOCondition.IN | GLib.IOCondition.HUP | GLib.IOCondition.ERR
    for (const path of findWakeEventPaths(vidPids)) {
      let channel: GLib.IOChannel
      try {
        channel = GLib.IOChannel.new_file(path, "r")
        channel.set_encoding(null)
        channel.set_buffered(false)
        channel.set_flags(GLib.IOFlags.NONBLOCK)
      } catch {
        continue
      }

      const watch: WakeWatch = { id: 0, channel }
      watch.id = GLib.io_add_watch(channel, GLib.PRIORITY_DEFAULT, condition, (_ch, flags) => {
        if ((flags & GLib.IOCondition.IN) !== 0) {
          clearWakeWatches(watch.id)
          clearTimer()
          clearWakeTimer()
          if (!lifetime.is_cancelled() && owner) {
            wakeTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, wakeSettleDelayMs, () => {
              wakeTimer = undefined
              void runRefresh("hotplug")
              return GLib.SOURCE_REMOVE
            })
          }
          return GLib.SOURCE_REMOVE
        }

        wakeWatches = wakeWatches.filter((item) => item !== watch)
        try {
          channel.shutdown(false)
        } catch {}
        return GLib.SOURCE_REMOVE
      })
      wakeWatches.push(watch)
    }
  }

  async function queryDevice(
    connection: Gio.DBusConnection,
    serial: string,
    cancellable: Gio.Cancellable,
  ): Promise<RazerBatterySample | null> {
    const cachedMeta = deviceMeta.get(serial)
    if (cachedMeta === null) return null

    const path = `${devicePathPrefix}${serial}`
    let battery: number
    let charging: boolean
    try {
      ;[battery, charging] = await Promise.all([
        callConnection<number>(connection, path, powerInterface, "getBattery", cancellable),
        callConnection<boolean>(connection, path, powerInterface, "isCharging", cancellable),
      ])
    } catch (cause) {
      if (isUnknownMethodError(cause)) {
        deviceMeta.set(serial, null)
        return null
      }
      if (!cancellable.is_cancelled()) console.error(`Reading Razer battery (${serial}):`, cause)
      if (cachedMeta) {
        return {
          serial,
          name: cachedMeta.name,
          deviceType: cachedMeta.deviceType,
          battery: -1,
          charging: false,
        }
      }
      return null
    }

    let meta = cachedMeta
    if (!meta) {
      try {
        const [name, deviceType, rawVidPid] = await Promise.all([
          callConnection<string>(connection, path, miscInterface, "getDeviceName", cancellable),
          callConnection<string>(connection, path, miscInterface, "getDeviceType", cancellable),
          callConnection<number[]>(connection, path, miscInterface, "getVidPid", cancellable).catch(
            () => null,
          ),
        ])
        meta = { name, deviceType, vidPid: rawVidPid ? formatVidPid(rawVidPid) : null }
        deviceMeta.set(serial, meta)
      } catch (cause) {
        if (!cancellable.is_cancelled()) console.error(`Reading Razer metadata (${serial}):`, cause)
        return null
      }
    }

    return {
      serial,
      name: meta.name,
      deviceType: meta.deviceType,
      battery,
      charging,
    }
  }

  async function fetchSamples(cancellable: Gio.Cancellable): Promise<RazerBatterySample[] | null> {
    if (!proxy || !owner || cancellable.is_cancelled()) return null
    const connection = proxy.get_connection()
    let serials: string[]
    try {
      serials = await callConnection<string[]>(
        connection,
        managerPath,
        managerInterface,
        "getDevices",
        cancellable,
      )
    } catch (cause) {
      if (!cancellable.is_cancelled()) console.error("Listing Razer devices:", cause)
      return null
    }

    const activeSerials = new Set(serials)
    for (const serial of deviceMeta.keys()) {
      if (!activeSerials.has(serial)) deviceMeta.delete(serial)
    }

    const results = await Promise.all(
      serials.map((serial) => queryDevice(connection, serial, cancellable)),
    )
    if (cancellable.is_cancelled()) return null
    return results.filter((sample): sample is RazerBatterySample => sample !== null)
  }

  function runRefresh(trigger: RefreshTrigger): Promise<void> {
    if (!proxy || !owner || lifetime.is_cancelled()) return Promise.resolve()

    const settled = new Promise<void>((resolve) => waiters.push(resolve))
    if (inFlight) {
      if (!pendingTrigger || triggerRank[trigger] > triggerRank[pendingTrigger]) {
        pendingTrigger = trigger
      }
      return settled
    }

    clearTimer()
    clearWakeTimer()
    clearWakeWatches()
    inFlight = true
    const runGeneration = generation
    const cancellable = requests

    void (async () => {
      let currentTrigger = trigger
      let unreadableSerials: string[] = []

      while (true) {
        if (currentTrigger === "hotplug" || currentTrigger === "poll") hotplugRetryStep = 0

        const samples = await fetchSamples(cancellable)
        if (lifetime.is_cancelled() || cancellable.is_cancelled() || runGeneration !== generation) {
          return
        }

        if (samples !== null) {
          const reconciled = reconcileRazerDevices(devices.peek(), samples, Date.now())
          setDevices(reconciled.devices)
          unreadableSerials = reconciled.unreadableSerials
        } else {
          unreadableSerials = []
        }

        if (pendingTrigger) {
          currentTrigger =
            triggerRank[pendingTrigger] > triggerRank[currentTrigger]
              ? pendingTrigger
              : currentTrigger
          pendingTrigger = null
          continue
        }
        break
      }

      inFlight = false
      resolveWaiters()
      const retrying = currentTrigger === "hotplug" || currentTrigger === "retry"
      if (
        retrying &&
        unreadableSerials.length > 0 &&
        hotplugRetryStep < hotplugRetryDelaysMs.length
      ) {
        const delayMs = hotplugRetryDelaysMs[hotplugRetryStep++]
        schedulePoll(delayMs, "retry")
      } else {
        hotplugRetryStep = 0
        schedulePoll(pollIntervalMs, "poll")
        if (unreadableSerials.length > 0) armWakeWatches(unreadableSerials)
      }
    })()

    return settled
  }

  function onOwnerChanged() {
    const nextOwner = proxy?.g_name_owner ?? null
    if (nextOwner === owner) return
    owner = nextOwner
    resetSession()
    if (owner) void runRefresh("poll")
  }

  Gio.DBusProxy.new_for_bus(
    Gio.BusType.SESSION,
    Gio.DBusProxyFlags.DO_NOT_AUTO_START | Gio.DBusProxyFlags.DO_NOT_LOAD_PROPERTIES,
    null,
    busName,
    managerPath,
    managerInterface,
    lifetime,
    (_source, result) => {
      try {
        const ready = Gio.DBusProxy.new_for_bus_finish(result)
        if (lifetime.is_cancelled()) return
        proxy = ready
        handlers.push(proxy.connect("notify::g-name-owner", onOwnerChanged))
        handlers.push(
          proxy.connect("g-signal", (_source, _sender, signalName) => {
            if (signalName === "device_added" || signalName === "device_removed") {
              void runRefresh("hotplug")
            }
          }),
        )
        onOwnerChanged()
      } catch (cause) {
        if (!lifetime.is_cancelled()) console.error("Connecting to OpenRazer:", cause)
      }
    },
  )

  onCleanup(() => {
    lifetime.cancel()
    resetSession()
    for (const id of handlers) proxy?.disconnect(id)
  })

  return {
    devices,
    refresh: () => runRefresh("poll"),
  }
}
