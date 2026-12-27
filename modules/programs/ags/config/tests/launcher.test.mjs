import assert from "node:assert/strict"
import test from "node:test"
import {
  appSubtitle,
  buildLaunchCommand,
  deleteWordBackRange,
  expandDesktopExec,
  extractAccentColor,
  frecencyScore,
  fuzzyMatch,
  highlightMarkup,
  openEntryIds,
  pageSelection,
  parseLaunchHistory,
  rankApplications,
  recordLaunch,
  serializeLaunchHistory,
  stepSelection,
} from "../services/launcher-state.ts"

const sampleApps = [
  {
    id: "librewolf.desktop",
    name: "LibreWolf",
    subtitle: "Web Browser",
    genericName: "Web Browser",
    comment: "Web Browser",
    keywords: ["internet", "firefox", "privacy"],
    executable: "librewolf",
    exec: "librewolf %u",
    icon: "librewolf",
    desktopPath: "/run/current-system/sw/share/applications/librewolf.desktop",
    path: "",
    terminal: false,
  },
  {
    id: "wallpapers.desktop",
    name: "Change wallpaper",
    subtitle: "Browse wallpapers and preview accent colors",
    genericName: "",
    comment: "Browse wallpapers and preview accent colors",
    keywords: ["theme", "background"],
    executable: "ags",
    exec: "ags request wallpaper",
    icon: "preferences-desktop-wallpaper",
    desktopPath: "/home/chels/.local/share/applications/wallpapers.desktop",
    path: "",
    terminal: false,
  },
  {
    id: "foot.desktop",
    name: "Foot",
    subtitle: "Wayland terminal emulator",
    genericName: "Terminal",
    comment: "Wayland terminal emulator",
    keywords: ["shell", "console"],
    executable: "foot",
    exec: "foot",
    icon: "foot",
    desktopPath: "/run/current-system/sw/share/applications/foot.desktop",
    path: "",
    terminal: false,
  },
  {
    id: "vesktop.desktop",
    name: "Vesktop",
    subtitle: "",
    genericName: "",
    comment: "",
    keywords: ["discord", "chat"],
    executable: "vesktop",
    exec: "vesktop %U",
    icon: "vesktop",
    desktopPath: "/run/current-system/sw/share/applications/vesktop.desktop",
    path: "",
    terminal: false,
  },
]

test("appSubtitle prefers comment, falls back to generic name, and drops duplicates of the name", () => {
  assert.equal(
    appSubtitle("Foot", "Wayland\nterminal  emulator", "Terminal"),
    "Wayland terminal emulator",
  )
  assert.equal(appSubtitle("LibreWolf", "", "Web Browser"), "Web Browser")
  assert.equal(appSubtitle("Vesktop", "Vesktop", "vesktop"), "")
})

test("fuzzyMatch rewards prefixes and word/camelCase boundaries over scattered gaps", () => {
  const camel = fuzzyMatch("lw", "LibreWolf")
  const scattered = fuzzyMatch("lw", "A long wall")
  assert.ok(camel && scattered)
  assert.deepEqual(camel.indices, [0, 5])
  assert.ok(camel.score > scattered.score)

  const prefix = fuzzyMatch("foot", "Foot")
  const mid = fuzzyMatch("foot", "Barefoot")
  assert.ok(prefix && mid)
  assert.ok(prefix.score > mid.score)

  assert.equal(fuzzyMatch("xyz", "LibreWolf"), null)
})

test("fuzzyMatch preserves valid UTF-16 highlight offsets when case folding expands characters", () => {
  // Turkish dotted capital 'İ' (1 UTF-16 unit) lowercases to 'i' + combining dot (2 units).
  const hit = fuzzyMatch("im", "İstanbul Map")
  assert.ok(hit)
  assert.deepEqual(hit.indices, [0, 9])
  assert.equal(
    highlightMarkup("İstanbul Map", hit.indices, "#d3d372"),
    '<span foreground="#d3d372">İ</span>stanbul <span foreground="#d3d372">M</span>ap',
  )
})

test("highlightMarkup escapes XML entities, merges contiguous matches, and avoids font attributes that break kerning", () => {
  assert.equal(
    highlightMarkup("Q&A <Tool>", [0, 1, 2], "#d3d372"),
    '<span foreground="#d3d372">Q&amp;A</span> &lt;Tool&gt;',
  )
  assert.equal(highlightMarkup("Plain & Simple", [], "#d3d372"), "Plain &amp; Simple")
})

test("rankApplications sorts by frecency then name on empty query and highlights matched fields", () => {
  const now = 1_700_000_000_000
  const history = recordLaunch(recordLaunch({}, "vesktop.desktop", now - 1000), "foot.desktop", now)

  const empty = rankApplications(sampleApps, "", history, now)
  assert.deepEqual(
    empty.map((item) => item.app.id),
    ["foot.desktop", "vesktop.desktop", "wallpapers.desktop", "librewolf.desktop"],
  )

  const br = rankApplications(sampleApps, "br", {}, now)
  assert.deepEqual(
    br.map((item) => item.app.id),
    ["librewolf.desktop", "wallpapers.desktop"],
  )
  // Name match highlights only the name, not noisily duplicating in the subtitle.
  assert.deepEqual(br[0].nameIndices, [2, 3])
  assert.deepEqual(br[0].subtitleIndices, [])
  // Subtitle-only match highlights inside the subtitle.
  assert.deepEqual(br[1].nameIndices, [])
  assert.deepEqual(br[1].subtitleIndices, [0, 1])

  // Multi-token query matches across name + keywords/subtitle.
  const multi = rankApplications(sampleApps, "wall accent", {}, now)
  assert.deepEqual(
    multi.map((item) => item.app.id),
    ["wallpapers.desktop"],
  )
  assert.ok(multi[0].nameIndices.length === 4)
  assert.ok(multi[0].subtitleIndices.length === 6)

  // Keyword match surfaces apps whose name does not contain the query.
  const kw = rankApplications(sampleApps, "discord", {}, now)
  assert.deepEqual(
    kw.map((item) => item.app.id),
    ["vesktop.desktop"],
  )
})

test("frecency decays with a 14-day half-life and recovers cleanly from malformed state", () => {
  const day = 24 * 60 * 60 * 1000
  const start = 1_700_000_000_000
  const once = recordLaunch({}, "foot.desktop", start)
  assert.equal(frecencyScore(once["foot.desktop"], start), 1)
  assert.ok(Math.abs(frecencyScore(once["foot.desktop"], start + 14 * day) - 0.5) < 1e-9)

  // Recording a stale entry prunes decayed ancient entries while keeping active ones.
  const muchLater = recordLaunch(once, "vesktop.desktop", start + 120 * day)
  assert.equal("foot.desktop" in muchLater, false)
  assert.equal(muchLater["vesktop.desktop"].count, 1)

  const roundTripped = parseLaunchHistory(JSON.parse(serializeLaunchHistory(muchLater)))
  assert.deepEqual(roundTripped, muchLater)

  const messy = parseLaunchHistory({
    entries: {
      "good.desktop": { count: 3, lastUsed: start },
      "zero.desktop": { count: 0, lastUsed: start },
      "bad.desktop": { count: "3", lastUsed: start },
      "nan.desktop": { count: Number.NaN, lastUsed: start },
    },
  })
  assert.deepEqual(messy, { "good.desktop": { count: 3, lastUsed: start } })
  assert.deepEqual(parseLaunchHistory("corrupt"), {})
})

test("expandDesktopExec strips file/URL codes, expands %c/%k/%i, and preserves literal %%", () => {
  assert.deepEqual(
    expandDesktopExec(["librewolf", "%u", "--name=%c", "--desktop=%k", "%i", "%%u"], {
      name: "LibreWolf",
      icon: "librewolf",
      desktopPath: "/usr/share/applications/librewolf.desktop",
    }),
    [
      "librewolf",
      "--name=LibreWolf",
      "--desktop=/usr/share/applications/librewolf.desktop",
      "--icon",
      "librewolf",
      "%u",
    ],
  )
  assert.deepEqual(expandDesktopExec(["app", "%F", "%i"], { name: "App", icon: "" }), ["app"])
})

test("buildLaunchCommand creates a transient app.slice service with optional path, token, and foot wrapper", () => {
  assert.deepEqual(
    buildLaunchCommand({
      id: "org.example.App Name.desktop",
      name: "Example App",
      argv: ["example", "--flag"],
      path: "/tmp/work",
      terminal: true,
      activationToken: "tok-123",
      suffix: "ab12cd",
    }),
    [
      "systemd-run",
      "--user",
      "--no-block",
      "--collect",
      "--slice=app.slice",
      "--unit=app-ags-org.example.App-Name-ab12cd.service",
      "--description=Example App",
      "--working-directory=/tmp/work",
      "--setenv=XDG_ACTIVATION_TOKEN=tok-123",
      "--",
      "foot",
      "--",
      "example",
      "--flag",
    ],
  )
})

test("openEntryIds links windows to the entries that they belong to", () => {
  const app = (id, executable, { windowClass = "", shown = true } = {}) => ({
    id,
    windowClass,
    executable,
    shown,
  })
  const apps = [
    app("foot.desktop", "foot"),
    // Starts the same program as Foot, but Foot's windows name Foot itself.
    app("foot-server.desktop", "foot"),
    app("org.openrgb.OpenRGB.desktop", "openrgb", { windowClass: "openrgb" }),
    app("vesktop.desktop", "vesktop", { windowClass: "Vesktop" }),
    app("t3code.desktop", "t3code-desktop", { windowClass: "t3code" }),
    app("com.t3tools.T3Code.desktop", "t3code-desktop", { shown: false }),
    app("broken.desktop", ""),
    app("hidden.desktop", "", { shown: false }),
  ]
  const open = (...windows) => [...openEntryIds(apps, windows)]

  assert.deepEqual(open("foot", "foot"), ["foot.desktop"])
  assert.deepEqual(open("OpenRGB"), ["org.openrgb.OpenRGB.desktop"])
  assert.deepEqual(open("vesktop"), ["vesktop.desktop"])
  assert.deepEqual(open("com.t3tools.T3Code"), ["t3code.desktop"])
  // An empty app id or executable links nothing.
  assert.deepEqual(open("", "hidden", "unknown"), [])
})

test("extractAccentColor reads the last @define-color accent declaration", () => {
  assert.equal(
    extractAccentColor("@define-color accent #fb817a;\n@define-color accent #d3d372;"),
    "#d3d372",
  )
  assert.equal(extractAccentColor("body { color: white; }", "#123456"), "#123456")
})

test("stepSelection wraps around while pageSelection clamps to list ends", () => {
  assert.equal(stepSelection(0, -1, 5), 4)
  assert.equal(stepSelection(4, 1, 5), 0)
  assert.equal(stepSelection(-1, 1, 5), 0)
  assert.equal(stepSelection(0, 1, 0), -1)

  assert.equal(pageSelection(1, -5, 10), 0)
  assert.equal(pageSelection(7, 5, 10), 9)
  assert.equal(pageSelection(0, 5, 0), -1)
})

test("deleteWordBackRange removes trailing whitespace and the previous word or punctuation run", () => {
  assert.deepEqual(deleteWordBackRange("change wallpaper  ", 18), [7, 18])
  assert.deepEqual(deleteWordBackRange("foo/bar", 7), [4, 7])
  assert.deepEqual(deleteWordBackRange("foo/bar", 4), [3, 4])
  assert.deepEqual(deleteWordBackRange("hello world", 5), [0, 5])
  assert.deepEqual(deleteWordBackRange("hello", 0), [0, 0])
  // Uses Unicode character offsets (Gtk.Editable), not UTF-16 code units.
  assert.deepEqual(deleteWordBackRange("🔥 fox", 5), [2, 5])
})
