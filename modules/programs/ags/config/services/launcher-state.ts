export type AppEntry = {
  id: string
  name: string
  subtitle: string
  genericName: string
  comment: string
  keywords: string[]
  executable: string
  exec: string
  icon: string
  desktopPath: string
  path: string
  terminal: boolean
}

export type LaunchHistoryEntry = {
  count: number
  lastUsed: number
}

export type LaunchHistory = Record<string, LaunchHistoryEntry>

export type FuzzyResult = {
  score: number
  indices: number[]
}

export type LauncherMatch = {
  app: AppEntry
  score: number
  nameIndices: number[]
  subtitleIndices: number[]
}

const HALF_LIFE_MS = 14 * 24 * 60 * 60 * 1000
const PRUNE_THRESHOLD = 0.01

// fzf v2 Smith-Waterman-inspired scoring constants
const SCORE_MATCH = 16
const SCORE_GAP_START = -3
const SCORE_GAP_EXTENSION = -1
const BONUS_START = 10
const BONUS_BOUNDARY = 8
const BONUS_CAMEL = 7
const BONUS_CONSECUTIVE = 4
const BONUS_FIRST_CHAR_MULTIPLIER = 2

const FIELD_WEIGHT_NAME = 120
const FIELD_WEIGHT_NAME_PREFIX = 40
const FIELD_WEIGHT_SUBTITLE = 40
const FIELD_WEIGHT_SECONDARY = 32
const FIELD_WEIGHT_KEYWORD = 24
const FIELD_WEIGHT_EXECUTABLE = 20

const WORD_BOUNDARIES = new Set([" ", "\t", "-", "_", "/", ".", ":", "(", "["])

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim()
}

export function appSubtitle(name: string, comment: string, genericName: string): string {
  const cleanName = normalizeWhitespace(name).toLowerCase()
  const cleanComment = normalizeWhitespace(comment)
  if (cleanComment && cleanComment.toLowerCase() !== cleanName) return cleanComment
  const cleanGeneric = normalizeWhitespace(genericName)
  if (cleanGeneric && cleanGeneric.toLowerCase() !== cleanName) return cleanGeneric
  return ""
}

export function executableBasename(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return ""
  const slash = trimmed.lastIndexOf("/")
  return slash >= 0 ? trimmed.slice(slash + 1) : trimmed
}

type FoldedChar = {
  char: string
  start: number
  end: number
  upper: boolean
}

function foldChars(text: string): FoldedChar[] {
  const out: FoldedChar[] = []
  let index = 0
  while (index < text.length) {
    const code = text.codePointAt(index)!
    const width = code > 0xffff ? 2 : 1
    const raw = text.slice(index, index + width)
    const lower = raw.toLowerCase()
    const upper = raw !== lower && raw === raw.toUpperCase()
    // Keep one entry per folded character mapped back to the original UTF-16 span.
    let offset = 0
    while (offset < lower.length) {
      const lowerCode = lower.codePointAt(offset)!
      const lowerWidth = lowerCode > 0xffff ? 2 : 1
      out.push({
        char: lower.slice(offset, offset + lowerWidth),
        start: index,
        end: index + width,
        upper,
      })
      offset += lowerWidth
    }
    index += width
  }
  return out
}

function positionBonus(chars: FoldedChar[], index: number): number {
  if (index === 0) return BONUS_START
  const prev = chars[index - 1]
  const curr = chars[index]
  if (WORD_BOUNDARIES.has(prev.char)) return BONUS_BOUNDARY
  if (!prev.upper && curr.upper) return BONUS_CAMEL
  return 0
}

/**
 * Case-insensitive affine-gap fuzzy subsequence scorer modeled after fzf v2.
 * Returns null if `pattern` is not a subsequence of `text`, otherwise returns
 * the optimal score and sorted unique UTF-16 character offsets into `text`.
 */
export function fuzzyMatch(pattern: string, text: string): FuzzyResult | null {
  const query = foldChars(pattern)
  const m = query.length
  if (m === 0) return { score: 0, indices: [] }

  const target = foldChars(text)
  const n = target.length
  if (n < m) return null

  // Fast O(n) subsequence check before running DP.
  let qi = 0
  for (let tj = 0; tj < n && qi < m; tj++) {
    if (target[tj].char === query[qi].char) qi++
  }
  if (qi < m) return null

  const bonuses = new Int16Array(n)
  for (let j = 0; j < n; j++) bonuses[j] = positionBonus(target, j)

  const NEG_INF = -1e9
  // M[i * n + j]: best score matching query[0..i] ending at target[j].
  const M = new Float64Array(m * n)
  const runBonus = new Int16Array(m * n)
  const prevIndex = new Int32Array(m * n)
  M.fill(NEG_INF)
  prevIndex.fill(-1)

  for (let j = 0; j < n; j++) {
    if (target[j].char === query[0].char) {
      const b = bonuses[j]
      M[j] = SCORE_MATCH + b * BONUS_FIRST_CHAR_MULTIPLIER
      runBonus[j] = b
    }
  }

  for (let i = 1; i < m; i++) {
    const row = i * n
    const prevRow = (i - 1) * n
    let bestGapScore = NEG_INF
    let bestGapIndex = -1

    for (let j = i; j < n; j++) {
      // Extend an existing gap or open a new gap after target[j - 1].
      if (bestGapScore > NEG_INF) bestGapScore += SCORE_GAP_EXTENSION
      const fromPrev = M[prevRow + j - 1]
      if (fromPrev > NEG_INF) {
        const opened = fromPrev + SCORE_GAP_START
        if (opened >= bestGapScore) {
          bestGapScore = opened
          bestGapIndex = j - 1
        }
      }

      if (target[j].char !== query[i].char) continue

      let score = NEG_INF
      let parent = -1
      let activeBonus = bonuses[j]

      // Option 1: consecutive match directly after target[j - 1].
      if (fromPrev > NEG_INF) {
        const inherited = Math.max(BONUS_CONSECUTIVE, runBonus[prevRow + j - 1], bonuses[j])
        const consecutiveScore = fromPrev + SCORE_MATCH + inherited
        score = consecutiveScore
        parent = j - 1
        activeBonus = inherited
      }

      // Option 2: match after a gap from the best earlier position (< j - 1).
      // Subtract SCORE_GAP_START already included for the gap; bestGapIndex === j - 1
      // is consecutive and already covered by Option 1, so only use gaps with index < j - 1.
      if (bestGapIndex >= 0 && bestGapIndex < j - 1) {
        const gapMatchScore = bestGapScore + SCORE_MATCH + bonuses[j]
        if (gapMatchScore > score) {
          score = gapMatchScore
          parent = bestGapIndex
          activeBonus = bonuses[j]
        }
      }

      M[row + j] = score
      prevIndex[row + j] = parent
      runBonus[row + j] = activeBonus
    }
  }

  // Pick best end position on the final row (slight preference for earlier end on ties).
  const lastRow = (m - 1) * n
  let bestScore = NEG_INF
  let bestEnd = -1
  for (let j = m - 1; j < n; j++) {
    if (M[lastRow + j] > bestScore) {
      bestScore = M[lastRow + j]
      bestEnd = j
    }
  }
  if (bestEnd < 0 || bestScore <= NEG_INF / 2) return null

  const matched = new Int32Array(m)
  let cursor = bestEnd
  for (let i = m - 1; i >= 0; i--) {
    matched[i] = cursor
    cursor = prevIndex[i * n + cursor]
  }

  // Map folded character indices back to unique sorted UTF-16 code unit indices.
  const indices: number[] = []
  let lastAdded = -1
  for (let i = 0; i < m; i++) {
    const span = target[matched[i]]
    for (let pos = span.start; pos < span.end; pos++) {
      if (pos > lastAdded) {
        indices.push(pos)
        lastAdded = pos
      }
    }
  }

  // Slight length tiebreaker so tighter matches outrank long strings with the same match.
  const lengthPenalty = (n - m) * 0.05
  return { score: bestScore - lengthPenalty, indices }
}

function mergeIndices(a: number[], b: number[]): number[] {
  if (a.length === 0) return b
  if (b.length === 0) return a
  return [...new Set([...a, ...b])].sort((x, y) => x - y)
}

export function frecencyScore(entry: LaunchHistoryEntry | undefined, now: number): number {
  if (!entry || !Number.isFinite(entry.count) || entry.count <= 0) return 0
  if (!Number.isFinite(entry.lastUsed)) return 0
  const elapsed = Math.max(0, now - entry.lastUsed)
  return entry.count * 0.5 ** (elapsed / HALF_LIFE_MS)
}

export function parseLaunchHistory(raw: unknown): LaunchHistory {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {}
  const record = raw as Record<string, unknown>
  const source =
    record.entries && typeof record.entries === "object" && !Array.isArray(record.entries)
      ? (record.entries as Record<string, unknown>)
      : record
  const result: LaunchHistory = {}
  for (const [id, value] of Object.entries(source)) {
    if (!id || !value || typeof value !== "object" || Array.isArray(value)) continue
    const entry = value as Record<string, unknown>
    const count = entry.count
    const lastUsed = entry.lastUsed
    if (
      typeof count === "number" &&
      Number.isFinite(count) &&
      count > 0 &&
      typeof lastUsed === "number" &&
      Number.isFinite(lastUsed) &&
      lastUsed >= 0
    ) {
      result[id] = { count, lastUsed }
    }
  }
  return result
}

export function recordLaunch(history: LaunchHistory, id: string, now: number): LaunchHistory {
  const next: LaunchHistory = {}
  for (const [key, entry] of Object.entries(history)) {
    if (key === id) continue
    if (frecencyScore(entry, now) >= PRUNE_THRESHOLD) next[key] = entry
  }
  const previous = frecencyScore(history[id], now)
  next[id] = { count: previous + 1, lastUsed: now }
  return next
}

export function serializeLaunchHistory(history: LaunchHistory): string {
  return JSON.stringify({ version: 1, entries: history }, null, 2)
}

function compareNames(a: AppEntry, b: AppEntry): number {
  const byName = a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
  return byName !== 0 ? byName : a.id.localeCompare(b.id)
}

export function rankApplications(
  apps: readonly AppEntry[],
  query: string,
  history: LaunchHistory,
  now: number,
): LauncherMatch[] {
  const tokens = query.trim().split(/\s+/).filter(Boolean)

  if (tokens.length === 0) {
    return apps
      .map((app) => ({
        app,
        score: frecencyScore(history[app.id], now),
        nameIndices: [] as number[],
        subtitleIndices: [] as number[],
      }))
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score
        return compareNames(a.app, b.app)
      })
  }

  const results: LauncherMatch[] = []
  for (const app of apps) {
    let totalScore = 0
    let nameIndices: number[] = []
    let subtitleIndices: number[] = []
    let matchedAll = true

    for (const token of tokens) {
      let bestTokenScore = -Infinity
      let matchedField: "name" | "subtitle" | "other" = "other"
      let tokenNameIndices: number[] = []
      let tokenSubtitleIndices: number[] = []

      const nameHit = fuzzyMatch(token, app.name)
      if (nameHit) {
        const prefixBonus = app.name.toLowerCase().startsWith(token.toLowerCase())
          ? FIELD_WEIGHT_NAME_PREFIX
          : 0
        const score = nameHit.score + FIELD_WEIGHT_NAME + prefixBonus
        if (score > bestTokenScore) {
          bestTokenScore = score
          matchedField = "name"
          tokenNameIndices = nameHit.indices
        }
      }

      if (app.subtitle) {
        const subHit = fuzzyMatch(token, app.subtitle)
        if (subHit) {
          const score = subHit.score + FIELD_WEIGHT_SUBTITLE
          if (score > bestTokenScore) {
            bestTokenScore = score
            matchedField = "subtitle"
            tokenSubtitleIndices = subHit.indices
          }
        }
      }

      for (const secondary of [app.comment, app.genericName]) {
        if (!secondary || secondary === app.subtitle) continue
        const hit = fuzzyMatch(token, secondary)
        if (hit) {
          const score = hit.score + FIELD_WEIGHT_SECONDARY
          if (score > bestTokenScore) {
            bestTokenScore = score
            matchedField = "other"
          }
        }
      }

      for (const keyword of app.keywords) {
        const hit = fuzzyMatch(token, keyword)
        if (hit) {
          const score = hit.score + FIELD_WEIGHT_KEYWORD
          if (score > bestTokenScore) {
            bestTokenScore = score
            matchedField = "other"
          }
        }
      }

      if (app.executable) {
        const hit = fuzzyMatch(token, app.executable)
        if (hit) {
          const score = hit.score + FIELD_WEIGHT_EXECUTABLE
          if (score > bestTokenScore) {
            bestTokenScore = score
            matchedField = "other"
          }
        }
      }

      if (bestTokenScore === -Infinity) {
        matchedAll = false
        break
      }

      totalScore += bestTokenScore
      if (matchedField === "name") nameIndices = mergeIndices(nameIndices, tokenNameIndices)
      else if (matchedField === "subtitle")
        subtitleIndices = mergeIndices(subtitleIndices, tokenSubtitleIndices)
    }

    if (!matchedAll) continue

    const frecency = frecencyScore(history[app.id], now)
    const frecencyBoost = frecency > 0 ? Math.min(28, Math.log2(1 + frecency) * 10) : 0
    results.push({
      app,
      score: totalScore + frecencyBoost,
      nameIndices,
      subtitleIndices,
    })
  }

  return results.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    return compareNames(a.app, b.app)
  })
}

export function escapePangoMarkup(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
}

// Only set foreground color (never font-affecting attributes like weight):
// Pango splits shaping runs at font attribute boundaries even when the weight
// matches, which breaks kerning (e.g. "to" in "Vesktop" / "btop") and shifts
// following glyphs as the user types.
export function highlightMarkup(text: string, indices: readonly number[], color: string): string {
  if (!text) return ""
  if (indices.length === 0) return escapePangoMarkup(text)

  const highlighted = new Set(indices)
  let out = ""
  let runStart = 0
  let inHighlight = highlighted.has(0)

  const flush = (end: number) => {
    if (end <= runStart) return
    const chunk = escapePangoMarkup(text.slice(runStart, end))
    out += inHighlight ? `<span foreground="${color}">${chunk}</span>` : chunk
  }

  for (let i = 1; i < text.length; i++) {
    const curr = highlighted.has(i)
    if (curr !== inHighlight) {
      flush(i)
      runStart = i
      inHighlight = curr
    }
  }
  flush(text.length)
  return out
}

export function extractAccentColor(css: string, fallback = "#fb817a"): string {
  let color = fallback
  for (const match of css.matchAll(/@define-color\s+accent\s+(#[\da-f]{6})\s*;/gi)) {
    color = match[1]
  }
  return color
}

const REMOVED_FIELD_CODES = new Set(["f", "F", "u", "U", "d", "D", "n", "N", "v", "m"])

/**
 * Expands Desktop Entry `Exec=` field codes on pre-parsed argv tokens (from
 * `GLib.shell_parse_argv`) when launching with no file or URL arguments.
 */
export function expandDesktopExec(
  tokens: readonly string[],
  context: { name: string; icon?: string; desktopPath?: string },
): string[] {
  const expanded: string[] = []

  for (const token of tokens) {
    if (token === "%i") {
      if (context.icon) expanded.push("--icon", context.icon)
      continue
    }
    if (token.length === 2 && token[0] === "%" && REMOVED_FIELD_CODES.has(token[1])) {
      continue
    }

    let out = ""
    let changed = false
    for (let i = 0; i < token.length; i++) {
      if (token[i] === "%" && i + 1 < token.length) {
        const code = token[i + 1]
        if (code === "%") {
          out += "%"
          changed = true
          i++
          continue
        }
        if (code === "c") {
          out += context.name
          changed = true
          i++
          continue
        }
        if (code === "k") {
          out += context.desktopPath ?? ""
          changed = true
          i++
          continue
        }
        if (REMOVED_FIELD_CODES.has(code) || code === "i") {
          changed = true
          i++
          continue
        }
      }
      out += token[i]
    }

    if (out.length > 0 || !changed) expanded.push(out)
  }

  return expanded
}

export function sanitizeUnitSegment(id: string): string {
  const base = id.replace(/\.desktop$/i, "")
  const cleaned = base
    .replace(/[^A-Za-z0-9:_.-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
  return cleaned || "app"
}

export function buildLaunchCommand({
  id,
  name,
  argv,
  path,
  terminal,
  activationToken,
  suffix,
}: {
  id: string
  name: string
  argv: readonly string[]
  path?: string
  terminal?: boolean
  activationToken?: string | null
  suffix: string
}): string[] {
  const unitName = `app-ags-${sanitizeUnitSegment(id)}-${suffix}.service`
  const command = [
    "systemd-run",
    "--user",
    "--no-block",
    "--collect",
    "--slice=app.slice",
    `--unit=${unitName}`,
    `--description=${name || id}`,
  ]
  if (path) command.push(`--working-directory=${path}`)
  if (activationToken) command.push(`--setenv=XDG_ACTIVATION_TOKEN=${activationToken}`)
  command.push("--")
  if (terminal) command.push("foot", "--")
  command.push(...argv)
  return command
}

/** What links a desktop entry to its windows. */
export interface AppIdentity {
  id: string
  /** The entry's `StartupWMClass`, or "". */
  windowClass: string
  executable: string
  /** Whether the launcher lists the entry. */
  shown: boolean
}

/**
 * The ids of the listed entries that have a window. A window belongs to the entry that its app id
 * names. Some apps name a hidden entry, such as T3 Code. Those windows belong to the listed entries
 * that start the same program.
 */
export function openEntryIds(
  apps: readonly AppIdentity[],
  windowAppIds: readonly string[],
): Set<string> {
  const open = new Set<string>()
  for (const appId of new Set(windowAppIds.map((id) => id.toLowerCase()).filter(Boolean))) {
    const named = apps.filter(
      ({ id, windowClass }) =>
        id.toLowerCase() === `${appId}.desktop` || windowClass.toLowerCase() === appId,
    )
    const executables = named.map(({ executable }) => executable).filter(Boolean)
    const listed = named.some(({ shown }) => shown)
      ? named
      : apps.filter(({ executable }) => executables.includes(executable))
    for (const { id, shown } of listed) if (shown) open.add(id)
  }
  return open
}

export function stepSelection(current: number, delta: number, count: number): number {
  if (count <= 0) return -1
  if (current < 0 || current >= count) return delta >= 0 ? 0 : count - 1
  return (((current + delta) % count) + count) % count
}

export function pageSelection(current: number, delta: number, count: number): number {
  if (count <= 0) return -1
  const base = current < 0 ? 0 : current
  return Math.max(0, Math.min(count - 1, base + delta))
}

const WORD_CHAR = /[\p{L}\p{N}_]/u
const SPACE_CHAR = /\s/u

/**
 * Returns the `[start, end)` Unicode character range (matching `Gtk.Editable`
 * offsets) to delete for a backward word kill (`Ctrl+W`) at `cursor`.
 */
export function deleteWordBackRange(text: string, cursor: number): [number, number] {
  const chars = Array.from(text)
  const end = Math.max(0, Math.min(chars.length, Math.trunc(cursor)))
  let start = end
  while (start > 0 && SPACE_CHAR.test(chars[start - 1])) start--
  if (start > 0) {
    const isWord = WORD_CHAR.test(chars[start - 1])
    while (
      start > 0 &&
      !SPACE_CHAR.test(chars[start - 1]) &&
      WORD_CHAR.test(chars[start - 1]) === isWord
    ) {
      start--
    }
  }
  return [start, end]
}
