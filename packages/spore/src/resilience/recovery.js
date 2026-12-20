/**
 * Recovery supervisor — wraps model.answer() with retry and error classification.
 *
 * One model, the one the turn runs on: nothing here switches to another.
 *
 * Handles:
 *   - Errors marked retryable → backoff + retry on the same model, at most
 *     MAX_RETRIES times.
 *   - Context overflow → compact, then drop the oldest turn group that is not what the turn
 *     was asked, + retry; throw when only that is left.
 *   - Typed errors not marked retryable → throw immediately.
 *   - Anything else → retry once, then throw.
 */

import { effectiveContextLimit } from 'mohdel'

import { compactIfNeeded, dropOldestTurnGroup } from './context-guard.js'
import { CONTEXT_NOTICE, mark, marked } from '../core/marks.js'
import { SporeError } from '../observability/errors.js'

const MAX_RETRIES = 3
const MAX_OVERFLOW_DROPS = 50
const BACKOFF_BASE_MS = 1000

/**
 * Wrap a model with recovery behavior: `answer(prompt, opts)`, where `prompt` is a function
 * returning the prompt.
 *
 * @param {object} model — mohdel model proxy
 * @param {object} opts
 * @param {Array} opts.messages — messages array (for compaction on overflow)
 * @param {object} opts.sessionMemory — keeps what a dropped turn-group said
 * @param {(message: object) => boolean} opts.keep — what an overflow may not drop: what the turn was asked
 * @param {object} opts.logger
 * @param {object} opts.emitter
 * @param {() => number} opts.deadline — when the turn's hard wall falls, in epoch ms, read at each
 *   refusal since an owner can raise the wall while the turn runs
 * @returns {{ answer: Function }}
 */
export function withRecovery (model, { messages, sessionMemory, keep, logger, emitter, signal, deadline }) {
  if (!model) throw new Error('withRecovery: model is required')
  if (typeof keep !== 'function') throw new Error('withRecovery: keep is required')
  if (typeof deadline !== 'function') throw new Error('withRecovery: deadline is required')
  const emit = (type, data) => emitter.emit(type, data)

  return {
    answer: async (prompt, opts) => {
      let lastError
      let attempt = 0
      let overflowDrops = 0

      while (attempt <= MAX_RETRIES) {
        if (signal?.aborted) {
          throw new SporeError('operation cancelled', {
            type: 'OPERATION_CANCELLED',
            detail: 'The operation was cancelled.',
            severity: 'info'
          })
        }
        try {
          // Bracket retries with diagnostic log lines so silence after
          // a `[recovery] retryable error` becomes interpretable in
          // postmortems. Without these, the log gap between
          // "scheduling retry" and "success or next failure" can stretch
          // for many minutes (a hung second answer() call) and we can't
          // tell whether the retry fired, succeeded silently, or was
          // killed by the parent.
          if (attempt > 0) {
            logger.debug({ attempt, maxRetries: MAX_RETRIES }, '[recovery] retry firing')
          }
          // Built again on every attempt: an overflow is answered by compacting or dropping
          // `messages`, and a prompt taken once would retry exactly what overflowed.
          const result = await model.answer(prompt(), opts)
          if (attempt > 0) {
            logger.info({ attempt }, '[recovery] retry succeeded')
          }
          return result
        } catch (err) {
          lastError = err

          // A refusal that names its wait is waited out rather than retried on the backoff: a
          // provider cooldown outlasts every backoff step, and a wait is not a failure, so it
          // spends none of the retries. A wait that reaches the hard wall is not taken: no call
          // could follow it, and the turn would end `hard:wall` with the refusal's cause lost.
          if (err.retryable && Number.isFinite(err.retryAfterMs)) {
            const left = deadline() - Date.now()
            if (err.retryAfterMs >= left) {
              logger.warn({ err, delay: err.retryAfterMs, left }, '[recovery] told to wait past the hard wall, ending the turn')
              emit('recovery', { action: 'stop', reason: err.type || 'RETRYABLE_ERROR', delay: err.retryAfterMs, left })
              throw err
            }
            logger.warn({ err, delay: err.retryAfterMs }, '[recovery] told how long to wait, waiting')
            emit('recovery', { action: 'wait', reason: err.type || 'RETRYABLE_ERROR', delay: err.retryAfterMs })
            await interruptibleSleep(err.retryAfterMs, signal)
            continue
          }

          const kind = classify(err)

          if (kind === 'overflow') {
            logger.warn({ err, overflow: overflowDrops + 1 }, '[recovery] context overflow — compacting')
            const contextLimit = effectiveContextLimit(model.info())

            if (contextLimit && messages) {
              // Stage 1: marker compaction
              const compacted = compactIfNeeded(messages, {
                contextLimit,
                budgetRatio: 0.5,
                protectTail: 0,
                logger
              })
              if (compacted > 0) {
                emit('recovery', { action: 'compact', compacted })
                continue
              }

              // Stage 2: extract session memory + drop oldest turn-group
              const dropped = dropOldestTurnGroup(messages, {
                beforeDrop: (msgs) => sessionMemory.extract(msgs),
                keep: (message) => keep(message) || marked(message, CONTEXT_NOTICE)
              })
              if (dropped > 0) {
                overflowDrops++
                // The new notice carries every fact the last one did, so the last one goes.
                const stale = messages.findIndex(message => marked(message, CONTEXT_NOTICE))
                if (stale !== -1) messages.splice(stale, 1)
                const kept = sessionMemory.format()
                const factCount = sessionMemory.getFacts().length
                logger.warn({ err, dropped, remaining: messages.length }, '[recovery] dropped messages (turn-group)')
                emit('recovery', { action: 'drop', dropped, remaining: messages.length, factCount })
                // The facts go in the notice, not just their number: they came from
                // messages this turn can no longer see, so nothing else carries them.
                messages.push(mark({
                  role: 'user',
                  content: kept
                    ? `[System: context was reduced to fit budget. What was dropped, in brief:\n${kept}\nRe-read anything you need in full.]`
                    : '[System: context was reduced to fit budget. Re-read anything you need in full.]'
                }, CONTEXT_NOTICE))
                if (overflowDrops >= MAX_OVERFLOW_DROPS) {
                  logger.error({ limit: MAX_OVERFLOW_DROPS }, '[recovery] overflow drop limit reached')
                  throw err
                }
                continue
              }
            }

            // Nothing left that is not what the turn was asked: it ends on the overflow.
            throw err
          }

          if (kind === 'cancelled') throw err

          if (kind === 'fatal') {
            logger.error({ err }, '[recovery] fatal error')
            throw err
          }

          if (kind === 'retryable') {
            attempt++
            if (attempt > MAX_RETRIES) throw err
            const delay = BACKOFF_BASE_MS * Math.pow(2, attempt - 1)
            logger.warn({ err, delay, attempt, maxRetries: MAX_RETRIES }, '[recovery] retryable error, waiting')
            emit('recovery', { action: 'retry', reason: err.type || 'RETRYABLE_ERROR', attempt, delay })
            await interruptibleSleep(delay, signal)
            continue
          }

          // Unknown — retry once
          if (attempt === 0) {
            attempt++
            logger.warn({ err }, '[recovery] unexpected error, retrying once')
            emit('recovery', { action: 'retry', reason: err.type || 'UNEXPECTED_ERROR', attempt, delay: BACKOFF_BASE_MS })
            await interruptibleSleep(BACKOFF_BASE_MS, signal)
            continue
          }

          throw err
        }
      }
      throw lastError
    }
  }
}

/**
 * Classify error for recovery: `type` names a typed error, which retries only when `retryable`
 * says so; `detail` is optional on one and says nothing about it.
 *
 * `OPERATION_CANCELLED` is an ending someone asked for: passed on as it came, logged as no error.
 *
 * `RATE_LIMIT_TIER` (the caller's own quota is used up for this model) carries the wait mohdel
 * names for it, so it is waited out before this is reached. Nothing here moves the turn to
 * another model: that is a person's choice (`/model`).
 */
function classify (err) {
  if (err.type === 'OPERATION_CANCELLED') return 'cancelled'
  if (err.type === 'CONTEXT_OVERFLOW') return 'overflow'
  if (err.retryable) return 'retryable'
  if (err.type) return 'fatal'
  return 'unknown'
}

function sleep (ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function interruptibleSleep (ms, signal) {
  if (!signal) return sleep(ms)
  return Promise.race([
    sleep(ms),
    new Promise((_resolve, reject) => {
      if (signal.aborted) { reject(new Error('Cancelled')); return }
      signal.addEventListener('abort', () => reject(new Error('Cancelled')), { once: true })
    })
  ])
}
