import { describe, it, expect, afterAll } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { showPlugin } from '@rhizogrip/spore'

const run = promisify(execFile)
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const MANIFEST = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const SCRATCH = mkdtempSync(join(tmpdir(), 'spore-plugin-media-'))

afterAll(() => rmSync(SCRATCH, { recursive: true, force: true }))

describe('the media plugin', () => {
  it('is a plugin spore accepts, on a machine with the programs it needs', () => {
    const shown = showPlugin('media', { configFile: join(SCRATCH, 'no-config.json') })
    expect(shown).toMatchObject({ package: '@rhizogrip/spore-plugin-media', allowed: false })
    expect(Object.keys(shown.needs)).toEqual(MANIFEST.spore.needs)
  })

  it('runs the example its reference shows, with the output it shows', async () => {
    const ws = join(SCRATCH, 'ws')
    mkdirSync(join(ws, 'data'), { recursive: true })
    const { needs } = showPlugin('media', { configFile: join(SCRATCH, 'no-config.json') })
    const [, script, output] = readFileSync(join(ROOT, 'reference.md'), 'utf8').match(/```sh\n([\s\S]*?)```\n+```\n([\s\S]*?)```/)
    for (const name of MANIFEST.spore.needs) expect(script, name).toContain(`${name} `)
    const { stdout } = await run('/bin/sh', ['-e', '-c', script], { cwd: ws, env: { PATH: Object.values(needs).map(at => dirname(at)).join(':') } })
    expect(stdout.trim()).toBe(output.trim())
  }, 60000)
})
