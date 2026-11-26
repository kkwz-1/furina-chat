import electron from 'electron'
const { app } = electron
import { join, dirname, sep } from 'path'
import { existsSync } from 'fs'

/**
 * 解析用户配置的资源路径，处理开发/打包两种模式。
 *
 * - 绝对路径（C:\... 或 /... 或 \\...）→ 原样返回
 * - 空字符串 → 返回空字符串（调用方自行 fallback）
 * - 相对路径 → 打包后解析到 resources/ 目录；开发模式保持相对（CWD = 项目根）
 */
export function resolveAssetPath(userPath: string): string {
  if (!userPath) return ''
  // Windows 盘符绝对路径 或 UNC 网络路径
  if (/^[A-Za-z]:[/\\]/.test(userPath) || userPath.startsWith('\\\\')) return userPath
  // Unix 绝对路径
  if (userPath.startsWith('/')) return userPath
  // 相对路径 → 打包模式下解析到 resources/
  if (app.isPackaged) {
    // 使用 path.resolve 消除 ../ 防止逃逸 resourcesPath
    const resolved = join(process.resourcesPath, userPath)
    // 安全检查：确保解析后的路径仍在 resourcesPath 内
    // Windows 文件系统大小写不敏感，需统一小写比较，并加 sep 防止 "resourcesPathX" 误匹配
    const norm = (p: string) => p.toLowerCase() + sep
    if (!norm(resolved).startsWith(norm(process.resourcesPath))) {
      console.warn(`[paths] Path traversal blocked: "${userPath}" → "${resolved}"`)
      return ''
    }
    return resolved
  }
  // 开发模式：保持原样（CWD = 项目根目录）
  return userPath
}

/**
 * 获取内置 ONNX 模型的路径。
 * 按优先级尝试：
 * 1. 用户配置的路径（已由调用方 resolveAssetPath）
 * 2. 应用 resources 目录（extraResources 打包的）
 * 3. 应用同级目录（便携版手动放置 genie-tts-model/）
 * 4. 开发模式项目根目录
 */
export function findOnnxModelDir(): string {
  // 先检查 resources 目录（NSIS 安装 + extraResources）
  if (app.isPackaged) {
    const resourcesPath = join(process.resourcesPath, 'genie-tts-model', 'furina')
    if (existsSync(resourcesPath)) return resourcesPath
    // 便携版：检查 exe 同级目录
    const exeDir = dirname(app.getPath('exe'))
    const portablePath = join(exeDir, 'genie-tts-model', 'furina')
    if (existsSync(portablePath)) return portablePath
  }
  // 开发模式
  const devPath = join(app.getAppPath(), 'genie-tts-model', 'furina')
  if (existsSync(devPath)) return devPath
  return ''
}

/**
 * 获取内置参考音频的路径。
 * 按优先级尝试：
 * 1. 用户配置的路径（已由调用方 resolveAssetPath）
 * 2. 应用 resources 目录（extraResources 打包的）
 * 3. 开发模式项目根目录
 */
export function findRefAudio(): string {
  if (app.isPackaged) {
    const resourcesPath = join(process.resourcesPath, 'ref_normal.wav')
    if (existsSync(resourcesPath)) return resourcesPath
    const exeDir = dirname(app.getPath('exe'))
    const portablePath = join(exeDir, 'ref_normal.wav')
    if (existsSync(portablePath)) return portablePath
  }
  const devPath = join(app.getAppPath(), 'ref_normal.wav')
  if (existsSync(devPath)) return devPath
  return ''
}
