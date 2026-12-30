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

export function requestsOrderData(request: string): boolean {
  return (
    /\b(?:all|every|list|details?|status|track(?:ing)?|show|tell|find|get|pull|fetch|retrieve|collect|extract|summari[sz]e|excel|spreadsheet|xlsx|workbook|export|download|new|recent|latest)\b/i.test(
      request
    ) ||
    /\b(?:sab|sare|saare|tamam|naye|nayi|batao|btao|dikhao)\b|\bnikal(?:o|na|(?:\s+(?:do|ke|kar|kr))?)\b/i.test(
      request
    )
  )
}

export function requestsOrderExtraction(request: string): boolean {
  return /\b(?:nikal(?:o|na|(?:\s+(?:do|ke|kar|kr))?)|extract|pull|fetch|retrieve|collect|get|find)\b/i.test(
    request
  )
}

export function requestsExcelExport(request: string): boolean {
  const mentionsWorkbook = /\b(?:excel|spreadsheet|xlsx|workbook)\b/i.test(request)
  const creationRequest =
    /\b(?:make|create|build|generate|save|export|download|bana|banao|bna|bnao)\b/i.test(
      request
    )
  return (
    /\b(?:export|download)\b/i.test(request) ||
    (mentionsWorkbook &&
      creationRequest &&
      !/\b(?:(?:ban|bna)\s+g(?:ai|ayi|aya|aye)|already\s+(?:saved|created|ready)|is\s+(?:it|the\s+file)\s+(?:ready|done|created))\b/i.test(
        request
      ))
  )
}

export function requestsDarazOrderSpreadsheet(request: string): boolean {
  return requestsExcelExport(request) || requestsOrderExtraction(request)
}

export function requestsWorkbookStatus(request: string): boolean {
  return (
    /\b(?:file|excel|spreadsheet|workbook)\b/i.test(request) &&
    /\b(?:ban\s+g(?:ai|ayi|aya|aye)|bna\s+g(?:ai|ayi|aya|aye)|already|created|saved|ready|done|complete)\b/i.test(
      request
    )
  )
}

export function isDarazOrdersPageUrl(value: string): boolean {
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
  if (!isDarazOrdersRequest(request) || !isDarazOrdersPageUrl(targetUrl)) {
    return { type: 'allow', url: targetUrl }
  }
  if (!isInitialOpen) return { type: 'block' }

  try {
    return { type: 'redirect', url: `${new URL(targetUrl).origin}/` }
  } catch {
    return { type: 'redirect', url: DARAZ_HOME_URL }
  }
}
