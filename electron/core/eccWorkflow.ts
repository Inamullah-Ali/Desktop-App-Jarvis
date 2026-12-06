import type { GeminiApiConfigurationStatus } from './configManager'

export type EccWorkflowSelection = {
  skillFiles: string[]
  ruleFiles: string[]
  reviewerFiles: string[]
}

export type EccReviewStatus = 'passed' | 'findings' | 'incomplete' | 'not_applicable'

const PACKAGE_SPEC = /^(?:@[a-z\d][\w.-]*\/)?[a-z\d][\w.-]*(?:@[a-z\d][\w.-]*)?$/i

function hasFollowUpWork(text: string): boolean {
  return /\b(?:and\s+then|then|also|and)\s+(?:run|execute|install|add|create|write|update|change|fix|build|test|remove|delete|configure)\b/i.test(text)
}

function trimCommandContext(command: string): string {
  return command
    .replace(/\s+(?:in|inside|within)\s+(?:the|this|my|your)\s+(?:project|folder|directory|repo)\b[\s\S]*$/i, '')
    .replace(/\s+(?:in|inside|within)\s+(?:the\s+)?[a-z\d][\w .-]*$/i, '')
    .replace(/\s+(?:so|to)\s+(?:check|verify|test|see|confirm)\b[\s\S]*$/i, '')
    .replace(/[.!?]+\s*$/, '')
    .trim()
}

function getExplicitCommand(task: string): string | null {
  const taskText = task.trim()
  const bareCommand = taskText.match(/^(npm|npx|pnpm|yarn|bun|bunx|python3?|pip3?|uv|poetry|cargo|go|dotnet|mvn|gradle|flutter|dart|swift|cmake|make)\s+([^\r\n]+)/i)
  if (bareCommand) return trimCommandContext(`${bareCommand[1]} ${bareCommand[2]}`)

  const quoted = taskText.match(/\b(?:run|execute)\s+(?:the\s+)?(?:command\s*[:=]?\s*)?[`'"]([^`'"]+)[`'"]/i)
  if (quoted?.[1]) return trimCommandContext(quoted[1])

  const command = taskText.match(/\b(?:run|execute)\s+(?:(?:this|the following)\s+)?(?:command\s*[:=]?\s*)?([^\r\n]+)/i)
  if (!command?.[1]) return null
  const requested = command[1]
    .replace(/^(?:this|the following)\s+command\s*[:=]\s*/i, '')
    .trim()
  const trimmed = trimCommandContext(requested)
  const firstToken = trimmed.split(/\s+/, 1)[0]?.toLowerCase()
  if (!trimmed || ['a', 'an', 'the', 'this', 'that', 'command', 'test', 'tests', 'build'].includes(firstToken ?? '')) {
    return null
  }
  return trimmed
}

function getPackageManager(projectEntries: string): { executable: string; addVerb: string } {
  const entries = projectEntries.toLowerCase()
  if (/\bbun\.lockb?\b/.test(entries)) return { executable: 'bun', addVerb: 'add' }
  if (/\bpnpm-lock\.yaml\b/.test(entries)) return { executable: 'pnpm', addVerb: 'add' }
  if (/\byarn\.lock\b/.test(entries)) return { executable: 'yarn', addVerb: 'add' }
  return { executable: 'npm', addVerb: 'install' }
}

function getShadcnProjectCommand(task: string): string | null {
  const explicitCommand = getExplicitCommand(task)
  if (explicitCommand) {
    const packageInstall = explicitCommand.match(
      /^(?:npm|pnpm|yarn|bun)\s+(?:install|add)\s+(?:shadcn|shadcn-ui)(?:@[a-z\d][\w.-]*)?(?:\s+--[\w-]+(?:=[^\s]+)?)*$/i,
    )
    if (packageInstall) return 'npx shadcn@latest init -y -d'
    if (/^(?:npx|bunx)\s+shadcn(?:-ui)?(?:@[a-z\d][\w.-]*)?\s+/i.test(explicitCommand)) {
      return hasFollowUpWork(explicitCommand) ? null : explicitCommand
    }
  }

  if (!/\bshadcn(?:-ui)?\b/i.test(task)) return null

  const addIndex = task.search(/\badd\s+/i)
  if (addIndex >= 0) {
    const afterAdd = task.slice(addIndex).replace(/^\badd\s+/i, '')
    const candidates = afterAdd.match(/[a-z][\w-]*/gi) ?? []
    const component = candidates.find((candidate) =>
      !/^(?:the|a|an|shadcn|shadcn-ui|component|components|to|in|into|for|with|using|from|and|on|at|of)$/i.test(candidate),
    )
    if (component) return `npx shadcn@latest add ${component}`
  }

  if (/\b(?:install|add|initialize|init|setup|set\s+up)\b/i.test(task)) {
    return 'npx shadcn@latest init -y -d'
  }
  return null
}

export function getDirectProjectCommand(task: string, projectEntries: string): string | null {
  const shadcnCommand = getShadcnProjectCommand(task)
  if (shadcnCommand && (!hasFollowUpWork(task) || shadcnCommand.includes(' init '))) return shadcnCommand
  if (/\bshadcn(?:-ui)?\b/i.test(task)) return null

  const explicitCommand = getExplicitCommand(task)
  if (explicitCommand) {
    return hasFollowUpWork(explicitCommand) ? null : explicitCommand
  }

  const packageRequest = /\b(?:install|add)\s+(?:(?:the\s+)?(?:package|dependency|library)\s+)?([^\s,;]+)/i.exec(task)
  if (!packageRequest?.[1] || hasFollowUpWork(task.slice(packageRequest.index + packageRequest[0].length))) {
    return null
  }
  const packageName = packageRequest[1].replace(/^[`'"]|[`'"],.;!?]+$/g, '')
  if (!PACKAGE_SPEC.test(packageName)) return null

  const { executable, addVerb } = getPackageManager(projectEntries)
  const remainder = task.slice(packageRequest.index + packageRequest[0].length)
  const flags = [...remainder.matchAll(/(?:^|\s)(--[a-z][\w-]*(?:=[^\s,;]+)?|-[a-z]+)(?=\s|$)/gi)]
    .map((match) => match[1])
  return [executable, addVerb, packageName, ...flags].join(' ')
}

export function getShadcnTailwindMajor(version: string | undefined): 3 | 4 | null {
  if (!version) return null
  const match = version.trim().match(/^[~^<>=\s]*(\d+)(?:\.|$)/)
  const major = match?.[1] ? Number(match[1]) : NaN
  return major === 3 || major === 4 ? major : null
}

export function shouldRetryEccModel(status: GeminiApiConfigurationStatus): boolean {
  return status !== 'invalid_key'
    && status !== 'permission_or_billing'
}

export function selectEccWorkflow(task: string, projectSignals: string): EccWorkflowSelection {
  const signals = `${task}\n${projectSignals}`.toLowerCase()
  const skillFiles = [
    'skills/tdd-workflow/SKILL.md',
    'skills/verification-loop/SKILL.md',
  ]
  const ruleFiles: string[] = []
  const reviewerFiles: string[] = []

  const isTypeScript = /\btypescript\b|\bjavascript\b|\.tsx?\b|\.jsx?\b|\belectron\b|\bvite\b/.test(signals)
  const isReactNative = /\breact[\s-]*native\b|\bexpo\b/.test(signals)
  const isReact = isReactNative || /\breact\b|\bjsx\b|\btsx\b/.test(signals)
  const isDjango = /\bdjango\b/.test(signals)
  const isFastApi = /\bfastapi\b/.test(signals)
  const isPython = /\bpython\b|\.py\b|pyproject\.toml|requirements(?:\.txt)?/.test(signals) || isDjango || isFastApi
  const isJava = /\bjava\b|\.java\b|pom\.xml|build\.gradle/.test(signals)
  const isGo = /\bgolang\b|\bgo\b|go\.mod|\.go\b/.test(signals)
  const isRust = /\brust\b|cargo\.toml|\.rs\b/.test(signals)
  const isCpp = /\bc\+\+|\bcpp\b|\.c(?:pp|xx|c)\b|\.h(?:pp|xx)?\b/.test(signals)
  const isDotNet = /\bc#(?=\s|\.|$)|\bcsharp\b|\bdotnet\b|\.cs\b|\.csproj\b|\.sln\b/.test(signals)
  const isKotlin = /\bkotlin\b|\.kt\b|\.kts\b/.test(signals)
  const isPhp = /\bphp\b|\.php\b|composer\.json/.test(signals)
  const isLaravel = /\blaravel\b/.test(signals)
  const isFlutter = /\bflutter\b|\bdart\b|pubspec\.yaml/.test(signals)
  const isSwift = /\bswift\b|\.swift\b/.test(signals)
  const isRuby = /\bruby\b|\.rb\b|gemfile/.test(signals)
  const isVue = /\bvue(?:\.js)?\b|\.vue\b/.test(signals)
  const isFrontend = isReact || isVue || /\bfrontend\b|\bfront-end\b|\bwebsite\b|\bweb page\b|\bcss\b|\bhtml\b|\btailwind\b/.test(signals)
  const isBackend = /\bapi\b|\bbackend\b|\bback-end\b|\bserver\b/.test(signals)
  const isSecuritySensitive = /\bauth(?:entication|orization)?\b|\bsecurity\b|\bcredential\b|\bsecret\b|\bapi key\b|\bpermission\b/.test(signals)

  if (isTypeScript) {
    skillFiles.push('skills/typescript-patterns/SKILL.md')
    ruleFiles.push(
      'rules/typescript/coding-style.md',
      'rules/typescript/patterns.md',
      'rules/typescript/testing.md',
    )
    reviewerFiles.push('agents/typescript-reviewer.md')
  }
  if (isReactNative) skillFiles.push('skills/react-native-patterns/SKILL.md')
  if (isReact) {
    skillFiles.push('skills/react-patterns/SKILL.md')
    ruleFiles.push(
      'rules/react/coding-style.md',
      'rules/react/hooks.md',
      'rules/react/patterns.md',
      'rules/react/testing.md',
    )
    reviewerFiles.push('agents/react-reviewer.md')
  }
  if (isFrontend) skillFiles.push('skills/frontend-patterns/SKILL.md')
  if (isBackend) skillFiles.push('skills/backend-patterns/SKILL.md', 'skills/api-design/SKILL.md')
  if (isPython) {
    skillFiles.push('skills/python-patterns/SKILL.md', 'skills/python-testing/SKILL.md')
    ruleFiles.push(
      'rules/python/coding-style.md',
      'rules/python/patterns.md',
      'rules/python/testing.md',
    )
    reviewerFiles.push('agents/python-reviewer.md')
  }
  if (isDjango) {
    skillFiles.push('skills/django-patterns/SKILL.md')
    reviewerFiles.push('agents/django-reviewer.md')
  }
  if (isFastApi) {
    skillFiles.push('skills/fastapi-patterns/SKILL.md')
    reviewerFiles.push('agents/fastapi-reviewer.md')
  }
  if (isJava) {
    skillFiles.push('skills/java-coding-standards/SKILL.md')
    ruleFiles.push(
      'rules/java/coding-style.md',
      'rules/java/patterns.md',
      'rules/java/testing.md',
    )
    reviewerFiles.push('agents/java-reviewer.md')
  }
  if (isGo) {
    skillFiles.push('skills/golang-patterns/SKILL.md', 'skills/golang-testing/SKILL.md')
    reviewerFiles.push('agents/go-reviewer.md')
  }
  if (isRust) {
    skillFiles.push('skills/rust-patterns/SKILL.md', 'skills/rust-testing/SKILL.md')
    ruleFiles.push(
      'rules/rust/coding-style.md',
      'rules/rust/patterns.md',
      'rules/rust/testing.md',
    )
    reviewerFiles.push('agents/rust-reviewer.md')
  }
  if (isCpp) {
    skillFiles.push('skills/cpp-testing/SKILL.md')
    reviewerFiles.push('agents/cpp-reviewer.md')
  }
  if (isDotNet) {
    skillFiles.push('skills/dotnet-patterns/SKILL.md')
    reviewerFiles.push('agents/csharp-reviewer.md')
  }
  if (isKotlin) {
    skillFiles.push('skills/kotlin-patterns/SKILL.md')
    reviewerFiles.push('agents/kotlin-reviewer.md')
  }
  if (isPhp) reviewerFiles.push('agents/php-reviewer.md')
  if (isLaravel) skillFiles.push('skills/laravel-patterns/SKILL.md')
  if (isFlutter) reviewerFiles.push('agents/flutter-reviewer.md')
  if (isSwift) reviewerFiles.push('agents/swift-reviewer.md')
  if (isRuby) reviewerFiles.push('agents/ruby-reviewer.md')
  if (isVue) {
    skillFiles.push('skills/vue-patterns/SKILL.md')
    reviewerFiles.push('agents/vue-reviewer.md')
  }
  if (isSecuritySensitive) {
    skillFiles.push('skills/security-review/SKILL.md')
    if (isTypeScript) ruleFiles.push('rules/typescript/security.md')
    if (isReact) ruleFiles.push('rules/react/security.md')
    if (isPython) ruleFiles.push('rules/python/security.md')
    if (isJava) ruleFiles.push('rules/java/security.md')
    if (isRust) ruleFiles.push('rules/rust/security.md')
    reviewerFiles.push('agents/security-reviewer.md')
  }

  return {
    skillFiles: [...new Set(skillFiles)],
    ruleFiles: [...new Set(ruleFiles)],
    reviewerFiles: [...new Set(reviewerFiles)],
  }
}

export function classifyEccReview(
  report: string,
  changedFiles: Set<string>,
  reviewedFiles: Set<string>,
): EccReviewStatus {
  if (changedFiles.size === 0) return 'not_applicable'
  if ([...changedFiles].some((file) => !reviewedFiles.has(file))) return 'incomplete'
  const markers = [...report.matchAll(/REVIEW_STATUS:\s*(PASS|FINDINGS)\b/gi)]
  if (markers.length !== 1) return 'incomplete'
  return markers[0]?.[1]?.toUpperCase() === 'PASS' ? 'passed' : 'findings'
}

export function selectEccReviewFiles(changedFiles: Set<string>): { files: string[]; excludedFiles: string[] } {
  const nonReviewableFile = /(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|Gemfile\.lock|composer\.lock|poetry\.lock|uv\.lock)$|\.(?:png|jpe?g|gif|webp|ico|wasm|onnx|mp[34]|wav|flac|ogg|zip|7z|pdf|ttf|woff2?|otf)$/i
  const files: string[] = []
  const excludedFiles: string[] = []
  for (const file of changedFiles) {
    if (nonReviewableFile.test(file)) excludedFiles.push(file)
    else files.push(file)
  }
  return { files, excludedFiles }
}
