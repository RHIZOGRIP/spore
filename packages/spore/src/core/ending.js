/**
 * How a finished turn ended, read once from its record for every surface that tells it.
 *
 * Contract: ARCHITECTURE.md, "How a turn ended is read once".
 */

const AT_A_LIMIT = /^(soft|hard):(.+)$/
const ITS_OWN = new Set(['answer', 'question'])

/**
 * @param {{ stopReason: string|null, concluded?: boolean, output?: string|null, error?: string|null, detail?: string|null }} record
 * @returns {{ kind: 'answer'|'question'|'quiet'|'soft'|'hard'|'cancelled'|'error', dimension: string|null, said: boolean, partial: boolean, error: string|null, detail: string|null }}
 */
export function endingOf (record) {
  const limit = AT_A_LIMIT.exec(record.stopReason ?? '')
  const kind = limit ? limit[1] : record.stopReason ?? (record.concluded ? 'answer' : 'error')
  const said = Boolean(record.output)
  return {
    kind,
    dimension: limit ? limit[2] : null,
    said,
    partial: said && !ITS_OWN.has(kind),
    error: record.error ?? null,
    detail: record.detail ?? null
  }
}

/** The stop reason and the error beside it, as a log line, a status and a chat name an ending: `hard:cost`, `error · KILLED`. */
export const endingLine = (record) => [record.stopReason, record.error].filter(Boolean).join(' · ')
