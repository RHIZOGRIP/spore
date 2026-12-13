/**
 * The fan-out executable, over real cells.
 *
 * `fanout.test.js` covers the planning helpers directly — which part runs next, what a
 * retry inherits, when to stop. What it cannot cover is the program: the report it
 * prints, the exit code a reducer reads, and what happens to parts that were skipped,
 * never started, killed at the deadline or died before writing a frame.
 *
 * Every cell here is a real `spawn.js` under Landlock; only the provider is scripted,
 * per part, from the prompt each part carries.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createModelServer, testSocket, suppliedKey } from './fixtures/model-server.js'
import { wrapTurn } from '../src/core/limits.js'
import { statePath, writeTurnRecords } from '../src/core/spore-dir.js'
import { native } from '../src/native.js'
import { outsideWorkspace } from './fixtures/outside-ws.js'
import { answers, calls, scriptedMo } from './fixtures/scripted-model.js'

const run = promisify(execFile)
const __dirname = dirname(fileURLToPath(import.meta.url))
const FANOUT = resolve(__dirname, '../bin/fanout.js')

let root
let broker

const asked = (input) => String(input.find(m => m.role === 'user')?.content ?? '')

const part = (name, { prompt = `part ${name}`, frame, turn, extra } = {}) => {
  const ws = resolve(root, 'parts', name)
  mkdirSync(ws, { recursive: true })
  if (prompt !== null) writeFileSync(resolve(ws, 'in.md'), prompt)
  if (extra) writeFileSync(resolve(ws, 'material.txt'), extra)
  if (frame) writeFileSync(resolve(ws, 'spawn.json'), JSON.stringify(frame) + '\n')
  if (turn) writeTurnRecords(ws, [turn])
  return ws
}

const fanout = async (args) => {
  try {
    const { stdout, stderr } = await run(process.execPath, [FANOUT, ...args], {
      cwd: root,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        SPORE_MODEL_SOCKET: broker.socketPath,
        SPORE_NODE: process.execPath,
        SPORE_WS: root
      }
    })
    return { code: 0, report: JSON.parse(stdout), bytes: Buffer.byteLength(stdout), stderr }
  } catch (e) {
    return { code: e.code, report: e.stdout ? JSON.parse(e.stdout) : null, bytes: Buffer.byteLength(e.stdout), stderr: e.stderr }
  }
}

const full = () => JSON.parse(readFileSync(resolve(root, 'parts/fanout.json'), 'utf8'))

const start = async (reply) => {
  broker = createModelServer({
    mo: scriptedMo(reply),
    socketPath: testSocket('fanout-test'),
    limit: 10,
    key: suppliedKey(root)
  })
  await broker.listen()
}

const turnRunning = (softWall) => {
  const turn = native.beginTurn(root)
  const db = new DatabaseSync(statePath(root))
  const add = db.prepare("INSERT INTO t_limits (turnId, at, dimension, soft, hard, why) VALUES (?, ?, ?, ?, ?, 'start')")
  for (const [dimension, soft, hard] of [['rounds', 40, 45], ['cost', 0.5, 0.75], ['wall', softWall, 3_600_000]]) {
    add.run(turn, new Date().toISOString(), dimension, soft, hard)
  }
  db.close()
}

const turnGone = () => {
  for (const suffix of ['', '-wal', '-shm']) rmSync(statePath(root) + suffix, { force: true })
}

const slowFirst = (ms) => async (input) => {
  if (asked(input) === 'part a') await new Promise(resolve => setTimeout(resolve, ms))
  return answers(asked(input).toUpperCase())
}

const ARGS = ['--precursor', 'worker', '--parts', 'parts', '--answer', 'data/out.txt', '--width', '1']

const eachAnswers = async (input) => answers(asked(input).toUpperCase())

beforeEach(() => {
  root = outsideWorkspace('fanout-cli')
  mkdirSync(resolve(root, 'precursors'), { recursive: true })
  mkdirSync(resolve(root, 'parts'), { recursive: true })
  writeFileSync(resolve(root, 'precursors/worker.cmk'),
    '---\nname: worker\ntools: [read, write]\nrounds: [4, 6]\ncost: [0.10, 0.15]\nwall: [2m, 3m]\non-wrap: keep\n---\n\nYou answer with the result.\n')
})

afterEach(async () => {
  await broker?.close()
  broker = null
  rmSync(root, { recursive: true, force: true })
})

describe('a fan-out that finishes', () => {
  it('answers every part and says so', async () => {
    part('a'); part('b'); part('c')
    await start(eachAnswers)

    const r = await fanout(['--precursor', 'worker', '--parts', 'parts', '--answer', 'data/out.txt'])
    expect(r.code, r.stderr).toBe(0)
    expect(r.report.parts).toBe(3)
    expect(r.report.answered).toBe(3)
    expect(r.report.unfinished).toEqual([])
    expect(r.report).toMatchObject({ counts: { unfinished: 0, failed: 0, neverStarted: 0, skipped: 0 }, full: 'parts/fanout.json' })
    expect(r.report.answers).toBeUndefined()
    expect(full().answers.sort()).toEqual(['parts/a/data/out.txt', 'parts/b/data/out.txt', 'parts/c/data/out.txt'])
    expect(readFileSync(resolve(root, 'parts/a/data/out.txt'), 'utf8')).toBe('PART A')
    // Every cell spent through the one broker, and the report adds up to what it saw.
    expect(r.report.cost).toBeCloseTo(broker.ledger.children, 5)
    // Each cell told the broker where it is as it started, and how it ended.
    const told = (event) => broker.told.filter(said => said.event === event).sort((a, b) => a.ws.localeCompare(b.ws))
    expect(told('cell_start')).toEqual(['a', 'b', 'c'].map(name => ({ event: 'cell_start', ws: `parts/${name}` })))
    expect(told('cell_end')).toEqual(['a', 'b', 'c'].map(name => ({ event: 'cell_end', ws: `parts/${name}`, stopReason: 'answer', answered: true, usd: expect.any(Number) })))
    // A line on stderr as each part ends, so a fan-out run by exec never looks idle.
    expect(r.stderr.match(/^fanout: \S+ answered — \d of 3 ended, \d running$/gm)).toHaveLength(3)
  })
})

describe('a fan-out that has to finish what an earlier one left', () => {
  it('retries a started part beside itself, with its material', async () => {
    // A workspace that ran and did not answer. It is spent — `planSpawn` refuses a
    // second run there — so the retry is a sibling.
    part('a', { extra: 'the material', frame: { precursor: 'worker', answer: null, stopReason: 'hard:rounds' }, turn: { startedAt: '2026-01-01T00:00:00.000Z', stopReason: 'hard:rounds', concluded: false, ownMicros: 20000, treeMicros: 20000 } })
    await start(eachAnswers)

    const r = await fanout(['--precursor', 'worker', '--parts', 'parts', '--answer', 'data/out.txt'])
    expect(r.code, r.stderr).toBe(0)
    expect(r.report.answered).toBe(1)
    expect(full().answers).toEqual(['parts/a--2/data/out.txt'])
    // Staged from the first attempt, not just the prompt: a part whose prompt names a
    // file it was given has to be given it again.
    expect(readFileSync(resolve(root, 'parts/a--2/material.txt'), 'utf8')).toBe('the material')
    expect(existsSync(resolve(root, 'parts/a--2/spawn.json'))).toBe(true)
  })

  it('skips a part it cannot retry, and still counts it', async () => {
    part('a')
    part('b', { prompt: null, frame: { precursor: 'worker', answer: null, stopReason: 'error' } })
    await start(eachAnswers)

    const r = await fanout(['--precursor', 'worker', '--parts', 'parts', '--answer', 'data/out.txt'])
    // Not every part answered, so the run failed — a batch that quietly drops a part
    // and exits 0 is the reason this compares against the whole plan.
    expect(r.code).toBe(1)
    expect(r.report.parts).toBe(2)
    expect(r.report.answered).toBe(1)
    expect(r.report.skipped).toEqual([{ part: 'b', reason: 'no in.md to retry from' }])
  })

  it('reports a part whose spawn died before it could write a frame', async () => {
    part('a')
    part('broken', { prompt: null })
    await start(eachAnswers)

    const r = await fanout(['--precursor', 'worker', '--parts', 'parts', '--answer', 'data/out.txt'])
    expect(r.code).toBe(1)
    expect(r.report.answered).toBe(1)
    expect(r.report.failed).toEqual([{ part: 'broken', error: 'spawn: prompt not found — in.md' }])
    // The same sentence is left in the part, because a report scrolls past and the
    // workspace is what an agent goes back to.
    expect(readFileSync(resolve(root, 'parts/broken/spawn.err'), 'utf8')).toMatch(/prompt not found/)
  })
})

describe('a fan-out that stops', () => {
  it('stops early when the first parts fail alike, and says what never started', async () => {
    for (const name of ['a', 'b', 'c', 'd', 'e']) part(name)
    writeFileSync(resolve(root, 'precursors/stubborn.cmk'),
      '---\nname: stubborn\ntools: [read, write]\nrounds: [1, 2]\ncost: [0.10, 0.15]\nwall: [2m, 3m]\non-wrap: keep\n---\n\nYou answer with the result.\n')
    // Never answers, so every cell ends the same way: the hard round bound.
    await start(async () => calls('write', { path: 'data/scratch.txt', content: 'x' }))

    // Width one, so this is not a race: parts run in name order, the third failure is
    // seen in the same iteration it lands, and nothing after it was ever started. At
    // width two the fourth and fifth may already be running by then, which is correct
    // behaviour and a coin toss to assert.
    const r = await fanout(['--precursor', 'stubborn', '--parts', 'parts', '--answer', 'data/out.txt', '--width', '1'])
    expect(r.code).toBe(1)
    expect(r.report.stoppedEarly).toBe('hard:rounds')
    expect(r.report.answered).toBe(0)
    expect(r.report.neverStarted).toEqual([{ part: 'd' }, { part: 'e' }])
    // Everything is accounted for: what ran, what never did, nothing dropped.
    expect(r.report.parts).toBe(5)
    expect(r.report.unfinished.length + r.report.neverStarted.length).toBe(5)
  })

  it('kills what is still running at the deadline and reports it', async () => {
    part('slow')
    await start(async (input) => {
      await new Promise(resolve => setTimeout(resolve, 30000))
      return answers('too late')
    })

    const r = await fanout(['--precursor', 'worker', '--parts', 'parts', '--answer', 'data/out.txt', '--timeout', '1'])
    expect(r.code).toBe(1)
    expect(r.report.timedOut).toBe(true)
    expect(r.report.answered).toBe(0)
    expect(existsSync(resolve(root, 'parts/slow/data/out.txt'))).toBe(false)
  })
})

describe('a fan-out in a turn that wraps', () => {
  it('starts no further part past the turn\'s soft wall, lets the running one answer, and starts the rest when run again', async () => {
    for (const name of ['a', 'b', 'c', 'd', 'e']) part(name)
    await start(slowFirst(6000))
    turnRunning(3000)

    const r = await fanout(ARGS)
    expect(r.code).toBe(1)
    expect(r.report).toMatchObject({ parts: 5, answered: 1, unfinished: [], wrapped: true })
    expect(r.report.neverStarted).toEqual([{ part: 'b' }, { part: 'c' }, { part: 'd' }, { part: 'e' }])
    expect(r.report.timedOut).toBeUndefined()
    expect(readFileSync(resolve(root, 'parts/a/data/out.txt'), 'utf8')).toBe('PART A')
    expect(existsSync(resolve(root, 'parts/b/spawn.json'))).toBe(false)

    turnGone()
    const again = await fanout(ARGS)
    expect(again.code).toBe(0)
    expect(again.report).toMatchObject({ parts: 5, answered: 5, neverStarted: [] })
    expect(again.report.wrapped).toBeUndefined()
  })

  it('does the same when the turn is asked to wrap while it runs', async () => {
    for (const name of ['a', 'b', 'c', 'd', 'e']) part(name)
    await start(slowFirst(2000))
    turnRunning(1_200_000)

    const running = fanout(ARGS)
    while (!existsSync(resolve(root, 'parts/a/spawn.json'))) await new Promise(resolve => setTimeout(resolve, 50))
    expect(wrapTurn(root)).toMatchObject({ why: 'wrap' })

    const r = await running
    expect(r.code).toBe(1)
    expect(r.report).toMatchObject({ parts: 5, answered: 1, unfinished: [], wrapped: true })
    expect(r.report.neverStarted).toEqual([{ part: 'b' }, { part: 'c' }, { part: 'd' }, { part: 'e' }])
  })
})

describe('a fan-out over a thousand parts', () => {
  const names = Array.from({ length: 1000 }, (_, i) => `p${String(i).padStart(4, '0')}`)
  const INLINE = 4096

  it('prints a report short enough to be shown where it is printed, and keeps every part in the file it names', async () => {
    for (const name of names) part(name, { frame: { precursor: 'worker', ws: `parts/${name}`, answer: 'data/out.txt', stopReason: 'answer' } })
    await start(eachAnswers)

    const r = await fanout(ARGS)
    expect(r.code, r.stderr).toBe(0)
    expect(r.bytes).toBeLessThanOrEqual(INLINE)
    expect(r.report).toMatchObject({ parts: 1000, answered: 1000, full: 'parts/fanout.json' })
    expect(full().answers).toHaveLength(1000)
  })

  it('does when none can be retried, naming the first ten and counting them all', async () => {
    for (const name of names) part(name, { prompt: null, frame: { precursor: 'worker', ws: `parts/${name}`, answer: null, stopReason: 'hard:rounds' } })
    await start(eachAnswers)

    const r = await fanout(ARGS)
    expect(r.code).toBe(1)
    expect(r.bytes).toBeLessThanOrEqual(INLINE)
    expect(r.report).toMatchObject({ parts: 1000, answered: 0, counts: { skipped: 1000 } })
    expect(r.report.skipped).toEqual(names.slice(0, 10).map(name => ({ part: name, reason: 'no in.md to retry from' })))
    expect(full().skipped).toHaveLength(1000)
  })

  it('does when its turn has wrapped before any started', async () => {
    for (const name of names) part(name)
    await start(eachAnswers)
    turnRunning(0)

    const r = await fanout(ARGS)
    expect(r.code).toBe(1)
    expect(r.bytes).toBeLessThanOrEqual(INLINE)
    expect(r.report).toMatchObject({ parts: 1000, answered: 0, wrapped: true, counts: { neverStarted: 1000 } })
    expect(r.report.neverStarted).toEqual(names.slice(0, 10).map(name => ({ part: name })))
    expect(full().neverStarted).toHaveLength(1000)
  })
})
