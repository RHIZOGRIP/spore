import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { PRECURSOR_EXT, parseDefinition } from '../delegation/definition.js'
import { NATIVE_DIR } from '../native.js'
import { exitText } from './command.js'
import { CHECK_DIR } from './spore-dir.js'
import { TOOL_NAMES } from './tool-names.js'
import { durationText } from './units.js'

/** Past the cell's own hard wall, which `spore-spawn` enforces: only a supervisor that hangs. */
const BEYOND_WALL_MS = 30_000

const SPAWN_BIN = join(NATIVE_DIR, 'spore-spawn')
const PROMPT = 'in.md'
const ANSWER = 'data/answer.md'

export const quote = (text) => `'${String(text).replace(/'/g, "'\\''")}'`

export const ranText = (ran, started, errAbs) => {
  if (ran.spawnError) return `could not start — ${ran.spawnError}`
  if (ran.killed) return `was stopped after ${durationText(Date.now() - started)}`
  if (ran.exit !== 0) return exitText({ exit: ran.exit, signal: ran.signal, stderr: readFileSync(errAbs, 'utf8') })
  return null
}

// The native supervisor loads the owner's checks/<name>.cmk again and applies
// the cell's confinement, model choice and share of the turn's allowance.
export async function runCheckCell ({ name, cell, dir, prompt, run, sig, validate }) {
  const definition = parseDefinition(readFileSync(cell, 'utf8'), { knownTools: TOOL_NAMES, cell: true })
  if (definition.error) return { failed: `${CHECK_DIR}/${name}${PRECURSOR_EXT} ${definition.error}` }
  if (validate) {
    const failed = validate(definition)
    if (failed) return { failed }
  }
  const cellWs = join(dir, 'cell')
  mkdirSync(join(cellWs, 'data'), { recursive: true })
  writeFileSync(join(cellWs, PROMPT), prompt)
  const errAbs = join(dir, 'cell.err')
  const wallMs = definition.limits.wall.hard + BEYOND_WALL_MS
  const started = Date.now()
  const ran = await run({
    command: [SPAWN_BIN, '--check', name, '--ws', cellWs, '--prompt', PROMPT, '--answer', ANSWER].map(quote).join(' '),
    inAbs: null,
    outAbs: join(dir, 'cell.out'),
    errAbs,
    confined: false,
    timeoutMs: wallMs,
    idleMs: wallMs,
    sig
  })
  const failed = ranText(ran, started, errAbs)
  if (failed) return { failed: `the cell ${failed}` }
  const answered = join(cellWs, ANSWER)
  if (!existsSync(answered)) return { failed: 'the cell gave no answer' }
  return { text: readFileSync(answered, 'utf8') }
}
