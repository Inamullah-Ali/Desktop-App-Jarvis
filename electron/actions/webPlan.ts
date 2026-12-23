import { randomUUID } from 'node:crypto'

export type WebPlanStep =
  | { action: 'click'; role: string; target: string }
  | { action: 'wait_for_manual_login' }

type StoredWebPlan = {
  id: string
  windowName: string
  steps: WebPlanStep[]
  nextStepIndex: number
  cacheKey?: string
  fromCache: boolean
  lastTree: string
  completed: boolean
}

export type WebPlanAdapters = {
  getUiTree: (windowName: string) => Promise<string>
  clickElement: (windowName: string, role: string, name: string) => Promise<string>
  wait: (ms: number, signal?: AbortSignal) => Promise<void>
  waitForWindowFocus?: (windowName: string, signal?: AbortSignal) => Promise<void>
}

export type WebPlanMetadata = {
  cacheKey?: string
  fromCache?: boolean
}

export type WebPlanResult = {
  status: 'completed' | 'manual_intervention' | 'security_block' | 'target_not_found' | 'aborted'
  planId?: string
  step?: number
  message: string
  tree: string
}

const MAX_STEPS = 10
const MAX_ACTIVE_PLANS = 20
const MAX_PLAN_AGE_MS = 30 * 60 * 1000
const MAX_TARGET_LENGTH = 120
const activePlans = new Map<string, StoredWebPlan & { createdAt: number }>()

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function cleanExpiredPlans(): void {
  const now = Date.now()
  for (const [id, plan] of activePlans) {
    if (now - plan.createdAt > MAX_PLAN_AGE_MS) activePlans.delete(id)
  }
  while (activePlans.size >= MAX_ACTIVE_PLANS) {
    const oldestId = activePlans.keys().next().value
    if (typeof oldestId !== 'string') break
    activePlans.delete(oldestId)
  }
}

export function parseWebPlan(value: unknown): WebPlanStep[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_STEPS) {
    throw new Error(`steps must contain between 1 and ${MAX_STEPS} actions.`)
  }

  return value.map((rawStep, index): WebPlanStep => {
    if (!isRecord(rawStep)) throw new Error(`Step ${index + 1} must be an object.`)
    if (rawStep.action === 'wait_for_manual_login') {
      return { action: 'wait_for_manual_login' }
    }
    if (rawStep.action !== 'click') {
      throw new Error(`Step ${index + 1} has an unsupported action.`)
    }
    if (typeof rawStep.role !== 'string' || !/^[a-z][a-z0-9_-]{0,39}$/i.test(rawStep.role.trim())) {
      throw new Error(`Step ${index + 1} must include a valid accessibility role.`)
    }
    if (typeof rawStep.target !== 'string' || !rawStep.target.trim() || rawStep.target.trim().length > MAX_TARGET_LENGTH) {
      throw new Error(`Step ${index + 1} must include an accessible target name of at most ${MAX_TARGET_LENGTH} characters.`)
    }
    if (/\b(?:buy\s*now|place\s+order|checkout|payment|pay\s+now|purchase|delete|remove|cancel)\b/i.test(rawStep.target)) {
      throw new Error(`Step ${index + 1} targets a purchase, payment, or destructive action and was stopped.`)
    }
    return {
      action: 'click',
      role: rawStep.role.trim().toLowerCase(),
      target: rawStep.target.trim(),
    }
  })
}

function hasExactUiTarget(tree: string, role: string, target: string): boolean {
  const escapedTarget = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const linePattern = new RegExp(
    `^\\s*-\\s*${role}\\s*:?\\s+(?:"${escapedTarget}"|'${escapedTarget}'|${escapedTarget})(?:\\s|$)`,
    'i',
  )
  return tree.split(/\r?\n/).some((line) => linePattern.test(line))
}

function isSecurityBlock(tree: string): boolean {
  return /\b(?:captcha|access denied|403 forbidden|429 too many requests|unusual traffic|security check|verify (?:that )?you are human|we(?:'|’)re sorry,\s*an error has occurred)\b/i
    .test(tree)
}

function isLoginRequired(tree: string): boolean {
  return /\b(?:sign in to continue|log in to continue|please (?:sign in|log in)|enter your password|password required|verify your account|enter (?:the )?(?:one[- ]time )?(?:verification )?code)\b/i
    .test(tree)
    || /(?:textbox|edit|password)\s*["':].{0,80}\b(?:password|verification code|one[- ]time code)\b/i.test(tree)
}

export function createWebPlan(
  windowName: string,
  steps: WebPlanStep[],
  metadata: WebPlanMetadata = {},
): string {
  cleanExpiredPlans()
  const id = randomUUID()
  activePlans.set(id, {
    id,
    windowName,
    steps,
    nextStepIndex: 0,
    cacheKey: metadata.cacheKey,
    fromCache: metadata.fromCache === true,
    lastTree: '',
    completed: false,
    createdAt: Date.now(),
  })
  return id
}

export function reviseWebPlan(planId: string, steps: WebPlanStep[]): void {
  const plan = activePlans.get(planId)
  if (!plan) throw new Error('This web plan is missing or expired. Create a fresh plan from the current user request.')
  plan.steps = steps
  plan.nextStepIndex = 0
  plan.fromCache = false
  plan.lastTree = ''
  plan.completed = false
  plan.createdAt = Date.now()
}

export function getCompletedWebPlanForCache(planId: string): {
  cacheKey: string
  steps: WebPlanStep[]
  lastTree: string
} | null {
  const plan = activePlans.get(planId)
  if (!plan?.completed || !plan.cacheKey) return null
  return { cacheKey: plan.cacheKey, steps: plan.steps, lastTree: plan.lastTree }
}

export function getWebPlanCacheMetadata(planId: string): {
  cacheKey?: string
  fromCache: boolean
} | null {
  const plan = activePlans.get(planId)
  return plan ? { cacheKey: plan.cacheKey, fromCache: plan.fromCache } : null
}

export async function executeStoredWebPlan(
  planId: string,
  adapters: WebPlanAdapters,
  signal?: AbortSignal,
): Promise<WebPlanResult> {
  const plan = activePlans.get(planId)
  if (!plan) {
    throw new Error('This web plan is missing or expired. Create a fresh plan from the current user request.')
  }

  let latestTree = ''
  try {
    for (let index = plan.nextStepIndex; index < plan.steps.length; index++) {
      if (signal?.aborted) throw new Error('Web plan was stopped by the user.')
      const step = plan.steps[index]
      latestTree = await adapters.getUiTree(plan.windowName)
      plan.lastTree = latestTree
      if (signal?.aborted) throw new Error('Web plan was stopped by the user.')
      if (isSecurityBlock(latestTree)) {
        plan.nextStepIndex = index
        return {
          status: 'security_block',
          planId,
          step: index + 1,
          message: 'A website security or verification screen is visible. Stop and ask the user to handle it manually.',
          tree: latestTree,
        }
      }

      if (step.action === 'wait_for_manual_login') {
        if (isLoginRequired(latestTree)) {
          plan.nextStepIndex = index + 1
          return {
            status: 'manual_intervention',
            planId,
            step: index + 1,
            message: 'Login appears to require manual user action. Wait for the user to log in and confirm before resuming.',
            tree: latestTree,
          }
        }
        continue
      }

      if (isLoginRequired(latestTree)) {
        plan.nextStepIndex = index
        return {
          status: 'manual_intervention',
          planId,
          step: index + 1,
          message: 'Login appears to require manual user action. Wait for the user to log in and confirm before resuming.',
          tree: latestTree,
        }
      }

      let targetFound = hasExactUiTarget(latestTree, step.role, step.target)
      if (!targetFound) {
        await adapters.wait(2_000, signal)
        if (signal?.aborted) throw new Error('Web plan was stopped by the user.')
        latestTree = await adapters.getUiTree(plan.windowName)
        plan.lastTree = latestTree
        if (isSecurityBlock(latestTree)) {
          plan.nextStepIndex = index
          return {
            status: 'security_block',
            planId,
            step: index + 1,
            message: 'A website security or verification screen is visible. Stop and ask the user to handle it manually.',
            tree: latestTree,
          }
        }
        if (isLoginRequired(latestTree)) {
          plan.nextStepIndex = index
          return {
            status: 'manual_intervention',
            planId,
            step: index + 1,
            message: 'Login appears to require manual user action. Wait for the user to log in and confirm before resuming.',
            tree: latestTree,
          }
        }
        targetFound = hasExactUiTarget(latestTree, step.role, step.target)
      }
      if (!targetFound) {
        plan.nextStepIndex = index
        return {
          status: 'target_not_found',
          planId,
          step: index + 1,
          message: 'The exact planned UI control was not found after one retry. Ask Gemini to inspect this tree and make a revised plan.',
          tree: latestTree,
        }
      }

      await adapters.waitForWindowFocus?.(plan.windowName, signal)
      if (signal?.aborted) throw new Error('Web plan was stopped by the user.')
      await adapters.clickElement(plan.windowName, step.role, step.target)
      plan.nextStepIndex = index + 1
    }

    if (signal?.aborted) throw new Error('Web plan was stopped by the user.')
    latestTree = await adapters.getUiTree(plan.windowName)
    plan.lastTree = latestTree
    if (isSecurityBlock(latestTree)) {
      plan.nextStepIndex = plan.steps.length
      return {
        status: 'security_block',
        planId,
        message: 'A website security or verification screen is visible. Stop and ask the user to handle it manually.',
        tree: latestTree,
      }
    }
    if (isLoginRequired(latestTree)) {
      plan.nextStepIndex = plan.steps.length
      return {
        status: 'manual_intervention',
        planId,
        message: 'Login appears to require manual user action. Wait for the user to log in and confirm before resuming.',
        tree: latestTree,
      }
    }

    plan.nextStepIndex = plan.steps.length
    plan.completed = true
    return {
      status: 'completed',
      planId,
      message: 'All planned clicks completed. Review the final UI tree to verify the destination before any extraction or report.',
      tree: latestTree,
    }
  } catch (error) {
    if (!signal?.aborted) throw error
    activePlans.delete(planId)
    return {
      status: 'aborted',
      message: 'Automation was stopped by the user. No further Tarsier actions will run.',
      tree: latestTree,
    }
  }
}
