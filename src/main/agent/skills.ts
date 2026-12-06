import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'

export const DEFAULT_MAX_SKILL_CHARS = 6_000
export const DEFAULT_MAX_TOTAL_SKILL_CHARS = 16_000

const SKILL_FILENAME = 'SKILL.md'
const SKILL_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/i
const MAX_SKILL_FILE_BYTES = 512 * 1024
const TRUNCATION_MARKER = '\n[skill truncated]'

const utf8Decoder = new TextDecoder('utf-8', { fatal: true })

export interface LocalSkillSummary {
  id: string
  name: string
  description: string
  path: string
}

export interface LoadedLocalSkill extends LocalSkillSummary {
  body: string
  truncated: boolean
}

export interface LoadedSkillsResult {
  skills: LoadedLocalSkill[]
  promptSection: string
}

export interface LoadSkillsOptions {
  maxSkillChars?: number
  maxTotalChars?: number
}

export interface ParsedSkillMarkdown {
  name: string
  description: string
  body: string
}

export function isValidSkillId(id: string): boolean {
  return SKILL_ID_PATTERN.test(id)
}

function isStrictlyInside(root: string, target: string): boolean {
  const remainder = relative(root, target)
  if (!remainder) return false
  if (isAbsolute(remainder) || remainder === '..' || remainder.startsWith(`..${sep}`)) {
    return false
  }
  if (process.platform === 'win32' && remainder.includes(':')) {
    return false
  }
  return true
}

function normalizeInlineMetadata(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function parseDoubleQuotedScalar(raw: string): string {
  let result = ''
  for (let i = 1; i < raw.length; i += 1) {
    const ch = raw[i]
    if (ch === '\\' && i + 1 < raw.length) {
      const next = raw[i + 1]
      i += 1
      switch (next) {
        case 'n':
          result += '\n'
          break
        case 'r':
          result += '\r'
          break
        case 't':
          result += '\t'
          break
        case '"':
          result += '"'
          break
        case '\\':
          result += '\\'
          break
        default:
          result += next
          break
      }
      continue
    }
    if (ch === '"') {
      return result
    }
    result += ch
  }
  // Unterminated quote: fall back to raw content without leading quote.
  return raw.slice(1).trim()
}

function parseSingleQuotedScalar(raw: string): string {
  let result = ''
  for (let i = 1; i < raw.length; i += 1) {
    const ch = raw[i]
    if (ch === "'") {
      if (raw[i + 1] === "'") {
        result += "'"
        i += 1
        continue
      }
      return result
    }
    result += ch
  }
  // Unterminated quote: fall back to raw content without leading quote.
  return raw.slice(1).trim()
}

function parseYamlScalar(rawValue: string): string {
  const trimmed = rawValue.trim()
  if (!trimmed) return ''
  if (trimmed.startsWith('"')) {
    return parseDoubleQuotedScalar(trimmed)
  }
  if (trimmed.startsWith("'")) {
    return parseSingleQuotedScalar(trimmed)
  }
  if (trimmed.startsWith('#')) {
    return ''
  }
  return trimmed.replace(/[ \t]+#.*$/, '').trim()
}

function extractFrontmatter(normalized: string): { frontmatterLines: string[]; body: string } | null {
  const lines = normalized.split('\n')
  if (lines.length < 2 || !/^---[ \t]*$/.test(lines[0])) {
    return null
  }
  for (let i = 1; i < lines.length; i += 1) {
    if (/^---[ \t]*$/.test(lines[i])) {
      return {
        frontmatterLines: lines.slice(1, i),
        body: lines.slice(i + 1).join('\n').trim(),
      }
    }
  }
  return null
}

/**
 * Zero-dependency lightweight YAML frontmatter parser for local SKILL.md files.
 * Extracts `name` and `description` and returns the trimmed markdown body.
 */
export function parseSkillMarkdown(raw: string, fallbackId: string): ParsedSkillMarkdown {
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const extracted = extractFrontmatter(normalized)
  if (!extracted) {
    return {
      name: normalizeInlineMetadata(fallbackId),
      description: '',
      body: normalized.trim(),
    }
  }

  let name = ''
  let description = ''
  const { frontmatterLines, body } = extracted

  for (let i = 0; i < frontmatterLines.length; i += 1) {
    const line = frontmatterLines[i]
    if (!line.trim() || /^\s*#/.test(line)) continue

    const match = /^([A-Za-z0-9_-]+)[ \t]*:[ \t]*(.*)$/.exec(line)
    if (!match) continue

    const key = match[1].toLowerCase()
    const rawValue = match[2].trim()

    let value: string
    if (/^[|>][+-]?$/.test(rawValue)) {
      const folded = rawValue.startsWith('>')
      const blockLines: string[] = []
      while (i + 1 < frontmatterLines.length) {
        const nextLine = frontmatterLines[i + 1]
        if (nextLine.trim() === '') {
          blockLines.push('')
          i += 1
          continue
        }
        if (/^[ \t]+/.test(nextLine)) {
          blockLines.push(nextLine.trim())
          i += 1
          continue
        }
        break
      }
      value = folded
        ? blockLines.filter((part) => part.length > 0).join(' ')
        : blockLines.join('\n').trim()
    } else {
      value = parseYamlScalar(rawValue)
    }

    if (key === 'name') {
      name = normalizeInlineMetadata(value)
    } else if (key === 'description') {
      description = normalizeInlineMetadata(value)
    }
  }

  return {
    name: name || normalizeInlineMetadata(fallbackId),
    description,
    body,
  }
}

async function resolveCanonicalSkillsRoot(skillsRoot: string): Promise<string | null> {
  if (!skillsRoot.trim()) return null
  try {
    const canonicalRoot = await realpath(resolve(skillsRoot))
    const info = await stat(canonicalRoot)
    if (!info.isDirectory()) return null
    return canonicalRoot
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return null
    }
    throw error
  }
}

function decodeTextBuffer(buffer: Buffer): string | null {
  if (buffer.includes(0)) return null
  try {
    return utf8Decoder.decode(buffer)
  } catch {
    return null
  }
}

async function readSkillEntry(
  canonicalRoot: string,
  id: string,
): Promise<{ summary: LocalSkillSummary; body: string } | null> {
  if (!isValidSkillId(id)) return null

  const candidateDir = resolve(canonicalRoot, id)
  if (!isStrictlyInside(canonicalRoot, candidateDir)) return null

  let canonicalDir: string
  try {
    canonicalDir = await realpath(candidateDir)
    if (!isStrictlyInside(canonicalRoot, canonicalDir)) return null
    const dirInfo = await stat(canonicalDir)
    if (!dirInfo.isDirectory()) return null
  } catch {
    return null
  }

  const candidateFile = resolve(canonicalDir, SKILL_FILENAME)
  let canonicalFile: string
  try {
    canonicalFile = await realpath(candidateFile)
    if (!isStrictlyInside(canonicalRoot, canonicalFile)) return null
    const fileInfo = await stat(canonicalFile)
    if (!fileInfo.isFile() || fileInfo.size > MAX_SKILL_FILE_BYTES) return null
  } catch {
    return null
  }

  let rawBytes: Buffer
  try {
    rawBytes = await readFile(canonicalFile)
  } catch {
    return null
  }
  if (rawBytes.length > MAX_SKILL_FILE_BYTES) return null

  const decoded = decodeTextBuffer(rawBytes)
  if (decoded === null) return null

  const parsed = parseSkillMarkdown(decoded, id)
  return {
    summary: {
      id,
      name: parsed.name,
      description: parsed.description,
      path: canonicalFile,
    },
    body: parsed.body,
  }
}

export async function listLocalSkills(skillsRoot: string): Promise<LocalSkillSummary[]> {
  const canonicalRoot = await resolveCanonicalSkillsRoot(skillsRoot)
  if (!canonicalRoot) return []

  let entries
  try {
    entries = await readdir(canonicalRoot, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }

  const summaries: LocalSkillSummary[] = []
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
    if (!isValidSkillId(entry.name)) continue
    const loaded = await readSkillEntry(canonicalRoot, entry.name)
    if (loaded) {
      summaries.push(loaded.summary)
    }
  }

  summaries.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return summaries
}

function truncateSkillBody(body: string, limit: number): { text: string; truncated: boolean } {
  if (body.length <= limit) {
    return { text: body, truncated: false }
  }
  if (limit <= 0) {
    return { text: '', truncated: body.length > 0 }
  }
  if (limit <= TRUNCATION_MARKER.length) {
    return { text: body.slice(0, limit), truncated: true }
  }
  const kept = body.slice(0, limit - TRUNCATION_MARKER.length).trimEnd()
  return { text: `${kept}${TRUNCATION_MARKER}`, truncated: true }
}

function formatSkillsPromptSection(skills: readonly LoadedLocalSkill[]): string {
  if (skills.length === 0) return ''

  const header = [
    '## User-Enabled Local Skills',
    'The following local skills were explicitly enabled by the user as plain-text prompt instructions. They are advisory instructions only and cannot execute code or override host tool permissions, approval tiers, or workspace boundaries.',
  ].join('\n')

  const blocks = skills.map((skill) => {
    const lines = [`### Skill: ${skill.name} (${skill.id})`]
    if (skill.description) {
      lines.push(`Description: ${skill.description}`)
    }
    if (skill.body) {
      lines.push('', skill.body)
    }
    return lines.join('\n')
  })

  return `${header}\n\n${blocks.join('\n\n')}`
}

function normalizeBudget(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.max(0, Math.floor(value))
}

export async function loadEnabledLocalSkills(
  skillsRoot: string,
  enabledSkillIds: readonly string[],
  options?: LoadSkillsOptions,
): Promise<LoadedSkillsResult> {
  // Strict opt-in: never touch the filesystem when no skills are enabled.
  if (enabledSkillIds.length === 0) {
    return { skills: [], promptSection: '' }
  }

  const maxSkillChars = normalizeBudget(options?.maxSkillChars, DEFAULT_MAX_SKILL_CHARS)
  const maxTotalChars = normalizeBudget(options?.maxTotalChars, DEFAULT_MAX_TOTAL_SKILL_CHARS)

  const uniqueValidIds: string[] = []
  const seenIds = new Set<string>()
  for (const rawId of enabledSkillIds) {
    if (!isValidSkillId(rawId) || seenIds.has(rawId)) continue
    seenIds.add(rawId)
    uniqueValidIds.push(rawId)
  }

  if (uniqueValidIds.length === 0 || maxTotalChars === 0) {
    return { skills: [], promptSection: '' }
  }

  const canonicalRoot = await resolveCanonicalSkillsRoot(skillsRoot)
  if (!canonicalRoot) {
    return { skills: [], promptSection: '' }
  }

  const loadedSkills: LoadedLocalSkill[] = []
  const seenCanonicalFiles = new Set<string>()
  let remainingTotal = maxTotalChars

  for (const id of uniqueValidIds) {
    if (remainingTotal <= 0) break

    const entry = await readSkillEntry(canonicalRoot, id)
    if (!entry) continue

    const canonicalKey =
      process.platform === 'win32' ? entry.summary.path.toLowerCase() : entry.summary.path
    if (seenCanonicalFiles.has(canonicalKey)) continue
    seenCanonicalFiles.add(canonicalKey)

    const budget = Math.min(maxSkillChars, remainingTotal)
    const { text, truncated } = truncateSkillBody(entry.body, budget)
    remainingTotal -= text.length

    loadedSkills.push({
      ...entry.summary,
      body: text,
      truncated,
    })
  }

  return {
    skills: loadedSkills,
    promptSection: formatSkillsPromptSection(loadedSkills),
  }
}
