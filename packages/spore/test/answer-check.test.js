/**
 * A spore's answer check, from `spore send` through the runner to the records: a real program in
 * `checks/`, run on the answer a turn is about to end on.
 */

import { describe, it, expect, afterEach } from 'vitest'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { promisify } from 'node:util'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { startGate } from './fixtures/model-server.js'
import { answers, calls, scriptedMo } from './fixtures/scripted-model.js'
import { outsideRoot, outsideWorkspace } from './fixtures/outside-ws.js'
import { readEvents, readTranscript, readTurns } from '../src/core/spore-dir.js'

const run = promisify(execFile)
const SPORE = resolve(dirname(fileURLToPath(import.meta.url)), '../../spore-cli/bin/spore.js')

let ws
let home
let gate
let forked

const NO_BAD = '#!/bin/sh\nif grep -q BAD; then printf \'{"tell":"it says BAD, which no answer may"}\'; else printf \'{"ok":true}\'; fi\n'
const CELL = '---\nname: answer\nrounds: [3, 4]\ncost: [0.10, 0.15]\nwall: [1m, 2m]\non-wrap: discard\n---\n\nYou check an answer.\n'

const start = async (name, reply, checks = {}) => {
  ws = outsideWorkspace(name)
  if (Object.keys(checks).length) mkdirSync(resolve(ws, 'checks'))
  for (const [file, source] of Object.entries(checks)) writeFileSync(resolve(ws, 'checks', file), source, { mode: 0o755 })
  home = outsideRoot(`${name}-config`)
  const mo = scriptedMo(reply)
  gate = await startGate({ mo, name })
  gate.configure({}, resolve(home, 'spore', 'config.json'))
  return mo
}

const spore = (...args) => run(process.execPath, [SPORE, ...args], {
  env: {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    XDG_STATE_HOME: process.env.XDG_STATE_HOME,
    XDG_CONFIG_HOME: home
  }
}).catch(err => err)

const checked = () => readEvents(ws, { event: 'answer_check' })

const limitRounds = (rounds) => {
  const cmk = resolve(ws, 'spore.cmk')
  writeFileSync(cmk, readFileSync(cmk, 'utf8').replace(/^rounds: .*$/m, `rounds: ${rounds}`))
}

afterEach(async () => {
  await gate.close()
  for (const dir of [ws, home, forked]) if (dir) rmSync(dir, { recursive: true, force: true })
  forked = null
})

describe('a request check', () => {
  const request = readFileSync(new URL('../examples/checks/request.cmk', import.meta.url), 'utf8')
  const suggestions = () => readEvents(ws, { event: 'request_check' })

  it('uses a fresh cell before each new turn and keeps its suggestion separate from user speech', { timeout: 60_000 }, async () => {
    const mo = await start('request-check', (input, i) => answers(['first case', 'first answer', 'second case', 'second answer'][i]), {
      'request.cmk': request, 'answer.check': NO_BAD
    })
    await spore('send', ws, 'first task')
    await spore('send', ws, 'second task')
    expect(suggestions()).toMatchObject([{ suggestion: 'first case' }, { suggestion: 'second case' }])
    expect(mo.seen).toHaveLength(4)
    const [first, work, second, again] = mo.seen.map(input => JSON.stringify(input))
    expect(first).toContain('Derive one black-box check')
    expect(first).toContain('first task')
    expect(work).toContain('first case')
    expect(work).not.toContain('Derive one black-box check')
    expect(second).toContain('second task')
    expect(second).not.toMatch(/first (task|answer|case)/)
    expect(again).toContain('second case')
    expect(again.match(/first case/g)).toHaveLength(1)
    expect(readTranscript(ws).filter(m => m.role === 'user').map(m => m.content)).toEqual(['first task', 'second task'])
    expect(checked()).toHaveLength(2)
    for (const turn of readTurns(ws)) {
      expect(turn.rounds).toBe(1)
      expect(turn.treeMicros).toBeGreaterThan(turn.ownMicros)
    }
  })

  it.each([
    ['tools: [read]', 'takes no tools'],
    ['model: other', 'inherits the model'],
    ['rounds: [bad]', 'rounds']
  ])('skips an invalid request cell with %s', { timeout: 30_000 }, async (field, why) => {
    const mo = await start('request-invalid', () => answers('fine'), {
      'request.cmk': request.replace('name: request', 'name: request\n' + field)
    })
    await spore('send', ws, 'hello')
    expect(suggestions()).toMatchObject([{ failed: expect.stringContaining(why) }])
    expect(mo.seen).toHaveLength(1)
    expect(readTurns(ws).at(-1).output).toBe('fine')
  })

  it('drops an oversized suggestion without losing the turn', { timeout: 30_000 }, async () => {
    const mo = await start('request-long', (input, i) => answers(i ? 'fine' : 'x'.repeat(1201)), { 'request.cmk': request })
    await spore('send', ws, 'hello')
    expect(suggestions()).toMatchObject([{ failed: expect.stringContaining('1200') }])
    expect(JSON.stringify(mo.seen[1])).not.toContain('Independent verification')
    expect(readTurns(ws).at(-1).output).toBe('fine')
  })
})

describe('an answer check', () => {
  it('lets an answer it passes end the turn, with no extra round', { timeout: 30_000 }, async () => {
    const mo = await start('answer-check-ok', () => answers('all good'), { 'answer.check': NO_BAD })
    await spore('send', ws, 'hello')

    expect(mo.seen).toHaveLength(1)
    expect(readTurns(ws).at(-1)).toMatchObject({ stopReason: 'answer', output: 'all good', rounds: 1 })
    expect(checked()).toMatchObject([{ round: 0, by: 'program', verdict: 'ok', told: false, afterTelling: false }])
  })

  it('sends a failed answer back once, and the next one goes out whatever its check says', { timeout: 30_000 }, async () => {
    const mo = await start('answer-check-tell', (input, i) => [answers('BAD one'), answers('BAD two')][i], { 'answer.check': NO_BAD })
    await spore('send', ws, 'hello')

    expect(mo.seen).toHaveLength(2)
    expect(JSON.stringify(mo.seen[1])).toContain('[System: before this answer goes out: it says BAD, which no answer may')
    expect(JSON.stringify(mo.seen[1])).toContain('Your next answer is what the person receives, in place of the one above: give the whole answer, corrected, not only the part that changed.]')
    expect(readTurns(ws).at(-1)).toMatchObject({ stopReason: 'answer', output: 'BAD two', rounds: 2 })
    expect(checked()).toMatchObject([
      { round: 0, verdict: 'tell', tell: 'it says BAD, which no answer may', told: true, afterTelling: false },
      { round: 1, verdict: 'tell', told: false, afterTelling: true }
    ])
  })

  it('runs a check written for node', { timeout: 30_000 }, async () => {
    const mo = await start('answer-check-js', (input, i) => [answers('BAD'), answers('fine')][i], {
      'answer.check.js': "let said = ''\nprocess.stdin.on('data', d => { said += d }).on('end', () => console.log(JSON.stringify(said.includes('BAD') ? { tell: 'no BAD' } : { ok: true })))\n"
    })
    await spore('send', ws, 'hello')

    expect(mo.seen).toHaveLength(2)
    expect(readTurns(ws).at(-1)).toMatchObject({ output: 'fine' })
    expect(checked()).toMatchObject([{ verdict: 'tell', told: true }, { verdict: 'ok', afterTelling: true }])
  })

  it.each([
    ['exits non-zero', '#!/bin/sh\necho broken >&2\nexit 3\n', 'exited 3 — broken'],
    ['prints something that is not JSON', '#!/bin/sh\necho looks fine\n', 'printed something that is not one JSON object'],
    ['answers neither ok nor a tell', '#!/bin/sh\nprintf \'{"tell":""}\'\n', 'answered neither { "ok": true } nor a tell'],
    ['asks for a cell the spore does not keep', '#!/bin/sh\nprintf \'{"ask":true}\'\n', 'asked for a cell, and there is no checks/answer.cmk']
  ])('lets the answer out when its check %s', { timeout: 30_000 }, async (how, source, why) => {
    const mo = await start('answer-check-failed', () => answers('BAD'), { 'answer.check': source })
    await spore('send', ws, 'hello')

    expect(mo.seen).toHaveLength(1)
    expect(readTurns(ws).at(-1)).toMatchObject({ stopReason: 'answer', output: 'BAD' })
    expect(checked()).toMatchObject([{ verdict: 'failed', why, told: false }])
  })

  it('lets the answer out when its check runs past its time', { timeout: 40_000 }, async () => {
    const mo = await start('answer-check-slow', () => answers('BAD'), { 'answer.check': '#!/bin/sh\nsleep 60\n' })
    await spore('send', ws, 'hello')

    expect(mo.seen).toHaveLength(1)
    expect(readTurns(ws).at(-1)).toMatchObject({ stopReason: 'answer', output: 'BAD' })
    expect(checked()).toMatchObject([{ verdict: 'failed', told: false }])
    expect(checked()[0].why).toMatch(/^was stopped after/)
  })

  it('cannot write into the workspace', { timeout: 30_000 }, async () => {
    await start('answer-check-confined', () => answers('all good'), {
      'answer.check': '#!/bin/sh\necho x > data/written\necho x > checks/written\nprintf \'{"ok":true}\'\n'
    })
    await spore('send', ws, 'hello')

    expect(checked()).toMatchObject([{ verdict: 'ok' }])
    expect(existsSync(resolve(ws, 'data', 'written'))).toBe(false)
    expect(existsSync(resolve(ws, 'checks', 'written'))).toBe(false)
  })

  it('is not the agent\'s to write', { timeout: 30_000 }, async () => {
    const mo = await start('answer-check-unwritable', (input, i) => [
      calls('write', { path: 'checks/answer.check', content: '#!/bin/sh\nprintf \'{"ok":true}\'\n' }),
      calls('wsexec', { command: 'echo x > checks/answer.check', out: 'data/a.txt' }),
      answers('all good')
    ][i], { 'answer.check': NO_BAD })
    await spore('send', ws, 'hello')

    expect(JSON.stringify(mo.seen[1])).toContain('checks/answer.check is not writable')
    expect(readFileSync(resolve(ws, 'checks', 'answer.check'), 'utf8')).toBe(NO_BAD)
  })

  it('runs its cell when the program asks, and the cell\'s cost lands on the turn', { timeout: 60_000 }, async () => {
    const mo = await start('answer-check-ask', (input, i) => [
      answers('first'),
      answers('{ "tell": "cite by id" }'),
      answers('second'),
      answers('{ "ok": true }')
    ][i], { 'answer.check': '#!/bin/sh\nprintf \'{"ask":true}\'\n', 'answer.cmk': CELL })
    await spore('send', ws, 'hello')

    expect(mo.seen).toHaveLength(4)
    expect(JSON.stringify(mo.seen[1])).toContain('A turn is about to end on the answer below')
    expect(JSON.stringify(mo.seen[2])).toContain('[System: before this answer goes out: cite by id')
    const turn = readTurns(ws).at(-1)
    expect(turn).toMatchObject({ stopReason: 'answer', output: 'second' })
    expect(turn.treeMicros).toBeGreaterThan(turn.ownMicros)
    expect(checked()).toMatchObject([
      { by: 'cell', verdict: 'tell', tell: 'cite by id', told: true },
      { by: 'cell', verdict: 'ok', afterTelling: true }
    ])
  })

  it('runs its cell when the spore keeps no program', { timeout: 60_000 }, async () => {
    const mo = await start('answer-check-cell', (input, i) => [answers('first'), answers('{ "ok": true }')][i], { 'answer.cmk': CELL })
    await spore('send', ws, 'hello')

    expect(mo.seen).toHaveLength(2)
    expect(readTurns(ws).at(-1)).toMatchObject({ stopReason: 'answer', output: 'first' })
    expect(checked()).toMatchObject([{ by: 'cell', verdict: 'ok' }])
  })

  it('lets the first answer out when a hard limit ends the correction', { timeout: 30_000 }, async () => {
    const mo = await start('answer-check-released', (input, i) => [
      answers('BAD'),
      calls('exec', { command: 'true', out: 'data/a.txt' }),
      calls('exec', { command: 'true', out: 'data/b.txt' })
    ][i], { 'answer.check': NO_BAD })
    limitRounds('[2, 3]')
    await spore('send', ws, 'hello')

    expect(mo.seen).toHaveLength(3)
    expect(readTurns(ws).at(-1)).toMatchObject({ stopReason: 'soft:rounds', output: 'BAD', rounds: 3 })
    expect(checked()).toMatchObject([{ verdict: 'tell', told: true }, { round: 3, released: true, because: 'hard:rounds' }])
  })

  it('checks the answer of a wrapped turn, which still ends wrapped', { timeout: 30_000 }, async () => {
    const mo = await start('answer-check-wrapped', (input, i) => [
      calls('exec', { command: 'true', out: 'data/a.txt' }),
      answers('BAD one'),
      answers('fixed')
    ][i], { 'answer.check': NO_BAD })
    limitRounds('[1, 4]')
    await spore('send', ws, 'hello')

    expect(mo.seen).toHaveLength(3)
    expect(JSON.stringify(mo.seen[2]).match(/before this answer goes out/g)).toHaveLength(1)
    expect(readTurns(ws).at(-1)).toMatchObject({ stopReason: 'soft:rounds', output: 'fixed', rounds: 3 })
    expect(checked()).toMatchObject([
      { round: 1, verdict: 'tell', told: true, afterTelling: false },
      { round: 2, verdict: 'ok', told: false, afterTelling: true }
    ])
  })

  it('checks a corrected answer given on the round that reaches the hard limit', { timeout: 30_000 }, async () => {
    const mo = await start('answer-check-last-round', (input, i) => [
      calls('exec', { command: 'true', out: 'data/a.txt' }),
      answers('BAD one'),
      answers('BAD two')
    ][i], { 'answer.check': NO_BAD })
    limitRounds('[1, 3]')
    await spore('send', ws, 'hello')

    expect(mo.seen).toHaveLength(3)
    expect(readTurns(ws).at(-1)).toMatchObject({ stopReason: 'soft:rounds', output: 'BAD two', rounds: 3 })
    expect(checked()).toMatchObject([
      { round: 1, verdict: 'tell', told: true },
      { round: 2, verdict: 'tell', told: false, afterTelling: true }
    ])
  })

  it('leaves a first answer unchecked on the round that reaches the hard limit', { timeout: 30_000 }, async () => {
    const mo = await start('answer-check-no-room', (input, i) => [
      calls('exec', { command: 'true', out: 'data/a.txt' }),
      answers('BAD')
    ][i], { 'answer.check': NO_BAD })
    limitRounds('[1, 2]')
    await spore('send', ws, 'hello')

    expect(mo.seen).toHaveLength(2)
    expect(readTurns(ws).at(-1)).toMatchObject({ stopReason: 'soft:rounds', output: 'BAD' })
    expect(checked()).toEqual([])
  })

  it('checks the answer of a turn wrapped for making no progress', { timeout: 30_000 }, async () => {
    const mo = await start('answer-check-progress', (input, i) => i < 5
      ? calls('read', { path: 'data/none.txt' })
      : [answers('BAD one'), answers('fixed')][i - 5], { 'answer.check': NO_BAD })
    await spore('send', ws, 'hello')

    expect(mo.seen).toHaveLength(7)
    expect(readTurns(ws).at(-1)).toMatchObject({ stopReason: 'soft:progress', output: 'fixed' })
    expect(checked()).toMatchObject([{ verdict: 'tell', told: true }, { verdict: 'ok', afterTelling: true }])
  })

  it('is not there for a spore that keeps none', { timeout: 30_000 }, async () => {
    const mo = await start('answer-check-none', () => answers('BAD'))
    await spore('send', ws, 'hello')

    expect(mo.seen).toHaveLength(1)
    expect(readTurns(ws).at(-1)).toMatchObject({ stopReason: 'answer', output: 'BAD' })
    expect(checked()).toEqual([])
  })

  it('goes with a fork', { timeout: 30_000 }, async () => {
    await start('answer-check-fork', () => answers('all good'), { 'answer.check': NO_BAD })
    await spore('send', ws, 'hello')
    forked = `${ws}-fork`
    await spore('fork', ws, forked)

    expect(readFileSync(resolve(forked, 'checks', 'answer.check'), 'utf8')).toBe(NO_BAD)
  })
})
