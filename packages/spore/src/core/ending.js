/**
 * How a finished turn ended, read once from its record for every surface that tells it.
 *
 * Contract: ARCHITECTURE.md, "How a turn ended is read once".
 */

const AT_A_LIMIT = /^(soft|hard):(.+)$/

/** What the record's `because` says of a turn that wrapped up because its owner asked it to. */
export const WRAP_ASKED = 'asked'
const ITS_OWN = new Set(['answer', 'question'])
const FINISHED = new Set(['answer', 'question', 'quiet'])

/**
 * @param {{ stopReason: string|null, concluded?: boolean, output?: string|null, because?: string|null, error?: string|null, detail?: string|null }} record
 * @returns {{ kind: 'answer'|'question'|'quiet'|'soft'|'hard'|'cancelled'|'error', dimension: string|null, asked: boolean, said: boolean, partial: boolean, unfinished: boolean, error: string|null, detail: string|null }}
 */
export function endingOf (record) {
  const limit = AT_A_LIMIT.exec(record.stopReason ?? '')
  const kind = limit ? limit[1] : record.stopReason ?? (record.concluded ? 'answer' : 'error')
  const said = Boolean(record.output)
  return {
    kind,
    dimension: limit ? limit[2] : null,
    asked: kind === 'soft' && record.because === WRAP_ASKED,
    said,
    partial: said && !ITS_OWN.has(kind),
    unfinished: !FINISHED.has(kind),
    error: record.error ?? null,
    detail: record.detail ?? null
  }
}

/** The stop reason and the error beside it, as a log line, a status and a chat name an ending: `hard:cost`, `error · KILLED`. */
export const endingLine = (record) => endingOf(record).asked ? 'wrapped up as asked' : [record.stopReason, record.error].filter(Boolean).join(' · ')
