import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  firstSearchResultRef,
  isBrowserBackRequest,
  isSearchResultsUrl,
  requestedSearchResultPosition
} from './searchResultFollowup.ts'

test('recognizes ordinal and numbered result follow-ups in English and Roman Urdu', () => {
  assert.equal(requestedSearchResultPosition('open the first website'), 1)
  assert.equal(requestedSearchResultPosition('is me se pehlie websote open kro'), 1)
  assert.equal(requestedSearchResultPosition('open the fifth result'), 5)
  assert.equal(requestedSearchResultPosition('is ke 5 number wali website open kro'), 5)
  assert.equal(requestedSearchResultPosition('website number 5 dikhao'), 5)
  assert.equal(
    requestedSearchResultPosition('is ko scroll kro is ke 5 number wali website open kro'),
    5
  )
  assert.equal(requestedSearchResultPosition('ai per topic search kro'), null)
})

test('distinguishes browser history back from a previous-tab request', () => {
  assert.equal(isBrowserBackRequest('back kro'), true)
  assert.equal(isBrowserBackRequest('wapis jao'), true)
  assert.equal(isBrowserBackRequest('go back to the previous page'), true)
  assert.equal(isBrowserBackRequest('what does back mean?'), false)
  assert.equal(isBrowserBackRequest('go back to the previous tab'), false)
})

test('recognizes supported search-result pages without matching unrelated pages', () => {
  assert.equal(isSearchResultsUrl('https://www.google.com/search?q=AI'), true)
  assert.equal(isSearchResultsUrl('https://www.google.co.uk/search?q=AI'), true)
  assert.equal(isSearchResultsUrl('https://www.bing.com/search?q=AI'), true)
  assert.equal(isSearchResultsUrl('https://example.com/search?q=AI'), false)
  assert.equal(isSearchResultsUrl('not a URL'), false)
})

test('selects the first link inside the page main content, not a header link', () => {
  const snapshot = [
    'snapshot · tab 4 · rev 1 · 3 refs',
    'Google Search · https://www.google.com/search?q=AI · viewport 0–900',
    'banner',
    '  [a1] link "Google home"',
    'main',
    '  heading "Search results"',
    '  generic "Sponsored"',
    '    [a2] link "First result"',
    '    [a3] link "Second result"'
  ].join('\n')

  assert.equal(firstSearchResultRef(snapshot), 'a2')
  assert.equal(firstSearchResultRef('main\n  heading "No results"'), null)
})
