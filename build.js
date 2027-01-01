import { build } from 'esbuild'
import { mkdir, copyFile, readFile, writeFile } from 'node:fs/promises'
import { pluginManifestV1Schema } from '@paperclipai/shared'
import manifest from './src/manifest.js'
import pkg from './package.json' with { type: 'json' }
pluginManifestV1Schema.parse(manifest)
if (manifest.version !== pkg.version || manifest.id !== 'clipspan')
  throw Error('Plugin identity mismatch')
await mkdir('dist/ui', { recursive: true })
await build({
  entryPoints: ['src/ui.jsx'],
  platform: 'browser',
  target: 'es2022',
  bundle: true,
  external: ['react'],
  format: 'esm',
  outfile: 'dist/ui/index.js',
})
await copyFile('src/manifest.js', 'dist/manifest.js')
await build({entryPoints: ['src/operator.js'], bundle: true, format: 'esm', outfile: 'dist/ui/operator.js'})
await build({
  entryPoints: ['src/connect.js'],
  platform: 'node',
  target: 'node24',
  bundle: true,
  format: 'esm',
  outfile: 'dist/connect.js',
})
const result = await build({
  entryPoints: ['src/worker.js'],
  platform: 'node',
  target: 'node24',
  bundle: true,
  format: 'esm',
  outfile: 'dist/worker.js',
  // Drop bundled SDK implementation comments, retaining license notices.
  minifyWhitespace: true,
  legalComments: 'eof',
  metafile: true,
  banner: {
    js: `import {createRequire as makeRequire} from 'node:module';const require=makeRequire(import.meta.url);`,
  },
})
const modules = new Set(
  Object.keys(result.metafile.inputs)
    .filter((p) => p.startsWith('node_modules/'))
    .map((p) =>
      p
        .split('/')
        .slice(1, p.startsWith('node_modules/@') ? 3 : 2)
        .join('/'),
    ),
)
let notices = ''
for (const name of modules) {
  const root = `node_modules/${name}`
  const meta = JSON.parse(await readFile(`${root}/package.json`, 'utf8'))
  // The shared tarball omits its MIT file; the SDK includes the identical monorepo license.
  const license = await readFile(
    name === '@paperclipai/shared'
      ? 'node_modules/@paperclipai/plugin-sdk/LICENSE'
      : `${root}/LICENSE`,
    'utf8',
  )
  notices += `${name} ${meta.version}\n${license}\n\n`
}
await writeFile('dist/NOTICE.txt', notices)
