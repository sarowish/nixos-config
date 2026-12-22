import assert from "node:assert/strict"
import test from "node:test"
import { outputIcon } from "../side-panel/output-icon.ts"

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
