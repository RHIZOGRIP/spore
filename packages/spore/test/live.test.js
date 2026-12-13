import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdirSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { annotateTurn, applyEvent, createFollower, createLive, liveIn, liveOf, liveView, renderLive, watchLive } from '../src/library/live.js'
import { describeCall } from '../src/core/call-table.js'
import { acquireLock, appendEvents, appendTurn, readEvents, releaseLock } from '../src/core/spore-dir.js'
import { native } from '../src/native.js'

const BRAVE = [{ name: 'brave/1', tools: ['exec', 'wsexec'], program: '^"?\\$SPORE_BRAVE"?\\s*(.*)$', title: 'searching the web', category: 'search', detail: 'search $1' }]
const written = (name, args, callId) => ({ event: 'tool_start', name, args, callId })
const start = (name, args, callId = 'c1') => ({ ...written(name, args, callId), ...describeCall(name, args, BRAVE) })
const end = (callId, over = {}) => ({ event: 'tool_end', callId, durationMs: 10, error: false, outcome: 'ok', ...over })
const said = (text) => ({ event: 'stream', kind: 'message', delta: text })

const STARTED = '2026-10-17T10:00:00.000Z'
const at = (ms) => Date.parse(STARTED) + ms

const shown = (events, options = {}) => renderLive(liveOf(events, { startedAt: STARTED }), { now: at(0), ...options })

describe('the default rendering of a running turn', () => {
  it('says what kind of call runs, and never what it was given', () => {
    const live = createLive({ startedAt: STARTED })
    const seen = []
    for (const event of [
      start('read', { path: 'data/secret-client.pdf' }, 'a'),
      start('exec', { command: 'grep -r secret /etc' }, 'b'),
      start('wsexec', { command: 'node "$SPORE_SOURCE" forgejo --path api/v1/repos/acme/x --out data/x.json' }, 'c'),
      start('exec', { command: '"$SPORE_BRAVE" acme merger rumours', out: 'data/s.txt' }, 'd')
    ]) {
      applyEvent(live, event)
      seen.push(renderLive(live, { now: at(0) }))
    }
    expect(seen.map(lines => lines.at(-1))).toEqual(['· reading a file', '· running a command', '· asking forgejo', '· searching the web'])
    expect(seen.at(-1)[0]).toBe('working… · 4 calls')
    expect(seen.flat().join('\n')).not.toMatch(/secret|acme|etc|api/)
  })

  it('shows a conversation that asked for details the command or the path, spore\'s programs by name', () => {
    expect(shown([start('read', { path: 'data/report.md' })], { level: 'details' }).at(-1)).toBe('· reading data/report.md')
    expect(shown([start('wsexec', { command: 'node "$SPORE_SOURCE" forgejo --path api/v1/repos/acme/x/issues --out data/x.json' })], { level: 'details' }).at(-1))
      .toBe('· source forgejo --path api/v1/repos/acme/x/issues --out data/x.json')
    expect(shown([start('exec', { command: 'git log --oneline -5\ngit status' })], { level: 'details' }).at(-1)).toBe('· running git log --oneline -5')
  })

  it('shows what the turn wrote of a call, and describes one written before its spore was upgraded from the runtime\'s rows', () => {
    const told = { ...written('read', { path: 'data/c.pdf' }, 'a'), title: 'reading the contract', category: 'read', detail: 'reading data/c.pdf' }
    expect(shown([told]).at(-1)).toBe('· reading the contract')
    expect(shown([told], { level: 'details' }).at(-1)).toBe('· reading data/c.pdf')
    expect(shown([written('exec', { command: 'node "$SPORE_SOURCE" ledger --month 9' }, 'b')]).at(-1)).toBe('· asking ledger')
    expect(shown([written('exec', { command: '"$SPORE_BRAVE" acme' }, 'c')]).at(-1)).toBe('· running a command')
  })

  it('says how the current call ended when it was slow, said no or failed — except to a brief conversation', () => {
    const ran = (over) => [start('exec', { command: 'x' }, 'a'), end('a', over)]
    expect(shown(ran({ durationMs: 14_200 })).at(-1)).toBe('· running a command — 14 s')
    expect(shown(ran({ outcome: 'exit', exit: 1, error: true })).at(-1)).toBe('· running a command — exit 1')
    expect(shown(ran({ outcome: 'killed', killed: 'idle', error: true })).at(-1)).toBe('· running a command — failed')
    expect(shown([start('exec', { command: 'x' }, 'a'), { event: 'tool_end', callId: 'a', durationMs: 10, error: true }]).at(-1)).toBe('· running a command — failed')
    expect(shown(ran({ outcome: 'exit', exit: 1, error: true }), { level: 'brief' }).at(-1)).toBe('· running a command')
    expect(shown([start('exec', { command: 'x' }, 'a')]).at(-1)).toBe('· running a command')
  })

  it('counts neither a question nor a quiet ending as a call, and shows nothing of an event it has no use for', () => {
    expect(shown([{ event: 'round', index: 3 }, start('quiet', { because: 'x' }), { event: 'complete', output: null, stopReason: 'quiet' }])).toEqual(['working…'])
    expect(shown([{ event: 'round', index: 0 }, said('the answer'), { event: 'complete', output: 'the answer' }])).toEqual(['working…'])
    expect(shown([start('read', { path: 'a' }, 'a'), start('ask', { question: 'which?' }, 'b')])).toEqual(['working… · 1 call', '· reading a file'])
    expect(liveOf([], { startedAt: STARTED })).toBe(null)
  })

  it('heads it with what the model wrote before a call, as one line cut short, and never with the answer', () => {
    expect(shown([said('Found the contract.\n\nReading the fees '), said('section next.'), start('read', { path: 'c.pdf' })]))
      .toEqual(['working… · 1 call', 'Found the contract. Reading the fees section next.', '· reading a file'])
    expect(shown([start('read', { path: 'c.pdf' }), said('The fee is 3 %.')])).toEqual(['working… · 1 call', '· reading a file'])
    const long = shown([said(`${'word '.repeat(80)}`), start('read', { path: 'c.pdf' })])[1]
    expect(long.length).toBeLessThanOrEqual(200)
    expect(long.endsWith('word…')).toBe(true)
    expect(shown([said('one\u0007two\u001b[31m'), start('read', { path: 'c.pdf' })])[1]).toBe('one two [31m')
  })

  it('drops an answer the loop sent back to the model, and says why the turn goes on', () => {
    const checked = liveOf([said('See *Necropolitics* p1.'), { event: 'answer_check', round: 0, by: 'program', verdict: 'tell', tell: 'cite by id', told: true, afterTelling: false }, said('See dq4!p1.')])
    expect(checked.text).toBe('See dq4!p1.')
    expect(checked.notes).toEqual([{ kind: 'note', text: 'its answer check sent the answer back — correcting it' }])
    const passed = liveOf([said('See dq4!p1.'), { event: 'answer_check', round: 0, by: 'program', verdict: 'ok', told: false, afterTelling: false }])
    expect(passed).toMatchObject({ text: 'See dq4!p1.', notes: [] })
    const second = liveOf([said('one'), { event: 'answer_check', round: 1, by: 'program', verdict: 'tell', tell: 'again', told: false, afterTelling: true }])
    expect(second).toMatchObject({ text: 'one', notes: [] })
    const scheduled = liveOf([said('I will remind you.'), { event: 'schedule_refused', round: 1, schedules: [], answered: false }, said('No reminder is set.')])
    expect(scheduled.text).toBe('No reminder is set.')
    expect(scheduled.notes).toEqual([{ kind: 'note', text: 'a schedule it wrote will not fire — putting that right' }])
    expect(liveOf([said('I will remind you.'), { event: 'schedule_refused', round: 2, schedules: [], answered: true }]).text).toBe('I will remind you.')
    const resent = liveOf([said('Reading it now.'), { event: 'inconsistent_reply', round: 3, model: 'anthropic/claude-haiku-5-5', warning: 'inconsistentReply', detail: 'end_turn' }, said('Here it is.')])
    expect(resent.text).toBe('Here it is.')
    expect(resent.notes).toEqual([{ kind: 'note', text: 'the provider\'s reply contradicted itself — asking again' }])
  })

  it('heads it with what the model wrote for the person, else the last paragraph of its reasoning summary, never its raw reasoning', () => {
    const stream = (kind, delta) => ({ event: 'stream', kind, delta })
    const round = (index) => ({ event: 'round', index })
    expect(shown([round(0), stream('reasoning', 'raw thought'), stream('reasoning_summary', '**Dates**\n\nCounting back 90 days '), stream('reasoning_summary', 'from 31 March.')])[1])
      .toBe('Counting back 90 days from 31 March.')
    expect(shown([round(0), stream('reasoning_summary', 'Counting back.'), stream('commentary', 'Reading the lease first.'), stream('reasoning_summary', 'More.')])[1])
      .toBe('Reading the lease first.')
    expect(shown([round(0), stream('reasoning_summary', 'Counting back.'), said('I will read it.'), start('read', { path: 'a' })])[1])
      .toBe('Counting back.')
    expect(shown([round(0), stream('commentary', 'Reading the lease.'), start('read', { path: 'a' }), round(1), stream('reasoning_summary', 'Now the notice.')])[1])
      .toBe('Now the notice.')
    expect(shown([round(0), stream('reasoning', 'raw thought')])).toEqual(['working…'])
  })

  it('says for how long once a minute has passed, and never a bound', () => {
    const events = [start('read', { path: 'a' }, 'a'), start('read', { path: 'b' }, 'b')]
    expect(shown(events, { now: at(45_000) })[0]).toBe('working… · 2 calls')
    expect(shown(events, { now: at(3 * 60_000 + 10_000) })[0]).toBe('working… · 2 calls · 3m')
    expect(renderLive(liveOf(events, { startedAt: null }), { now: at(600_000) })[0]).toBe('working… · 2 calls')
  })

  it('says why it is wrapping up, the reason to all but a brief conversation, until the limit is raised', () => {
    const wrapped = [start('read', { path: 'a' }), { event: 'wrap', dimension: 'cost' }]
    expect(shown(wrapped).at(-1)).toBe('wrapping up — reached its cost limit')
    expect(shown(wrapped, { level: 'brief' }).at(-1)).toBe('wrapping up')
    expect(shown([...wrapped, { event: 'unwrap', dimension: 'cost', soft: 2, hard: 3 }]).slice(-2)).toEqual(['wrapping up — reached its cost limit', 'its cost limit was raised — carrying on'])
  })

  it('says a message was heard until the turn makes its next call', () => {
    const heard = [start('read', { path: 'a' }, 'a'), { event: 'interject', round: 2 }]
    expect(shown(heard).at(-1)).toBe('heard you')
    expect(shown([...heard, start('read', { path: 'b' }, 'b')]).slice(-2)).toEqual(['· reading a file', 'a message arrived mid-turn'])
  })
})

describe('a running turn as data', () => {
  const view = (events, options) => liveView(liveOf(events, { startedAt: STARTED }), options)

  it('lists its calls as the default rendering names them, each with how it ended, and never a question', () => {
    const events = [start('read', { path: 'data/report.md' }, 'a'), end('a', { outcome: 'exit', exit: 1, error: true }), start('exec', { command: 'x' }, 'b'), end('b'), start('ask', { question: 'which?' }, 'c')]
    expect(view(events).calls).toEqual([
      expect.objectContaining({ title: 'reading a file', done: true, ending: 'exit 1' }),
      expect.objectContaining({ title: 'running a command', done: true, ending: null })
    ])
    expect(view(events, { level: 'details' }).calls[0].title).toBe('reading data/report.md')
    expect(JSON.stringify(view(events))).not.toMatch(/report/)
  })

  it('carries what the default rendering says beside the calls, and for a brief conversation the calls by title and no more', () => {
    const events = [start('read', { path: 'a' }, 'a'), end('a', { outcome: 'exit', exit: 1, error: true }), { event: 'compaction' }, { event: 'wrap', dimension: 'rounds' }]
    expect(view(events)).toMatchObject({ wrappingUp: true, wrapping: 'rounds', heard: false, notes: expect.any(Array), notice: 'earlier turns summarized', text: expect.any(String) })
    expect(view(events).calls[0]).toMatchObject({ id: 'a', ending: 'exit 1' })
    expect(view(events, { level: 'brief' })).toMatchObject({
      calls: [{ id: 'a', title: 'reading a file', category: 'read', done: true, startedAt: null, durationMs: null, ending: null }],
      notes: [],
      notice: null,
      stalled: null,
      wrappingUp: true,
      wrapping: null
    })
  })

  it('says how long the current call has run, what the loop does about its round, and a model gone silent — none of it to a brief conversation', () => {
    const long = [{ event: 'tool_start', name: 'exec', args: { command: 'x' }, callId: 'a', title: 'running a command', category: 'execute', detail: 'running x', at: STARTED }]
    expect(renderLive(liveOf(long, { startedAt: STARTED }), { now: at(240_000) }).at(-1)).toBe('· running a command — 4m')
    expect(renderLive(liveOf(long, { startedAt: STARTED }), { now: at(240_000), level: 'brief' }).at(-1)).toBe('· running a command')

    const retried = [{ event: 'round', index: 0 }, { event: 'recovery', action: 'retry', reason: 'RETRYABLE_ERROR', attempt: 1, delay: 1000 }]
    expect(renderLive(liveOf(retried, { startedAt: STARTED }), { now: at(0) })).toContain('the model call failed — trying again')
    expect(renderLive(liveOf(retried, { startedAt: STARTED }), { now: at(0), level: 'brief' })).toEqual(['working…'])
    const later = liveOf([...retried, { event: 'round', index: 1 }, ...Array.from({ length: 5 }, () => ({ event: 'compaction' }))], { startedAt: STARTED })
    expect(renderLive(liveOf([...retried, { event: 'round', index: 1 }], { startedAt: STARTED }), { now: at(0) })).toEqual(['working…', 'the model call failed — trying again'])
    expect(renderLive(later, { now: at(0) })).toEqual(['working…', ...Array(5).fill('earlier turns summarized')])
    expect(renderLive(later, { now: at(0), notes: 1 })).toEqual(['working…', 'earlier turns summarized'])

    const silent = [{ event: 'round', index: 0 }, { event: 'mohdel_idle', sinceMs: 45_000 }]
    expect(renderLive(liveOf(silent, { startedAt: STARTED }), { now: at(0) })).toContain('waiting on the model — silent for 45s')
    expect(renderLive(liveOf([...silent, { event: 'stream', kind: 'message', delta: 'so' }], { startedAt: STARTED }), { now: at(0) })).toEqual(['working…'])
  })

  it('says how many cells of a fan-out have started and ended, until the round is over — and nothing of it to a brief conversation', () => {
    const fanned = [{ event: 'round', index: 0 }, start('wsexec', { command: 'node fanout.js' }, 'a'), { event: 'cells', cells: [{ precursor: 'summarize', started: 12, ended: 9, usd: 0.4215 }, { precursor: 'check', started: 1, ended: 0, usd: 0 }] }]
    expect(renderLive(liveOf(fanned, { startedAt: STARTED }), { now: at(0) })).toEqual(expect.arrayContaining(['summarize: 12 cells started, 9 ended', 'check: 1 cell started, 0 ended']))
    expect(renderLive(liveOf(fanned, { startedAt: STARTED }), { now: at(0), level: 'brief' }).join('\n')).not.toMatch(/started/)
    expect(view(fanned).cells).toEqual([{ precursor: 'summarize', started: 12, ended: 9, usd: 0.4215 }, { precursor: 'check', started: 1, ended: 0, usd: 0 }])
    expect(view(fanned, { level: 'brief' }).cells).toEqual([])
    expect(liveOf([...fanned, { event: 'round', index: 1 }], { startedAt: STARTED }).cells).toEqual([])
  })

  it('starts over when its turn ends, timed from the next one\'s start', () => {
    const live = liveOf([start('read', { path: 'a' }, 'a'), { event: 'stream', kind: 'message', delta: 'done' }], { startedAt: STARTED })
    applyEvent(live, { event: 'turn_end' })
    expect(live).toEqual(createLive())
    applyEvent(live, { event: 'turn_start', startedAt: '2026-10-01T00:00:00.000Z' })
    expect(live.startedAt).toBe('2026-10-01T00:00:00.000Z')
  })
})

describe('a line of the embedder\'s own', () => {
  const WS = resolve(dirname(fileURLToPath(import.meta.url)), '.live-workspace')

  beforeEach(() => {
    rmSync(WS, { recursive: true, force: true })
    mkdirSync(WS, { recursive: true })
  })

  afterEach(() => {
    rmSync(WS, { recursive: true, force: true })
  })

  it('shows under the header at every level, until it is taken away', () => {
    const annotated = [start('read', { path: 'a' }), { event: 'annotation', text: 'usually 30 s –\n2 min' }]
    for (const level of ['brief', 'plain', 'details']) expect(shown(annotated, { level })[1]).toBe('usually 30 s – 2 min')
    expect(shown([...annotated, { event: 'annotation', text: null }])).toEqual(shown([start('read', { path: 'a' })]))
  })

  it('is written to the running turn alone, and only as a line', () => {
    expect(annotateTurn(WS, 'usually 2 min')).toEqual({ refused: 'idle' })
    native.beginTurn(WS)
    expect(annotateTurn(WS, 'usually 2 min').seq).toBeGreaterThan(0)
    expect(liveOf(readEvents(WS)).annotation).toBe('usually 2 min')
    annotateTurn(WS, null)
    expect(liveOf(readEvents(WS)).annotation).toBe(null)
    for (const line of ['', '  ', 'x'.repeat(201), 3, undefined]) {
      expect(() => annotateTurn(WS, line)).toThrow(expect.objectContaining({ type: 'ANNOTATION_INVALID' }))
    }
  })
})

describe('the turn a spore is running', () => {
  const WS = resolve(dirname(fileURLToPath(import.meta.url)), '.live-running-workspace')
  const event = (fields) => appendEvents(WS, [{ v: 1, at: STARTED, runId: 'r1', ...fields }])

  beforeEach(() => {
    rmSync(WS, { recursive: true, force: true })
    mkdirSync(WS, { recursive: true })
  })

  afterEach(() => {
    releaseLock(WS)
    rmSync(WS, { recursive: true, force: true })
  })

  it('is none while the runner still holds the lock past the turn it made final, until the next turn says something', () => {
    acquireLock(WS)
    event({ event: 'round', index: 0 })
    event({ event: 'complete', stopReason: 'answer', output: 'done' })
    appendTurn(WS, { startedAt: STARTED, runId: 'r1', stopReason: 'answer', concluded: true, output: 'done' })
    event({ event: 'turn_end' })
    expect(liveIn(WS)).toBe(null)

    event({ event: 'round', index: 0 })
    const running = liveIn(WS)
    expect(running.live).toMatchObject({ rounds: 1, complete: null })
    expect(running.seq).toBe(readEvents(WS).at(-1).seq)
  })

  it('is followed from where it stands, its view over when it ends or when an event of another turn arrives', () => {
    const follower = createFollower({ startedAt: () => STARTED })
    expect(follower.open(WS)).toBe(null)
    expect(follower.live(WS)).toBe(null)

    acquireLock(WS)
    event({ event: 'round', index: 0 })
    event(start('read', { path: 'a' }, 'a'))
    expect(follower.open(WS)).toBe(readEvents(WS).at(-1).seq)
    const first = follower.live(WS)
    expect(first.calls).toHaveLength(1)

    expect(follower.take(WS, { event: 'heartbeat', turnId: 't1' })).toEqual({ live: first, changed: false })
    expect(follower.take(WS, { ...end('a'), turnId: 't1' })).toEqual({ live: first, changed: true })
    const next = follower.take(WS, { event: 'round', index: 0, turnId: 't2' })
    expect(next.live).not.toBe(first)
    expect(next.live).toMatchObject({ startedAt: STARTED, rounds: 1, calls: [] })

    follower.close(WS, 't1')
    expect(follower.live(WS)).toBe(next.live)
    expect(follower.take(WS, { event: 'turn_end', turnId: 't2' })).toEqual({ live: null, changed: true })
    expect(follower.live(WS)).toBe(null)

    follower.take(WS, { event: 'round', index: 0, turnId: 't3' })
    follower.close(WS, 't3')
    expect(follower.live(WS)).toBe(null)
  })

  it('is followed as data: where it stands first, then each change, the answer by what was added, and how it ended', async () => {
    acquireLock(WS)
    event({ event: 'turn_start', startedAt: STARTED })
    event({ event: 'round', index: 0 })
    event({ event: 'stream', kind: 'message', delta: 'Hel' })
    const leaving = new AbortController()
    const items = watchLive(WS, { tick: 10, signal: leaving.signal })
    const next = async () => (await items.next()).value

    const first = await next()
    expect(first).toMatchObject({ seq: 3, text: 'Hel', view: { startedAt: STARTED, calls: [] } })
    expect(first.view.text).toBeUndefined()

    event({ event: 'stream', kind: 'message', delta: 'lo' })
    expect(await next()).toEqual({ seq: 4, add: 'lo' })

    event({ event: 'heartbeat', phase: 'answer', elapsedMs: 10_000 })
    expect(await next()).toEqual({ seq: 5 })

    event({ event: 'inconsistent_reply', round: 0, model: 'm', warning: 'inconsistentReply', detail: 'end_turn' })
    expect(await next()).toMatchObject({ seq: 6, text: '', view: { notice: 'the provider\'s reply contradicted itself — asking again' } })

    appendTurn(WS, { startedAt: STARTED, runId: 'r1', stopReason: 'answer', concluded: true, output: 'Hello' })
    expect(await next()).toMatchObject({ seq: 7, ended: { turnNo: 1, ending: { kind: 'answer', said: true, partial: false }, output: 'Hello' } })

    event({ event: 'turn_start', startedAt: '2026-10-17T11:00:00.000Z' })
    expect(await next()).toMatchObject({ seq: 8, view: { startedAt: '2026-10-17T11:00:00.000Z', calls: [], notes: [] } })

    leaving.abort()
    await items.return()
  })

  it('is followed from no view when nothing runs', async () => {
    const leaving = new AbortController()
    const items = watchLive(WS, { tick: 10, grace: 60, signal: leaving.signal })
    expect((await items.next()).value).toEqual({ seq: 0, view: null, text: '' })
    leaving.abort()
    await items.return()
  })
})
