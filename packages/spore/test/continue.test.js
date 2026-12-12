import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { continuationOf } from '../src/core/continuation.js'
import { continueTurn } from '../src/core/send.js'
import { acquireLock, releaseLock, writeTurnRecords } from '../src/core/spore-dir.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '.continue-workspaces')

const held = []

const spore = (name, { turns = [], running = false } = {}) => {
  const ws = resolve(ROOT, name)
  mkdirSync(ws, { recursive: true })
  writeFileSync(resolve(ws, 'spore.cmk'), '---\nname: spore\nmodel: anthropic/claude-haiku-4-5\nrounds: [1, 2]\ncost: [1, 2]\nwall: [1m, 2m]\n---\nbody\n')
  if (turns.length) writeTurnRecords(ws, turns.map(turn => ({ startedAt: '2026-09-27T00:00:00.000Z', ...turn })))
  if (running) {
    acquireLock(ws)
    held.push(ws)
  }
  return ws
}

beforeEach(() => rmSync(ROOT, { recursive: true, force: true }))
afterEach(() => {
  for (const ws of held.splice(0)) releaseLock(ws)
  rmSync(ROOT, { recursive: true, force: true })
})

describe('carrying a spore on', () => {
  it('starts nothing, and says why, where there is nothing to carry on', () => {
    const refusal = (ws) => {
      const { started, pid, refused } = continueTurn(ws)
      return { started, pid, refused }
    }
    expect(refusal(spore('new'))).toEqual({ started: false, pid: null, refused: 'nothing' })
    expect(refusal(spore('done', { turns: [{ stopReason: 'answer', concluded: true, output: 'done' }] }))).toEqual({ started: false, pid: null, refused: 'finished' })
    expect(refusal(spore('quiet', { turns: [{ stopReason: 'quiet', concluded: true }] }))).toEqual({ started: false, pid: null, refused: 'finished' })
    expect(refusal(spore('asked', { turns: [{ stopReason: 'question', concluded: true, output: 'which?' }] }))).toEqual({ started: false, pid: null, refused: 'question' })
    expect(refusal(spore('busy', { turns: [{ stopReason: 'hard:wall', concluded: false }], running: true }))).toEqual({ started: false, pid: null, refused: 'running' })
  })
})

describe('the continuation record of a turn', () => {
  it('is found under the turn\'s run, and is null for a turn that left none', () => {
    const ws = spore('halted')
    mkdirSync(resolve(ws, 'calls', 'run-1'), { recursive: true })
    writeFileSync(resolve(ws, 'calls', 'run-1', 'continuation.md'), '# Stopped: hard:wall\n')
    expect(continuationOf(ws, { runId: 'run-1' })).toBe('calls/run-1/continuation.md')
    expect(continuationOf(ws, { runId: 'run-2' })).toBeNull()
    expect(continuationOf(ws, { runId: null })).toBeNull()
  })
})
