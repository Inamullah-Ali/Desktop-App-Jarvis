import { readFile, readdir } from 'node:fs/promises'
import { app } from 'electron'
import path from 'node:path'
import { existsSync } from 'node:fs'

export type SkillFile = {
  name: string
  path: string
  content: string
}

function skillsDirectory(): string {
  if (app.isPackaged) {
    const packaged = path.join(process.resourcesPath, 'skills')
    if (existsSync(packaged)) return packaged
  }
  return path.join(app.getAppPath(), 'electron', 'skills')
}

async function markdownFiles(directory: string): Promise<string[]> {
  const files: string[] = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name)
    if (entry.isDirectory()) files.push(...await markdownFiles(entryPath))
    else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) files.push(entryPath)
  }
  return files
}

export async function loadSkillFiles(category?: 'domain-skills' | 'interaction-skills'): Promise<SkillFile[]> {
  const root = skillsDirectory()
  const directories = category ? [path.join(root, category)] : [
    path.join(root, 'domain-skills'),
    path.join(root, 'interaction-skills'),
  ]
  const files: SkillFile[] = []
  for (const directory of directories) {
    if (!existsSync(directory)) continue
    for (const filePath of await markdownFiles(directory)) {
      files.push({
        name: path.relative(root, filePath).replace(/\\/g, '/'),
        path: filePath,
        content: await readFile(filePath, 'utf8'),
      })
    }
  }
  return files
}

export async function loadTaskSkillFiles(request: string): Promise<SkillFile[]> {
  const normalizedRequest = request.toLocaleLowerCase().replace(/[^a-z0-9]+/g, '')
  const files = await loadSkillFiles()
  const domainAliases: Record<string, string[]> = {
    'google-travel': ['googleflights', 'googlehotels', 'googlerestaurants', 'travel'],
    'job-boards': ['indeed', 'glassdoor'],
    'package-registries': ['npm', 'pypi'],
    'news-aggregation': ['news', 'multi-source']
  }
  const matchedDomains = new Set<string>()
  for (const file of files) {
    if (!file.name.startsWith('domain-skills/')) continue
    const domain = file.name.split('/')[1]
    if (!domain) continue
    const terms = [domain, ...(domainAliases[domain] ?? [])]
      .map((term) => term.toLocaleLowerCase().replace(/[^a-z0-9]+/g, ''))
      .filter((term) => term.length >= 3)
    if (terms.some((term) => normalizedRequest.includes(term))) matchedDomains.add(domain)
  }

  const interactionTerms: Record<string, RegExp> = {
    'connection.md': /connect|disconnect|reconnect|extension|browser agent/i,
    'tabs.md': /tab|page|website|browser|chrome|edge/i,
    'cookies.md': /cookie|session/i,
    'cross-origin-iframes.md': /iframe|embedded|cross.origin/i,
    'dialogs.md': /dialog|alert|confirm|popup/i,
    'downloads.md': /download|save|export|excel|spreadsheet|csv/i,
    'drag-and-drop.md': /drag|drop/i,
    'dropdowns.md': /dropdown|select option|menu option/i,
    'iframes.md': /iframe|frame/i,
    'network-requests.md': /network request|api request/i,
    'print-as-pdf.md': /print|pdf/i,
    'screenshots.md': /screenshot|screen capture/i,
    'scrolling.md': /scroll|page bottom|page top/i,
    'shadow-dom.md': /shadow dom/i,
    'uploads.md': /upload|attach file/i,
    'viewport.md': /viewport|window size/i
  }
  return files.filter((file) => {
    if (file.name.startsWith('domain-skills/')) {
      const domain = file.name.split('/')[1]
      return !!domain && matchedDomains.has(domain)
    }
    if (!file.name.startsWith('interaction-skills/')) return false
    const basename = file.name.split('/').pop() ?? ''
    if (basename === 'connection.md' || basename === 'tabs.md') return true
    return interactionTerms[basename]?.test(request) ?? false
  })
}

export function skillsPromptContext(files: SkillFile[], maxCharacters = 30_000): string {
  if (files.length === 0) return ''
  const sections: string[] = []
  let remaining = maxCharacters
  for (const file of files) {
    if (remaining <= 0) break
    const header = `\n\n### Skill: ${file.name}\n`
    const available = Math.max(0, remaining - header.length)
    if (available <= 0) break
    const content = file.content.slice(0, available)
    sections.push(`${header}${content}`)
    remaining -= header.length + content.length
  }
  return `Browser/domain and interaction skill references:${sections.join('')}`
}
