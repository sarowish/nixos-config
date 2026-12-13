import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import test, { after, afterEach, beforeEach } from "node:test"
import {
  batteryIcon,
  formatVidPid,
  hotplugRetryDelaysMs,
  isLowBattery,
  pollIntervalMs,
  reconcileRazerDevices,
  staleExpiryMs,
  wakeSettleDelayMs,
} from "../services/razer-battery-state.ts"

const serviceUrl = new URL("../services/razer-battery.ts", import.meta.url).href
const mocks = {
  ags: `
    export function createState(value) {
      const get = () => value
      get.peek = get
      return [get, (next) => { value = next }]
    }
    export const onCleanup = (callback) => globalThis.razerFixture.cleanups.push(callback)
  `,
  "gi://Gio?version=2.0": `
    export default {
      Cancellable: class {
        cancelled = false
        cancel() { this.cancelled = true }
        is_cancelled() { return this.cancelled }
      },
      BusType: { SESSION: 2 },
      DBusCallFlags: { NO_AUTO_START: 1 },
      DBusProxyFlags: { DO_NOT_AUTO_START: 4, DO_NOT_LOAD_PROPERTIES: 1 },
      FileQueryInfoFlags: { NONE: 0 },
      File: {
        new_for_path(path) {
          return {
            enumerate_children() {
              const entries = globalThis.razerFixture.directories.get(path)
              if (!entries) throw new Error(\`No such directory: \${path}\`)
              let index = 0
              return {
                next_file() {
                  if (index >= entries.length) return null
                  const name = entries[index++]
                  return { get_name: () => name }
                },
                close() {},
              }
            },
          }
        },
      },
      DBusError: {
        is_remote_error(error) { return Boolean(error?.remoteName) },
        get_remote_error(error) { return error?.remoteName ?? null },
      },
      DBusProxy: {
        new_for_bus(busType, flags, info, name, objectPath, interfaceName, cancellable, callback) {
          globalThis.razerFixture.proxyInit = {
            busType,
            flags,
            info,
            name,
            objectPath,
            interfaceName,
            cancellable,
          }
          queueMicrotask(() => callback(null, globalThis.razerFixture.proxy))
        },
        new_for_bus_finish(result) { return result },
      },
    }
  `,
  "gi://GLib?version=2.0": `
    export class Error {
      constructor(message, remoteName = null) {
        this.message = message
        this.remoteName = remoteName
      }
    }
    export default {
      Error,
      PRIORITY_DEFAULT: 0,
      SOURCE_REMOVE: false,
      IOFlags: { NONBLOCK: 1 },
      IOCondition: { IN: 1, ERR: 8, HUP: 16 },
      IOChannel: {
        new_file(path, mode) {
          if (globalThis.razerFixture.unreadableEventPaths.has(path)) {
            throw new Error(\`Permission denied: \${path}\`)
          }
          const channel = {
            path,
            mode,
            closed: false,
            set_encoding() {},
            set_buffered() {},
            set_flags() {},
            shutdown() { this.closed = true },
          }
          globalThis.razerFixture.openedChannels.push(channel)
          return channel
        },
      },
      io_add_watch(channel, _priority, condition, callback) {
        const id = ++globalThis.razerFixture.nextSourceId
        globalThis.razerFixture.ioWatches.set(id, { channel, condition, callback })
        return id
      },
      timeout_add(_priority, delayMs, callback) {
        const id = ++globalThis.razerFixture.nextSourceId
        globalThis.razerFixture.timers.set(id, { delayMs, callback })
        return id
      },
      Source: {
        remove(id) {
          return (
            globalThis.razerFixture.timers.delete(id) ||
            globalThis.razerFixture.ioWatches.delete(id)
          )
        },
      },
    }
  `,
}

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === serviceUrl) {
      if (Object.hasOwn(mocks, specifier)) {
        return {
          url: `data:text/javascript,${encodeURIComponent(mocks[specifier])}`,
          shortCircuit: true,
        }
      }
      if (specifier === "./razer-battery-state") {
        return {
          url: new URL("../services/razer-battery-state.ts", import.meta.url).href,
          shortCircuit: true,
        }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { createRazerBattery } = await import(serviceUrl)
const { Error: MockGLibError } = await import(
  `data:text/javascript,${encodeURIComponent(mocks["gi://GLib?version=2.0"])}`
)

function createFixture() {
  const listeners = new Map()
  let nextHandlerId = 1
  const calls = []
  const pendingCalls = []
  const timers = new Map()
  const ioWatches = new Map()
  const openedChannels = []
  const directories = new Map()
  const unreadableEventPaths = new Set()
  let handler = () => {
    throw new Error("Unexpected D-Bus call")
  }
  let deferred = false

  const connection = {
    call(
      busName,
      objectPath,
      interfaceName,
      methodName,
      parameters,
      replyType,
      flags,
      timeout,
      cancellable,
      callback,
    ) {
      const request = {
        busName,
        objectPath,
        interfaceName,
        methodName,
        parameters,
        replyType,
        flags,
        timeout,
        cancellable,
        resolve(value) {
          callback(connection, {
            ok: true,
            value: { deep_unpack: () => [value] },
          })
        },
        reject(error) {
          callback(connection, { ok: false, error })
        },
      }
      calls.push(request)
      if (deferred) {
        pendingCalls.push(request)
        return
      }
      queueMicrotask(() => {
        try {
          request.resolve(handler(request))
        } catch (error) {
          request.reject(error)
        }
      })
    },
    call_finish(result) {
      if (!result.ok) throw result.error
      return result.value
    },
  }

  const proxy = {
    g_name_owner: null,
    get_connection() {
      return connection
    },
    connect(signal, callback) {
      const id = nextHandlerId++
      listeners.set(id, { signal, callback })
      return id
    },
    disconnect(id) {
      listeners.delete(id)
    },
  }

  return {
    proxy,
    proxyInit: null,
    calls,
    pendingCalls,
    timers,
    ioWatches,
    openedChannels,
    directories,
    unreadableEventPaths,
    nextSourceId: 0,
    cleanups: [],
    setHandler(fn) {
      handler = fn
    },
    setDeferred(value) {
      deferred = value
    },
    setSysfsWirelessMouse(vidPid = "1532:00C5", events = ["event2", "event3"]) {
      directories.set("/sys/bus/hid/drivers", ["razermouse", "razerkbd"])
      directories.set("/sys/bus/hid/drivers/razermouse", [`0003:${vidPid}.0002`])
      directories.set(`/sys/bus/hid/drivers/razermouse/0003:${vidPid}.0002/input`, ["input10"])
      directories.set(`/sys/bus/hid/drivers/razermouse/0003:${vidPid}.0002/input/input10`, events)
    },
    emit(signal, ...args) {
      for (const listener of [...listeners.values()]) {
        if (listener.signal === signal) listener.callback(proxy, ...args)
      }
    },
    setOwner(nextOwner) {
      proxy.g_name_owner = nextOwner
      this.emit("notify::g-name-owner")
    },
    emitDeviceSignal(name) {
      this.emit("g-signal", proxy.g_name_owner, name, null)
    },
    fireNextTimer() {
      const entry = timers.entries().next().value
      assert.ok(entry, "expected a scheduled timer")
      const [id, timer] = entry
      timers.delete(id)
      timer.callback()
      return timer.delayMs
    },
    fireIoWatch(path, condition = 1) {
      const entry = [...ioWatches.entries()].find(([, watch]) => watch.channel.path === path)
      assert.ok(entry, `expected an IO watch on ${path}`)
      const [id, watch] = entry
      const keep = watch.callback(watch.channel, condition)
      if (!keep) ioWatches.delete(id)
    },
    watchedPaths() {
      return [...ioWatches.values()].map((watch) => watch.channel.path).sort()
    },
    timerDelays() {
      return [...timers.values()].map((timer) => timer.delayMs)
    },
    cleanup() {
      for (const callback of this.cleanups.splice(0)) callback()
    },
  }
}

async function flush() {
  await new Promise((resolve) => setImmediate(resolve))
}

let fixture
const originalConsoleError = console.error

beforeEach(() => {
  fixture = createFixture()
  globalThis.razerFixture = fixture
  console.error = () => {}
})

afterEach(() => {
  fixture.cleanup()
  delete globalThis.razerFixture
  console.error = originalConsoleError
})

after(() => hooks.deregister())

test("unreadable readings at startup stay hidden while 0% charging is shown", () => {
  const { devices, hasUnreadable, unreadableSerials } = reconcileRazerDevices(
    [],
    [
      {
        serial: "UNKNOWN_153200C5_0000",
        name: "Razer DeathAdder V3 HyperSpeed (Wireless)",
        deviceType: "mouse",
        battery: 0,
        charging: false,
      },
      {
        serial: "IO2421H32700227",
        name: "Razer DeathAdder V3 HyperSpeed (Wired)",
        deviceType: "mouse",
        battery: 0,
        charging: true,
      },
    ],
    1_000,
  )

  // The idle wireless dongle is suppressed while its wired sibling is active.
  assert.equal(hasUnreadable, false)
  assert.deepEqual(unreadableSerials, [])
  assert.deepEqual(devices, [
    {
      serial: "IO2421H32700227",
      name: "Razer DeathAdder V3 HyperSpeed (Wired)",
      deviceType: "mouse",
      percentage: 0,
      charging: true,
      stale: false,
      updatedAt: 1_000,
    },
  ])
})

test("asleep wireless device retains cached percentage as stale until 30-minute expiry", () => {
  const initial = reconcileRazerDevices(
    [],
    [
      {
        serial: "UNKNOWN_153200C5_0000",
        name: "Razer DeathAdder V3 HyperSpeed (Wireless)",
        deviceType: "mouse",
        battery: 64.6,
        charging: false,
      },
    ],
    10_000,
  ).devices

  const asleep = reconcileRazerDevices(
    initial,
    [
      {
        serial: "UNKNOWN_153200C5_0000",
        name: "Razer DeathAdder V3 HyperSpeed (Wireless)",
        deviceType: "mouse",
        battery: 0,
        charging: false,
      },
    ],
    10_000 + 5 * 60_000,
  )
  assert.equal(asleep.hasUnreadable, true)
  assert.deepEqual(asleep.unreadableSerials, ["UNKNOWN_153200C5_0000"])
  assert.deepEqual(asleep.devices, [
    {
      serial: "UNKNOWN_153200C5_0000",
      name: "Razer DeathAdder V3 HyperSpeed (Wireless)",
      deviceType: "mouse",
      percentage: 65,
      charging: false,
      stale: true,
      updatedAt: 10_000,
    },
  ])

  // Repeated stale polls must keep the original updatedAt so expiry actually fires.
  const expired = reconcileRazerDevices(
    asleep.devices,
    [
      {
        serial: "UNKNOWN_153200C5_0000",
        name: "Razer DeathAdder V3 HyperSpeed (Wireless)",
        deviceType: "mouse",
        battery: -1,
        charging: false,
      },
    ],
    10_000 + staleExpiryMs,
  )
  assert.deepEqual(expired.devices, [])
})

test("active wired sibling suppresses stale wireless dongle without hiding an awake wireless mouse", () => {
  const previous = [
    {
      serial: "WIRELESS_1",
      name: "Razer DeathAdder V3 HyperSpeed (Wireless)",
      deviceType: "mouse",
      percentage: 12,
      charging: false,
      stale: false,
      updatedAt: 1_000,
    },
  ]

  const pluggedIn = reconcileRazerDevices(
    previous,
    [
      {
        serial: "WIRELESS_1",
        name: "Razer DeathAdder V3 HyperSpeed (Wireless)",
        deviceType: "mouse",
        battery: 0,
        charging: false,
      },
      {
        serial: "WIRED_1",
        name: "Razer DeathAdder V3 HyperSpeed (Wired)",
        deviceType: "mouse",
        battery: 12.4,
        charging: true,
      },
    ],
    2_000,
  )
  assert.deepEqual(
    pluggedIn.devices.map((device) => device.serial),
    ["WIRED_1"],
  )
  assert.deepEqual(pluggedIn.unreadableSerials, [])

  const twoSeparateMice = reconcileRazerDevices(
    previous,
    [
      {
        serial: "WIRELESS_1",
        name: "Razer DeathAdder V3 HyperSpeed (Wireless)",
        deviceType: "mouse",
        battery: 80,
        charging: false,
      },
      {
        serial: "WIRED_1",
        name: "Razer DeathAdder V3 HyperSpeed (Wired)",
        deviceType: "mouse",
        battery: 12.4,
        charging: true,
      },
    ],
    2_000,
  )
  assert.deepEqual(
    twoSeparateMice.devices.map((device) => device.serial),
    ["WIRED_1", "WIRELESS_1"],
  )
})

test("unplugging a wired mouse hands off its reading as stale to the waking wireless dongle", () => {
  const wired = [
    {
      serial: "IO2421H32700227",
      name: "Razer DeathAdder V3 HyperSpeed (Wired)",
      deviceType: "mouse",
      percentage: 98,
      charging: true,
      stale: false,
      updatedAt: 5_000,
    },
  ]

  const unplugged = reconcileRazerDevices(
    wired,
    [
      {
        serial: "UNKNOWN_153200C5_0000",
        name: "Razer DeathAdder V3 HyperSpeed (Wireless)",
        deviceType: "mouse",
        battery: 0,
        charging: false,
      },
    ],
    6_000,
  )
  assert.equal(unplugged.hasUnreadable, true)
  assert.deepEqual(unplugged.devices, [
    {
      serial: "UNKNOWN_153200C5_0000",
      name: "Razer DeathAdder V3 HyperSpeed (Wireless)",
      deviceType: "mouse",
      percentage: 98,
      charging: false,
      stale: true,
      updatedAt: 5_000,
    },
  ])

  const woken = reconcileRazerDevices(
    unplugged.devices,
    [
      {
        serial: "UNKNOWN_153200C5_0000",
        name: "Razer DeathAdder V3 HyperSpeed (Wireless)",
        deviceType: "mouse",
        battery: 97.6,
        charging: false,
      },
    ],
    8_000,
  )
  assert.equal(woken.hasUnreadable, false)
  assert.deepEqual(woken.devices, [
    {
      serial: "UNKNOWN_153200C5_0000",
      name: "Razer DeathAdder V3 HyperSpeed (Wireless)",
      deviceType: "mouse",
      percentage: 98,
      charging: false,
      stale: false,
      updatedAt: 8_000,
    },
  ])
})

test("battery icon steps, low-battery threshold, and VID/PID formatting cover boundaries", () => {
  assert.equal(batteryIcon(0, false), "󰂎")
  assert.equal(batteryIcon(4, false), "󰂎")
  assert.equal(batteryIcon(5, false), "󰁺")
  assert.equal(batteryIcon(50, false), "󰁾")
  assert.equal(batteryIcon(95, false), "󰁹")
  assert.equal(batteryIcon(100, false), "󰁹")

  assert.equal(batteryIcon(4, true), "󰢟")
  assert.equal(batteryIcon(50, true), "󰢝")
  assert.equal(batteryIcon(100, true), "󰂅")

  assert.equal(isLowBattery({ percentage: 15, charging: false }), true)
  assert.equal(isLowBattery({ percentage: 16, charging: false }), false)
  assert.equal(isLowBattery({ percentage: 4, charging: true }), false)

  assert.equal(formatVidPid([0x1532, 0x00c5]), "1532:00C5")
  assert.equal(formatVidPid([0x1532]), null)
})

test("service connects without auto-start, skips non-battery devices after first probe, and clears on daemon loss", async () => {
  const unknownMethod = new MockGLibError(
    "Unknown method: getBattery",
    "org.freedesktop.DBus.Error.UnknownMethod",
  )

  fixture.setHandler(({ objectPath, interfaceName, methodName }) => {
    if (objectPath === "/org/razer" && methodName === "getDevices") {
      return ["KBD_1", "MOUSE_1"]
    }
    if (objectPath === "/org/razer/device/KBD_1" && interfaceName === "razer.device.power") {
      throw unknownMethod
    }
    if (objectPath === "/org/razer/device/MOUSE_1") {
      if (methodName === "getBattery") return 42.2
      if (methodName === "isCharging") return false
      if (methodName === "getDeviceName") return "Razer DeathAdder V3 HyperSpeed (Wireless)"
      if (methodName === "getDeviceType") return "mouse"
      if (methodName === "getVidPid") return [0x1532, 0x00c5]
    }
    throw new Error(`Unexpected call: ${objectPath} ${interfaceName}.${methodName}`)
  })

  const service = createRazerBattery()
  await flush()

  assert.equal(fixture.proxyInit.busType, 2)
  assert.equal(fixture.proxyInit.flags, 5)
  assert.equal(fixture.proxyInit.name, "org.razer")
  assert.deepEqual(service.devices(), [])

  fixture.setOwner(":1.10")
  await flush()

  assert.equal(service.devices().length, 1)
  assert.equal(service.devices()[0].percentage, 42)
  assert.deepEqual(fixture.timerDelays(), [pollIntervalMs])
  assert.deepEqual(fixture.watchedPaths(), [])

  // On the next poll, the non-battery keyboard and already-cached metadata are not queried again.
  fixture.calls.length = 0
  await service.refresh()
  assert.deepEqual(
    fixture.calls.map((call) => `${call.objectPath}:${call.methodName}`),
    [
      "/org/razer:getDevices",
      "/org/razer/device/MOUSE_1:getBattery",
      "/org/razer/device/MOUSE_1:isCharging",
    ],
  )

  fixture.setOwner(null)
  assert.deepEqual(service.devices(), [])
  assert.deepEqual(fixture.timerDelays(), [])
})

test("hotplug signal runs bounded retries while wireless device wakes, then settles back to 60s", async () => {
  let wirelessBattery = 0

  fixture.setHandler(({ objectPath, methodName }) => {
    if (objectPath === "/org/razer" && methodName === "getDevices") return ["UNKNOWN_153200C5_0000"]
    if (methodName === "getBattery") return wirelessBattery
    if (methodName === "isCharging") return false
    if (methodName === "getDeviceName") return "Razer DeathAdder V3 HyperSpeed (Wireless)"
    if (methodName === "getDeviceType") return "mouse"
    if (methodName === "getVidPid") return [0x1532, 0x00c5]
    throw new Error(`Unexpected call: ${objectPath}.${methodName}`)
  })

  const service = createRazerBattery()
  await flush()
  fixture.setOwner(":1.10")
  await flush()
  assert.deepEqual(fixture.timerDelays(), [pollIntervalMs])

  // Cable unplugged -> device_removed fires while wireless dongle still reads 0%.
  fixture.emitDeviceSignal("device_removed")
  await flush()
  assert.deepEqual(service.devices(), [])

  // Retries follow the bounded schedule and settle back to 60s if the device stays unreadable.
  for (const delayMs of hotplugRetryDelaysMs) {
    assert.deepEqual(fixture.timerDelays(), [delayMs])
    assert.equal(fixture.fireNextTimer(), delayMs)
    await flush()
  }
  assert.deepEqual(fixture.timerDelays(), [pollIntervalMs])

  // When the device wakes on an earlier retry, remaining retries stop and polling returns to 60s.
  fixture.emitDeviceSignal("device_removed")
  await flush()
  assert.deepEqual(fixture.timerDelays(), [hotplugRetryDelaysMs[0]])
  wirelessBattery = 77.4
  assert.equal(fixture.fireNextTimer(), hotplugRetryDelaysMs[0])
  await flush()
  assert.equal(service.devices()[0]?.percentage, 77)
  assert.deepEqual(fixture.timerDelays(), [pollIntervalMs])
})

test("asleep wireless mouse arms one-shot evdev wake watch, closes it on input, and refreshes after settle delay", async () => {
  let wirelessBattery = 88
  fixture.setSysfsWirelessMouse("1532:00C5", ["event2", "event3"])

  fixture.setHandler(({ objectPath, methodName }) => {
    if (objectPath === "/org/razer" && methodName === "getDevices") return ["UNKNOWN_153200C5_0000"]
    if (methodName === "getBattery") return wirelessBattery
    if (methodName === "isCharging") return false
    if (methodName === "getDeviceName") return "Razer DeathAdder V3 HyperSpeed (Wireless)"
    if (methodName === "getDeviceType") return "mouse"
    if (methodName === "getVidPid") return [0x1532, 0x00c5]
    throw new Error(`Unexpected call: ${objectPath}.${methodName}`)
  })

  const service = createRazerBattery()
  await flush()
  fixture.setOwner(":1.10")
  await flush()

  // Awake: no evdev watches opened.
  assert.equal(service.devices()[0]?.stale, false)
  assert.deepEqual(fixture.watchedPaths(), [])

  // Mouse enters idle sleep: dimmed stale entry and one-shot wake watches armed.
  wirelessBattery = 0
  await service.refresh()
  assert.equal(service.devices()[0]?.stale, true)
  assert.deepEqual(fixture.watchedPaths(), ["/dev/input/event2", "/dev/input/event3"])

  // First mouse movement closes all wake watches immediately and schedules settle timer.
  wirelessBattery = 86.2
  fixture.fireIoWatch("/dev/input/event2", 1)
  assert.deepEqual(fixture.watchedPaths(), [])
  assert.ok(fixture.openedChannels.every((channel) => channel.closed))
  assert.deepEqual(fixture.timerDelays(), [wakeSettleDelayMs])

  // Settle timer runs refresh, un-fades widget, and leaves wake watches disarmed.
  assert.equal(fixture.fireNextTimer(), wakeSettleDelayMs)
  await flush()
  assert.equal(service.devices()[0]?.stale, false)
  assert.equal(service.devices()[0]?.percentage, 86)
  assert.deepEqual(fixture.watchedPaths(), [])
  assert.deepEqual(fixture.timerDelays(), [pollIntervalMs])
})

test("wired sibling suppresses wake watches for idle wireless dongle and unreadable evdev nodes fall back cleanly", async () => {
  let wiredConnected = true
  fixture.setSysfsWirelessMouse("1532:00C5", ["event2"])
  fixture.unreadableEventPaths.add("/dev/input/event2")

  fixture.setHandler(({ objectPath, methodName }) => {
    if (objectPath === "/org/razer" && methodName === "getDevices") {
      return wiredConnected
        ? ["UNKNOWN_153200C5_0000", "IO2421H32700227"]
        : ["UNKNOWN_153200C5_0000"]
    }
    if (objectPath.endsWith("IO2421H32700227")) {
      if (methodName === "getBattery") return 50
      if (methodName === "isCharging") return true
      if (methodName === "getDeviceName") return "Razer DeathAdder V3 HyperSpeed (Wired)"
      if (methodName === "getDeviceType") return "mouse"
      if (methodName === "getVidPid") return [0x1532, 0x00c4]
    }
    if (objectPath.endsWith("UNKNOWN_153200C5_0000")) {
      if (methodName === "getBattery") return 0
      if (methodName === "isCharging") return false
      if (methodName === "getDeviceName") return "Razer DeathAdder V3 HyperSpeed (Wireless)"
      if (methodName === "getDeviceType") return "mouse"
      if (methodName === "getVidPid") return [0x1532, 0x00c5]
    }
    throw new Error(`Unexpected call: ${objectPath}.${methodName}`)
  })

  const service = createRazerBattery()
  await flush()
  fixture.setOwner(":1.10")
  await flush()

  // Wired active -> no wake watches even though wireless dongle reports 0%.
  assert.deepEqual(fixture.watchedPaths(), [])
  assert.deepEqual(fixture.openedChannels, [])

  // Unplugging wired while /dev/input/event2 is unreadable falls back to normal polling without error.
  wiredConnected = false
  await service.refresh()
  assert.equal(service.devices()[0]?.stale, true)
  assert.deepEqual(fixture.watchedPaths(), [])
  assert.deepEqual(fixture.timerDelays(), [pollIntervalMs])
})

test("transient D-Bus read error preserves known device as stale instead of dropping it", async () => {
  let failPower = false

  fixture.setHandler(({ objectPath, methodName }) => {
    if (objectPath === "/org/razer" && methodName === "getDevices") return ["MOUSE_1"]
    if (methodName === "getBattery") {
      if (failPower) throw new MockGLibError("Timed out", "org.freedesktop.DBus.Error.NoReply")
      return 55
    }
    if (methodName === "isCharging") return false
    if (methodName === "getDeviceName") return "Razer DeathAdder V3 HyperSpeed (Wireless)"
    if (methodName === "getDeviceType") return "mouse"
    if (methodName === "getVidPid") return [0x1532, 0x00c5]
    throw new Error(`Unexpected call: ${objectPath}.${methodName}`)
  })

  const service = createRazerBattery()
  await flush()
  fixture.setOwner(":1.10")
  await flush()
  assert.equal(service.devices()[0]?.stale, false)

  failPower = true
  await service.refresh()
  assert.equal(service.devices().length, 1)
  assert.equal(service.devices()[0].percentage, 55)
  assert.equal(service.devices()[0].stale, true)
})

test("refresh queued during an in-flight poll runs once after it finishes and ignores stale owners", async () => {
  fixture.setDeferred(true)
  const service = createRazerBattery()
  await flush()
  fixture.setOwner(":1.10")

  assert.equal(fixture.pendingCalls.length, 1)
  const firstList = fixture.pendingCalls.shift()
  assert.equal(firstList.methodName, "getDevices")

  // Hotplug arrives while the first getDevices call is still in flight.
  fixture.emitDeviceSignal("device_added")
  assert.equal(fixture.pendingCalls.length, 0)

  // Complete first pass with no devices; queued hotplug pass starts immediately.
  firstList.resolve([])
  await flush()
  assert.equal(fixture.pendingCalls.length, 1)
  const secondList = fixture.pendingCalls.shift()

  // Daemon owner changes before the queued pass replies; the stale reply must be ignored.
  fixture.setOwner(":1.11")
  assert.equal(fixture.pendingCalls.length, 1)
  const newOwnerList = fixture.pendingCalls.shift()

  secondList.resolve(["OLD_MOUSE"])
  await flush()
  assert.deepEqual(service.devices(), [])

  newOwnerList.resolve([])
  await flush()
  assert.deepEqual(service.devices(), [])
  assert.deepEqual(fixture.timerDelays(), [pollIntervalMs])
})
