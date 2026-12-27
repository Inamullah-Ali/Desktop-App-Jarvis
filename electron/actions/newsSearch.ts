import { nowMillis } from '../../lib/date'
import https from 'node:https'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { isIP } from 'node:net'
import { BrowserWindow, shell } from 'electron'
import { notifyDesktopDownload, type DesktopDownloadProgress } from '../core/pushNotifications'
import { getDenoExecutablePath, getFfmpegExecutablePath, getYtDlpExecutablePath } from '../core/pathManager'
import {
  decodeHtmlEntities,
  hasRouteDistance,
  parseDuckDuckGoResults,
  parsePlaceDistanceQuery,
  type SearchResult,
} from '../search/searchResults'
import { chromuxAutomation } from './chromux'

declare global {
  interface Window {
    __jarvisReportDownloadProgress?: (received: number, total: number) => Promise<void>
  }
}

function emitDownloadProgress(event: DesktopDownloadProgress): void {
  BrowserWindow.getAllWindows().forEach((window) => {
    window.webContents.send('download:progress', event)
  })
  void notifyDesktopDownload(event).catch((error: unknown) => {
    console.error('[Push] Could not send download notification:', error)
  })
}

// ══════════════════════════════════════════════════════════════════════════
// ✅ DOWNLOAD QUEUE SYSTEM (Max 5 Concurrent)
// ══════════════════════════════════════════════════════════════════════════
const downloadQueue: Array<{ id: string, url: string, audioOnly: boolean, isPlaylist: boolean, title: string }> = []
let activeDownloadsCount = 0
const MAX_CONCURRENT_DOWNLOADS = 5

async function processDownloadQueue() {
  if (activeDownloadsCount >= MAX_CONCURRENT_DOWNLOADS || downloadQueue.length === 0) return

  const item = downloadQueue.shift()
  if (!item) return

  activeDownloadsCount++
  console.log(`[Queue] Starting: ${item.title} (Active: ${activeDownloadsCount}, Left: ${downloadQueue.length})`)

  try {
    await executeDownload(item.id, item.url, item.audioOnly, item.isPlaylist, item.title)
  } catch (e) {
    console.error(`[Queue] Failed: ${item.title}`, e)
  } finally {
    activeDownloadsCount--
    // ✅ Jaise hi ek download khatam, agla shuru karo
    processDownloadQueue()
  }
}

// ── Helper: HTTP GET ───────────────────────────────────────────────────────
function httpGet(
  rawUrl: string,
  timeoutMs: number = 10_000,
  extraHeaders: Record<string, string> = {},
  redirects = 0,
): Promise<string> {
  const url = validatePublicHttpUrl(rawUrl)
  if (redirects > 5) return Promise.reject(new Error('The request exceeded the redirect limit.'))
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https:') ? https : http
    const headers = {
      'User-Agent': 'Jarvice Desktop',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9,ur;q=0.8',
      ...extraHeaders,
    }
    const req = lib.get(url, { timeout: timeoutMs, headers }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        const redirectUrl = res.headers.location.startsWith('http') ? res.headers.location : new URL(res.headers.location, url).toString()
        res.resume()
        httpGet(redirectUrl, timeoutMs, extraHeaders, redirects + 1).then(resolve, reject)
        return
      }
      let data = ''
      res.on('data', (chunk) => (data += chunk))
      res.on('end', () => resolve(data))
    })
    req.on('timeout', () => { req.destroy(); reject(new Error('Request timeout')) })
    req.on('error', (e) => reject(e))
  })
}

function validatePublicHttpUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl)
  if (
    (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')
    || parsed.username
    || parsed.password
  ) {
    throw new Error('Only public HTTP(S) URLs without embedded credentials are supported.')
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  const octets = isIP(host) === 4 ? host.split('.').map(Number) : null
  const privateIpv4 = octets !== null && (
    octets[0] === 0
    || octets[0] === 10
    || octets[0] === 127
    || (octets[0] === 169 && octets[1] === 254)
    || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31)
    || (octets[0] === 192 && octets[1] === 168)
  )
  if (
    host === 'localhost'
    || host.endsWith('.localhost')
    || host.endsWith('.local')
    || privateIpv4
    || (isIP(host) === 6 && (host === '::1' || host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')))
  ) {
    throw new Error('Local and private-network URLs are not supported.')
  }
  return parsed.toString()
}

function httpGetBuffer(
  rawUrl: string,
  timeoutMs: number,
  onProgress: (received: number, total: number) => void,
  redirects = 0,
): Promise<{ buffer: Buffer; contentType: string; total: number }> {
  const url = validatePublicHttpUrl(rawUrl)
  if (redirects > 5) return Promise.reject(new Error('The download exceeded the redirect limit.'))

  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https:') ? https : http
    const request = lib.get(url, {
      timeout: timeoutMs,
      headers: {
        'User-Agent': 'Jarvice Desktop',
        Accept: '*/*',
      },
    }, (response) => {
      const location = response.headers.location
      if (
        response.statusCode
        && response.statusCode >= 300
        && response.statusCode < 400
        && location
      ) {
        response.resume()
        const nextUrl = new URL(location, url).toString()
        httpGetBuffer(nextUrl, timeoutMs, onProgress, redirects + 1).then(resolve, reject)
        return
      }

      const status = response.statusCode ?? 0
      if (status < 200 || status >= 300) {
        response.resume()
        reject(new Error(`Download request failed with HTTP ${status}.`))
        return
      }

      const total = Number(response.headers['content-length']) || 0
      const chunks: Buffer[] = []
      let received = 0
      response.on('data', (chunk: Buffer | string) => {
        const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        received += data.length
        if (received > 250 * 1024 * 1024) {
          response.destroy(new Error('The requested file exceeds the 250 MB download limit.'))
          return
        }
        chunks.push(data)
        onProgress(received, total)
      })
      response.on('end', () => resolve({
        buffer: Buffer.concat(chunks),
        contentType: String(response.headers['content-type'] || ''),
        total: received,
      }))
      response.on('error', reject)
    })
    request.on('timeout', () => request.destroy(new Error('Download request timed out.')))
    request.on('error', reject)
  })
}

// ══════════════════════════════════════════════════════════════════════════
// TOOL 1: get_news
// ══════════════════════════════════════════════════════════════════════════
export const GET_NEWS_TOOL = {
  name: 'get_news',
  description: 'Use this tool whenever the user asks for current/latest news or headlines, including news about a specific topic. Do not use web_search or google_search for news. Leave query empty for general headlines.',
  parameters: {
    type: 'OBJECT',
    properties: {
      query: { type: 'STRING', description: 'Optional news topic or search phrase. Leave empty for top headlines.' },
      count: { type: 'NUMBER', description: 'Optional number of headlines to return, from 1 to 20.' },
    },
    required: [],
  },
}

export async function getNews(args: Record<string, any>): Promise<string> {
  const query = String(args?.query || '').trim()
  const count = Math.min(20, Math.max(1, Number(args?.count || 8)))
  const url = query ? `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-PK&gl=PK&ceid=PK:en` : `https://news.google.com/rss?hl=en-PK&gl=PK&ceid=PK:en`
  try {
    const xml = await httpGet(url, 12000)
    const items: any[] = []
    const itemRegex = /<item>([\s\S]*?)<\/item>/g
    let match
    while ((match = itemRegex.exec(xml)) !== null) {
      const itemXml = match[1]
      const titleMatch = itemXml.match(/<title>([\s\S]*?)<\/title>/)
      if (titleMatch) {
        const title = titleMatch[1].replace(/<!\[CDATA\[|\]\]>/g, '').trim()
        items.push({ title: decodeHtmlEntities(title) })
      }
    }
    if (items.length === 0) return `No news found for "${query || 'top stories'}".`
    const selected = items.slice(0, count)
    let out = query ? `Latest news for "${query}" (${selected.length}):\n` : `Top news headlines (${selected.length}):\n`
    selected.forEach((item, i) => { out += `\n${i + 1}. ${item.title}` })
    return out
  } catch (e: any) { return `Could not fetch news: ${e?.message || String(e)}` }
}

// ══════════════════════════════════════════════════════════════════════════
// CHROME HELPERS
// ══════════════════════════════════════════════════════════════════════════
const CHROME_PATHS = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
].filter(Boolean)

function findBrowserPath(): string | null {
  for (const p of CHROME_PATHS) if (p && fs.existsSync(p)) return p
  return null
}

async function openUrlInChrome(url: string): Promise<void> {
  const browserPath = findBrowserPath()
  if (!browserPath) {
    await shell.openExternal(url)
    return
  }

  const { spawn } = await import('node:child_process')
  const chrome = spawn(browserPath, [url], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  })
  await new Promise<void>((resolve, reject) => {
    chrome.once('spawn', resolve)
    chrome.once('error', reject)
  })
  chrome.unref()
}

// ══════════════════════════════════════════════════════════════════════════
// TOOL 2: google_search
// ══════════════════════════════════════════════════════════════════════════
export const GOOGLE_SEARCH_TOOL = {
  name: 'google_search',
  description: 'Searches Google and returns web results.',
  parameters: { type: 'OBJECT', properties: { query: { type: 'STRING' }, count: { type: 'NUMBER' } }, required: ['query'] },
}

export const DISTANCE_SEARCH_TOOL = {
  name: 'distance_search',
  description: 'Find the driving distance and travel time between two places using Google Maps. Use for place-to-place distance or route questions; do not estimate if Maps cannot resolve the route.',
  parameters: {
    type: 'OBJECT',
    properties: {
      origin: { type: 'STRING', description: 'Starting place or address.' },
      destination: { type: 'STRING', description: 'Destination place or address.' },
      travel_mode: {
        type: 'STRING',
        enum: ['driving', 'walking', 'bicycling', 'transit'],
        description: 'Route mode; defaults to driving.',
      },
    },
    required: ['origin', 'destination'],
  },
}

type DistanceTravelMode = 'driving' | 'walking' | 'bicycling' | 'transit'
const DISTANCE_SEARCH_SESSION = 'jarvis-distance-search'

function isDistanceTravelMode(value: unknown): value is DistanceTravelMode {
  return value === 'driving' || value === 'walking' || value === 'bicycling' || value === 'transit'
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function getChromuxSnapshot(result: string): { snapshot: string; error?: string } {
  try {
    const parsed: unknown = JSON.parse(result)
    if (isObjectRecord(parsed)) {
      const response = parsed
      const snapshot = typeof response.snapshot === 'string' ? response.snapshot : result
      if (response.status === 'page_error') {
        return {
          snapshot,
          error: typeof response.error === 'string' ? response.error : 'Google Maps reported a page error.',
        }
      }
      return { snapshot }
    }
  } catch {
    // Accessibility snapshots are plain text unless Chromux reports a page error.
  }
  return { snapshot: result }
}

export async function distanceSearch(args: Record<string, unknown>): Promise<string> {
  const origin = typeof args.origin === 'string' ? args.origin.trim() : ''
  const destination = typeof args.destination === 'string' ? args.destination.trim() : ''
  const requestedMode = args.travel_mode
  if (!origin || !destination) throw new Error('Both origin and destination are required for a route lookup.')
  if (origin.length > 300 || destination.length > 300) {
    throw new Error('Place names must be 300 characters or fewer.')
  }
  if (requestedMode !== undefined && !isDistanceTravelMode(requestedMode)) {
    throw new Error('travel_mode must be driving, walking, bicycling, or transit.')
  }
  const travelMode: DistanceTravelMode = requestedMode === undefined ? 'driving' : requestedMode

  const url = new URL('https://www.google.com/maps/dir/')
  url.searchParams.set('api', '1')
  url.searchParams.set('origin', origin)
  url.searchParams.set('destination', destination)
  url.searchParams.set('travelmode', travelMode)

  let snapshot = ''
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const output = await chromuxAutomation({
      action: attempt === 0 ? 'open' : 'snapshot',
      profile: 'jarvice',
      session: DISTANCE_SEARCH_SESSION,
      ...(attempt === 0 ? { url: url.toString() } : {}),
    })
    const parsed = getChromuxSnapshot(output)
    if (parsed.error) return `Google Maps could not load the route: ${parsed.error}`
    snapshot = parsed.snapshot
    if (hasRouteDistance(snapshot)) break
    if (attempt < 5) await new Promise((resolve) => setTimeout(resolve, 1500))
  }

  if (!hasRouteDistance(snapshot)) {
    return `Google Maps did not show a readable ${travelMode} route distance for "${origin}" to "${destination}". Do not guess the distance. Check whether either place name needs clarification. Page content:\n${snapshot.slice(0, 12_000)}`
  }
  return `Google Maps ${travelMode} directions for "${origin}" to "${destination}":\n${snapshot.slice(0, 12_000)}`
}

export async function googleSearch(args: Record<string, any>): Promise<string> {
  const query = String(args?.query || '').trim()
  if (!query) return 'No search query provided.'
  const distanceQuery = parsePlaceDistanceQuery(query)
  if (distanceQuery) return distanceSearch(distanceQuery)
  const count = Math.min(15, Math.max(1, Number(args?.count || 8)))
  const searchUrl = `https://www.google.com/search?q=${encodeURIComponent(query)}&hl=en&gl=pk&num=${count + 5}`
  let googleError = 'Google returned no readable search results.'
  try {
    await openUrlInChrome(searchUrl)
    const html = await httpGet(searchUrl, 15000)
    const results: SearchResult[] = []
    const headingPattern = /<h3\b[^>]*>([\s\S]*?)<\/h3>/gi
    let heading: RegExpExecArray | null
    while ((heading = headingPattern.exec(html)) !== null && results.length < count) {
      const headingStart = heading.index
      const anchorStart = html.lastIndexOf('<a', headingStart)
      const anchorEnd = html.indexOf('</a>', headingPattern.lastIndex)
      if (anchorStart < 0 || anchorEnd < 0) continue
      const anchor = html.slice(anchorStart, anchorEnd)
      const href = anchor.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1]
      const title = decodeHtmlEntities(heading[1].replace(/<[^>]*>/g, '')).trim()
      if (!href || !title) continue

      let url: string
      try {
        const parsed = new URL(decodeHtmlEntities(href), 'https://www.google.com')
        url = parsed.pathname === '/url'
          ? parsed.searchParams.get('q') || parsed.searchParams.get('url') || ''
          : parsed.toString()
      } catch {
        continue
      }
      if (!/^https?:\/\//i.test(url) || /(^|\.)google\.com$/i.test(new URL(url).hostname)) continue
      if (!results.some((result) => result.url === url)) results.push({ title, url })
    }

    if (results.length > 0) return formatSearchResults(query, results)
  } catch (error) {
    console.error('[googleSearch] Search failed:', error)
    googleError = error instanceof Error ? error.message : String(error)
  }

  try {
    const fallbackUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`
    const html = await httpGet(fallbackUrl, 15000, {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
    })
    const results = parseDuckDuckGoResults(html, count)
    if (results.length > 0) return formatSearchResults(query, results)
    return `Search returned no readable results. Google: ${googleError}; DuckDuckGo returned no results.`
  } catch (error) {
    const fallbackError = error instanceof Error ? error.message : String(error)
    console.error('[googleSearch] DuckDuckGo fallback failed:', error)
    return `Search failed. Google: ${googleError}; DuckDuckGo: ${fallbackError}`
  }
}

function formatSearchResults(query: string, results: SearchResult[]): string {
  return `Results for "${query}":\n` + results
    .map((result, index) =>
      `\n${index + 1}. ${result.title}\n   ${result.url}${result.snippet ? `\n   ${result.snippet}` : ''}`
    )
    .join('')
}

// ══════════════════════════════════════════════════════════════════════════
// ✅ TOOL 3: image_search
// ══════════════════════════════════════════════════════════════════════════
export const IMAGE_SEARCH_TOOL = {
  name: 'image_search',
  description: 'Use only to find and download images when download is true. For browsing/searching images, use the Jarvis Web Agent.',
  parameters: { type: 'OBJECT', properties: { query: { type: 'STRING' }, count: { type: 'NUMBER' }, download: { type: 'BOOLEAN' }, filename: { type: 'STRING' } }, required: ['query'] },
}

export async function imageSearch(args: Record<string, any>): Promise<string> {
  const query = String(args?.query || '').trim()
  if (!query) return 'No image search query provided.'
  const count = Math.min(15, Math.max(1, Number(args?.count || 8)))
  const shouldDownload = Boolean(args?.download)
  const filename = String(args?.filename || '').trim()

  try {
    const html = await httpGet(
      `https://www.bing.com/images/search?q=${encodeURIComponent(query)}`,
      20_000,
    )
    const imageUrls: string[] = []
    const seen = new Set<string>()
    const attributePattern = /\bm=(?:"([^"]+)"|'([^']+)')/g
    let match: RegExpExecArray | null
    while ((match = attributePattern.exec(html)) !== null && imageUrls.length < count) {
      const metadata = decodeHtmlEntities(match[1] || match[2] || '')
      try {
        const imageUrl = new URL(JSON.parse(metadata).murl)
        if (
          (imageUrl.protocol === 'https:' || imageUrl.protocol === 'http:')
          && !seen.has(imageUrl.href)
        ) {
          seen.add(imageUrl.href)
          imageUrls.push(imageUrl.href)
        }
      } catch {
        continue
      }
    }

    if (imageUrls.length === 0) return `No accessible image results found for "${query}".`
    if (shouldDownload) {
      return downloadFile({ url: imageUrls[0], filename: filename || `image_${nowMillis()}.jpg` })
    }
    return `Image results for "${query}":\n${imageUrls.map((url, index) => `\n${index + 1}. ${url}`).join('')}`
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return `Image search failed: ${message}`
  }
}

// ══════════════════════════════════════════════════════════════════════════
// ✅ TOOL 4: youtube_search — Play Video & Playlist Support
// ══════════════════════════════════════════════════════════════════════════
export const YOUTUBE_SEARCH_TOOL = {
  name: 'youtube_search',
  description: 'Use only to download YouTube media. For YouTube searches or playback, use the Jarvis Web Agent.',
  parameters: {
    type: 'OBJECT',
    properties: {
      query: { type: 'STRING' },
      count: { type: 'NUMBER' },
      download: { type: 'BOOLEAN' },
      audioOnly: { type: 'BOOLEAN' },
      isPlaylist: { type: 'BOOLEAN' },
      playVideo: { type: 'BOOLEAN', description: 'Set to true if user wants to play the video immediately.' }
    },
    required: ['query']
  },
}

type YouTubeResult = { title: string; url: string }

function extractYouTubeResults(html: string, isPlaylist: boolean, count: number): YouTubeResult[] {
  const marker = html.indexOf('ytInitialData')
  const start = marker >= 0 ? html.indexOf('{', marker) : -1
  if (start < 0) return []

  let depth = 0
  let inString = false
  let escaped = false
  let end = -1
  for (let index = start; index < html.length; index++) {
    const character = html[index]
    if (inString) {
      if (escaped) escaped = false
      else if (character === '\\') escaped = true
      else if (character === '"') inString = false
      continue
    }
    if (character === '"') inString = true
    else if (character === '{') depth++
    else if (character === '}' && --depth === 0) {
      end = index + 1
      break
    }
  }
  if (end < 0) return []

  const initialData: unknown = JSON.parse(html.slice(start, end))
  const results: YouTubeResult[] = []
  const visited = new Set<string>()
  const visit = (value: unknown): void => {
    if (results.length >= count || value === null || typeof value !== 'object') return
    if (Array.isArray(value)) {
      value.forEach(visit)
      return
    }

    const record = value as Record<string, unknown>
    const rendererKey = isPlaylist ? 'playlistRenderer' : 'videoRenderer'
    const renderer = record[rendererKey]
    if (renderer && typeof renderer === 'object' && !Array.isArray(renderer)) {
      const item = renderer as Record<string, unknown>
      const titleValue = item.title
      const titleRecord = titleValue && typeof titleValue === 'object'
        ? titleValue as Record<string, unknown>
        : {}
      const title = typeof titleRecord.simpleText === 'string'
        ? titleRecord.simpleText
        : Array.isArray(titleRecord.runs)
          ? titleRecord.runs
            .filter((run): run is Record<string, unknown> => run !== null && typeof run === 'object')
            .map((run) => typeof run.text === 'string' ? run.text : '')
            .join('')
          : ''
      const id = isPlaylist ? item.playlistId : item.videoId
      if (title && typeof id === 'string') {
        const url = isPlaylist
          ? `https://www.youtube.com/playlist?list=${encodeURIComponent(id)}`
          : `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`
        if (!visited.has(url)) {
          visited.add(url)
          results.push({ title: decodeHtmlEntities(title), url })
        }
      }
    }
    Object.values(record).forEach(visit)
  }
  visit(initialData)
  return results
}

export async function youtubeSearch(args: Record<string, any>): Promise<string> {
  const query = String(args?.query || '').trim()
  const count = Math.min(15, Math.max(1, Number(args?.count || 8)))
  const shouldDownload = Boolean(args?.download)
  const audioOnly = Boolean(args?.audioOnly)
  const isPlaylist = Boolean(args?.isPlaylist)
  const playVideo = Boolean(args?.playVideo)

  if (!query) return 'No YouTube search query provided.'
  const playlistFilter = isPlaylist ? '&sp=EgIQAw%3D%3D' : ''
  const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}${playlistFilter}`

  if (!shouldDownload && !playVideo) {
    await openUrlInChrome(searchUrl)
    return `YouTube search for "${query}" opened in Chrome.\n${searchUrl}`
  }

  try {
    const html = await httpGet(searchUrl, 20_000)
    const results = extractYouTubeResults(html, isPlaylist, count)
    if (results.length === 0) {
      await openUrlInChrome(searchUrl)
      return `YouTube did not return readable search results. The search page is open for manual review:\n${searchUrl}`
    }

    const first = results[0]
    if (playVideo) {
      await openUrlInChrome(first.url)
      return `Opened "${first.title}" in Chrome:\n${first.url}`
    }
    const downloadResult = await downloadMedia({
      url: first.url,
      audioOnly,
      isPlaylist,
    })
    return `${isPlaylist ? 'Playlist' : 'Video'} download requested for "${first.title}".\n${downloadResult}`
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return `YouTube search failed: ${message}`
  }
}

// ══════════════════════════════════════════════════════════════════════════
// ✅ TOOL 5: download_media
// ══════════════════════════════════════════════════════════════════════════
export const DOWNLOAD_MEDIA_TOOL = {
  name: 'download_media',
  description: 'Downloads video/audio from YouTube, Instagram, etc. using yt-dlp.',
  parameters: {
    type: 'OBJECT',
    properties: {
      url: { type: 'STRING' },
      audioOnly: { type: 'BOOLEAN', description: 'Extract audio and save as MP3' },
      isPlaylist: { type: 'BOOLEAN', description: 'Download the full playlist rather than one video' },
    },
    required: ['url'],
  },
}

export async function downloadMedia(args: Record<string, any>): Promise<string> {
  const url = String(args?.url || '').trim()
  const audioOnly = Boolean(args?.audioOnly)
  const isPlaylist = Boolean(args?.isPlaylist)
  
  if (!url) return 'No URL provided.'

  const downloadId = `dl_${nowMillis()}`
  
  // ✅ Queue mein add karein
  downloadQueue.push({ id: downloadId, url, audioOnly, isPlaylist, title: isPlaylist ? 'Playlist' : 'Video' })
  processDownloadQueue()
  
  return `✅ Download request queue mein add ho gayi hai. File Downloads folder mein save hogi.`
}

// ✅ Internal function jo asal download karta hai
async function executeDownload(downloadId: string, url: string, audioOnly: boolean, isPlaylist: boolean, title: string): Promise<void> {
  const downloadsDir = path.join(process.env.USERPROFILE || '', 'Downloads')
  const ytdlpPath = getYtDlpExecutablePath()
  const denoPath = getDenoExecutablePath()
  const ffmpegPath = getFfmpegExecutablePath()

  try {
    console.log(`[executeDownload] Downloading: ${url}`)
    
    emitDownloadProgress({
      id: downloadId,
      state: 'downloading',
      received: 0,
      total: 100,
      percent: 0,
      cancellable: false,
      title,
      type: audioOnly ? 'audio' : 'video',
    })

    const { YtDlp } = await import('@abdullah2993/ytdlp-nodejs')
    const ytdlp = new YtDlp({ binaryPath: ytdlpPath, ffmpegPath: ffmpegPath })

    const format = audioOnly ? 'ba/b' : 'bv*+ba/b'

    const output = await ytdlp.downloadAsync(url, {
      // ✅ ZABARDAST FIX: Har file ka naam unique banayein
      output: path.join(downloadsDir, '%(title)s_[%(id)s]_%(epoch)s.%(ext)s'),
      format: format,
      additionalOptions: [
        ...(isPlaylist ? ['--yes-playlist'] : []),
        '--js-runtimes', `deno:${denoPath}`,
        '--extractor-args', 'youtube:player_client=tv,mweb,web',
        '--newline',
        '--progress',
        '--progress-template', '{"percent":%(progress._percent_str)s,"speed":%(progress.speed)s,"total":%(progress.total_bytes)s,"downloaded":%(progress.downloaded_bytes)s}',
        
        // ✅ AUDIO FIX: -x lazmi hai, aur force-overwrites bhi
        ...(audioOnly ? [
          '-x', 
          '--audio-format', 'mp3', 
          '--audio-quality', '0',
          '--force-overwrites'
        ] : []),
      ],
      onProgress: (progress: any) => {
        try {
          let data: any = {};
          if (typeof progress === 'string') {
            try { data = JSON.parse(progress); } catch { data = {}; }
          } else {
            data = progress || {};
          }

          const totalBytes = Number(data.total) || Number(data.total_bytes) || 0;
          const receivedBytes = Number(data.downloaded) || Number(data.downloaded_bytes) || 0;
          const speedBytes = Number(data.speed) || 0;

          let percent = 0;
          if (totalBytes > 0 && receivedBytes > 0) {
            percent = (receivedBytes / totalBytes) * 100;
          }

          const totalMB = totalBytes > 0 ? (totalBytes / 1024 / 1024).toFixed(1) : '?'
          const receivedMB = receivedBytes > 0 ? (receivedBytes / 1024 / 1024).toFixed(1) : '0.0'
          const speedMB = speedBytes > 0 ? (speedBytes / 1024 / 1024).toFixed(2) : null

          if (percent === 0 && !speedMB) return;

          emitDownloadProgress({
            id: downloadId,
            state: 'downloading',
            received: receivedBytes,
            total: totalBytes,
            percent: Math.round(percent),
            cancellable: false,
            totalMB,
            receivedMB,
            speedMB,
            title,
            type: audioOnly ? 'audio' : 'video',
          })
        } catch (error) {
          console.error('[executeDownload] Could not process download progress:', error)
        }
      },
    })

    const fileName = output ? path.basename(output) : 'File'
    
    emitDownloadProgress({
      id: downloadId,
      state: 'complete',
      received: 100,
      total: 100,
      percent: 100,
      cancellable: false,
      path: fileName,
      title,
      type: audioOnly ? 'audio' : 'video',
      timestamp: nowMillis(),
    })

  } catch (e: any) {
    console.error('[executeDownload] Error:', e)
    emitDownloadProgress({
      id: downloadId,
      state: 'error',
      received: 0,
      total: 0,
      error: e.message?.slice(0, 100),
      title,
      type: audioOnly ? 'audio' : 'video',
    })
  }
}

// ══════════════════════════════════════════════════════════════════════════
// ✅ TOOL 6: download_file
// ══════════════════════════════════════════════════════════════════════════
export const DOWNLOAD_FILE_TOOL = {
  name: 'download_file',
  description: 'Downloads a direct image/file URL. Optionally provide a custom filename.',
  parameters: { type: 'OBJECT', properties: { url: { type: 'STRING' }, filename: { type: 'STRING' } }, required: ['url'] },
}

function getHtmlAttribute(tag: string, name: string): string {
  const match = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'))
  return decodeHtmlEntities(match?.[1] ?? match?.[2] ?? match?.[3] ?? '')
}

function findImageUrlInHtml(html: string, pageUrl: string): string | null {
  const metaTags = html.match(/<meta\b[^>]*>/gi) ?? []
  for (const tag of metaTags) {
    const property = getHtmlAttribute(tag, 'property') || getHtmlAttribute(tag, 'name')
    if (property.toLowerCase() !== 'og:image') continue
    const content = getHtmlAttribute(tag, 'content')
    if (content) return new URL(content, pageUrl).toString()
  }

  const imageTags = html.match(/<img\b[^>]*>/gi) ?? []
  for (const tag of imageTags) {
    const source = getHtmlAttribute(tag, 'src')
    if (source && /^https?:\/\//i.test(source)) return source
  }
  return null
}

function getSafeDownloadFilename(input: string): string {
  const safeName = input
    .replace(/[<>:"/\\|?*]/g, '_')
    .split('')
    .map((character) => character.charCodeAt(0) < 32 ? '_' : character)
    .join('')
  const baseName = path.basename(safeName).trim()
  return baseName.replace(/[. ]+$/g, '') || `download_${nowMillis()}`
}

function reserveDownloadPath(downloadsDir: string, fileName: string): string {
  const parsed = path.parse(fileName)
  for (let suffix = 0; suffix < 100; suffix++) {
    const candidate = path.join(
      downloadsDir,
      `${parsed.name}${suffix === 0 ? '' : `_${suffix}`}${parsed.ext}`,
    )
    try {
      const descriptor = fs.openSync(candidate, 'wx')
      fs.closeSync(descriptor)
      return candidate
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'EEXIST') {
        continue
      }
      throw error
    }
  }
  throw new Error('Could not reserve a unique download filename.')
}

export async function downloadFile(args: Record<string, any>): Promise<string> {
  const url = String(args?.url || '').trim()
  if (!url) return 'No URL provided.'

  const rawFilename = typeof args.filename === 'string' ? args.filename.trim() : ''
  const requestedFilename = rawFilename ? getSafeDownloadFilename(rawFilename) : ''
  const downloadsDir = path.join(
    process.env.USERPROFILE || process.env.HOME || process.cwd(),
    'Downloads',
  )
  const downloadId = `file_${nowMillis()}`
  const title = requestedFilename || 'File download'

  try {
    const safeUrl = validatePublicHttpUrl(url)
    const isDirectImage = /\.(jpg|jpeg|png|gif|webp|bmp|avif)(?:[?#]|$)/i.test(safeUrl)
    let finalImageUrl = url

    if (!isDirectImage) {
      const html = await httpGet(safeUrl, 20_000)
      const foundImg = findImageUrlInHtml(html, safeUrl)
      if (foundImg) finalImageUrl = foundImg
    }

    fs.mkdirSync(downloadsDir, { recursive: true })
    emitDownloadProgress({
      id: downloadId,
      state: 'downloading',
      received: 0,
      percent: 0,
      cancellable: false,
      title,
      type: 'file',
    })
    let lastReportedPercent = -5
    let lastReportedBytes = 0
    const result = await httpGetBuffer(finalImageUrl, 30_000, (received, total) => {
      const percent = total > 0 ? Math.round((received / total) * 100) : undefined
      if (percent !== undefined && percent < lastReportedPercent + 5 && percent < 100) return
      if (percent === undefined && received - lastReportedBytes < 1024 * 1024) return
      if (percent !== undefined) lastReportedPercent = percent
      lastReportedBytes = received
      emitDownloadProgress({
        id: downloadId,
        state: 'downloading',
        received,
        total,
        percent,
        cancellable: false,
        title,
        type: 'file',
      })
    })

    const mimeType = result.contentType.split(';')[0].toLowerCase()
    if (mimeType === 'text/html' || mimeType === 'application/json') {
      throw new Error('The URL returned a webpage rather than a downloadable file.')
    }
    const extensionByMimeType: Record<string, string> = {
      'image/jpeg': 'jpg',
      'image/png': 'png',
      'image/gif': 'gif',
      'image/webp': 'webp',
      'image/avif': 'avif',
      'application/pdf': 'pdf',
    }
    const contentTypeExtension = extensionByMimeType[mimeType] || ''
    const urlExtension = path.extname(new URL(finalImageUrl).pathname).slice(1)
    const extension = (contentTypeExtension || urlExtension || 'bin').toLowerCase()
    const baseName = requestedFilename
      ? path.parse(requestedFilename).name
      : `download_${nowMillis()}`
    const requestedExtension = requestedFilename ? path.extname(requestedFilename).slice(1) : ''
    const finalFilename = `${baseName}.${requestedExtension || extension}`
    const savePath = reserveDownloadPath(downloadsDir, finalFilename)
    try {
      fs.writeFileSync(savePath, result.buffer)
    } catch (error) {
      try {
        fs.unlinkSync(savePath)
      } catch (cleanupError) {
        console.error('[downloadFile] Could not remove the incomplete download:', cleanupError)
      }
      throw error
    }
    const savedFilename = path.basename(savePath)

    emitDownloadProgress({
      id: downloadId,
      state: 'complete',
      received: result.total,
      total: result.total,
      percent: 100,
      cancellable: false,
      path: savedFilename,
      title,
      type: 'file',
      timestamp: nowMillis(),
    })
    return `File downloaded to ${savePath}.`
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error)
    console.error('[downloadFile] Download failed:', error)
    emitDownloadProgress({
      id: downloadId,
      state: 'error',
      received: 0,
      error: message,
      title,
      type: 'file',
    })
    return `Download failed: ${message}`
  }
}

// ══════════════════════════════════════════════════════════════════════════
// TOOL 7: web_search
// ══════════════════════════════════════════════════════════════════════════
export const WEB_SEARCH_TOOL = {
  name: 'web_search',
  description: 'For definitions and facts.',
  parameters: { type: 'OBJECT', properties: { query: { type: 'STRING' } }, required: ['query'] },
}

export async function webSearch(args: Record<string, any>): Promise<string> {
  return googleSearch({ query: args?.query, count: 8 })
}

// ══════════════════════════════════════════════════════════════════════════
// TOOL 8: assisted Daraz product search
// ══════════════════════════════════════════════════════════════════════════
export const SHOPPING_SEARCH_TOOL = {
  name: 'shopping_search',
  description: 'Opens a Daraz product search in an isolated Chromux background tab and returns its accessibility snapshot. Stop if Daraz asks for login or shows a security block.',
  parameters: {
    type: 'OBJECT',
    properties: {
      query: { type: 'STRING', description: 'Product search query (e.g. "wireless mouse")' },
      count: { type: 'NUMBER', description: 'Number of products to return (default: 5, max: 10)' },
    },
    required: ['query'],
  },
}

export async function shoppingSearch(args: Record<string, any>): Promise<string> {
  const query = String(args?.query || '').trim()
  if (!query) return 'No search query provided.'
  const count = Math.min(10, Math.max(1, Number(args?.count || 5)))

  try {
    const url = `https://www.daraz.pk/catalog/?q=${encodeURIComponent(query)}`
    const snapshot = await chromuxAutomation({
      action: 'open',
      session: 'agent-daraz-search',
      url,
    })
    return `Daraz search opened in a background Chromux tab. Review up to ${count} visible results from this snapshot; stop if a security block appears:\n${snapshot}`
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return `Shopping search could not be opened: ${message}`
  }
}
