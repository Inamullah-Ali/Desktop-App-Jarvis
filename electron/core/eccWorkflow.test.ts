import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  classifyEccReview,
  getDirectProjectCommand,
  getShadcnTailwindMajor,
  selectEccReviewFiles,
  selectEccWorkflow,
  shouldRetryEccModel,
} from './eccWorkflow.ts'

describe('ECC fast paths', () => {
  it('uses the detected package manager for package installation requests', () => {
    assert.equal(getDirectProjectCommand('Install styled-components in the project', 'package.json'), 'npm install styled-components')
    assert.equal(getDirectProjectCommand('Add @scope/package@2 --save-dev', 'pnpm-lock.yaml'), 'pnpm add @scope/package@2 --save-dev')
    assert.equal(getDirectProjectCommand('Install vite', 'yarn.lock'), 'yarn add vite')
    assert.equal(getDirectProjectCommand('pnpm add lodash --save-dev', 'package-lock.json'), 'pnpm add lodash --save-dev')
  })

  it('preserves explicit command flags and declines compound coding requests', () => {
    assert.equal(
      getDirectProjectCommand('Run npx shadcn@latest add button --yes --overwrite', 'package.json'),
      'npx shadcn@latest add button --yes --overwrite',
    )
    assert.equal(getDirectProjectCommand('Run npm run build in the project', 'package.json'), 'npm run build')
    assert.equal(getDirectProjectCommand('Run npm run build in React Website', 'package.json'), 'npm run build')
    assert.equal(getDirectProjectCommand('Install axios and update the app to use it', 'package.json'), null)
    assert.equal(getDirectProjectCommand('Install axios. Then update the app to use it.', 'package.json'), null)
    assert.equal(getDirectProjectCommand('Run a test for the app', 'package.json'), null)
  })

  it('uses the Shadcn CLI for initialization and component requests', () => {
    assert.equal(
      getDirectProjectCommand('Install Shadcn in React Website', 'package.json'),
      'npx shadcn@latest init -y -d',
    )
    assert.equal(
      getDirectProjectCommand('Add the button component with shadcn in React Website', 'package.json'),
      'npx shadcn@latest add button',
    )
    assert.equal(
      getDirectProjectCommand('Run npm install shadcn', 'package.json'),
      'npx shadcn@latest init -y -d',
    )
    assert.equal(
      getDirectProjectCommand('Run npx shadcn@latest add button --yes --overwrite', 'package.json'),
      'npx shadcn@latest add button --yes --overwrite',
    )
    assert.equal(
      getDirectProjectCommand('Install shadcn and update the app', 'package.json'),
      'npx shadcn@latest init -y -d',
    )
  })

  it('accepts only declared Tailwind CSS v3 and v4 versions for Shadcn setup', () => {
    assert.equal(getShadcnTailwindMajor('^3.4.17'), 3)
    assert.equal(getShadcnTailwindMajor('~4.0.6'), 4)
    assert.equal(getShadcnTailwindMajor('latest'), null)
    assert.equal(getShadcnTailwindMajor('^2.2.19'), null)
    assert.equal(getShadcnTailwindMajor(undefined), null)
  })

  it('tries fallback models after quota errors but stops for key and billing errors', () => {
    assert.equal(shouldRetryEccModel('quota_exceeded'), true)
    assert.equal(shouldRetryEccModel('invalid_key'), false)
    assert.equal(shouldRetryEccModel('permission_or_billing'), false)
    assert.equal(shouldRetryEccModel('unavailable'), true)
    assert.equal(shouldRetryEccModel('timeout'), true)
  })
})

describe('selectEccWorkflow', () => {
  it('selects TypeScript and React guidance for a React Native project', () => {
    const selection = selectEccWorkflow(
      'Create a React Native screen',
      'package.json dependencies: react-native, react, typescript, expo',
    )

    assert.deepEqual(selection.skillFiles, [
      'skills/tdd-workflow/SKILL.md',
      'skills/verification-loop/SKILL.md',
      'skills/typescript-patterns/SKILL.md',
      'skills/react-native-patterns/SKILL.md',
      'skills/react-patterns/SKILL.md',
      'skills/frontend-patterns/SKILL.md',
    ])
    assert.deepEqual(selection.reviewerFiles, [
      'agents/typescript-reviewer.md',
      'agents/react-reviewer.md',
    ])
    assert.ok(selection.ruleFiles.includes('rules/typescript/patterns.md'))
    assert.ok(selection.ruleFiles.includes('rules/react/hooks.md'))
  })

  it('selects Python-specific testing and review guidance', () => {
    const selection = selectEccWorkflow('Fix the Python script', 'pyproject.toml and pytest')

    assert.ok(selection.skillFiles.includes('skills/python-patterns/SKILL.md'))
    assert.ok(selection.skillFiles.includes('skills/python-testing/SKILL.md'))
    assert.ok(selection.reviewerFiles.includes('agents/python-reviewer.md'))
    assert.ok(!selection.skillFiles.includes('skills/typescript-patterns/SKILL.md'))
  })

  it('selects available .NET guidance and reviewer instructions', () => {
    const selection = selectEccWorkflow('Fix the C# service', 'project.csproj')

    assert.ok(selection.skillFiles.includes('skills/dotnet-patterns/SKILL.md'))
    assert.ok(selection.reviewerFiles.includes('agents/csharp-reviewer.md'))
  })

  it('adds security guidance only for security-sensitive tasks', () => {
    const selection = selectEccWorkflow('Update API key authorization', 'TypeScript')

    assert.ok(selection.skillFiles.includes('skills/security-review/SKILL.md'))
    assert.ok(selection.reviewerFiles.includes('agents/security-reviewer.md'))
    assert.ok(selection.ruleFiles.includes('rules/typescript/security.md'))
  })

  it('keeps generic coding tasks on the shared TDD and verification workflows', () => {
    const selection = selectEccWorkflow('Create a small script', 'project files')

    assert.deepEqual(selection.skillFiles, [
      'skills/tdd-workflow/SKILL.md',
      'skills/verification-loop/SKILL.md',
    ])
    assert.deepEqual(selection.reviewerFiles, [])
    assert.deepEqual(selection.ruleFiles, [])
  })

  it('accepts a clean review only when every changed file was read and there is one status marker', () => {
    const changedFiles = new Set(['src/page.tsx', 'src/page.test.tsx'])
    const reviewedFiles = new Set(changedFiles)

    assert.equal(classifyEccReview('REVIEW_STATUS: PASS', changedFiles, reviewedFiles), 'passed')
    assert.equal(classifyEccReview('REVIEW_STATUS: PASS', changedFiles, new Set(['src/page.tsx'])), 'incomplete')
    assert.equal(classifyEccReview('REVIEW_STATUS: PASS\nREVIEW_STATUS: FINDINGS', changedFiles, reviewedFiles), 'incomplete')
    assert.equal(classifyEccReview('REVIEW_STATUS: FINDINGS', changedFiles, reviewedFiles), 'findings')
    assert.equal(classifyEccReview('No changes', new Set(), new Set()), 'not_applicable')
  })

  it('reviews source files while listing generated lockfiles and binary assets separately', () => {
    const selection = selectEccReviewFiles(new Set([
      'src/app.tsx',
      'package-lock.json',
      'assets/icon.png',
    ]))

    assert.deepEqual(selection.files, ['src/app.tsx'])
    assert.deepEqual(selection.excludedFiles, ['package-lock.json', 'assets/icon.png'])
  })
})
