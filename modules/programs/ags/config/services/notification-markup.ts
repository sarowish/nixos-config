export function escapeMarkup(text: string) {
  return text.replace(
    /[&<>"']/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[character]!,
  )
}

function decodeEntities(text: string) {
  return text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (entity, name: string) => {
    if (!name.startsWith("#"))
      return { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[name.toLowerCase()] ?? entity
    const code = name[1].toLowerCase() === "x" ? parseInt(name.slice(2), 16) : Number(name.slice(1))
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
      ? String.fromCodePoint(code)
      : "�"
  })
}

// Notification markup is a small XML vocabulary, not arbitrary Pango styling.
// Produce balanced markup for Gtk.Label, keeping malformed input readable.
export function notificationMarkup(body: string) {
  const stack: string[] = []
  let markup = ""
  let plain = ""
  let invalid = false
  for (const token of body.match(/<[^>]*>|[^<]+|</g) ?? []) {
    if (!token.startsWith("<")) {
      const text = decodeEntities(token)
      plain += text
      markup += escapeMarkup(text)
      continue
    }
    const tag = token.match(/^<\s*(\/?)\s*(b|i|u|a)\b([^>]*)>$/i)
    if (tag) {
      const name = tag[2].toLowerCase()
      if (tag[1]) {
        if (tag[3].trim() || stack.pop() !== name) invalid = true
        markup += `</${name}>`
      } else if (name === "a") {
        const href = tag[3].match(/^\s+href\s*=\s*(?:"([^"]*)"|'([^']*)')\s*$/i)
        if (!href) invalid = true
        stack.push(name)
        markup += `<a href="${escapeMarkup(decodeEntities(href?.[1] ?? href?.[2] ?? ""))}">`
      } else {
        if (tag[3].trim()) invalid = true
        stack.push(name)
        markup += `<${name}>`
      }
    } else if (/^<img\b/i.test(token)) {
      const alt = token.match(/\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i)
      const text = decodeEntities(alt?.[1] ?? alt?.[2] ?? "")
      plain += text
      markup += escapeMarkup(text)
    } else if (!/^<\/?[a-z][^>]*>$/i.test(token)) {
      plain += token
      markup += escapeMarkup(token)
    }
  }
  return { plain, markup: invalid || stack.length ? escapeMarkup(plain) : markup }
}
