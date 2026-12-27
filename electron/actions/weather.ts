import type { MemoryStore } from '../memory/memoryManager'

const GEOCODING_API_URL = 'https://geocoding-api.open-meteo.com/v1/search'
const FORECAST_API_URL = 'https://api.open-meteo.com/v1/forecast'

type WeatherLocation = {
  name: string
  latitude: number
  longitude: number
  country?: string
  admin1?: string
  timezone?: string
}

type WeatherDependencies = {
  loadMemory: () => MemoryStore
  fetchJson: (url: string) => Promise<unknown>
}

const geocodedLocationCache = new Map<string, WeatherLocation>()

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url, { signal: AbortSignal.timeout(12_000) })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.json()
}

function normalizeCity(city: string): string {
  return city.trim().toLocaleLowerCase().replace(/\s+/g, ' ')
}

function memoryCity(memory: MemoryStore): string {
  return (
    memory.identity?.city?.value?.trim() ||
    memory.identity?.location?.value?.trim() ||
    ''
  )
}

function finiteNumber(value: unknown): number | null {
  if (
    typeof value !== 'number' &&
    (typeof value !== 'string' || !value.trim())
  ) {
    return null
  }
  const number = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(number) ? number : null
}

function savedCoordinates(
  memory: MemoryStore | undefined,
  city: string,
): WeatherLocation | null {
  if (!memory) return null
  const normalizedCity = normalizeCity(city)
  const savedCity = memoryCity(memory)

  const savedLatitude = finiteNumber(memory.identity?.latitude?.value)
  const savedLongitude = finiteNumber(memory.identity?.longitude?.value)
  if (
    savedCity &&
    normalizeCity(savedCity) === normalizedCity &&
    savedLatitude !== null &&
    savedLongitude !== null
  ) {
    return { name: savedCity, latitude: savedLatitude, longitude: savedLongitude }
  }

  for (const key of ['weather_coordinates', 'city_coordinates']) {
    const raw = memory.identity?.[key]?.value
    if (!raw) continue
    try {
      const parsed: unknown = JSON.parse(raw)
      if (!isRecord(parsed) || typeof parsed.city !== 'string') continue
      if (normalizeCity(parsed.city) !== normalizedCity) continue
      const latitude = finiteNumber(parsed.latitude)
      const longitude = finiteNumber(parsed.longitude)
      if (latitude === null || longitude === null) continue
      return {
        name: parsed.city,
        latitude,
        longitude,
        ...(typeof parsed.country === 'string' ? { country: parsed.country } : {}),
        ...(typeof parsed.admin1 === 'string' ? { admin1: parsed.admin1 } : {}),
        ...(typeof parsed.timezone === 'string' ? { timezone: parsed.timezone } : {}),
      }
    } catch {
      console.warn(`[getWeather] Ignoring invalid saved coordinates in identity/${key}.`)
    }
  }
  return null
}

function parseGeocodingResults(value: unknown): WeatherLocation[] | null {
  if (!isRecord(value) || !Array.isArray(value.results)) return null
  return value.results.flatMap((item): WeatherLocation[] => {
    if (!isRecord(item) || typeof item.name !== 'string') return []
    const latitude = finiteNumber(item.latitude)
    const longitude = finiteNumber(item.longitude)
    if (latitude === null || longitude === null) return []
    return [{
      name: item.name,
      latitude,
      longitude,
      ...(typeof item.country === 'string' ? { country: item.country } : {}),
      ...(typeof item.admin1 === 'string' ? { admin1: item.admin1 } : {}),
      ...(typeof item.timezone === 'string' ? { timezone: item.timezone } : {}),
    }]
  })
}

function locationLabel(location: WeatherLocation): string {
  return [location.name, location.admin1, location.country]
    .filter((part, index, all): part is string =>
      Boolean(part) && all.indexOf(part) === index,
    )
    .join(', ')
}

function ambiguousLocationReply(city: string, locations: WeatherLocation[]): string {
  const choices = locations
    .map((location) => locationLabel(location))
    .filter((choice, index, all) => all.indexOf(choice) === index)
    .slice(0, 6)
  return (
    `WEATHER_CLARIFICATION_REQUIRED: Multiple locations match "${city}": ${choices.join('; ')}. ` +
    'Ask the user which location they mean and wait for their answer before calling the weather tool again.'
  )
}

async function resolveLocation(
  city: string,
  memory: MemoryStore | undefined,
  requestJson: (url: string) => Promise<unknown>,
): Promise<{ location?: WeatherLocation; reply?: string }> {
  const saved = savedCoordinates(memory, city)
  if (saved) return { location: saved }

  const cacheKey = normalizeCity(city)
  const cached = geocodedLocationCache.get(cacheKey)
  if (cached) return { location: cached }

  const url = new URL(GEOCODING_API_URL)
  url.searchParams.set('name', city)
  url.searchParams.set('count', '10')
  url.searchParams.set('language', 'en')
  url.searchParams.set('format', 'json')

  let response: unknown
  try {
    response = await requestJson(url.toString())
  } catch (error) {
    return { reply: `Could not reach the Open-Meteo Geocoding API: ${errorMessage(error)}.` }
  }

  const results = parseGeocodingResults(response)
  if (!results) return { reply: 'Open-Meteo returned invalid city-location data.' }
  if (results.length === 0) {
    return {
      reply: `WEATHER_LOCATION_NOT_FOUND: Open-Meteo could not find "${city}". Ask the user to check the city spelling or provide its country; do not guess another city.`,
    }
  }

  const exactMatches = results.filter(
    (location) => normalizeCity(location.name) === normalizeCity(city),
  )
  const location =
    exactMatches.length === 1
      ? exactMatches[0]
      : exactMatches.length === 0 && results.length === 1
        ? results[0]
        : null
  if (!location) return { reply: ambiguousLocationReply(city, exactMatches.length ? exactMatches : results) }

  geocodedLocationCache.set(cacheKey, location)
  return { location }
}

function numberFromRecord(record: Record<string, unknown>, key: string): number | null {
  return finiteNumber(record[key])
}

function firstNumber(value: unknown): number | null {
  return Array.isArray(value) && value.length > 0 ? finiteNumber(value[0]) : null
}

function unit(units: Record<string, unknown> | null, key: string, fallback: string): string {
  const value = units?.[key]
  return typeof value === 'string' && value.trim() ? value : fallback
}

function weatherDescription(code: number | null): string {
  if (code === null) return 'Unknown conditions'
  if (code === 0) return 'Clear sky'
  if (code === 1) return 'Mainly clear'
  if (code === 2) return 'Partly cloudy'
  if (code === 3) return 'Overcast'
  if (code === 45 || code === 48) return 'Fog'
  if ([51, 53, 55, 56, 57].includes(code)) return 'Drizzle'
  if ([61, 63, 65, 66, 67].includes(code)) return 'Rain'
  if ([71, 73, 75, 77, 85, 86].includes(code)) return 'Snow'
  if ([80, 81, 82].includes(code)) return 'Rain showers'
  if ([95, 96, 99].includes(code)) return 'Thunderstorm'
  return `Weather code ${code}`
}

function formatWeather(
  location: WeatherLocation,
  response: Record<string, unknown>,
  format: string,
): string {
  const current = isRecord(response.current) ? response.current : null
  if (!current) return `Open-Meteo returned no current weather data for ${locationLabel(location)}.`

  const temperature = numberFromRecord(current, 'temperature_2m')
  const feelsLike = numberFromRecord(current, 'apparent_temperature')
  const humidity = numberFromRecord(current, 'relative_humidity_2m')
  const rain = numberFromRecord(current, 'rain')
  const precipitation = numberFromRecord(current, 'precipitation')
  const windSpeed = numberFromRecord(current, 'wind_speed_10m')
  if (
    temperature === null ||
    feelsLike === null ||
    humidity === null ||
    rain === null ||
    precipitation === null ||
    windSpeed === null
  ) {
    const missing: string[] = []
    if (temperature === null) missing.push('temperature')
    if (feelsLike === null) missing.push('feels-like temperature')
    if (humidity === null) missing.push('relative humidity')
    if (rain === null) missing.push('rain')
    if (precipitation === null) missing.push('precipitation')
    if (windSpeed === null) missing.push('wind speed')
    return `Open-Meteo returned incomplete current weather data for ${locationLabel(location)}. Missing: ${missing.join(', ')}.`
  }

  const currentUnits = isRecord(response.current_units) ? response.current_units : null
  const temperatureUnit = unit(currentUnits, 'temperature_2m', '°C')
  const humidityUnit = unit(currentUnits, 'relative_humidity_2m', '%')
  const precipitationUnit = unit(currentUnits, 'precipitation', 'mm')
  const windUnit = unit(currentUnits, 'wind_speed_10m', 'km/h')
  const time = typeof current.time === 'string' ? current.time : ''
  const dateLabel = time ? ` (as of ${time}${location.timezone ? ` ${location.timezone}` : ''})` : ''
  const summary =
    `Weather in ${locationLabel(location)}${dateLabel}: ` +
    `temperature ${temperature}${temperatureUnit}, feels like ${feelsLike}${temperatureUnit}; ` +
    `humidity ${humidity}${humidityUnit}; rain ${rain}${precipitationUnit}; ` +
    `precipitation ${precipitation}${precipitationUnit}; wind ${windSpeed} ${windUnit}.`
  if (format !== 'full') return summary

  const weatherCode = numberFromRecord(current, 'weather_code')
  const windDirection = numberFromRecord(current, 'wind_direction_10m')
  const daily = isRecord(response.daily) ? response.daily : null
  const high = daily ? firstNumber(daily.temperature_2m_max) : null
  const low = daily ? firstNumber(daily.temperature_2m_min) : null
  const temperatureRange =
    high !== null && low !== null
      ? `\nToday: high ${high}${temperatureUnit}, low ${low}${temperatureUnit}.`
      : ''
  const windDirectionText = windDirection !== null ? `, direction ${windDirection}°` : ''
  return (
    `${summary}\nConditions: ${weatherDescription(weatherCode)}.` +
    `${temperatureRange}\nWind speed: ${windSpeed} ${windUnit}${windDirectionText}.`
  )
}

export const GET_WEATHER_TOOL = {
  name: 'get_weather',
  description:
    'Use this for current weather. If the user specifies a city/location, pass it as city and do not use memory. ' +
    'Otherwise use the saved city/location from Memory/Brain. If Memory/Brain has no city, ask exactly ' +
    '"Aap kis city ka weather check karna chahte hain?" and wait for the user; never use IP location or assume a city. ' +
    'If Open-Meteo returns multiple matching cities, ask the user to choose and wait before calling this tool again. ' +
    "Explain the returned weather in the user's preferred language.",
  parameters: {
    type: 'OBJECT',
    properties: {
      city: {
        type: 'STRING',
        description: 'Optional city explicitly provided by the user. Leave empty to use Memory/Brain.',
      },
      format: {
        type: 'STRING',
        description: "'short' for a concise report (default), 'full' for additional conditions and today's high/low.",
      },
    },
    required: [],
  },
}

export async function getWeather(
  args: Record<string, unknown>,
  dependencies: Partial<WeatherDependencies> = {},
): Promise<string> {
  const explicitCity = typeof args.city === 'string' ? args.city.trim() : ''
  const format = typeof args.format === 'string' ? args.format.toLowerCase().trim() : 'short'
  let city = explicitCity
  let memory: MemoryStore | undefined

  if (!city) {
    try {
      memory = dependencies.loadMemory
        ? dependencies.loadMemory()
        : (await import('../memory/memoryManager')).loadMemory()
      city = memoryCity(memory)
    } catch (error) {
      console.error('[getWeather] Could not read Memory/Brain location.', error)
      return (
        `Could not read the saved city from Memory/Brain: ${errorMessage(error)}. ` +
        'Ask the user which city to use; do not use IP-based location.'
      )
    }
    if (!city) {
      return (
        'WEATHER_CITY_REQUIRED: Aap kis city ka weather check karna chahte hain? ' +
        'Wait for the user to provide a city before calling this tool again. Do not use IP-based location.'
      )
    }
  }

  const requestJson = dependencies.fetchJson ?? fetchJson
  const resolved = await resolveLocation(city, memory, requestJson)
  if (!resolved.location) return resolved.reply ?? `Could not resolve weather location "${city}".`

  const forecastUrl = new URL(FORECAST_API_URL)
  forecastUrl.searchParams.set('latitude', String(resolved.location.latitude))
  forecastUrl.searchParams.set('longitude', String(resolved.location.longitude))
  forecastUrl.searchParams.set(
    'current',
    [
      'temperature_2m',
      'apparent_temperature',
      'relative_humidity_2m',
      'rain',
      'precipitation',
      'wind_speed_10m',
      'wind_direction_10m',
      'weather_code',
    ].join(','),
  )
  forecastUrl.searchParams.set('daily', 'temperature_2m_max,temperature_2m_min')
  forecastUrl.searchParams.set('temperature_unit', 'celsius')
  forecastUrl.searchParams.set('wind_speed_unit', 'kmh')
  forecastUrl.searchParams.set('precipitation_unit', 'mm')
  forecastUrl.searchParams.set('timezone', resolved.location.timezone || 'auto')

  let forecast: unknown
  try {
    forecast = await requestJson(forecastUrl.toString())
  } catch (error) {
    console.error('[getWeather] Open-Meteo forecast request failed.', error)
    return `Could not reach the Open-Meteo Forecast API: ${errorMessage(error)}.`
  }
  if (!isRecord(forecast)) return 'Open-Meteo returned invalid weather data.'
  return formatWeather(resolved.location, forecast, format)
}
