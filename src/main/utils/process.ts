import { execSync } from 'child_process'
import type { ChildProcess } from 'child_process'

/**
 * 同步杀掉子进程及其整棵进程树。
 *
 * GPT-SoVITS / Genie-TTS 的 Python 服务会 fork 推理 worker 子进程，
 * 单纯 kill 父进程会留下占住端口的孙进程。退出时（before-quit）必须同步杀树，
 * 因为 setTimeout 延迟 kill 在 Electron 进程退出后不会触发。
 *
 * Windows 用 taskkill /T /F；其他平台退化为 kill 父进程
 * （本应用仅打包 Windows，detached:false 无法用进程组杀）。
 */
export function killProcessTree(proc: ChildProcess): void {
  const pid = proc.pid
  if (!pid) return
  try {
    if (process.platform === 'win32') {
      execSync(`taskkill /pid ${pid} /T /F`, { stdio: 'ignore' })
    } else {
      try { proc.kill('SIGKILL') } catch { /* already dead */ }
    }
  } catch {
    // 进程已退出或无权限——忽略
  }
}
