import { build } from 'esbuild'
import { readdir } from 'node:fs/promises'

const tests = (await readdir('tests')).filter((name) => name.endsWith('.test.ts'))
await build({
  entryPoints: tests.map((name) => `tests/${name}`),
  outdir: '.cache/test-bundles',
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  packages: 'external',
  sourcemap: 'inline',
})
