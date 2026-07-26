import type { AppSettings } from '../../shared/types'
import { DEFAULT_SETTINGS } from '../../shared/types'
import { app } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import { APP_DATA_DIR, SETTINGS_FILE } from '../../shared/constants'

// ===== 内存缓存 =====
// 避免每次 API 调用都读文件

let cached: AppSettings | null = null

function getSettingsPath(): string {
  const userDataPath = app.getPath('userData')
  const dir = path.join(userDataPath, APP_DATA_DIR)
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true })
  }
  return path.join(dir, SETTINGS_FILE)
}

export function loadSettings(): AppSettings {
  // 返回浅拷贝，防止调用方静默污染缓存
  if (cached) return { ...cached }

  const filePath = getSettingsPath()
  try {
    if (fs.existsSync(filePath)) {
      const data = fs.readFileSync(filePath, 'utf-8')
      const parsed = { ...DEFAULT_SETTINGS, ...JSON.parse(data) }
      cached = parsed
      return { ...parsed }
    }
  } catch (err) {
    console.error('Failed to load settings:', err)
  }
  cached = { ...DEFAULT_SETTINGS }
  return { ...cached }
}

export function saveSettings(settings: Partial<AppSettings>): AppSettings {
  const current = loadSettings()
  const updated = { ...current, ...settings }
  const filePath = getSettingsPath()
  try {
    fs.writeFileSync(filePath, JSON.stringify(updated, null, 2), 'utf-8')
    cached = updated // 磁盘写入成功后才更新缓存
    return { ...updated }
  } catch (err) {
    console.error('Failed to save settings:', err)
    // 写入失败时返回旧值，调用方可据此判断持久化是否成功
    return current
  }
}
