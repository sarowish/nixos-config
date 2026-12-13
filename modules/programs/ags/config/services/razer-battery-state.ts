export const pollIntervalMs = 60_000
export const hotplugRetryDelaysMs = [2_000, 3_000, 5_000] as const
export const wakeSettleDelayMs = 300
export const staleExpiryMs = 30 * 60_000
export const lowBatteryThreshold = 15

export type RazerBatterySample = {
  serial: string
  name: string
  deviceType: string
  battery: number
  charging: boolean
}

export type RazerBatteryDevice = {
  serial: string
  name: string
  deviceType: string
  percentage: number
  charging: boolean
  stale: boolean
  updatedAt: number
}

const wiredSuffix = /\s*\(Wired\)$/i
const wirelessSuffix = /\s*\((?:Wireless|Bluetooth|Dongle)\)$/i

// Material Design stepped battery icons (0% to 100% in 10% increments).
const dischargingIcons = ["󰂎", "󰁺", "󰁻", "󰁼", "󰁽", "󰁾", "󰁿", "󰂀", "󰂁", "󰂂", "󰁹"] as const
const chargingIcons = ["󰢟", "󰢜", "󰂆", "󰂇", "󰂈", "󰢝", "󰂉", "󰢞", "󰂊", "󰂋", "󰂅"] as const

export function isReadableBattery(battery: number, charging: boolean): boolean {
  if (!Number.isFinite(battery)) return false
  if (battery > 0) return true
  return battery === 0 && charging
}

function clampPercentage(battery: number): number {
  return Math.max(0, Math.min(100, Math.round(battery)))
}

function wiredBaseName(name: string): string | null {
  return wiredSuffix.test(name) ? name.replace(wiredSuffix, "").trim().toLowerCase() : null
}

function wirelessBaseName(name: string): string | null {
  return wirelessSuffix.test(name) ? name.replace(wirelessSuffix, "").trim().toLowerCase() : null
}

export function formatVidPid(vidPid: readonly number[]): string | null {
  if (vidPid.length < 2) return null
  const [vid, pid] = vidPid
  if (!Number.isInteger(vid) || !Number.isInteger(pid) || vid < 0 || pid < 0) return null
  return `${vid.toString(16).padStart(4, "0")}:${pid.toString(16).padStart(4, "0")}`.toUpperCase()
}

export function isLowBattery(device: Pick<RazerBatteryDevice, "percentage" | "charging">): boolean {
  return !device.charging && device.percentage <= lowBatteryThreshold
}

export function batteryIcon(percentage: number, charging: boolean): string {
  const index = Math.max(0, Math.min(10, Math.round(percentage / 10)))
  return charging ? chargingIcons[index] : dischargingIcons[index]
}

export function reconcileRazerDevices(
  previous: readonly RazerBatteryDevice[],
  samples: readonly RazerBatterySample[],
  now: number,
): { devices: RazerBatteryDevice[]; hasUnreadable: boolean; unreadableSerials: string[] } {
  const previousBySerial = new Map(previous.map((device) => [device.serial, device]))
  const sampleSerials = new Set(samples.map((sample) => sample.serial))
  const removedWiredByBase = new Map<string, RazerBatteryDevice>()
  const activeWiredBases = new Set<string>()

  for (const device of previous) {
    if (sampleSerials.has(device.serial)) continue
    if (now - device.updatedAt >= staleExpiryMs) continue
    const base = wiredBaseName(device.name)
    if (base) removedWiredByBase.set(base, device)
  }

  for (const sample of samples) {
    if (!isReadableBattery(sample.battery, sample.charging)) continue
    const base = wiredBaseName(sample.name)
    if (base) activeWiredBases.add(base)
  }

  const devices: RazerBatteryDevice[] = []
  const unreadableSerials: string[] = []

  for (const sample of samples) {
    if (isReadableBattery(sample.battery, sample.charging)) {
      devices.push({
        serial: sample.serial,
        name: sample.name,
        deviceType: sample.deviceType,
        percentage: clampPercentage(sample.battery),
        charging: sample.charging,
        stale: false,
        updatedAt: now,
      })
      continue
    }

    const wirelessBase = wirelessBaseName(sample.name)
    if (wirelessBase && activeWiredBases.has(wirelessBase)) continue

    unreadableSerials.push(sample.serial)

    let seed = previousBySerial.get(sample.serial)
    if (!seed && wirelessBase) {
      seed = removedWiredByBase.get(wirelessBase)
      if (seed) removedWiredByBase.delete(wirelessBase)
    }
    if (!seed || now - seed.updatedAt >= staleExpiryMs) continue

    devices.push({
      serial: sample.serial,
      name: sample.name,
      deviceType: sample.deviceType,
      percentage: seed.percentage,
      charging: false,
      stale: true,
      updatedAt: seed.updatedAt,
    })
  }

  devices.sort((a, b) => a.name.localeCompare(b.name) || a.serial.localeCompare(b.serial))
  return { devices, hasUnreadable: unreadableSerials.length > 0, unreadableSerials }
}
