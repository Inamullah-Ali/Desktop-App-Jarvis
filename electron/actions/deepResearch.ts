import { nowMillis } from '../../lib/date'
import { getGeminiKey } from '../core/configManager'

const DEEP_RESEARCH_AGENT = 'deep-research-preview-04-2026'
const INTERACTIONS_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions'
const API_REVISION = '2026-05-20'
const POLL_INTERVAL_MS = 10_000
const MAX_WAIT_MS = 20 * 60_000
const REQUEST_TIMEOUT_MS = 30_000

interface ResearchInteraction {
  id?: string
  status?: string
  output_text?: string
  errors?: unknown
}

export const DEEP_RESEARCH_TOOL = {
  name: 'deep_research',
  description:
    'Runs Gemini Deep Research for an explicitly requested deep research report or a genuinely complex topic ' +
    'that needs multi-step web research, source synthesis, or comparison across several sources. ' +
    'Do not use for simple facts, definitions, ordinary questions, or a quick current lookup; use web_search or google_search for those.',
  parameters: {
    type: 'OBJECT',
    properties: {
      query: {
        type: 'STRING',
        description: 'The exact research question and any scope, date range, or comparison criteria.',
      },
    },
    required: ['query'],
  },
}

async function requestInteraction(
  url: string,
  apiKey: string,
  body?: Record<string, unknown>,
): Promise<ResearchInteraction> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    const response = await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: {
        'Api-Revision': API_REVISION,
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: controller.signal,
    })
    const payload: unknown = await response.json()
    if (!response.ok) {
      const detail = typeof payload === 'object' && payload !== null && 'error' in payload
        ? JSON.stringify(payload.error)
        : JSON.stringify(payload)
      throw new Error(`Gemini Deep Research API returned ${response.status}: ${detail}`)
    }
    if (typeof payload !== 'object' || payload === null) {
      throw new Error('Gemini Deep Research returned an invalid response.')
    }
    return payload as ResearchInteraction
  } finally {
    clearTimeout(timeout)
  }
}

export async function deepResearch(args: Record<string, unknown>): Promise<string> {
  const query = typeof args.query === 'string' ? args.query.trim() : ''
  if (!query) throw new Error('A research question is required.')
  if (query.length > 8_000) throw new Error('The research question is too long (maximum 8,000 characters).')

  const apiKey = getGeminiKey()
  if (!apiKey) throw new Error('No Gemini API key is configured.')

  const interaction = await requestInteraction(INTERACTIONS_URL, apiKey, {
    input: query,
    agent: DEEP_RESEARCH_AGENT,
    background: true,
  })
  if (!interaction.id) throw new Error('Gemini Deep Research did not return a task ID.')

  const deadline = nowMillis() + MAX_WAIT_MS
  while (nowMillis() < deadline) {
    if (interaction.status === 'completed') {
      if (typeof interaction.output_text !== 'string' || !interaction.output_text.trim()) {
        throw new Error('Gemini Deep Research completed without a report.')
      }
      return interaction.output_text.trim()
    }
    if (interaction.status === 'failed' || interaction.status === 'cancelled') {
      throw new Error(`Gemini Deep Research ${interaction.status}: ${JSON.stringify(interaction.errors ?? 'No error details were returned.')}`)
    }

    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
    Object.assign(interaction, await requestInteraction(
      `${INTERACTIONS_URL}/${encodeURIComponent(interaction.id)}`,
      apiKey,
    ))
  }

  throw new Error('Gemini Deep Research is still running after 20 minutes. Please try again later.')
}
