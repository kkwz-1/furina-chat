import { generateUnifiedPatch } from '@earendil-works/pi-coding-agent'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { resolveWorkspacePath, resolveWorkspaceRoot } from './workspace'

const DEFAULT_MAX_BYTES_PER_FILE = 2 * 1024 * 1024
const MAX_DIFF_CHARS = 32_000
const DIFF_TRUNCATION_SUFFIX = '\n... [diff truncated]'

export interface EditSnapshotStoreOptions {
  snapshotRoot: string
  maxBytesPerFile?: number
}

export interface PendingEditCapture {
  readonly id: string
  readonly sessionId: string
  readonly workspaceRoot: string
  readonly targetPath: string
  readonly relativePath: string
  readonly existedBefore: boolean
  readonly backupPath: string | null
  readonly metadataPath: string | null
}

export interface SessionFileChange {
  id: string
  sessionId: string
  relativePath: string
  existedBefore: boolean
  diff: string
  timestamp: number
  reverted: boolean
}

interface StoredFileChange extends SessionFileChange {
  backupPath: string | null
}

function validateSessionId(sessionId: string): string {
  const trimmed = sessionId.trim()
  if (
    !trimmed ||
    trimmed === '.' ||
    trimmed === '..' ||
    /[\\/:*?"<>|\0]/.test(trimmed)
  ) {
    throw new Error(`Invalid sessionId for edit snapshot: "${sessionId}"`)
  }
  return trimmed
}

function toPosixRelativePath(workspaceRoot: string, targetPath: string): string {
  const rel = relative(workspaceRoot, targetPath)
  if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) {
    throw new Error('Target path must be a file inside the workspace')
  }
  return rel.split(sep).join('/')
}

function truncateDiff(diff: string, maxChars = MAX_DIFF_CHARS): string {
  if (diff.length <= maxChars) return diff
  const limit = Math.max(0, maxChars - DIFF_TRUNCATION_SUFFIX.length)
  let end = limit
  if (end > 0) {
    const lastCode = diff.charCodeAt(end - 1)
    // Avoid splitting a UTF-16 surrogate pair.
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
      end -= 1
    }
  }
  return `${diff.slice(0, end)}${DIFF_TRUNCATION_SUFFIX}`
}

function toPublicChange(record: StoredFileChange): SessionFileChange {
  return {
    id: record.id,
    sessionId: record.sessionId,
    relativePath: record.relativePath,
    existedBefore: record.existedBefore,
    diff: record.diff,
    timestamp: record.timestamp,
    reverted: record.reverted,
  }
}

export class EditSnapshotStore {
  private readonly snapshotRoot: string
  private readonly maxBytesPerFile: number
  private readonly changesBySession = new Map<string, StoredFileChange[]>()
  private readonly pendingCaptures = new Map<string, string>()
  private readonly touchedSessions = new Set<string>()

  constructor(options: EditSnapshotStoreOptions) {
    if (!options.snapshotRoot.trim()) {
      throw new Error('snapshotRoot must be a non-empty directory path')
    }
    const maxBytes = options.maxBytesPerFile ?? DEFAULT_MAX_BYTES_PER_FILE
    if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
      throw new Error('maxBytesPerFile must be a positive number')
    }
    this.snapshotRoot = resolve(options.snapshotRoot)
    this.maxBytesPerFile = Math.floor(maxBytes)
  }

  private getSessionDir(sessionId: string): string {
    const safeSessionId = validateSessionId(sessionId)
    const dir = resolve(this.snapshotRoot, safeSessionId)
    const rel = relative(this.snapshotRoot, dir)
    if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) {
      throw new Error(`Session snapshot directory escaped snapshotRoot: "${sessionId}"`)
    }
    return dir
  }

  async captureBeforeEdit(
    sessionId: string,
    workspaceRoot: string,
    targetPath: string,
  ): Promise<PendingEditCapture> {
    const safeSessionId = validateSessionId(sessionId)
    const canonicalRoot = await resolveWorkspaceRoot(workspaceRoot)
    const resolvedTarget = await resolveWorkspacePath(canonicalRoot, targetPath, true)
    const relativePath = toPosixRelativePath(canonicalRoot, resolvedTarget)

    const id = randomUUID()
    const sessionDir = this.getSessionDir(safeSessionId)

    let existingBytes: Buffer | null = null
    try {
      const targetStat = await stat(resolvedTarget)
      if (!targetStat.isFile()) {
        throw new Error(`Cannot snapshot non-file target: ${relativePath}`)
      }
      if (targetStat.size > this.maxBytesPerFile) {
        throw new Error(
          `File "${relativePath}" exceeds snapshot size limit (${this.maxBytesPerFile} bytes)`,
        )
      }
      const bytes = await readFile(resolvedTarget)
      if (bytes.byteLength > this.maxBytesPerFile) {
        throw new Error(
          `File "${relativePath}" exceeds snapshot size limit (${this.maxBytesPerFile} bytes)`,
        )
      }
      existingBytes = bytes
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error
      }
    }

    await mkdir(sessionDir, { recursive: true })
    this.touchedSessions.add(safeSessionId)

    let backupPath: string | null = null
    let metadataPath: string | null = null
    const existedBefore = existingBytes !== null

    if (existingBytes !== null) {
      backupPath = join(sessionDir, `${id}.bak`)
      await writeFile(backupPath, existingBytes)
    } else {
      metadataPath = join(sessionDir, `${id}.meta.json`)
      await writeFile(
        metadataPath,
        JSON.stringify({ id, sessionId: safeSessionId, relativePath, existedBefore: false }),
        'utf8',
      )
    }

    this.pendingCaptures.set(id, safeSessionId)
    return {
      id,
      sessionId: safeSessionId,
      workspaceRoot: canonicalRoot,
      targetPath: resolvedTarget,
      relativePath,
      existedBefore,
      backupPath,
      metadataPath,
    }
  }

  async discardCapture(capture: PendingEditCapture): Promise<void> {
    this.pendingCaptures.delete(capture.id)
    if (capture.backupPath) {
      await rm(capture.backupPath, { force: true })
    }
    if (capture.metadataPath) {
      await rm(capture.metadataPath, { force: true })
    }
  }

  async commitEdit(
    capture: PendingEditCapture,
    afterContent: string,
  ): Promise<SessionFileChange> {
    if (this.pendingCaptures.get(capture.id) !== capture.sessionId) {
      throw new Error(`Edit capture "${capture.id}" is unknown or already committed`)
    }

    let beforeContent = ''
    if (capture.existedBefore) {
      if (!capture.backupPath) {
        throw new Error(`Missing backup path for edit capture "${capture.id}"`)
      }
      beforeContent = await readFile(capture.backupPath, 'utf8')
    }

    const rawDiff = generateUnifiedPatch(capture.relativePath, beforeContent, afterContent)
    const diff = truncateDiff(rawDiff)

    const record: StoredFileChange = {
      id: capture.id,
      sessionId: capture.sessionId,
      relativePath: capture.relativePath,
      existedBefore: capture.existedBefore,
      diff,
      timestamp: Date.now(),
      reverted: false,
      backupPath: capture.backupPath,
    }

    this.pendingCaptures.delete(capture.id)
    const sessionRecords = this.changesBySession.get(capture.sessionId) ?? []
    sessionRecords.unshift(record)
    this.changesBySession.set(capture.sessionId, sessionRecords)

    return toPublicChange(record)
  }

  list(sessionId: string): SessionFileChange[] {
    const records = this.changesBySession.get(sessionId)
    if (!records) return []
    return records.map(toPublicChange)
  }

  async revert(
    sessionId: string,
    workspaceRoot: string,
    changeId: string,
  ): Promise<SessionFileChange> {
    const records = this.changesBySession.get(sessionId)
    const record = records?.find((item) => item.id === changeId)
    if (!record) {
      throw new Error(`Edit snapshot "${changeId}" not found for session "${sessionId}"`)
    }
    if (record.reverted) {
      throw new Error(`Edit snapshot "${changeId}" has already been reverted`)
    }

    const canonicalRoot = await resolveWorkspaceRoot(workspaceRoot)
    const resolvedTarget = await resolveWorkspacePath(canonicalRoot, record.relativePath, true)

    const existingLink = await lstat(resolvedTarget).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    })
    if (existingLink?.isSymbolicLink()) {
      throw new Error(`Refusing to revert through symbolic link: ${record.relativePath}`)
    }

    if (record.existedBefore) {
      if (!record.backupPath) {
        throw new Error(`Missing backup bytes for edit snapshot "${changeId}"`)
      }
      const backupBytes = await readFile(record.backupPath)
      await mkdir(dirname(resolvedTarget), { recursive: true })
      await writeFile(resolvedTarget, backupBytes)
    } else {
      try {
        await unlink(resolvedTarget)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw error
        }
      }
    }

    record.reverted = true
    return toPublicChange(record)
  }

  async clearSession(sessionId: string): Promise<void> {
    const safeSessionId = validateSessionId(sessionId)
    for (const [captureId, ownerSessionId] of this.pendingCaptures.entries()) {
      if (ownerSessionId === safeSessionId) {
        this.pendingCaptures.delete(captureId)
      }
    }
    this.changesBySession.delete(safeSessionId)
    this.touchedSessions.delete(safeSessionId)
    const sessionDir = this.getSessionDir(safeSessionId)
    await rm(sessionDir, { recursive: true, force: true })
  }

  async dispose(): Promise<void> {
    const sessions = new Set<string>([
      ...this.touchedSessions,
      ...this.changesBySession.keys(),
    ])
    this.changesBySession.clear()
    this.pendingCaptures.clear()
    this.touchedSessions.clear()

    await Promise.all(
      Array.from(sessions, (sessionId) =>
        rm(this.getSessionDir(sessionId), { recursive: true, force: true }),
      ),
    )
  }
}
