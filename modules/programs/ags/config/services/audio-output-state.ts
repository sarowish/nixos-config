const icons: [RegExp, string][] = [
  [/headset|hands-free/, "audio-headset-symbolic"],
  [/headphone/, "audio-headphones-symbolic"],
  [/hdmi|displayport|\btv\b/, "video-display-symbolic"],
]

/**
 * The icon for an audio output, from PipeWire's form factor of the device and the name of its
 * active port. Sound cards report no useful form factor, but their ports tell a monitor or
 * headphones from speakers.
 */
export function outputIcon(formFactor: string | null, port: string | null) {
  for (const source of [formFactor, port])
    for (const [pattern, icon] of icons) if (source && pattern.test(source)) return icon
  return "audio-speakers-symbolic"
}

type Output = {
  id: number
  description: string | null
  get_pw_property(name: string): string | null
}

/**
 * PipeWire's short name for an output, or its full description when it has no short name or
 * another output has the same one.
 */
export function outputName(output: Output, outputs: Output[]) {
  const nick = output.get_pw_property("node.nick")
  const shared = outputs.some(
    (other) => other.id !== output.id && other.get_pw_property("node.nick") === nick,
  )
  return (!shared && nick) || output.description || "Audio output"
}
