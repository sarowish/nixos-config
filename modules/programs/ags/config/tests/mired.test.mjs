import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import test, { after, afterEach, beforeEach } from "node:test"
import {
  createSliderPointer,
  maximumTemperature,
  minimumTemperature,
  neutralTemperature,
  parseTemperatureInput,
  positionTemperature,
  stepTemperature,
  temperaturePosition,
} from "../services/mired-temperature.ts"

const serviceUrl = new URL("../services/mired.ts", import.meta.url).href
const mocks = {
  ags: `
    export function createState(value) {
      const get = () => value
      get.peek = get
      return [get, (next) => { value = next }]
    }
    export const onCleanup = (callback) => globalThis.miredFixture.cleanups.push(callback)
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
      DBusProxyFlags: { DO_NOT_AUTO_START: 4, GET_INVALIDATED_PROPERTIES: 8 },
      DBusError: {
        is_remote_error(error) { return Boolean(error?.remote) },
        strip_remote_error(error) {
          if (!error?.remote) return false
          error.message = error.message.replace(/^GDBus\\.Error:[^:]+:\\s*/, "")
          error.remote = false
          return true
        },
      },
      DBusProxy: {
        new_for_bus(busType, flags, info, name, objectPath, interfaceName, cancellable, callback) {
          globalThis.miredFixture.proxyInit = {
            busType,
            flags,
            info,
            name,
            objectPath,
            interfaceName,
            cancellable,
          }
          queueMicrotask(() => callback(null, globalThis.miredFixture.proxy))
        },
        new_for_bus_finish(result) { return result },
      },
    }
  `,
  "gi://GLib?version=2.0": `
    export class Error {
      constructor(message, remote = false) {
        this.message = message
        this.remote = remote
      }
    }
    export class Variant {
      constructor(type, value) {
        this.type = type
        this.value = value
      }
      deep_unpack() { return this.value }
    }
    export default { Error, Variant }
  `,
}

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === serviceUrl) {
      if (Object.hasOwn(mocks, specifier))
        return {
          url: `data:text/javascript,${encodeURIComponent(mocks[specifier])}`,
          shortCircuit: true,
        }
      if (specifier === "./mired-temperature")
        return {
          url: new URL("../services/mired-temperature.ts", import.meta.url).href,
          shortCircuit: true,
        }
    }
    return nextResolve(specifier, context)
  },
})

const { createMired } = await import(serviceUrl)
const { Error: MockGLibError } = await import(
  `data:text/javascript,${encodeURIComponent(mocks["gi://GLib?version=2.0"])}`
)
const turn = () => new Promise((resolve) => setImmediate(resolve))
const variant = (value) => ({ deep_unpack: () => value })

let fixture
const originalConsoleError = console.error

beforeEach(() => {
  console.error = () => {}
  const handlers = new Map()
  fixture = globalThis.miredFixture = {
    cleanups: [],
    requests: [],
    proxyInit: null,
    cached: new Map([
      ["Temperature", variant(4800)],
      ["Identity", variant(false)],
    ]),
    proxy: {
      g_name_owner: ":1.42",
      connect(signal, callback) {
        const id = Symbol()
        handlers.set(id, { signal, callback })
        return id
      },
      disconnect(id) {
        handlers.delete(id)
      },
      get_cached_property(name) {
        return fixture.cached.get(name) ?? null
      },
      call(method, parameters, flags, _timeout, cancellable, callback) {
        fixture.requests.push({ method, parameters, flags, cancellable, callback })
      },
      call_finish(result) {
        if (result instanceof globalThis.Error || result instanceof MockGLibError) throw result
        return result
      },
    },
    emit(signal) {
      for (const handler of handlers.values()) if (handler.signal === signal) handler.callback()
    },
    reply(value = null) {
      const request = fixture.requests.shift()
      request.callback(fixture.proxy, value)
      return request
    },
  }
})

afterEach(() => {
  console.error = originalConsoleError
  for (const cleanup of fixture.cleanups) cleanup()
})

after(() => {
  hooks.deregister()
  delete globalThis.miredFixture
})

test("temperature mapping covers 1000-25000 K logarithmically and preserves 6500 K", () => {
  assert.equal(temperaturePosition(minimumTemperature), 0)
  assert.equal(temperaturePosition(maximumTemperature), 1)
  assert.ok(
    Math.abs(temperaturePosition(neutralTemperature) - Math.log(6.5) / Math.log(25)) < 1e-12,
  )
  assert.equal(positionTemperature(temperaturePosition(neutralTemperature)), neutralTemperature)
  assert.equal(positionTemperature(-0.2), minimumTemperature)
  assert.equal(positionTemperature(1.5), maximumTemperature)
  assert.equal(stepTemperature(1050, -100), minimumTemperature)
  assert.equal(stepTemperature(24800, 500), maximumTemperature)
})

test("parseTemperatureInput accepts only whole kelvins within 1000-25000", () => {
  assert.equal(parseTemperatureInput(" 4800 "), 4800)
  assert.equal(parseTemperatureInput("1000"), 1000)
  assert.equal(parseTemperatureInput("25000"), 25000)
  assert.equal(parseTemperatureInput("999"), null)
  assert.equal(parseTemperatureInput("25001"), null)
  assert.equal(parseTemperatureInput("4800.5"), null)
  assert.equal(parseTemperatureInput("+4800"), null)
  assert.equal(parseTemperatureInput("4800K"), null)
})

test("slider pointer tracking distinguishes track clicks from drags and synthetic jumps", () => {
  const pointer = createSliderPointer()
  assert.equal(pointer.jump(4000), "discrete")
  assert.equal(pointer.release(), false)

  // Single track click: duplicate GTK jump for the same value must not escalate into a 0 ms scrub.
  pointer.press(100, 10)
  assert.equal(pointer.jump(3500), "click")
  assert.equal(pointer.jump(3500), "noop")
  assert.equal(pointer.release(), true)
  assert.equal(pointer.release(), false)

  // Press on trough then drag: initial click followed by immediate scrubs, skipping unchanged values.
  pointer.press(100, 10)
  assert.equal(pointer.jump(3500), "click")
  pointer.move(102, 10)
  assert.equal(pointer.jump(3500), "noop")
  pointer.move(108, 10)
  assert.equal(pointer.jump(3400), "scrub")
  assert.equal(pointer.jump(3400), "noop")
  assert.equal(pointer.jump(3300), "scrub")
  assert.equal(pointer.release(), true)

  // Press on thumb then drag before any jump: immediately scrubs from the first jump.
  pointer.press(100, 10)
  pointer.move(106, 10)
  assert.equal(pointer.jump(3200), "scrub")
  assert.equal(pointer.release(), true)
})

test("service connects on the session bus without auto-start and tracks daemon lifecycle", async () => {
  fixture.proxy.g_name_owner = null
  const mired = createMired()
  await turn()

  assert.equal(fixture.proxyInit.busType, 2)
  assert.equal(fixture.proxyInit.flags, 4 | 8)
  assert.equal(fixture.proxyInit.name, "io.github.sarowish.Mired1")
  assert.equal(fixture.proxyInit.objectPath, "/io/github/sarowish/Mired1")
  assert.deepEqual(mired.state(), {
    owner: null,
    available: false,
    temperature: null,
    identity: true,
  })
  assert.equal(await mired.applyTemperature(4000), false)
  assert.equal(fixture.requests.length, 0)

  fixture.proxy.g_name_owner = ":1.99"
  fixture.emit("notify::g-name-owner")
  assert.deepEqual(mired.state(), {
    owner: ":1.99",
    available: true,
    temperature: 4800,
    identity: false,
  })

  fixture.proxy.g_name_owner = null
  fixture.emit("notify::g-name-owner")
  assert.equal(mired.state().available, false)
  assert.equal(mired.state().temperature, 4800)
})

test("discrete writes call ApplyTemperature and ApplyIdentity with NO_AUTO_START", async () => {
  const mired = createMired()
  await turn()

  assert.equal(await mired.applyTemperature(999), false)
  assert.equal(fixture.requests.length, 0)

  const tempCall = mired.applyTemperature(4800)
  assert.equal(fixture.requests[0].method, "ApplyTemperature")
  assert.equal(fixture.requests[0].flags, 1)
  assert.equal(fixture.requests[0].parameters.type, "(ui)")
  assert.deepEqual(fixture.requests[0].parameters.deep_unpack(), [4800, -1])
  fixture.reply()
  assert.equal(await tempCall, true)

  const idCall = mired.applyIdentity(true)
  assert.equal(fixture.requests[0].method, "ApplyIdentity")
  assert.equal(fixture.requests[0].flags, 1)
  assert.equal(fixture.requests[0].parameters.type, "(bi)")
  assert.deepEqual(fixture.requests[0].parameters.deep_unpack(), [true, -1])
  fixture.reply()
  assert.equal(await idCall, true)
})

test("scrubTemperature coalesces intermediate drag values and always flushes the latest", async () => {
  const mired = createMired()
  await turn()

  const first = mired.scrubTemperature(4200)
  const skipped = mired.scrubTemperature(3900)
  const final = mired.scrubTemperature(3600)

  assert.equal(fixture.requests.length, 1)
  assert.equal(fixture.requests[0].method, "ApplyTemperature")
  assert.deepEqual(fixture.requests[0].parameters.deep_unpack(), [4200, 0])

  fixture.reply()
  await turn()

  assert.equal(fixture.requests.length, 1)
  assert.deepEqual(fixture.requests[0].parameters.deep_unpack(), [3600, 0])

  fixture.reply()
  assert.deepEqual(await Promise.all([first, skipped, final]), [true, true, true])
})

test("a discrete action cancels any pending coalesced drag value", async () => {
  const mired = createMired()
  await turn()

  const first = mired.scrubTemperature(4200)
  const queued = mired.scrubTemperature(3700)
  const toggled = mired.applyIdentity(true, -1)

  assert.equal(fixture.requests.length, 2)
  assert.equal(fixture.requests[0].method, "ApplyTemperature")
  assert.equal(fixture.requests[1].method, "ApplyIdentity")

  fixture.reply()
  await turn()
  // Only the ApplyIdentity call remains; the queued 3700 K scrub was discarded.
  assert.equal(fixture.requests.length, 1)
  assert.equal(fixture.requests[0].method, "ApplyIdentity")

  fixture.reply()
  assert.equal(await toggled, true)
  assert.deepEqual(await Promise.all([first, queued]), [false, false])
})

test("remote D-Bus errors strip the GDBus prefix and clear on daemon state changes", async () => {
  const mired = createMired()
  await turn()

  const failed = mired.applyTemperature(4000)
  fixture.reply(
    new MockGLibError(
      "GDBus.Error:io.github.sarowish.Mired1.Error: compositor lost gamma control",
      true,
    ),
  )
  assert.equal(await failed, false)
  assert.equal(mired.error(), "compositor lost gamma control")

  fixture.cached.set("Temperature", variant(4100))
  fixture.emit("g-properties-changed")
  assert.equal(mired.error(), "")
})

test("errors from a superseded request or previous owner do not overwrite newer state", async () => {
  const mired = createMired()
  await turn()

  const stale = mired.applyTemperature(4000)
  const latest = mired.applyTemperature(4800)
  fixture.reply(new MockGLibError("GDBus.Error:io.example.Fail: stale failure", true))
  assert.equal(await stale, false)
  assert.equal(mired.error(), "")

  fixture.reply()
  assert.equal(await latest, true)
  assert.equal(mired.error(), "")

  const beforeRestart = mired.applyIdentity(true)
  fixture.proxy.g_name_owner = ":1.100"
  fixture.emit("notify::g-name-owner")
  fixture.reply(new MockGLibError("GDBus.Error:io.example.Fail: old owner", true))
  assert.equal(await beforeRestart, false)
  assert.equal(mired.error(), "")
})
