import { randomUUID } from 'node:crypto'
import type { ImageContent } from '@earendil-works/pi-ai/compat'
import type { DesktopSnapshotPreview } from '../../shared/conversation'

const DEFAULT_MAX_BYTES = 10 * 1024 * 1024
const DEFAULT_MAX_ENTRIES = 4
const PREVIEW_MAX_WIDTH = 480
const JPEG_PREVIEW_SWITCH_BYTES = 4 * 1024 * 1024
const DATA_URL_PREFIX_RE = /^data:([^;]+);base64,/i

export type DesktopSnapshotMode = 'screen' | 'clipboard'

export interface DesktopSnapshotPayload {
  /** Raw base64 string or binary image bytes (PNG/JPEG). */
  data: string | Uint8Array
  mimeType: 'image/png' | 'image/jpeg'
  previewDataUrl?: string
  sourceLabel: string
  width: number
  height: number
}

export interface DesktopSnapshotStoreOptions {
  maxBytes?: number
  maxEntries?: number
  captureScreen?: () => Promise<DesktopSnapshotPayload | null>
  captureClipboard?: () => Promise<DesktopSnapshotPayload | null>
}

interface StoredDesktopSnapshot {
  token: string
  image: ImageContent
  byteLength: number
}

interface ElectronNativeImage {
  isEmpty(): boolean
  getSize(): { width: number; height: number }
  toPNG(): Buffer
  toJPEG(quality: number): Buffer
  toDataURL(): string
  resize(options: { width?: number; height?: number }): ElectronNativeImage
}

async function loadElectron(): Promise<typeof import('electron')> {
  const mod = await import('electron')
  const candidate = (mod as unknown as { default?: unknown }).default ?? mod
  return candidate as typeof import('electron')
}

function encodeNativeImage(
  image: ElectronNativeImage,
  sourceLabel: string,
  maxBytes: number,
): DesktopSnapshotPayload | null {
  if (image.isEmpty()) return null
  const { width, height } = image.getSize()
  if (width <= 0 || height <= 0) return null

  const png = image.toPNG()
  let bytes: Buffer = png
  let mimeType: 'image/png' | 'image/jpeg' = 'image/png'
  if (png.byteLength > Math.min(maxBytes, JPEG_PREVIEW_SWITCH_BYTES)) {
    const jpeg = image.toJPEG(85)
    if (jpeg.byteLength < png.byteLength) {
      bytes = jpeg
      mimeType = 'image/jpeg'
    }
  }

  const previewImage = width > PREVIEW_MAX_WIDTH
    ? image.resize({ width: PREVIEW_MAX_WIDTH })
    : image
  const previewDataUrl = previewImage.toDataURL()

  return {
    data: bytes,
    mimeType,
    previewDataUrl,
    sourceLabel,
    width,
    height,
  }
}

async function defaultCaptureScreen(maxBytes: number): Promise<DesktopSnapshotPayload | null> {
  const electron = await loadElectron()
  if (!electron.desktopCapturer) {
    throw new Error('Electron desktopCapturer is unavailable')
  }
  const sources = await electron.desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: 1920, height: 1080 },
  })
  for (const source of sources) {
    const payload = encodeNativeImage(
      source.thumbnail as unknown as ElectronNativeImage,
      source.name || '主屏幕',
      maxBytes,
    )
    if (payload) return payload
  }
  return null
}

async function defaultCaptureClipboard(maxBytes: number): Promise<DesktopSnapshotPayload | null> {
  const electron = await loadElectron()
  if (!electron.clipboard) {
    throw new Error('Electron clipboard is unavailable')
  }
  const image = electron.clipboard.readImage() as unknown as ElectronNativeImage
  return encodeNativeImage(image, '剪贴板图片', maxBytes)
}

function normalizeBase64(data: string | Uint8Array): { base64: string; byteLength: number } {
  if (typeof data === 'string') {
    const stripped = data.replace(DATA_URL_PREFIX_RE, '').trim()
    return {
      base64: stripped,
      byteLength: Buffer.byteLength(stripped, 'base64'),
    }
  }
  const buffer = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
  return {
    base64: buffer.toString('base64'),
    byteLength: buffer.byteLength,
  }
}

/**
 * In-memory ephemeral snapshot store for user-authorized screen/clipboard captures.
 * Never persists raw image bytes to disk; tokens are single-use via `consume`.
 */
export class DesktopSnapshotStore {
  private readonly maxBytes: number
  private readonly maxEntries: number
  private readonly captureScreenFn: () => Promise<DesktopSnapshotPayload | null>
  private readonly captureClipboardFn: () => Promise<DesktopSnapshotPayload | null>
  private readonly entries = new Map<string, StoredDesktopSnapshot>()
  private totalBytes = 0

  constructor(options: DesktopSnapshotStoreOptions = {}) {
    const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
    if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
      throw new Error('DesktopSnapshotStore maxBytes must be a positive number')
    }
    const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES
    if (!Number.isFinite(maxEntries) || maxEntries <= 0) {
      throw new Error('DesktopSnapshotStore maxEntries must be a positive number')
    }
    this.maxBytes = Math.floor(maxBytes)
    this.maxEntries = Math.floor(maxEntries)
    this.captureScreenFn = options.captureScreen ?? (() => defaultCaptureScreen(this.maxBytes))
    this.captureClipboardFn = options.captureClipboard ?? (() => defaultCaptureClipboard(this.maxBytes))
  }

  get size(): number {
    return this.entries.size
  }

  get byteSize(): number {
    return this.totalBytes
  }

  async capture(mode: DesktopSnapshotMode = 'screen'): Promise<DesktopSnapshotPreview & { token: string }> {
    const payload = mode === 'clipboard'
      ? await this.captureClipboardFn()
      : await this.captureScreenFn()

    if (!payload) {
      throw new Error(mode === 'clipboard' ? 'CLIPBOARD_IMAGE_EMPTY' : 'DESKTOP_SNAPSHOT_EMPTY')
    }

    const { base64, byteLength } = normalizeBase64(payload.data)
    if (!base64 || byteLength <= 0) {
      throw new Error(mode === 'clipboard' ? 'CLIPBOARD_IMAGE_EMPTY' : 'DESKTOP_SNAPSHOT_EMPTY')
    }
    if (byteLength > this.maxBytes) {
      throw new Error('DESKTOP_SNAPSHOT_TOO_LARGE')
    }

    while (
      this.entries.size >= this.maxEntries
      || (this.totalBytes + byteLength > this.maxBytes && this.entries.size > 0)
    ) {
      const oldestKey = this.entries.keys().next().value
      if (oldestKey === undefined) break
      this.clear(oldestKey)
    }

    const token = randomUUID()
    const image: ImageContent = {
      type: 'image',
      data: base64,
      mimeType: payload.mimeType,
    }
    this.entries.set(token, { token, image, byteLength })
    this.totalBytes += byteLength

    const previewDataUrl = payload.previewDataUrl
      || `data:${payload.mimeType};base64,${base64}`

    return {
      token,
      previewDataUrl,
      sourceLabel: payload.sourceLabel,
      width: payload.width,
      height: payload.height,
    }
  }

  consume(token: string): ImageContent | null {
    const trimmed = token.trim()
    if (!trimmed) return null
    const entry = this.entries.get(trimmed)
    if (!entry) return null
    this.entries.delete(trimmed)
    this.totalBytes = Math.max(0, this.totalBytes - entry.byteLength)
    return entry.image
  }

  clear(token?: string): void {
    if (token !== undefined) {
      const entry = this.entries.get(token)
      if (!entry) return
      this.entries.delete(token)
      this.totalBytes = Math.max(0, this.totalBytes - entry.byteLength)
      return
    }
    this.entries.clear()
    this.totalBytes = 0
  }

  dispose(): void {
    this.clear()
  }
}
