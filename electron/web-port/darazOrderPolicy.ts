export const DARAZ_HOME_URL = 'https://www.daraz.pk/'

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
  if (
    explicitUrls.some((value) => {
      try {
        return !/^(?:[\w-]+\.)*daraz\./i.test(new URL(value).hostname)
      } catch {
        return true
      }
    })
  ) {
    return false
  }

  return true
}

function isDarazOrderIndexUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return (
      /^(?:[\w-]+\.)*daraz\./i.test(url.hostname) &&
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
