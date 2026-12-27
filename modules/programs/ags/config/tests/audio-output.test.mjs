import assert from "node:assert/strict"
import test from "node:test"
import { outputIcon, outputName } from "../services/audio-output-state.ts"

test("an audio output shows what the sound comes out of", () => {
  // A graphics card is a sound card too, so only the port tells that this is a monitor.
  assert.equal(outputIcon(null, "hdmi-output-0"), "video-display-symbolic")
  assert.equal(outputIcon("internal", "analog-output-headphones"), "audio-headphones-symbolic")
  assert.equal(outputIcon("internal", "analog-output-lineout"), "audio-speakers-symbolic")
  // The device itself knows better than a generic port name.
  assert.equal(outputIcon("headset", "headphone-output"), "audio-headset-symbolic")
  // Virtual outputs have neither.
  assert.equal(outputIcon(null, null), "audio-speakers-symbolic")
})

test("an audio output has its short name unless that is missing or not unique", () => {
  const output = (id, nick, description) => ({ id, description, get_pw_property: () => nick })
  const analog = output(1, "ALC892 Analog", "Starship HD Audio Controller Analog Stereo")
  const left = output(2, "DELL U2720Q", "Monitor (HDMI 1)")
  const right = output(3, "DELL U2720Q", "Monitor (HDMI 2)")
  const effects = output(4, null, "Equalizer")
  const outputs = [analog, left, right, effects]
  assert.equal(outputName(analog, outputs), "ALC892 Analog")
  assert.equal(outputName(right, outputs), "Monitor (HDMI 2)")
  assert.equal(outputName(effects, outputs), "Equalizer")
})
