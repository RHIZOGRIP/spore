import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'

import { PRECURSOR_EXT } from '../delegation/definition.js'
import { runCheckCell } from './check-cell.js'
import { CHECK_DIR } from './spore-dir.js'

const NAME = 'request'
const MAX_CHARS = 1200

function validate (definition) {
  if (definition.name !== NAME) return 'the request cell must be named request'
  if (definition.model || definition.check || ['tools', 'reads', 'writes', 'enzymes', 'sources'].some(key => definition[key].length)) {
    return 'the request cell inherits the model and takes no tools, grants, enzymes, sources or check'
  }
}

/** A fresh cell sees only the incoming text. Its answer is advice, never a verdict. */
export async function requestCheck ({ ws, scratch, prompt, run, sig }) {
  const cell = join(ws, CHECK_DIR, NAME + PRECURSOR_EXT)
  if (!existsSync(cell)) return null
  try {
    const dir = mkdtempSync(join(scratch, 'request-check-'))
    try {
      const result = await runCheckCell({ name: NAME, cell, dir, prompt, run, sig, validate })
      if (result.failed) return result
      const suggestion = result.text.trim()
      if (!suggestion) return { failed: 'the cell gave an empty suggestion' }
      if (suggestion.length > MAX_CHARS) return { failed: `the suggestion exceeded ${MAX_CHARS} characters` }
      return { suggestion }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  } catch (err) {
    return { failed: err.message }
  }
}

export function requestNote (suggestion) {
  return [
    '[Independent verification suggestion from a cell. It may be wrong.',
    'Judge it against the request below. If supported, check the finished work against',
    'this case through its public interface. The request takes precedence.]',
    JSON.stringify(suggestion)
  ].join('\n')
}
