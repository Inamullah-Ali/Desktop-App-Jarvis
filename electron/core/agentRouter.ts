export type RoutableAgentId = 'ecc' | 'tester' | 'researcher'

export interface AgentRoute {
  agentId: RoutableAgentId
  reason: string
}

const DEVELOPMENT_REQUEST = /\b(code|coding|build|building|fix|debug|bug|software|program|script|install|setup|configure|dependency|package|library|framework|npm|npx|shadcn|styled-components)\b/i

export function routeAgent(prompt: string, requestedAgent?: string): AgentRoute | null {
  const explicitAgent = requestedAgent?.trim().toLowerCase()
  if (explicitAgent === 'ecc') {
    return { agentId: 'ecc', reason: 'ECC was explicitly requested.' }
  }
  if (explicitAgent === 'tester' || explicitAgent === 'researcher') {
    return { agentId: explicitAgent, reason: `${explicitAgent} was explicitly requested.` }
  }
  if (explicitAgent) return null

  if (DEVELOPMENT_REQUEST.test(prompt)) {
    return { agentId: 'ecc', reason: 'The request describes software development work.' }
  }
  return null
}
