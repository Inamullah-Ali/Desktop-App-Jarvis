import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getWeather } from './weather.ts'
import type { MemoryStore } from '../memory/memoryManager'

function emptyMemory(): MemoryStore {
  return {
    identity: {},
    preferences: {},
    projects: {},
    relationships: {},
    wishes: {},
    notes: {},
    sessions: [],
    chatHistory: [],
  }
}

function forecastData() {
  return {
    current: {
      time: '2026-12-25T12:00',
      temperature_2m: 18,
      apparent_temperature: 17,
      relative_humidity_2m: 62,
      rain: 0,
      precipitation: 0.2,
      wind_speed_10m: 12,
      wind_direction_10m: 150,
      weather_code: 2,
    },
    current_units: {
      temperature_2m: '°C',
      relative_humidity_2m: '%',
      precipitation: 'mm',
      wind_speed_10m: 'km/h',
    },
    daily: {
      temperature_2m_max: [21],
      temperature_2m_min: [11],
    },
  }
}

test('explicit city overrides memory and requests weather from Open-Meteo', async () => {
  const urls: URL[] = []
  let memoryReads = 0
  const result = await getWeather(
    { city: 'Userville' },
    {
      loadMemory() {
        memoryReads += 1
        return emptyMemory()
      },
      async fetchJson(url) {
        urls.push(new URL(url))
        return urls.at(-1)?.pathname.includes('/search')
          ? {
              results: [{
                name: 'Userville',
                latitude: 30,
                longitude: 70,
                country: 'Pakistan',
                admin1: 'Punjab',
                timezone: 'Asia/Karachi',
              }],
            }
          : forecastData()
      },
    },
  )

  assert.equal(memoryReads, 0)
  assert.equal(urls[0].hostname, 'geocoding-api.open-meteo.com')
  assert.equal(urls[0].searchParams.get('name'), 'Userville')
  assert.equal(urls[1].hostname, 'api.open-meteo.com')
  assert.equal(urls[1].searchParams.get('latitude'), '30')
  assert.equal(urls[1].searchParams.get('longitude'), '70')
  assert.match(urls[1].searchParams.get('current') ?? '', /apparent_temperature/)
  assert.match(result, /temperature 18°C, feels like 17°C/)
  assert.match(result, /humidity 62%/)
  assert.match(result, /rain 0mm; precipitation 0.2mm; wind 12 km\/h/)
})

test('uses the saved Memory/Brain city when the request has no city', async () => {
  const urls: URL[] = []
  const memory = emptyMemory()
  memory.identity.city = { value: 'Memorytown', updated: '2026-12-25' }
  const result = await getWeather(
    {},
    {
      loadMemory: () => memory,
      async fetchJson(url) {
        urls.push(new URL(url))
        return urls.at(-1)?.pathname.includes('/search')
          ? { results: [{ name: 'Memorytown', latitude: 31, longitude: 71 }] }
          : forecastData()
      },
    },
  )

  assert.equal(urls[0].searchParams.get('name'), 'Memorytown')
  assert.match(result, /Weather in Memorytown/)
})

test('asks for a city instead of using IP location when memory has none', async () => {
  let requestCount = 0
  const result = await getWeather(
    {},
    {
      loadMemory: emptyMemory,
      async fetchJson() {
        requestCount += 1
        return {}
      },
    },
  )

  assert.match(result, /Aap kis city ka weather check karna chahte hain\?/)
  assert.match(result, /Do not use IP-based location/)
  assert.equal(requestCount, 0)
})

test('asks the user to disambiguate multiple same-name cities', async () => {
  let forecastRequested = false
  const result = await getWeather(
    { city: 'Twinfield' },
    {
      loadMemory: emptyMemory,
      async fetchJson(url) {
        if (new URL(url).pathname.includes('/search')) {
          return {
            results: [
              { name: 'Twinfield', latitude: 30, longitude: 70, country: 'Country A' },
              { name: 'Twinfield', latitude: 40, longitude: 80, country: 'Country B' },
            ],
          }
        }
        forecastRequested = true
        return forecastData()
      },
    },
  )

  assert.match(result, /Multiple locations match/)
  assert.match(result, /Country A/)
  assert.match(result, /Country B/)
  assert.equal(forecastRequested, false)
})

test('uses valid saved coordinates without geocoding', async () => {
  const memory = emptyMemory()
  memory.identity.city = { value: 'Coordinateville', updated: '2026-12-25' }
  memory.identity.weather_coordinates = {
    value: JSON.stringify({
      city: 'Coordinateville',
      latitude: 32,
      longitude: 72,
      country: 'Pakistan',
    }),
    updated: '2026-12-25',
  }
  const urls: URL[] = []
  await getWeather(
    {},
    {
      loadMemory: () => memory,
      async fetchJson(url) {
        urls.push(new URL(url))
        return forecastData()
      },
    },
  )

  assert.equal(urls.length, 1)
  assert.equal(urls[0].hostname, 'api.open-meteo.com')
  assert.equal(urls[0].searchParams.get('latitude'), '32')
  assert.equal(urls[0].searchParams.get('longitude'), '72')
})

test('reports Open-Meteo network failures instead of inventing weather', async () => {
  const result = await getWeather(
    { city: 'Networkville' },
    {
      loadMemory: emptyMemory,
      async fetchJson() {
        throw new Error('connection timed out')
      },
    },
  )

  assert.match(result, /Could not reach the Open-Meteo Geocoding API/)
  assert.match(result, /connection timed out/)
})
