export const DARAZ_HOME_URL = 'https://www.daraz.pk/'

const DARAZ_DOMAINS = [
  'daraz.pk',
  'daraz.com.bd',
  'daraz.lk',
  'daraz.com.np',
  'daraz.com.mm',
  'daraz.com'
]

export function isDarazUrl(value: string): boolean {
  try {
    const hostname = new URL(value).hostname.toLocaleLowerCase()
    return DARAZ_DOMAINS.some(
      (domain) => hostname === domain || hostname.endsWith(`.${domain}`)
    )
  } catch {
    return false
  }
}

export function browserSnapshotUrl(snapshot: string): string | null {
  const lines = snapshot.split(/\r?\n/)
  const snapshotLine = lines.findIndex((line) => /^(?:snapshot|diff) · tab \d+/i.test(line))
  if (snapshotLine < 0) return null
  const header = lines
    .slice(snapshotLine + 1, snapshotLine + 5)
    .find((line) => /\s·\shttps?:\/\//i.test(line))
  const url = header?.split(' · ').find((part) => /^https?:\/\//i.test(part))
  if (!url) return null
  try {
    return new URL(url).href
  } catch {
    return null
  }
}

type DarazOrderNavigationDecision =
  | { type: 'allow'; url: string }
  | { type: 'redirect'; url: string }
  | { type: 'block' }

export function isDarazOrdersRequest(request: string): boolean {
  const orderIntent = /\b(?:orders?|purchases?|shipments?|deliveries?)\b/i.test(request)
  if (!orderIntent) return false

  if (/\b(?:amazon|ebay|walmart|etsy|flipkart|aliexpress|temu)\b/i.test(request)) {
    return false
  }

  const explicitUrls = request.match(/https?:\/\/\S+/gi) ?? []
  if (explicitUrls.some((value) => !isDarazUrl(value))) return false

  return true
}

function isDarazOrderIndexUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return (
      isDarazUrl(url.href) &&
      /^\/customer\/order\/index\/?$/i.test(url.pathname)
    )
  } catch {
    return false
  }
}

export function applyDarazOrderNavigationPolicy(
  request: string,
  targetUrl: string,
  isInitialOpen: boolean
): DarazOrderNavigationDecision {
  if (!isDarazOrdersRequest(request) || !isDarazOrderIndexUrl(targetUrl)) {
    return { type: 'allow', url: targetUrl }
  }
  if (!isInitialOpen) return { type: 'block' }

  try {
    return { type: 'redirect', url: `${new URL(targetUrl).origin}/` }
  } catch {
    return { type: 'redirect', url: DARAZ_HOME_URL }
  }
}
