/**
 * What a spore is doing right now, read from what it leaves behind: `lock` for who is
 * running, the workspace's turns for how the last one ended. Nothing here starts anything;
 * `stop` is the one act, and it reaches the runner through the same lock.
 */

import { endingOf } from './ending.js'
import { inboxRequest, readLock, readPending, storable, turnSummary } from './spore-dir.js'
import { native } from '../native.js'

export const RUNNING = 'running'

/**
 * Running is the kernel's to say: a turn runs while a process holds the workspace's `flock`
 * (`lockHolder`). The pid written in the file outlives a crash and can be reused, so it never
 * says who is running — only, when nobody holds the lock, that someone held it and did not let
 * go: `releaseLock` truncates rather than unlinks, so a pid left there is a crash. That
 * distinction is the whole reason to look at the lock rather than infer from turns.
 */
export function stateOf (ws) {
  const holder = native.lockHolder(ws)
  const lock = readLock(ws)
  const { lastTurnNo, treeMicros, last } = turnSummary(ws)
  // `treeUsd` is every finished turn's tree, cells included.
  const base = { lastTurnNo, treeUsd: treeMicros / 1e6, last }

  // Draining: the turn has ended and its record waits for the model calls still in flight, which
  // the runner reads to their end before it writes the record and lets go.
  if (holder !== null) {
    const pending = readPending(ws)
    // A runner writes its pid just after it takes the lock, so for that instant the file
    // still names whoever held it before.
    const startedAt = lock?.pid === holder ? lock.startedAt : null
    // A dream holds the lock as a turn does, and says so in it.
    const dreaming = lock?.pid === holder && lock.dream === true
    return { ...base, state: RUNNING, pid: holder, startedAt, ...(dreaming ? { dreaming: true } : {}), ...(pending ? { draining: true, last: pending } : {}) }
  }
  if (lock?.pid) return { ...base, state: 'crashed', pid: lock.pid, startedAt: lock.startedAt }
  return { ...base, state: endedIn(last) }
}

/** Whether a turn runs, from the lock alone — for a spore whose database this runtime may refuse to read. */
export const isRunning = (ws) => native.lockHolder(ws) !== null

/** A state as a person reads it: a spore dreaming is running, and says it is dreaming. */
export const stateWord = (state) => (state.dreaming ? 'dreaming' : state.state)

const LEFT = { question: 'waiting', cancelled: 'cancelled', hard: 'halted', soft: 'wrapped' }

/** How the last turn left the spore — what it is when nothing runs. */
export function endedIn (last) {
  if (!last) return 'idle'
  return LEFT[endingOf(last).kind] ?? (last.concluded ? 'idle' : 'failed')
}

/**
 * SIGTERM to the process holding the lock, not SIGKILL: the agent aborts the turn on it, which
 * kills each running tool's process group and writes the turn record. SIGKILL would leave
 * the tree running and the turn unrecorded. Sent through a pidfd checked against the lock
 * (`stopHolder`), never to the pid a file names, which may since belong to anything.
 *
 * Someone asking leaves a mark first, and the turn's end carries it out: a note in the transcript,
 * so the next turn does not take the stopped work up again, and what `replyTo` queued up to now set
 * aside. With no `replyTo` it speaks for a person with no conversation, so for what the terminal
 * and the library said. `marked` false means the mark could not be written and the signal went
 * anyway: the turn ends, with no note and nothing set aside.
 *
 * `requestId` keeps the stop to the turn answering the message said under it, for a caller that
 * follows one message and may be late: `refused` is `unknown` when no message was said under it,
 * and `answered` when a finished turn read it, whatever runs now being another's.
 */
export function stop (ws, { replyTo, requestId } = {}) {
  if (requestId !== undefined) inboxRequest(ws, requestId)
  const held = native.stopHolder(ws, replyTo, requestId === undefined ? undefined : storable(requestId))
  if (held === null) return { stopped: false, pid: null }
  if (held.refused) return { stopped: false, pid: null, refused: held.refused }
  return { stopped: true, pid: held.pid, marked: held.marked }
}

/** The same signal with no mark, for a stop nobody asked of this spore: what the turn left stays asked. */
export function interrupt (ws) {
  const pid = native.interruptHolder(ws)
  return pid === null ? { stopped: false, pid: null } : { stopped: true, pid }
}
