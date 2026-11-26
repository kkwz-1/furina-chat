import { lstat, realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, parse, relative, resolve, sep } from 'node:path'

function assertInside(root: string, target: string): void {
  const remainder = relative(root, target)
  if (isAbsolute(remainder) || remainder === '..' || remainder.startsWith(`..${sep}`)) {
    throw new Error('路径超出当前工作目录')
  }
  if (process.platform === 'win32' && /[:]/.test(remainder)) {
    throw new Error('不支持文件流路径')
  }
}

export async function resolveWorkspaceRoot(input: string): Promise<string> {
  const root = await realpath(resolve(input))
  if (root === parse(root).root || !(await stat(root)).isDirectory()) {
    throw new Error('请选择一个项目文件夹')
  }
  return root
}

/** Resolve existing ancestors too: a not-yet-created file may sit under a junction. */
export async function resolveWorkspacePath(
  root: string,
  input: string,
  writing = false,
): Promise<string> {
  const target = resolve(root, input)
  assertInside(root, target)
  let ancestor = target
  for (;;) {
    try {
      const canonical = await realpath(ancestor)
      assertInside(root, canonical)
      return resolve(canonical, relative(ancestor, target))
    } catch (error) {
      if (!writing || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      // Do not treat a dangling symlink as a new directory.
      const link = await lstat(ancestor).catch((cause: unknown) => {
        if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause
        return null
      })
      if (link) throw new Error('无法解析目标真实路径')
      const parent = dirname(ancestor)
      if (parent === ancestor) throw error
      assertInside(root, parent)
      ancestor = parent
    }
  }
}
