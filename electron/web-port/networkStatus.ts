import { net } from 'electron'
import { networkStats } from 'systeminformation'
import type { InternetStatus } from '../../src/shared/internet'

const CONNECTIVITY_URL = 'https://www.google.com/generate_204'
const CONNECTIVITY_REFRESH_INTERVAL_MS = 15_000

let lastConnectivityCheckAt = 0
let connected: boolean | null = null
let activeCheck: Promise<InternetStatus> | null = null

export function checkInternetStatus(forceConnectivityCheck = false): Promise<InternetStatus> {
  if (activeCheck) return activeCheck
  const check = performInternetCheck(forceConnectivityCheck)
  activeCheck = check
  void check.then(
    () => {
      activeCheck = null
    },
    () => {
      activeCheck = null
    }
  )
  return check
}

async function performInternetCheck(forceConnectivityCheck: boolean): Promise<InternetStatus> {
  if (
    connected === null ||
    forceConnectivityCheck ||
    Date.now() - lastConnectivityCheckAt >= CONNECTIVITY_REFRESH_INTERVAL_MS
  ) {
    lastConnectivityCheckAt = Date.now()
    try {
      const response = await net.fetch(CONNECTIVITY_URL, {
        signal: AbortSignal.timeout(5_000),
        cache: 'no-store'
      })
      if (response.status !== 204) throw new Error('Internet connectivity check failed.')
      connected = true
    } catch {
      connected = false
    }
  }

  if (!connected) {
    return {
      connected: false,
      downloadSpeedMbps: null,
      uploadSpeedMbps: null,
      checkedAt: Date.now()
    }
  }

  let downloadSpeedMbps: number | null = null
  let uploadSpeedMbps: number | null = null
  try {
    const [stats] = await networkStats()
    if (stats?.rx_sec !== null && stats?.rx_sec !== undefined && stats.rx_sec >= 0) {
      downloadSpeedMbps = Math.round((stats.rx_sec * 8) / 100_000) / 10
    }
    if (stats?.tx_sec !== null && stats?.tx_sec !== undefined && stats.tx_sec >= 0) {
      uploadSpeedMbps = Math.round((stats.tx_sec * 8) / 100_000) / 10
    }
  } catch (error) {
    console.error('Failed to read live network traffic.', error)
  }

  return {
    connected: true,
    downloadSpeedMbps,
    uploadSpeedMbps,
    checkedAt: Date.now()
  }
}
