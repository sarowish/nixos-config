import { createBinding, createComputed } from "ags"
import type Wp from "gi://AstalWp?version=0.1"
import { outputIcon, outputName } from "./audio-output-state"

/** The icon for an output, which changes with the port that it plays through. */
export function iconOf(output: Wp.Endpoint) {
  return createBinding(
    output,
    "route",
  )((route) => outputIcon(output.device?.form_factor ?? null, route?.name ?? null))
}

/** The name and the icon of the output that the sound goes to, or null without one. */
export function createCurrentOutput(audio: Wp.Audio) {
  const speakers = createBinding(audio, "speakers")
  const id = createBinding(audio.default_speaker, "id")
  return createComputed(() => {
    const outputs = speakers() ?? []
    // The default speaker stands for whichever output is current, and lacks its properties.
    const output = outputs.find((candidate) => candidate.id === id())
    return output ? { name: outputName(output, outputs), icon: iconOf(output)() } : null
  })
}
