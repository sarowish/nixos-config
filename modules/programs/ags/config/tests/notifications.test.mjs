import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import test from "node:test"
import { NotificationState, notificationGroups } from "../services/notification-state.ts"
import { notificationMarkup } from "../services/notification-markup.ts"

const hooks = registerHooks({
  resolve: (specifier, context, nextResolve) =>
    nextResolve(
      /\/(strongest-color|easing|popup-motion)$/.test(specifier) ? `${specifier}.ts` : specifier,
      context,
    ),
})
const { cardColors } = await import("../notifications/card-color.ts")
const { leavingMs, slotFrame } = await import("../notifications/popup-motion.ts")
hooks.deregister()

function fixture() {
  let snapshot = { history: [], popups: [] }
  const closed = []
  const publications = []
  const state = new NotificationState(
    (next) => {
      snapshot = next
      publications.push(next)
    },
    (id, dismissed) => {
      closed.push({ id, dismissed })
      // AstalNotifd can synchronously report resolution when we close an ID.
      state.resolved(id)
    },
  )
  const send = (id, overrides = {}, now = 0) =>
    state.receive(
      {
        id,
        app: "Chat",
        desktopEntry: "chat",
        icon: "",
        image: "",
        summary: `Message ${id}`,
        body: "Hello",
        timestamp: 0,
        critical: false,
        transient: false,
        timeout: -1,
        actions: [],
        ...overrides,
      },
      now,
    )
  return {
    state,
    send,
    closed,
    publications,
    get snapshot() {
      return snapshot
    },
  }
}

test("popup expiry retains an actionable inbox entry until explicit dismissal", () => {
  const f = fixture()
  f.send(1, { actions: [{ id: "default", label: "Open" }] })
  f.state.expire(4999)
  assert.equal(f.snapshot.popups.length, 1)
  f.state.expire(5000)
  assert.equal(f.snapshot.popups.length, 0)
  assert.deepEqual(f.snapshot.history[0].actions, [{ id: "default", label: "Open" }])
  assert.deepEqual(f.closed, [])
  f.state.dismiss(1)
  assert.equal(f.snapshot.history.length, 0)
  assert.deepEqual(f.closed, [{ id: 1, dismissed: true }])
})

test("transient music never enters history and releases its protocol object on expiry", () => {
  const f = fixture()
  f.send(1, { transient: true, app: "mpd-herald" })
  assert.equal(f.snapshot.history.length, 0)
  f.state.expire(5000)
  assert.equal(f.snapshot.popups.length, 0)
  assert.deepEqual(f.closed, [{ id: 1, dismissed: false }])
})

test("hover holds overdue popups without extending or stopping their deadlines", () => {
  const f = fixture()
  f.send(1)
  f.state.hover(1, true, 4000)
  f.state.expire(6000)
  assert.equal(f.snapshot.popups.length, 1)
  f.state.hover(1, false, 6000)
  assert.equal(f.snapshot.popups.length, 0)
  f.send(2, {}, 10_000)
  f.state.hover(2, true, 11_000)
  f.state.hover(2, false, 12_000)
  assert.equal(f.state.nextDeadline(), 15_000)
  f.state.expire(15_000)
  assert.equal(f.snapshot.popups.length, 0)
})

test("explicit client durations take priority, including critical and never-expire requests", () => {
  const f = fixture()
  f.send(1, { timeout: 0 })
  f.send(2, { critical: true })
  f.send(3, { critical: true, timeout: 1200 })
  f.state.expire(1200)
  assert.deepEqual(
    f.snapshot.popups.map((entry) => entry.id),
    [2, 1],
  )
  f.state.expire(1_000_000)
  assert.deepEqual(
    f.snapshot.popups.map((entry) => entry.id),
    [2, 1],
  )
})

test("only the latest three ordinary popups remain; critical popups consume no slots", () => {
  const f = fixture()
  for (let id = 1; id <= 4; id++) f.send(id)
  f.send(5, { critical: true })
  f.send(6, { critical: true })
  f.send(7, { critical: true })
  f.send(8, { critical: true })
  assert.deepEqual(
    f.snapshot.popups.map((entry) => entry.id),
    [8, 7, 6, 5, 4, 3, 2],
  )
  assert.equal(f.snapshot.history.length, 8)
  assert.deepEqual(f.closed, [])
  f.state.expire(5000)
  assert.deepEqual(
    f.snapshot.popups.map((entry) => entry.id),
    [8, 7, 6, 5],
  )
})

test("DND and the list in the panel silence new ordinary popups without discarding messages", () => {
  for (const suppress of ["setDnd", "setExpanded"]) {
    const f = fixture()
    f.state[suppress](true)
    f.send(1)
    f.send(2)
    f.send(3, { critical: true })
    f.send(4, { transient: true })
    assert.deepEqual(
      f.snapshot.popups.map((entry) => entry.id),
      [3],
    )
    assert.deepEqual(
      f.snapshot.history.map((entry) => entry.id),
      [3, 2, 1],
    )
    assert.deepEqual(f.closed, [{ id: 4, dismissed: false }])
    f.state[suppress](false)
    assert.deepEqual(
      f.snapshot.popups.map((entry) => entry.id),
      [3],
    )
  }
})

test("DND hides the popups on screen, except critical ones", () => {
  const f = fixture()
  f.send(1)
  f.send(2, { critical: true })
  f.state.setDnd(true)
  assert.deepEqual(
    f.snapshot.popups.map((entry) => entry.id),
    [2],
  )
})

test("popups on screen stay for their time when the panel lists them, and still update", () => {
  const f = fixture()
  f.send(1)
  f.state.setExpanded(true)
  f.send(2)
  f.send(1, { body: "Updated", timeout: 3000 }, 1000)
  assert.deepEqual(
    f.snapshot.popups.map((entry) => [entry.id, entry.body]),
    [[1, "Updated"]],
  )
  f.state.expire(4000)
  assert.deepEqual(f.snapshot.popups, [])
})

test("new arrivals do not remove the hovered popup or exceed the ordinary limit", () => {
  const f = fixture()
  f.send(1)
  f.state.hover(1, true, 100)
  for (let id = 2; id <= 5; id++) f.send(id)
  assert.deepEqual(
    f.snapshot.popups.map((entry) => entry.id),
    [5, 4, 1],
  )
  f.state.expire(6000)
  assert.deepEqual(
    f.snapshot.popups.map((entry) => entry.id),
    [1],
  )
  f.state.hover(1, false, 6000)
  assert.equal(f.snapshot.popups.length, 0)
})

test("replacements update one entry and cannot expire at the replaced request's deadline", () => {
  const f = fixture()
  f.send(1, { body: "Downloading", timeout: 1000 })
  f.send(2, { desktopEntry: "mail" })
  f.send(1, { body: "Complete", timeout: 3000, actions: [{ id: "open", label: "Open file" }] }, 900)
  f.state.expire(1000)
  assert.equal(f.snapshot.history.length, 2)
  assert.equal(f.snapshot.popups[0].body, "Complete")
  assert.deepEqual(f.snapshot.popups[0].actions, [{ id: "open", label: "Open file" }])
  assert.deepEqual(
    notificationGroups(f.snapshot.history).map((group) => group.key),
    ["chat", "mail"],
  )
  f.state.expire(3900)
  assert.deepEqual(
    f.snapshot.popups.map((entry) => entry.id),
    [2],
  )
})

test("history evicts oldest entries globally at 100 and per-app clearing preserves other apps", () => {
  const f = fixture()
  for (let id = 1; id <= 101; id++) f.send(id, { desktopEntry: id === 101 ? "mail" : "chat" })
  assert.equal(f.snapshot.history.length, 100)
  assert.equal(f.snapshot.history.at(-1).id, 2)
  assert.deepEqual(f.closed, [{ id: 1, dismissed: false }])
  f.publications.length = 0
  f.state.clear("chat")
  assert.equal(f.publications.length, 1, "A batch clear must publish only its final state")
  assert.deepEqual(
    f.snapshot.history.map((entry) => entry.id),
    [101],
  )
  assert.deepEqual(
    f.snapshot.popups.map((entry) => entry.id),
    [101],
  )
  f.state.resolved(101)
  assert.equal(f.snapshot.history.length, 0)
  f.send(102, { desktopEntry: "mail" })
  f.send(103, { desktopEntry: "chat" })
  f.publications.length = 0
  f.state.clear()
  assert.equal(f.snapshot.history.length, 0)
  assert.equal(f.snapshot.popups.length, 0)
  assert.deepEqual(f.closed.slice(-2), [
    { id: 103, dismissed: true },
    { id: 102, dismissed: true },
  ])
  assert.equal(f.publications.length, 1)
  f.state.clear()
  assert.equal(f.publications.length, 1, "Clearing an empty history must not republish it")
})

test("a critical popup remains visible even if it is evicted from the bounded history", () => {
  const f = fixture()
  f.send(1, { critical: true })
  for (let id = 2; id <= 101; id++) f.send(id)
  assert.equal(
    f.snapshot.history.some((entry) => entry.id === 1),
    false,
  )
  assert.equal(
    f.snapshot.popups.some((entry) => entry.id === 1),
    true,
  )
  f.state.dismiss(1)
  assert.equal(
    f.snapshot.popups.some((entry) => entry.id === 1),
    false,
  )
})

test("notification markup preserves standard emphasis, links, and escaped literal text", () => {
  assert.deepEqual(
    notificationMarkup('<b>Hello</b> &amp; <a href="https://example.org/?a=1&amp;b=2">read</a>'),
    {
      plain: "Hello & read",
      markup: '<b>Hello</b> &amp; <a href="https://example.org/?a=1&amp;b=2">read</a>',
    },
  )
  assert.deepEqual(notificationMarkup("&lt;b&gt;literal&lt;/b&gt; &#x1F44B;"), {
    plain: "<b>literal</b> 👋",
    markup: "&lt;b&gt;literal&lt;/b&gt; 👋",
  })
})

test("malformed or styling markup stays readable and inline images use alternative text", () => {
  assert.deepEqual(notificationMarkup("<b>Broken <i>nesting</b>"), {
    plain: "Broken nesting",
    markup: "Broken nesting",
  })
  assert.deepEqual(
    notificationMarkup('<span size="100000">Big</span><img src="/tmp/image" alt=" diagram"/>'),
    {
      plain: "Big diagram",
      markup: "Big diagram",
    },
  )
  assert.deepEqual(notificationMarkup("A < B & unknown;"), {
    plain: "A < B & unknown;",
    markup: "A &lt; B &amp; unknown;",
  })
})

test("a card takes the colour of the app's icon, and a grey icon leaves the accent", () => {
  const picture = { color: "#e2323c", dark: "#c0508a" }
  assert.deepEqual(cardColors("#2f80ed", picture), { color: "#2f80ed", dark: "#2f80ed" })
  assert.equal(cardColors("#989898", picture), null)
  assert.deepEqual(cardColors(undefined, picture), picture)
})

test("the gap of a closed popup waits for the one that replaces it, and is gone at the end", () => {
  const room = (left) => slotFrame(1000, left, { pushing: true, closing: true }).room
  // Vesktop sends the next notification up to 85ms after it closes the old one.
  assert.equal(room(85), 1)
  assert.equal(room(leavingMs), 0)
})

test("a popup that is dismissed while it arrives never pushes the others further away", () => {
  let previous = slotFrame(60, 0, { pushing: true, closing: true }).room
  assert.ok(previous > 0 && previous < 1)
  for (let left = 10; left <= leavingMs; left += 10) {
    const { room } = slotFrame(60, left, { pushing: true, closing: true })
    assert.ok(room <= previous)
    previous = room
  }
})
