/**
 * A running turn as a person is shown it: one value folded from its events, which every surface
 * renders — the default rendering below for a chat, `spore send` and the API, a layout of its own
 * for the terminal or an embedder. Contract: ARCHITECTURE.md, "What a running turn shows".
 */

import { describeCall } from '../core/call-table.js'
import { endingOf } from '../core/ending.js'
import { durationText } from '../core/units.js'
import { appendAnnotation, lastEventSeq, readEvents, runningLimits, storable } from '../core/spore-dir.js'
import { RUNNING, stateOf } from '../core/state.js'
import { SporeError } from '../observability/errors.js'
import { turnsSince, watch } from './watch.js'

const HEADLINE_MAX = 200
const SLOW_MS = 5000
const LONG_MS = 60_000
const TERMINAL = new Set(['ask', 'quiet'])

export const createLive = ({ startedAt = null } = {}) => ({
  startedAt,
  rounds: 0,
  text: '',
  commentary: '',
  summary: '',
  notes: [],
  headline: null,
  calls: [],
  wrapping: null,
  heard: false,
  cells: [],
  stalled: null,
  notice: null,
  annotation: null,
  input: null,
  cached: 0,
  cost: 0,
  complete: null
})

const lastParagraph = (text) => text.split(/\n\s*\n/).map(part => part.trim()).filter(Boolean).at(-1) ?? ''

const headed = (live, text, source) => {
  if (!text) return false
  live.headline = { text, source }
  return true
}

const noted = (live, text) => {
  live.notes.push({ kind: 'note', text })
  live.notice = text
  return true
}

const describedOf = (event) => event.title === undefined
  // A turn its spore was upgraded under wrote `tool_start` without a description.
  ? describeCall(event.name, event.args)
  : { title: event.title, category: event.category, detail: event.detail }

/**
 * False when the event changes nothing a surface shows. The headline is, within a round, what the
 * model wrote for the person, else the last paragraph of its reasoning summary, else text it wrote
 * before a call — the answer is what comes last, never a headline. An answer the loop sent back
 * to the model is not the turn's, so what was written of it goes. A notice is what the loop is
 * doing about the round it is in, and goes with that round; `turn_end` leaves the value as new,
 * so one value follows a runner from a turn into the next.
 */
export function applyEvent (live, event) {
  switch (event.event) {
    case 'turn_start':
      live.startedAt = event.startedAt
      return true
    case 'turn_end':
      Object.assign(live, createLive())
      return true
    case 'round':
      live.rounds = event.index + 1
      live.commentary = ''
      live.summary = ''
      live.notice = null
      live.stalled = null
      live.cells = []
      return true
    case 'stream': {
      const woke = live.stalled !== null
      live.stalled = null
      if (event.kind === 'message') {
        live.text += event.delta
        return true
      }
      if (event.kind === 'commentary') {
        live.commentary += event.delta
        return headed(live, lastParagraph(live.commentary), 'commentary') || woke
      }
      if (event.kind === 'reasoning_summary') {
        live.summary += event.delta
        return (!live.commentary.trim() && headed(live, lastParagraph(live.summary), 'reasoning_summary')) || woke
      }
      return woke
    }
    case 'cells':
      live.cells = event.cells
      return true
    case 'mohdel_idle':
      live.stalled = { sinceMs: event.sinceMs }
      return true
    case 'recovery':
      if (event.action === 'retry') return noted(live, 'the model call failed — trying again')
      if (event.action === 'wait') return noted(live, 'the provider asked for a pause — waiting it out')
      return false
    case 'tool_start': {
      const note = live.text.trim()
      if (note) {
        live.notes.push({ kind: 'thought', text: note })
        if (!live.commentary.trim() && !live.summary.trim()) live.headline = { text: note, source: 'message' }
      }
      live.text = ''
      live.heard = false
      live.stalled = null
      live.calls.push({ callId: event.callId, name: event.name, args: event.args ?? {}, ...describedOf(event), startedAt: event.at ?? null, done: false })
      return true
    }
    case 'tool_end': {
      const call = live.calls.find(c => c.callId === event.callId)
      if (!call) return false
      Object.assign(call, {
        done: true,
        durationMs: event.durationMs,
        error: Boolean(event.error),
        outcome: event.outcome,
        exit: event.exit,
        killed: event.killed,
        signal: event.signal
      })
      return true
    }
    case 'annotation':
      live.annotation = event.text
      return true
    case 'usage':
      live.input = event.input + event.cacheRead + event.cacheWrite
      live.cached = event.cacheRead
      live.cost += event.cost
      live.stalled = null
      return true
    case 'interject':
      live.notes.push({ kind: 'note', text: 'a message arrived mid-turn' })
      live.heard = true
      return true
    case 'wrap':
      live.notes.push({ kind: 'note', text: event.asked ? 'wrapping up — asked to' : `wrapping up — reached its ${event.dimension} limit` })
      live.wrapping = { dimension: event.dimension, asked: event.asked === true }
      return true
    case 'unwrap':
      live.notes.push({ kind: 'note', text: `its ${event.dimension} limit was raised — carrying on` })
      live.wrapping = null
      return true
    case 'answer_check':
      if (!event.told) return false
      live.text = ''
      return noted(live, 'its answer check sent the answer back — correcting it')
    case 'schedule_refused':
      if (event.answered) return false
      live.text = ''
      return noted(live, 'a schedule it wrote will not fire — putting that right')
    case 'inconsistent_reply':
      live.text = ''
      return noted(live, 'the provider\'s reply contradicted itself — asking again')
    case 'compaction_started':
      return noted(live, `summarizing ${event.messages} earlier messages before the first round…`)
    case 'compaction':
      return noted(live, 'earlier turns summarized')
    case 'compaction_failed':
      return noted(live, `earlier turns are over their bound and were not summarized — ${event.why}`)
    case 'complete':
      live.complete = { stopReason: event.stopReason ?? 'answer', output: event.output ?? null }
      if (live.complete.output) live.text = live.complete.output
      return true
    default:
      return false
  }
}

/** The running turn from its events so far, or null before it has any. */
export function liveOf (events, options) {
  if (!events.length) return null
  const live = createLive(options)
  for (const event of events) applyEvent(live, event)
  return live
}

/**
 * The turn `ws` is running, from its events since the last turn ended and timed from its own start,
 * with the `seq` of the last event read for a caller following on; null when nothing runs, and
 * before the running turn has an event — the runner holds the lock a moment past the record it
 * made final, and an empty turn then would be the one that just ended.
 */
export function liveIn (ws) {
  if (stateOf(ws).state !== RUNNING) return null
  const ended = readEvents(ws, { event: 'turn_end' }).at(-1)?.seq ?? 0
  const events = readEvents(ws, { after: ended })
  if (!events.length) return null
  const live = createLive({ startedAt: runningLimits(ws)?.startedAt ?? null })
  for (const event of events) applyEvent(live, event)
  return { live, seq: events.at(-1).seq }
}

/**
 * The running turns of the spores a surface follows, each folded from the events it is handed:
 * the one place that says when a view starts and when it is over — its turn ended, or an event of
 * another turn arrived, a runner having carried straight on. `open` starts from where a spore's
 * running turn stands and answers the `seq` to read on from, null when nothing runs; `take` folds
 * one event and answers `{ live, changed }`, `live` null for the event that ended the turn;
 * `close` lets go of a view, of that turn's alone when one is named.
 */
export function createFollower ({ startedAt = (ws) => runningLimits(ws)?.startedAt ?? null } = {}) {
  const turns = new Map()
  return {
    open (ws) {
      turns.delete(ws)
      const running = liveIn(ws)
      if (!running) return null
      turns.set(ws, { turnId: null, live: running.live })
      return running.seq
    },
    take (ws, event) {
      const of = turns.get(ws)?.turnId
      if (event.event === 'turn_end' || (of && event.turnId && of !== event.turnId)) turns.delete(ws)
      if (event.event === 'turn_end') return { live: null, changed: true }
      if (!turns.has(ws)) turns.set(ws, { turnId: null, live: createLive({ startedAt: startedAt(ws) }) })
      const turn = turns.get(ws)
      turn.turnId ??= event.turnId ?? null
      return { live: turn.live, changed: applyEvent(turn.live, event) }
    },
    live: (ws) => turns.get(ws)?.live ?? null,
    close (ws, turnId) {
      if (turnId === undefined || turns.get(ws)?.turnId === turnId) turns.delete(ws)
    }
  }
}

/**
 * A line of the embedder's own — an estimate, a place in a queue — shown under the running turn's
 * header on every surface until `null` takes it away or the turn ends. `{ seq }`, or
 * `{ refused: 'idle' }` when nothing runs.
 */
export function annotateTurn (ws, text) {
  if (text !== null && !(typeof text === 'string' && text.trim() !== '' && text.length <= HEADLINE_MAX)) {
    throw new SporeError('an annotation is a line of text, or null to take it away', {
      type: 'ANNOTATION_INVALID',
      detail: `got ${typeof text === 'string' ? `${text.length} characters` : JSON.stringify(text)}, expected 1 to ${HEADLINE_MAX}`
    })
  }
  return appendAnnotation(ws, text === null ? null : storable(text))
}

const oneLine = (text) => Array.from(text, c => (c < ' ' || c === '\u007f' ? ' ' : c)).join('').replace(/\s+/g, ' ').trim()

function cut (text, max) {
  if (text.length <= max) return text
  const kept = text.slice(0, max - 1)
  const space = kept.lastIndexOf(' ')
  return `${(space > max / 2 ? kept.slice(0, space) : kept).trimEnd()}…`
}

const running = (call, now) => {
  const ms = call.startedAt === null ? 0 : now - Date.parse(call.startedAt)
  return ms >= LONG_MS ? ` — ${durationText(ms)}` : ''
}

const ending = (call) =>
  !call.done
    ? ''
    : call.outcome === 'exit'
      ? ` — exit ${call.exit}`
      : (call.outcome === undefined ? call.error : call.outcome !== 'ok')
          ? ' — failed'
          : call.durationMs >= SLOW_MS ? ` — ${Math.round(call.durationMs / 1000)} s` : ''

export const cellsLine = ({ precursor, started, ended }) => `${precursor}: ${started} cell${started === 1 ? '' : 's'} started, ${ended} ended`

/**
 * The default rendering: what the turn is doing, in a few lines of plain text. `brief` is the
 * model's note, the current call by its title, how many calls ran and for how long; `plain` adds how
 * the current call ended or how long it has run, how many cells of a fan-out have started and
 * ended, the last `notes` things that happened in the turn — a retry, an answer sent back, a
 * limit raised; what the model wrote before a call is the headline's — a model that has gone
 * silent, and why the turn is wrapping up; `details` shows the call's path or
 * command line. No bound, no count against a total and no spend — the terminal's own layout shows
 * those.
 */
export function renderLive (live, { level = 'plain', now = Date.now(), notes = 5 } = {}) {
  const calls = live.calls.filter(call => !TERMINAL.has(call.name))
  const elapsed = live.startedAt === null ? 0 : now - Date.parse(live.startedAt)
  const header = [
    'working…',
    calls.length ? `${calls.length} call${calls.length === 1 ? '' : 's'}` : null,
    elapsed >= 60_000 ? durationText(elapsed) : null
  ].filter(Boolean).join(' · ')
  const lines = [header]
  if (live.annotation) lines.push(cut(oneLine(live.annotation), HEADLINE_MAX))
  if (live.headline) lines.push(cut(oneLine(live.headline.text), HEADLINE_MAX))
  const current = calls.at(-1)
  if (current) lines.push(`· ${level === 'details' ? current.detail : current.title}${level === 'brief' ? '' : current.done ? ending(current) : running(current, now)}`)
  const wrapping = !live.wrapping ? null : level === 'brief' ? 'wrapping up' : live.wrapping.asked ? 'wrapping up — asked to' : `wrapping up — reached its ${live.wrapping.dimension} limit`
  if (level !== 'brief') {
    for (const cells of live.cells) lines.push(cellsLine(cells))
    const happened = live.notes.filter(note => note.kind === 'note' && note.text !== wrapping)
    for (const note of happened.slice(-notes)) lines.push(cut(oneLine(note.text), HEADLINE_MAX))
    if (live.stalled) lines.push(`waiting on the model — silent for ${durationText(live.stalled.sinceMs)}`)
  }
  if (wrapping) lines.push(wrapping)
  else if (live.heard) lines.push('heard you')
  return lines
}

/**
 * The running turn as data, for a surface that lays it out itself: what `renderLive` shows at
 * `level`, each call under an id that holds from one view to the next, and the answer as far as it
 * is written. `brief` is what the default rendering says there and no more: the calls by title,
 * with no ending and no time, no notes, and `wrappingUp` without the limit it is wrapping at.
 */
export function liveView (live, { level = 'plain' } = {}) {
  const brief = level === 'brief'
  return {
    startedAt: live.startedAt,
    annotation: live.annotation,
    headline: live.headline?.text ?? null,
    calls: live.calls.filter(call => !TERMINAL.has(call.name)).map(call => ({
      id: call.callId,
      title: level === 'details' ? call.detail : call.title,
      category: call.category,
      done: call.done,
      startedAt: brief ? null : call.startedAt,
      durationMs: brief || !call.done ? null : call.durationMs ?? null,
      ending: brief ? null : ending(call).replace(/^ — /, '') || null
    })),
    notes: brief ? [] : live.notes,
    cells: brief ? [] : live.cells,
    notice: brief ? null : live.notice,
    stalled: brief ? null : live.stalled,
    wrappingUp: live.wrapping !== null,
    wrapping: brief ? null : live.wrapping?.dimension ?? null,
    heard: live.heard,
    text: live.text
  }
}

/**
 * A spore's turns as a surface follows them, with nothing for it to fold. The first item is where
 * it stands — `{ seq, view, text }`, the running turn as `liveView` gives it at `level` with the
 * answer so far beside it, or `view: null` when nothing runs — so a caller that connects late or
 * again has everything, and needs no cursor. Then one item per change: `view` when what is shown
 * changed, `add` when the answer grew, `text` when it was replaced — an answer the loop sent back
 * is not the turn's. A turn that ends yields `{ seq, ended }`, its number, how it ended, its answer
 * and what it hands back, and the view starts over for a turn that follows. `{ seq }` alone is
 * the running turn's heartbeat, there to keep a relayed stream from going quiet. It ends as
 * `watch` does, and takes its `tick`, `grace` and `signal`.
 */
export async function * watchLive (ws, { level = 'plain', ...following } = {}) {
  const follower = createFollower()
  const nothing = { text: '', view: null, key: 'null' }
  const shown = () => {
    const live = follower.live(ws)
    if (!live) return nothing
    const { text, ...view } = liveView(live, { level })
    return { text, view, key: JSON.stringify(view) }
  }
  let seq = follower.open(ws) ?? lastEventSeq(ws)
  let last = shown()
  yield { seq, view: last.view, text: last.text }
  for await (const event of watch(ws, { ...following, after: seq })) {
    seq = event.seq
    if (event.event === 'heartbeat') {
      yield { seq }
      continue
    }
    if (!follower.take(ws, event).changed) continue
    if (event.event === 'turn_end') {
      const { record } = turnsSince(ws, event.turnNo - 1).ended[0]
      last = nothing
      yield {
        seq,
        ended: {
          turnNo: record.turnNo,
          ending: { ...endingOf(record), ...(level === 'brief' ? { detail: null } : {}) },
          output: record.output ?? null,
          deliverables: record.deliverables ?? [],
          deliverablesMore: record.deliverablesMore ?? 0
        }
      }
      continue
    }
    const now = shown()
    const item = { seq }
    if (now.key !== last.key) item.view = now.view
    if (now.text !== last.text) Object.assign(item, now.text.startsWith(last.text) ? { add: now.text.slice(last.text.length) } : { text: now.text })
    last = now
    if (Object.keys(item).length > 1) yield item
  }
}
