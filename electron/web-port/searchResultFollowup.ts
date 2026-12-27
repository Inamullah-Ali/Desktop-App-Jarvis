const resultNouns = /\b(?:websites?|web\s*sites?|websote|sites?|results?|links?)\b/i
const openIntents =
  /\b(?:open|visit|show|display|go\s+to|kholo|khol(?:o|na|do)?|dikha(?:o|na|do)?|dikhado)\b/i
const browserBackIntents =
  /\b(?:go\s+back|back\s+(?:kro|karo|kar\s+do|now|please)|return\s+to\s+(?:the\s+)?previous\s+page|go\s+to\s+(?:the\s+)?previous\s+page|previous\s+page\s+(?:par|pe)\s+jao|wapis\s+(?:jao|karo|kar\s+do)|wapas\s+(?:jao|karo|kar\s+do)|peechay\s+jao|pichhe\s+jao|pichla\s+page\s+(?:par|pe)?\s*(?:jao|kholo))\b/i

export function isBrowserBackRequest(request: string): boolean {
  return (
    !/\btabs?\b/i.test(request) &&
    (/^\s*back[!. ]*$/i.test(request) || browserBackIntents.test(request))
  )
}

const writtenPositions: Record<string, number> = {
  first: 1,
  '1st': 1,
  one: 1,
  ek: 1,
  pehla: 1,
  pehli: 1,
  pehlie: 1,
  pehle: 1,
  pahla: 1,
  pahli: 1,
  second: 2,
  '2nd': 2,
  two: 2,
  do: 2,
  doosra: 2,
  doosri: 2,
  dusra: 2,
  dusri: 2,
  teesra: 3,
  teesri: 3,
  third: 3,
  '3rd': 3,
  three: 3,
  teen: 3,
  fourth: 4,
  '4th': 4,
  four: 4,
  char: 4,
  chaar: 4,
  chautha: 4,
  chauthi: 4,
  fifth: 5,
  '5th': 5,
  five: 5,
  paanchvi: 5,
  panchvi: 5,
  paanchwa: 5,
  paanch: 5,
  panch: 5,
  sixth: 6,
  '6th': 6,
  six: 6,
  chhati: 6,
  seventh: 7,
  '7th': 7,
  seven: 7,
  satvi: 7,
  saat: 7,
  eighth: 8,
  '8th': 8,
  eight: 8,
  aathvi: 8,
  aath: 8,
  ninth: 9,
  '9th': 9,
  nine: 9,
  nauvi: 9,
  nau: 9,
  tenth: 10,
  '10th': 10,
  ten: 10,
  dasvi: 10,
  das: 10
}

export function requestedSearchResultPosition(request: string): number | null {
  if (!resultNouns.test(request) || !openIntents.test(request)) return null

  const ordinal = request.match(
    /\b(first|1st|one|ek|pehla|pehli|pehlie|pehle|pahla|pahli|second|2nd|two|do|doosra|doosri|dusra|dusri|third|3rd|three|teen|teesra|teesri|fourth|4th|four|char|chaar|chautha|chauthi|fifth|5th|five|paanchvi|panchvi|paanchwa|paanch|panch|sixth|6th|six|chhati|seventh|7th|seven|satvi|saat|eighth|8th|eight|aathvi|aath|ninth|9th|nine|nauvi|nau|tenth|10th|ten|dasvi|das)\b/i
  )
  if (ordinal) return writtenPositions[ordinal[1].toLowerCase()] ?? null

  const numericPosition =
    request.match(
      /\b(\d{1,2})(?:st|nd|rd|th)?\s*(?:number|no\.?|wali|website|web\s*site|websote|site|result|link)\b/i
    )?.[1] ??
    request.match(/\b(?:number|no\.?|#)\s*(\d{1,2})\b/i)?.[1] ??
    request.match(
      /\b(?:website|web\s*site|websote|site|result|link)\s*(?:number|no\.?|#)?\s*(\d{1,2})\b/i
    )?.[1]
  if (numericPosition) {
    const position = Number(numericPosition)
    return position > 0 ? position : null
  }

  return null
}

export function isSearchResultsUrl(value: string): boolean {
  try {
    const url = new URL(value)
    const hostname = url.hostname.toLowerCase()
    const pathname = url.pathname.toLowerCase()
    return (
      ((hostname === 'google.com' || /(?:^|\.)google\.[a-z.]+$/.test(hostname)) &&
        pathname === '/search') ||
      ((hostname === 'bing.com' || hostname.endsWith('.bing.com')) && pathname === '/search') ||
      ((hostname === 'duckduckgo.com' || hostname.endsWith('.duckduckgo.com')) &&
        (pathname === '/' || pathname === '/html')) ||
      (hostname === 'search.brave.com' && pathname === '/search') ||
      (hostname === 'search.yahoo.com' && pathname === '/search') ||
      ((hostname === 'ecosia.org' || hostname.endsWith('.ecosia.org')) &&
        pathname === '/search')
    )
  } catch {
    return false
  }
}

export function firstSearchResultRef(snapshot: string): string | null {
  const lines = snapshot.split(/\r?\n/)
  const containers = lines.flatMap((line, index) => {
    const match = line.match(/^(\s*)(main|region)\b(.*)$/i)
    if (!match) return []
    if (
      match[2].toLowerCase() === 'region' &&
      !/\b(?:search results|results)\b/i.test(match[3])
    ) {
      return []
    }
    return [{ index, indent: match[1].length }]
  })

  for (const container of containers) {
    for (let index = container.index + 1; index < lines.length; index += 1) {
      const line = lines[index]
      const indent = line.match(/^\s*/)?.[0].length ?? 0
      if (line.trim() && indent <= container.indent) break
      const link = line.match(/^\s*\[([a-z0-9_-]+)\]\s+link(?:\s|$)/i)
      if (link) return link[1]
    }
  }
  return null
}
