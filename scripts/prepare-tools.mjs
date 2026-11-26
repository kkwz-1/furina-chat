import { createHash } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { spawnSync } from 'node:child_process'
import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { platform } from 'node:process'

if (platform !== 'win32') throw new Error('Furina packages target Windows x64')
const root = resolve('.cache/pi-tools')
const binaries = [
  { name: 'rg', folder: 'ripgrep-14.1.1-x86_64-pc-windows-msvc',
    url: 'https://github.com/BurntSushi/ripgrep/releases/download/14.1.1/ripgrep-14.1.1-x86_64-pc-windows-msvc.zip',
    hash: 'd0f534024c42afd6cb4d38907c25cd2b249b79bbe6cc1dbee8e3e37c2b6e25a1',
    licenses: ['COPYING', 'LICENSE-MIT'] },
  { name: 'fd', folder: 'fd-v10.2.0-x86_64-pc-windows-msvc',
    url: 'https://github.com/sharkdp/fd/releases/download/v10.2.0/fd-v10.2.0-x86_64-pc-windows-msvc.zip',
    hash: '92ac9e6b0a0c6ecdab638ffe210dc786403fff4c66373604cf70df27be45e4fe',
    licenses: ['LICENSE-MIT', 'LICENSE-APACHE'] },
]
const digest = data => createHash('sha256').update(data).digest('hex')
await mkdir(join(root, 'bin'), { recursive: true })
await mkdir(join(root, 'downloads'), { recursive: true })
for (const binary of binaries) {
  const archive = join(root, 'downloads', `${binary.name}.zip`)
  let data = await readFile(archive).catch(() => null)
  if (!data || digest(data) !== binary.hash) {
    const response = await globalThis.fetch(binary.url, { signal: globalThis.AbortSignal.timeout(180_000) })
    if (!response.ok) throw new Error(`Tool download failed: ${response.status}`)
    data = Buffer.from(await response.arrayBuffer())
    if (digest(data) !== binary.hash) throw new Error(`Checksum mismatch: ${binary.name}`)
    await writeFile(archive, data)
  }
  const destination = join(root, 'downloads', binary.name)
  await mkdir(destination, { recursive: true })
  const result = spawnSync('tar.exe', ['-xf', archive, '-C', destination], { windowsHide: true, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`Tool extraction failed: ${result.stderr}`)
  const extracted = join(destination, binary.folder)
  await copyFile(join(extracted, `${binary.name}.exe`), join(root, 'bin', `${binary.name}.exe`))
  const licenses = join(root, 'licenses', binary.name)
  await mkdir(licenses, { recursive: true })
  for (const license of binary.licenses) await copyFile(join(extracted, license), join(licenses, license))
}
