#!/usr/bin/env node
/**
 * Keep the Codex plugin bundle in sync with the shared sources.
 *
 * Codex installs a plugin by copying its directory into a cache, so the bundle
 * cannot reach back into `lib/`. This script copies the two shared files into
 * `codex/lib/`, stamps the bundle's `package.json` and `plugin.json` with the
 * repository version, and — with `--check` — fails when the committed copy has
 * drifted. Run `node tools/sync-codex.mjs` after changing either shared file.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const CHECK = process.argv.includes('--check')

/** One file the bundle copies verbatim. */
const COPIES = ['lib/gerrit-core.js', 'lib/mcp-server.js']

/** Read a text file, or return undefined when it does not exist. */
async function readIfAny(path) {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined
    throw error
  }
}

const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'))
const pluginPath = join(ROOT, 'codex/.codex-plugin/plugin.json')
const plugin = JSON.parse(await readFile(pluginPath, 'utf8'))
plugin.version = pkg.version

/** The bundle's own package identity, stamped with the repository version. */
const codexPackage = {
  name: 'gerrit-review-codex',
  version: pkg.version,
  private: true,
  type: 'module',
  description: 'Codex plugin bundle for dsh-gerrit-review: MCP server plus skill.',
  license: 'MIT',
}

/** Every file whose committed content must match what this script would write. */
const wanted = [
  ...COPIES.map((path) => ({ path: join(ROOT, 'codex', path), content: readFile(join(ROOT, path), 'utf8') })),
  { path: join(ROOT, 'codex/package.json'), content: Promise.resolve(`${JSON.stringify(codexPackage, null, 2)}\n`) },
  { path: pluginPath, content: Promise.resolve(`${JSON.stringify(plugin, null, 2)}\n`) },
]

let drifted = 0
for (const entry of wanted) {
  const content = await entry.content
  const current = await readIfAny(entry.path)
  if (current === content) continue
  drifted += 1
  if (CHECK) {
    console.error(`drift: ${entry.path}`)
    continue
  }
  await mkdir(dirname(entry.path), { recursive: true })
  await writeFile(entry.path, content, 'utf8')
  console.error(`updated: ${entry.path}`)
}

if (CHECK) {
  if (drifted > 0) {
    console.error('The Codex bundle is stale. Run: node tools/sync-codex.mjs')
    process.exit(1)
  }
  console.log('The Codex bundle is in sync.')
}
