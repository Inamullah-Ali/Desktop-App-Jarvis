import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  hasRouteDistance,
  parseDuckDuckGoResults,
  parsePlaceDistanceQuery,
} from './searchResults.ts'

test('distinguishes route distances from the Google Maps scale label', () => {
  assert.equal(hasRouteDistance('label "1 km"\ntext "Pakpattan"'), false)
  assert.equal(hasRouteDistance('div "13 min"\ndiv "8.4 km"\nheading "via Pakpattan Road"'), true)
  assert.equal(hasRouteDistance('div "13 min"\nlabel "49 m"'), false)
  assert.equal(hasRouteDistance('div "2 min"\ndiv "450 m"\nheading "via Main Road"'), true)
})

test('recognizes place-to-place distance queries with trailing place labels', () => {
  assert.deepEqual(
    parsePlaceDistanceQuery('distance from Adda Chawant to Pakpattan city'),
    { origin: 'Adda Chawant', destination: 'Pakpattan' },
  )
  assert.deepEqual(
    parsePlaceDistanceQuery('What is the distance between Lahore and Islamabad?'),
    { origin: 'Lahore', destination: 'Islamabad' },
  )
  assert.equal(parsePlaceDistanceQuery('weather in Pakpattan'), null)
})

test('parses DuckDuckGo redirect URLs and decodes result titles', () => {
  const html = `
    <a rel="nofollow" class="result__a"
      href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fplaces&amp;rut=abc">
      Places &amp; History
    </a>
    <a class="result__snippet">Explore local shrines and historic landmarks.</a>
  `

  assert.deepEqual(parseDuckDuckGoResults(html, 5), [
    {
      title: 'Places & History',
      url: 'https://example.com/places',
      snippet: 'Explore local shrines and historic landmarks.'
    }
  ])
})

test('ignores DuckDuckGo links, invalid URLs, and duplicate results', () => {
  const html = `
    <a class="result__a" href="https://duckduckgo.com/about">About</a>
    <a class="result__a" href="javascript:alert(1)">Invalid</a>
    <a class="result__a" href="https://example.com/place">First</a>
    <a class="result__a" href="https://example.com/place">Duplicate</a>
    <a class="result__a" href="https://other.example/place">Second</a>
  `

  assert.deepEqual(parseDuckDuckGoResults(html, 1), [
    { title: 'First', url: 'https://example.com/place' }
  ])
})
