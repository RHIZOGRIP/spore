import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdirSync, rmSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { makeTools, retryIdleLimit } from '../src/tools/make-tools.js'
import { createCallTrail, readCall } from '../src/core/call-record.js'
import { hostState } from '../src/core/spore-dir.js'
import { shownToModel } from './fixtures/as-shown.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const WS = resolve(__dirname, '.exec-timeout-workspace')

let wsexec

beforeEach(() => {
  rmSync(WS, { recursive: true, force: true })
  mkdirSync(resolve(WS, 'data'), { recursive: true })
  wsexec = shownToModel(makeTools(WS, 50000, createCallTrail(WS, { runId: 'test', state: hostState(WS) })).fns).wsexec
})

afterEach(() => {
  rmSync(WS, { recursive: true, force: true })
})

describe('per-call timeout', () => {
  it('kills at the deadline and says which bound fired', async () => {
    const meta = JSON.parse(await wsexec({ command: 'sleep 30', out: 'data/o.txt', timeout: 2 }))
    expect(meta.killed).toBe('deadline')
    expect(meta.timeoutMs).toBe(2000)
    expect(meta.exit).toBeUndefined()
    expect(meta.signal).toBe('SIGTERM')
  }, 15000)

  it('escalates to SIGKILL for a command that ignores the ask', async () => {
    const meta = JSON.parse(await wsexec({
      command: "trap '' TERM; sleep 30",
      out: 'data/o.txt',
      timeout: 2
    }))
    expect(meta.killed).toBe('deadline')
    expect(meta.signal).toBe('SIGKILL')
  }, 15000)

  it('lets a long command finish when it is under its own timeout', async () => {
    const meta = JSON.parse(await wsexec({ command: 'sleep 3 && echo late', out: 'data/o.txt', timeout: 30 }))
    expect(meta.killed).toBeUndefined()
    expect(meta.exit).toBe(0)
    expect(meta.files.out.content).toBe('late\n')
  }, 15000)

  it('outlives the old fixed 30s bound', async () => {
    const meta = JSON.parse(await wsexec({ command: 'sleep 32 && echo survived', out: 'data/o.txt', timeout: 60 }))
    expect(meta.killed).toBeUndefined()
    expect(meta.exit).toBe(0)
    expect(meta.files.out.content).toBe('survived\n')
  }, 90000)

  it('kills the whole pipeline, not just the shell', async () => {
    const meta = JSON.parse(await wsexec({ command: 'sleep 30 | cat', out: 'data/o.txt', timeout: 2 }))
    expect(meta.killed).toBe('deadline')
    const survivors = JSON.parse(await wsexec({ command: 'pgrep -c "sleep 30" || true', out: 'data/p.txt', timeout: 10 }))
    expect(survivors.files.out.content.trim()).toBe('0')
  }, 20000)

  it('rejects a timeout beyond the ceiling', async () => {
    expect(await wsexec({ command: 'true', out: 'data/o.txt', timeout: 99999 })).toMatch(/timeout must be between/)
    expect(await wsexec({ command: 'true', out: 'data/o.txt', timeout: 0 })).toMatch(/timeout must be between/)
  })

  it('records progress while output is still arriving', async () => {
    const meta = JSON.parse(await wsexec({ command: 'for i in 1 2 3; do echo $i; sleep 1; done', out: 'data/o.txt', timeout: 30 }))
    expect(meta.killed).toBeUndefined()
    expect(meta.files.out.content).toBe('1\n2\n3\n')
    const trail = readCall(WS, 'test', meta.call)
    expect(new Date(trail.lastProgressAt).getTime()).toBeGreaterThan(new Date(trail.startedAt).getTime())
  }, 20000)
})

describe('idle detection', () => {
  it('spares a command that keeps writing output', async () => {
    const meta = JSON.parse(await wsexec({ command: 'for i in 1 2 3 4 5 6; do echo $i; sleep 1; done', out: 'data/o.txt', timeout: 60, idle: 3 }))
    expect(meta.killed).toBeUndefined()
    expect(meta.files.out.content).toBe('1\n2\n3\n4\n5\n6\n')
  }, 30000)

  it('kills a command that stops making progress in the idle window the call asks for, well before its deadline', async () => {
    const meta = JSON.parse(await wsexec({ command: 'sleep 30', out: 'data/o.txt', timeout: 60, idle: 3 }))
    expect(meta.killed).toBe('idle')
    expect(meta.idleMs).toBe(3000)
    expect(meta.hint).toMatch(/stdout and stderr/)
    expect(meta.hint).not.toMatch(/Infinity/)
  }, 20000)

  it('keeps time for a decision after an idle stop only when the next idle window would exhaust the turn', () => {
    expect(retryIdleLimit(600000, 440000)).toBe(120000)
    expect(retryIdleLimit(600000, 600000)).toBe(120000)
    expect(retryIdleLimit(600000, 720000)).toBe(600000)
    expect(retryIdleLimit(30000, 440000)).toBe(30000)
    expect(retryIdleLimit(600000, 14000)).toBe(7000)
  })

  it('returns a silent retry to the model even across shell tools, with the actual wait recorded', async () => {
    const trail = createCallTrail(WS, { runId: 'retry', state: hostState(WS), round: 1 })
    let wall = Date.now() + 60000
    const tools = shownToModel(makeTools(WS, 50000, trail, { deadline: () => wall }).fns)
    const command = '(echo failed >&2; sleep 30) 2>&1 | tail -n 10'
    const first = JSON.parse(await tools.exec({ command, timeout: 30, idle: 2 }))
    expect(first.killed).toBe('idle')
    expect(first.files.out).toBeNull()
    expect(first.hint).toMatch(/left in this turn/)
    expect(first.hint).toMatch(/tail/)

    trail.round++
    wall = Date.now() + 14000
    const retry = JSON.parse(await tools.wsexec({ command, timeout: 30, idle: 30 }))
    expect(retry.killed).toBe('idle')
    expect(Date.now()).toBeLessThan(wall)
    expect(retry.requestedIdleMs).toBe(30000)
    expect(retry.idleMs).toBeLessThanOrEqual(7000)
    expect(readCall(WS, 'retry', retry.call).idleMs).toBe(retry.idleMs)
    expect(retry.hint).toMatch(/rest of the turn/)
    trail.round++
    const diagnostic = JSON.parse(await tools.exec({ command: 'echo failed >&2; exit 1' }))
    expect(diagnostic.files.err.content).toBe('failed\n')
    expect(diagnostic.hint).toBeUndefined()
  }, 35000)

  it('counts the CPU of a subprocess launched by a background thread', async () => {
    const command = `python3 -c '
import subprocess, sys, threading
work = "import time; until = time.monotonic() + 8\\nwhile time.monotonic() < until: pass"
thread = threading.Thread(target=subprocess.run, args=([sys.executable, "-c", work],))
thread.start()
thread.join()
print("done")'`
    const meta = JSON.parse(await wsexec({ command, idle: 3, timeout: 20 }))
    expect(meta.killed).toBeUndefined()
    expect(meta.files.out.content).toBe('done\n')
  }, 25000)

  it('spares a silent wait given an idle window longer than it', async () => {
    const meta = JSON.parse(await wsexec({ command: 'sleep 5; echo done', out: 'data/o.txt', timeout: 60, idle: 20 }))
    expect(meta.killed).toBeUndefined()
    expect(meta.files.out.content).toBe('done\n')
  }, 20000)

  it('never sets the idle window past the deadline, whether asked for or by default', async () => {
    const asked = JSON.parse(await wsexec({ command: 'true', out: 'data/o.txt', timeout: 10, idle: 120 }))
    expect(asked.exit).toBe(0)
    expect(readCall(WS, 'test', asked.call).idleMs).toBe(10000)
    const meta = JSON.parse(await wsexec({ command: 'true', out: 'data/o.txt' }))
    expect(readCall(WS, 'test', meta.call).idleMs).toBe(30000)
    expect(await wsexec({ command: 'true', out: 'data/o.txt', idle: 0 })).toMatch(/idle must be more than 0 seconds/)
  })

  // Outlives the 2s sampler tick with an idle window shorter than it, so the
  // CPU signal is the only thing keeping it alive.
  it('spares a silent command that is burning CPU', async () => {
    const meta = JSON.parse(await wsexec({
      command: "awk 'BEGIN{for(i=0;i<150000000;i++)x+=i; print \"computed\"}'",
      out: 'data/o.txt',
      timeout: 60,
      idle: 1.5
    }))
    expect(meta.killed).toBeUndefined()
    expect(meta.files.out.content).toBe('computed\n')
    const trail = readCall(WS, 'test', meta.call)
    expect(new Date(trail.lastProgressAt).getTime() - new Date(trail.startedAt).getTime()).toBeGreaterThan(1500)
  }, 40000)
})
