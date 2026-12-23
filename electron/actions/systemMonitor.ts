import { nowMillis } from '../../lib/date'
import si from 'systeminformation'
import { BrowserWindow, Notification } from 'electron'

// ── Configuration ──────────────────────────────────────────────────────────
const CHECK_INTERVAL_MS = 30_000      // 30 seconds
const CPU_THRESHOLD = 90              // 90%
const RAM_THRESHOLD = 90              // 90%
const RAM_RESET_THRESHOLD = 85        // Hysteresis prevents repeated alerts near the threshold.
const COOLDOWN_MS = 5 * 60 * 1000     // 5 minutes between alerts

// ── Cooldown tracking ──────────────────────────────────────────────────────
let lastCpuAlert = 0
let ramThresholdActive = false
let highRamHandler: ((value: number) => void) | null = null

// ── Alert sending ──────────────────────────────────────────────────────────
function sendCpuAlert(value: number): void {
  const now = nowMillis()
  if (now - lastCpuAlert < COOLDOWN_MS) return
  lastCpuAlert = now

  const title = '⚠️ High CPU Usage'
  const body = `CPU is at ${value.toFixed(1)}%. Consider closing some apps.`

  console.log(`[SystemMonitor] 🚨 ${title}: ${body}`)

  // 1. Windows notification
  try {
    if (Notification.isSupported()) {
      new Notification({
        title,
        body,
        urgency: 'critical',
      }).show()
    }
  } catch (e) {
    console.error('[SystemMonitor] Notification failed:', e)
  }

  // 2. UI message
  try {
    const windows = BrowserWindow.getAllWindows()
    for (const win of windows) {
      win.webContents.send('system:alert', {
        type: 'cpu',
        value,
        message: body,
      })
    }
  } catch (e) {
    console.error('[SystemMonitor] UI message failed:', e)
  }
}

export function setHighRamUsageHandler(handler: ((value: number) => void) | null): void {
  highRamHandler = handler
}

// ══════════════════════════════════════════════════════════════════════════
// MONITOR LOOP
// ══════════════════════════════════════════════════════════════════════════
let monitorTimer: NodeJS.Timeout | null = null
let isRunning = false

async function checkSystem(): Promise<void> {
  try {
    const [cpu, mem] = await Promise.all([
      si.currentLoad(),
      si.mem(),
    ])

    const cpuPct = cpu.currentLoad
    const ramPct = (mem.used / mem.total) * 100

    if (cpuPct >= CPU_THRESHOLD) {
      sendCpuAlert(cpuPct)
    }
    if (ramPct < RAM_RESET_THRESHOLD) {
      if (ramThresholdActive) highRamHandler?.(0)
      ramThresholdActive = false
    } else if (ramPct >= RAM_THRESHOLD && !ramThresholdActive) {
      ramThresholdActive = true
      console.log(`[SystemMonitor] RAM usage crossed ${RAM_THRESHOLD}% (${ramPct.toFixed(1)}%).`)
      try {
        highRamHandler?.(ramPct)
      } catch (error) {
        console.error('[SystemMonitor] Could not notify the awareness handler about high RAM:', error)
      }
    }
  } catch (e) {
    console.error('[SystemMonitor] Check failed:', e)
  }
}

// ── Start / Stop ───────────────────────────────────────────────────────────
export function startSystemMonitor(): void {
  if (isRunning) {
    console.log('[SystemMonitor] Already running')
    return
  }
  isRunning = true
  console.log(
    `[SystemMonitor] ✅ Started (interval: ${CHECK_INTERVAL_MS / 1000}s, ` +
    `CPU > ${CPU_THRESHOLD}%, RAM > ${RAM_THRESHOLD}%)`,
  )
  monitorTimer = setInterval(checkSystem, CHECK_INTERVAL_MS)
  // Pehla check foran
  checkSystem()
}

export function stopSystemMonitor(): void {
  if (monitorTimer) {
    clearInterval(monitorTimer)
    monitorTimer = null
  }
  isRunning = false
  console.log('[SystemMonitor] Stopped')
}

// ══════════════════════════════════════════════════════════════════════════
// TOOL DECLARATION — Status check on demand
// ══════════════════════════════════════════════════════════════════════════
export const SYSTEM_MONITOR_TOOL = {
  name: 'system_monitor',
  description:
    'Checks the current CPU and RAM usage and reports if anything is ' +
    'unusually high. Use when the user asks about system health, ' +
    'performance, or if the computer is running slowly.',
  parameters: {
    type: 'OBJECT',
    properties: {},
    required: [],
  },
}

export async function systemMonitorStatus(): Promise<string> {
  try {
    const [cpu, mem] = await Promise.all([
      si.currentLoad(),
      si.mem(),
    ])

    const cpuPct = cpu.currentLoad
    const ramPct = (mem.used / mem.total) * 100
    const ramUsed = (mem.used / 1024 / 1024 / 1024).toFixed(1)
    const ramTotal = (mem.total / 1024 / 1024 / 1024).toFixed(1)

    const cpuStatus = cpuPct > CPU_THRESHOLD ? '⚠️ HIGH' : '✅ OK'
    const ramStatus = ramPct > RAM_THRESHOLD ? '⚠️ HIGH' : '✅ OK'

    return (
      `System health:\n` +
      `  CPU: ${cpuPct.toFixed(1)}% ${cpuStatus}\n` +
      `  RAM: ${ramUsed} GB / ${ramTotal} GB (${ramPct.toFixed(1)}%) ${ramStatus}\n` +
      `  Thresholds: CPU ${CPU_THRESHOLD}%, RAM ${RAM_THRESHOLD}%\n` +
      `  Background monitoring: ${isRunning ? 'ACTIVE' : 'inactive'}`
    )
  } catch (e: any) {
    return `Could not read system health: ${e?.message || String(e)}`
  }
}