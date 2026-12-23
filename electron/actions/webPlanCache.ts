import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { parseWebPlan, type WebPlanStep } from './webPlan.ts'

type CachedWebPlan = {
  steps: WebPlanStep[]
  savedAt: number
}

type WebPlanCache = Record<string, CachedWebPlan>

const MAX_CACHE_ENTRIES = 100
const MAX_CACHE_BYTES = 1_000_000

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function makeWebPlanCacheKey(urlValue: string, taskNameValue: string): string {
  let url: URL
  try {
    url = new URL(urlValue)
  } catch {
    throw new Error('Cannot cache a plan without a valid absolute URL.')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('Web plan cache keys require an HTTP(S) URL.')
  }

  const taskName = taskNameValue.trim().toLowerCase()
  if (!/^[a-z0-9][a-z0-9_-]{0,49}$/.test(taskName)) {
    throw new Error('task_name must be a short stable identifier such as get_orders.')
  }
  const domain = url.hostname.toLowerCase().replace(/^www\./, '')
  return `${domain}:${taskName}`
}

async function readCache(filePath: string): Promise<WebPlanCache> {
  let contents: string
  try {
    contents = await fs.readFile(filePath, 'utf8')
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') return {}
    throw error
  }
  if (Buffer.byteLength(contents, 'utf8') > MAX_CACHE_BYTES) {
    throw new Error('The saved web-plan cache exceeds its size limit and must be cleared manually.')
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(contents)
  } catch (error) {
    throw new Error(`The saved web-plan cache is invalid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!isRecord(parsed)) throw new Error('The saved web-plan cache must contain an object.')

  const cache: WebPlanCache = {}
  for (const [key, value] of Object.entries(parsed)) {
    if (!isRecord(value) || typeof value.savedAt !== 'number') {
      throw new Error(`The saved web-plan cache entry "${key}" is invalid.`)
    }
    cache[key] = { savedAt: value.savedAt, steps: parseWebPlan(value.steps) }
  }
  return cache
}

async function writeCache(filePath: string, cache: WebPlanCache): Promise<void> {
  const directory = path.dirname(filePath)
  await fs.mkdir(directory, { recursive: true })
  const entries = Object.entries(cache)
    .sort((left, right) => right[1].savedAt - left[1].savedAt)
    .slice(0, MAX_CACHE_ENTRIES)
  const temporaryPath = `${filePath}.${randomUUID()}.tmp`
  const contents = JSON.stringify(Object.fromEntries(entries), null, 2)
  if (Buffer.byteLength(contents, 'utf8') > MAX_CACHE_BYTES) {
    throw new Error('The web-plan cache would exceed its size limit.')
  }

  try {
    await fs.writeFile(temporaryPath, contents, { encoding: 'utf8', flag: 'wx' })
    await fs.rename(temporaryPath, filePath)
  } catch (error) {
    try {
      await fs.unlink(temporaryPath)
    } catch (cleanupError) {
      if (!isRecord(cleanupError) || cleanupError.code !== 'ENOENT') {
        console.error('[WebPlanCache] Could not remove temporary cache file:', cleanupError)
      }
    }
    throw error
  }
}

export async function getCachedWebPlan(
  filePath: string,
  key: string,
): Promise<CachedWebPlan | null> {
  const cache = await readCache(filePath)
  const entry = cache[key]
  return entry ? { ...entry, steps: [...entry.steps] } : null
}

export async function saveCachedWebPlan(
  filePath: string,
  key: string,
  steps: WebPlanStep[],
): Promise<void> {
  const cache = await readCache(filePath)
  cache[key] = { steps, savedAt: Date.now() }
  await writeCache(filePath, cache)
}

export async function removeCachedWebPlan(filePath: string, key: string): Promise<boolean> {
  const cache = await readCache(filePath)
  if (!Object.prototype.hasOwnProperty.call(cache, key)) return false
  delete cache[key]
  await writeCache(filePath, cache)
  return true
}

export type { CachedWebPlan }