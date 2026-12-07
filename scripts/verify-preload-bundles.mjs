import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const preloadFiles = [
  resolve('out/preload/index.js'),
  resolve('out/preload/mascot.js'),
  resolve('out/preload/quickbar.js'),
]

for (const file of preloadFiles) {
  const source = await readFile(file, 'utf8')
  const localModuleReference =
    /\brequire\(\s*['"]\.{1,2}[\\/]/.test(source)
    || /\b(?:import|export)\s+(?:[^'"]+\s+from\s+)?['"]\.{1,2}[\\/]/.test(
      source,
    )

  if (localModuleReference) {
    throw new Error(
      `Sandboxed preload must be a self-contained file: ${file}`,
    )
  }
}
