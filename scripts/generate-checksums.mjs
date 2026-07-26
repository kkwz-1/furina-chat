import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { stdout } from 'node:process'
import { fileURLToPath } from 'node:url'

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)))
const outputDirectory = join(projectRoot, 'dist')
const checksumPath = join(outputDirectory, 'SHA256SUMS.txt')

// Keep this list explicit so stale files in dist never enter a release manifest.
const releaseArtifacts = [
  'AI 桌面伙伴-Setup-1.1.0.exe',
  'AI 桌面伙伴-portable-1.1.0.exe',
]

async function sha256(filePath) {
  const hash = createHash('sha256')
  const stream = createReadStream(filePath)

  for await (const chunk of stream) {
    hash.update(chunk)
  }

  return hash.digest('hex')
}

const artifactPaths = releaseArtifacts.map((artifact) => join(outputDirectory, artifact))

await Promise.all(
  artifactPaths.map(async (artifactPath) => {
    const artifactStat = await stat(artifactPath)
    if (!artifactStat.isFile()) {
      throw new Error(`Release artifact is not a file: ${artifactPath}`)
    }
  }),
)

const checksumLines = []
for (const artifactPath of artifactPaths) {
  checksumLines.push(`${await sha256(artifactPath)} *${basename(artifactPath)}`)
}

await writeFile(checksumPath, `${checksumLines.join('\n')}\n`, 'utf8')
stdout.write(`Wrote ${checksumPath}\n`)
