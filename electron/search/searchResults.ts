export type SearchResult = {
  title: string
  url: string
  snippet?: string
}

export type PlaceDistanceQuery = {
  origin: string
  destination: string
}

export function parsePlaceDistanceQuery(query: string): PlaceDistanceQuery | null {
  const normalized = query.trim().replace(/[?.!]+$/, '').trim()
  const patterns = [
    /\bdistance\s+from\s+(.+?)\s+to\s+(.+?)(?:\s+(?:city|town|village))?$/i,
    /\bdistance\s+between\s+(.+?)\s+and\s+(.+?)(?:\s+(?:city|town|village))?$/i,
  ]
  for (const pattern of patterns) {
    const match = normalized.match(pattern)
    const origin = match?.[1]?.trim()
    const destination = match?.[2]?.trim()
    if (origin && destination) return { origin, destination }
  }
  return null
}

export function hasRouteDistance(snapshot: string): boolean {
  const lines = snapshot.split(/\r?\n/)
  const distancePattern = /\b\d+(?:[.,]\d+)?\s*(km|mi|miles?|m)\b/i
  const durationPattern = /\b\d+\s*(?:min(?:ute)?s?|h(?:ou)?rs?)\b/i

  return lines.some((line, index) => {
    const distance = line.match(distancePattern)
    if (!distance) return false
    const nearbyLines = lines.slice(Math.max(0, index - 6), index + 7).join(' ')
    if (!durationPattern.test(nearbyLines)) return false
    return distance[1].toLowerCase() !== 'm' || /\bvia\b|\broute\b|\bfastest\b|\bshortest\b/i.test(nearbyLines)
  })
}

export function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, number: string) => String.fromCharCode(Number(number)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
}

export function parseDuckDuckGoResults(html: string, count: number): SearchResult[] {
  const results: SearchResult[] = []
  const anchors = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi
  let currentResult: SearchResult | null = null
  let anchor: RegExpExecArray | null

  while ((anchor = anchors.exec(html)) !== null) {
    const attributes = anchor[1]
    const className = attributes.match(/\bclass\s*=\s*(["'])(.*?)\1/i)?.[2] ?? ''
    const classes = className.split(/\s+/)
    if (classes.includes('result__snippet')) {
      if (currentResult) {
        currentResult.snippet = decodeHtmlEntities(anchor[2].replace(/<[^>]*>/g, '')).trim()
      }
      continue
    }
    if (!classes.includes('result__a')) continue
    currentResult = null
    if (results.length >= count) continue

    const rawHref = attributes.match(/\bhref\s*=\s*(["'])(.*?)\1/i)?.[2]
    const title = decodeHtmlEntities(anchor[2].replace(/<[^>]*>/g, '')).trim()
    if (!rawHref || !title) continue

    try {
      const target = new URL(decodeHtmlEntities(rawHref), 'https://html.duckduckgo.com')
      const isDuckDuckGoHost = target.hostname === 'duckduckgo.com' || target.hostname.endsWith('.duckduckgo.com')
      const destination = isDuckDuckGoHost && target.pathname === '/l/'
        ? target.searchParams.get('uddg')
        : target.toString()
      if (!destination) continue

      const url = new URL(destination)
      const isDuckDuckGoDestination =
        url.hostname === 'duckduckgo.com' || url.hostname.endsWith('.duckduckgo.com')
      if ((url.protocol !== 'http:' && url.protocol !== 'https:') || isDuckDuckGoDestination) {
        continue
      }
      if (!results.some((result) => result.url === url.toString())) {
        currentResult = { title, url: url.toString() }
        results.push(currentResult)
      }
    } catch {
      continue
    }
  }

  return results
}
