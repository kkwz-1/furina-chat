import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// Pi 0.85.1's search helpers omit windowsHide. Keep this platform patch narrow
// and fail on upstream changes instead of silently shipping a fork of the tools.
const root = 'node_modules/@earendil-works/pi-coding-agent'
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
if (version !== '0.85.1') throw new Error('Review Pi Windows helper patch before upgrading')
for (const tool of ['find', 'grep']) {
  const path = join(root, 'dist/core/tools', `${tool}.js`)
  const source = await readFile(path, 'utf8')
  const original = '{ stdio: ["ignore", "pipe", "pipe"] }'
  const patched = '{ stdio: ["ignore", "pipe", "pipe"], windowsHide: true }'
  if (source.includes(patched)) continue
  if (!source.includes(original)) throw new Error(`Pi ${tool} helper changed`)
  await writeFile(path, source.replace(original, patched))
}
