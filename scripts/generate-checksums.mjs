import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { argv, stdout } from 'node:process'
import { fileURLToPath } from 'node:url'

const defaultProjectRoot = dirname(dirname(fileURLToPath(import.meta.url)))
const projectRoot = readProjectRoot(argv.slice(2), defaultProjectRoot)
const outputDirectory = join(projectRoot, 'dist')
const checksumPath = join(outputDirectory, 'SHA256SUMS.txt')
const packageJson = JSON.parse(
  await readFile(join(projectRoot, 'package.json'), 'utf8'),
)
const version = requireNonEmptyString(packageJson.version, 'version')
const productName = requireNonEmptyString(
  packageJson.build?.productName,
  'build.productName',
)

// Keep this list explicit so stale files in dist never enter a release manifest.
const releaseArtifacts = [
  `${productName}-Setup-${version}.exe`,
  `${productName}-portable-${version}.exe`,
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

function readProjectRoot(args, fallback) {
  if (args.length === 0) return fallback
  if (args.length === 2 && args[0] === '--project-root' && args[1]) {
    return args[1]
  }
  throw new Error('Usage: generate-checksums.mjs [--project-root <path>]')
}

function requireNonEmptyString(value, field) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`package.json ${field} must be a non-empty string`)
  }
  return value
}
