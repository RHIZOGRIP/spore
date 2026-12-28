import { sanitizeTranscript, computeBudget } from '../resilience/transcript.js'
import { createLoopGuard } from '../resilience/loop-guard.js'
import { compactIfNeeded, estimateTokens } from '../resilience/context-guard.js'
import { markConversationForCaching } from './prompt-cache.js'
import { ANSWER_NOTICE, REFUSED, SCHEDULE_NOTICE, WRAP, asSent, mark, marked, sentWith } from './marks.js'
import { refusedResult } from './refusal.js'
import { withRecovery } from '../resilience/recovery.js'
import { executeTools } from './tool-kernel.js'
import { textOf } from './message.js'
import { takesNoImages } from './media.js'
import { MAX_EMPTY_RETRIES, accountUsage, isBlank, resolveEmptyCompletion } from './answer-result.js'
import { SporeError } from '../observability/errors.js'
import { WRAP_ASKED } from './ending.js'
import { limitText } from './units.js'

/**
 * The transcript as it goes out, with the conversation opted into prefix caching.
 *
 * `composeSystem` opens one breakpoint, on the system prompt — about 1,450 tokens — and
 * nothing opened one on the history, so a conversation was re-sent at full price on
 * every round however long it grew. mohdel takes the opt-in from a `cache` marker on any
 * message part and places the breakpoints itself, trailing plus a milestone every
 * sixteen blocks, so one marker is the whole signal.
 *
 * Marked on a copy. The marker turns a string `content` into an array of blocks, and the
 * live transcript has to stay strings: `estimateTokens` reads `content.length`, so a
 * marked message would weigh one token rather than its own size and every budget
 * downstream would be computed against it.
 */
function forCaching (messages, ttl) {
  if (messages.length < 2) return messages
  const outgoing = messages.map(m => ({ ...m }))
  markConversationForCaching(outgoing, ttl)
  return outgoing
}

const HEARTBEAT_INTERVAL_MS = 10_000

// Every bound on what a turn carries is checked against an estimate before the provider has
// counted anything, so an estimate that reads well under what was counted is a bound that does
// not hold. Past a quarter under, and by more than a few thousand tokens, it is said once a turn.
const DRIFT_RATIO = 1.25
const DRIFT_FLOOR = 2_000

/**
 * Core tool loop — calls model, executes tools, repeats until done.
 *
 * @param {object} opts
 * @param {object} opts.model      — mohdel model proxy (has .answer())
 * @param {Array<{text: string, cache?: string}>} opts.system — `composeSystem`'s blocks
 * @param {string} opts.prompt     — user prompt
 * @param {Array}  opts.tools      — tool definitions (mohdel format)
 * @param {object} opts.toolFns    — { name: async (args) => string }
 * @param {Function} opts.describe — (name, args) => { title, category, detail }, carried on `tool_start`
 * @param {object} opts.limits — {rounds,cost,wall} soft/hard pairs, declared in a .cmk, never here
 * @param {Map<string, {stopReason: string, says: boolean}>} opts.terminalTools — tools that end the turn
 * @param {object} opts.emitter  — what the turn emits, to the event log
 * @param {object} opts.logger
 * @param {() => number} opts.deadline — when the turn's hard wall falls, in epoch ms
 * @param {() => Array<{path: string, why: string}>} opts.refusedSchedules — schedules this turn
 *   changed that will not fire as written
 * @param {null|((answer: string, signal: AbortSignal) => Promise<{by: string, check: string, ok?: true, tell?: string, failed?: string}>)} opts.checkAnswer
 *   — the spore's answer check, null when it keeps none
 * @returns {{ output: string|null, messages: Array, rounds: number, usage: object }}
 */
export async function loop ({ model, system, prompt, tools, toolFns, describe, limits, ledger, emitter, mutators, terminalTools, signal, deadline, refusedSchedules, checkAnswer, logger, onMessage, sessionMemory, recall, now, suggestion, startedAt = Date.now(), interject, relimited, initialMessages, parentSpan, cacheTtl, reasoning, from }) {
  const userMsg = { role: 'user', content: prompt }
  for (const dim of ['rounds', 'cost', 'wall']) {
    if (typeof limits[dim]?.soft !== 'number' || typeof limits[dim]?.hard !== 'number') {
      throw new Error(`loop needs limits.${dim} — declared in a .cmk, not defaulted here`)
    }
  }
  // `from` continues a turn that stopped between rounds: its history already ends on the
  // round's tool results, nothing new was said, and the rounds it took still count.
  const continuing = from !== undefined
  // Recall is shown to the model in front of the message that triggered it, but nobody said
  // it — and what was said is what long-term memory indexes, so a recalled line persisted as
  // user speech comes back as evidence of itself. Measured before this: a note recalled, then
  // deleted, then recalled again from the record it had written itself into, twice over, with
  // no source left alive.
  //
  // So the message's `content` is what the caller passed, and what goes ahead of it is written
  // beside it. `now`, the time the turn started, travels the same way: it changes every turn,
  // so it stays out of the system prompt, and nobody said it either. Both stay in front of
  // their message on every later turn, because a provider caches a conversation only up to
  // where it stops matching the one it was sent before.
  const ahead = `${now ? `${now}\n\n` : ''}${recall ? `${recall}\n` : ''}${suggestion ? `${suggestion}\n\n` : ''}`
  if (ahead) sentWith(userMsg, ahead)
  const messages = (continuing ? initialMessages : [...initialMessages, userMsg]).map(asSent)
  for (const m of initialMessages) onMessage(m)
  if (!continuing) onMessage(userMsg)
  const usage = { input: 0, output: 0, thinking: 0, cacheWrite: 0, cacheRead: 0, cost: 0 }
  const guard = createLoopGuard({ logger })
  // What this turn was asked, which an overflow never drops. A turn carried on from a fork does
  // not say where it began, so everything a user message says in it is held.
  const request = new WeakSet(continuing ? messages.filter(m => m.role === 'user') : [messages.at(-1)])
  const resilientModel = withRecovery(model, { messages, sessionMemory, keep: (m) => request.has(m), logger, emitter, signal, deadline })
  const { contextLimit, maxResultSize } = computeBudget(model)
  const blind = takesNoImages(model.info()) ? model.id : null
  let lastInputTokens = 0
  let drifted = false
  const emptyState = { retries: 0 }
  let toldOfSchedules = false
  let resentAt = null
  let held = null
  const emit = (event, data) => emitter.emit(event, data)
  let wrapped = null
  let wrapAsked = false
  let wrappedAsAsked = false

  // Cost counts the whole tree. A cell's spend is not the parent's to ignore: it
  // was drawn from the same allowance, which is what makes the spore's ceiling a bound
  // on everything below it rather than on this loop alone.
  const spent = (round) => ({ rounds: round, cost: usage.cost + ledger.children, wall: Date.now() - startedAt })

  // Soft is a warning the agent acts on; hard is a stop it has no say in. Cost is
  // only observable here because only a model call can raise it, so checking it
  // inside the loop is not a matter of trusting the loop.
  const crossed = (kind, at) => {
    for (const dim of ['rounds', 'cost', 'wall']) {
      if (at[dim] >= limits[dim][kind]) return dim
    }
    return null
  }
  const append = (msg) => {
    if (msg.role === 'user') request.add(msg)
    messages.push(msg)
    onMessage(msg)
  }

  // An answer its check sent back goes out as it was when the turn cannot finish correcting it.
  const release = (round, because) => {
    logger.info({ round, because }, '[loop] the corrected answer never came — the first one goes out')
    emit('answer_check', { round, released: true, because })
    emitter.emit('complete', { output: held, usage, rounds: round, stopReason: ended() })
    return { output: held, messages, rounds: round, usage, stopReason: ended(), ...asked(), spent: spent(round) }
  }
  const ended = () => (wrapped ? `soft:${wrapped}` : 'answer')
  const asked = () => (wrappedAsAsked ? { because: WRAP_ASKED } : {})
  const walled = () => held !== null && Date.now() >= deadline()

  // The first message of every call: each of `composeSystem`'s blocks a text part keeping its
  // `cache` marker — a breakpoint at that block.
  const systemMessage = {
    role: 'system',
    content: system.map(block => (block.cache ? { type: 'text', text: block.text, cache: block.cache } : { type: 'text', text: block.text }))
  }

  const streamHandler = (chunk) => { if (chunk.delta) emitter.emit('stream', { kind: chunk.type, delta: chunk.delta }) }

  // A continued turn cut before its round's results: the calls the model asked for run now,
  // under the runtime as it is today, and the turn goes on from what they return.
  const unanswered = continuing && messages.at(-1)?.role === 'assistant' ? messages.at(-1).toolCalls || [] : []
  if (unanswered.length) {
    const toolResults = await executeTools({ toolCalls: unanswered, toolFns, describe, emitter, mutators, signal, logger })
    guard.record(toolResults)
    for (const tr of toolResults) append(tr)
  }

  for (let i = from ?? 0; ; i++) {
    if (signal?.aborted) {
      if (walled()) return release(i, 'hard:wall')
      emitter.emit('complete', { output: null, usage, rounds: i, cancelled: true, stopReason: 'cancelled' })
      return { output: null, messages, rounds: i, usage, cancelled: true, stopReason: 'cancelled', spent: spent(i) }
    }

    const at = spent(i)
    const hard = crossed('hard', at)
    if (hard) {
      const stopReason = `hard:${hard}`
      if (held !== null) return release(i, stopReason)
      logger.warn({ ...at, limit: limits[hard].hard, dimension: hard }, '[loop] hard limit — stopped')
      emitter.emit('complete', { output: null, usage, rounds: i, stopReason })
      return { output: null, messages, rounds: i, usage, stopReason, spent: at }
    }

    // Anything said to this spore since the last round. It lands as user speech because
    // a person said it — the reader decides what it means, which is why nothing here
    // looks for a keyword. `stop` is a message like any other, answered by wrapping up.
    for (const said of interject()) {
      logger.info({ round: i }, '[loop] a message arrived mid-turn')
      emit('interject', { round: i })
      append({ role: 'user', content: said })
    }

    // `limits` already holds the change; what the turn is told depends on what changed.
    for (const change of relimited()) {
      if (change.why === 'wrap') {
        wrapAsked = true
        continue
      }
      if (wrapped !== change.dimension) continue
      wrapped = null
      wrapAsked = false
      wrappedAsAsked = false
      logger.info({ dimension: change.dimension, soft: change.soft, hard: change.hard }, '[loop] limit raised after wrapping')
      emit('unwrap', { dimension: change.dimension, soft: change.soft, hard: change.hard })
      append(mark({
        role: 'user',
        content: `[System: your owner raised this turn's ${change.dimension} limit — it now wraps at ${limitText(change.dimension, change.soft)} and stops at ${limitText(change.dimension, change.hard)}. Disregard the request to wrap up and carry on with the work.]`
      }, WRAP))
    }

    if (!wrapped) {
      const soft = crossed('soft', at)
      const stuck = soft ? null : guard.stalled()
      if (soft || stuck) {
        wrapped = soft || 'progress'
        const reached = soft ? `reached its ${soft} limit (${limitText(soft, at[soft])})` : `stopped making progress — \`${stuck.tool}\` ${stuck.because}`
        wrappedAsAsked = soft === 'wall' && wrapAsked
        const because = wrappedAsAsked ? 'been asked by its owner to wrap up' : reached
        logger.info({ ...at, dimension: wrapped }, '[loop] wrapping')
        emit('wrap', { dimension: wrapped, ...(wrappedAsAsked ? { asked: true } : {}), ...at, ...(stuck || {}) })
        append(mark({
          role: 'user',
          content: `[System: this turn has ${because}. Stop starting new work. Answer now with what you already have, and end by stating plainly what is unfinished and what a next turn should do. You have a little room to do that and no more.]`
        }, WRAP))
      }
    }

    emitter.emit('round', { index: i })
    sanitizeTranscript(messages, { maxResultSize, blind, logger })
    if (contextLimit) compactIfNeeded(messages, { contextLimit, lastInputTokens, logger })

    const answerOpts = { tools }
    if (reasoning.includes('summaries')) answerOpts.reasoningSummaries = true
    if (reasoning.includes('raw')) answerOpts.rawReasoning = true
    // Without this the deadline and the user's cancel can only take effect between
    // rounds: the turn waits on a request already in flight, and a hung one holds it
    // open indefinitely. The client stops waiting on it; the call itself runs on.
    if (signal) answerOpts.signal = signal
    if (parentSpan) answerOpts.parentSpan = parentSpan
    answerOpts.idleHandler = (sinceMs) => emitter.emit('mohdel_idle', { sinceMs })
    answerOpts.realtimeHandler = streamHandler
    answerOpts.bufferOpts = { maxChars: 50, maxMs: 500 }

    const callStartAt = Date.now()
    const heartbeatTimer = setInterval(() => {
      emitter.emit('heartbeat', { phase: 'answer', elapsedMs: Date.now() - callStartAt })
    }, HEARTBEAT_INTERVAL_MS)
    if (typeof heartbeatTimer.unref === 'function') heartbeatTimer.unref()
    let res
    try {
      res = await resilientModel.answer(() => [systemMessage, ...forCaching(messages, cacheTtl)], answerOpts)
    } catch (err) {
      // A model that honours the signal rejects. That rejection used to escape the
      // loop and `runSpore` alike, so the turn record — written after the loop
      // returns — was never reached: a cancelled or deadlined run left no stop
      // reason, no cost, and a workspace that looked like it had never run.
      if (!signal?.aborted) {
        if (held === null) throw err
        logger.warn({ round: i, type: err.type, why: err.message }, '[loop] the model call correcting an answer failed')
        return release(i, err.type || 'error')
      }
      if (walled()) return release(i, 'hard:wall')
      logger.info({ rounds: i }, '[loop] cancelled mid-call')
      emitter.emit('complete', { output: null, usage, rounds: i, cancelled: true, stopReason: 'cancelled' })
      return { output: null, messages, rounds: i, usage, cancelled: true, stopReason: 'cancelled', spent: spent(i) }
    } finally {
      clearInterval(heartbeatTimer)
    }
    const elapsedMs = Date.now() - callStartAt
    lastInputTokens = accountUsage(res, { usage, emit, modelId: model?.id || 'unknown', elapsedMs })
    if (!drifted) {
      const estimated = estimateTokens([systemMessage, ...messages, { role: 'system', content: JSON.stringify(tools ?? []) }])
      if (lastInputTokens > estimated * DRIFT_RATIO && lastInputTokens - estimated > DRIFT_FLOOR) {
        drifted = true
        logger.warn({ round: i, estimated, sent: lastInputTokens, model: model?.id }, '[loop] the provider counted far more than the estimate — bounds on the history read low')
        emitter.emit('estimate_drift', { round: i, model: model?.id || 'unknown', estimated, sent: lastInputTokens })
      }
    }
    ledger.own = usage.cost

    if (res.status === 'incomplete') {
      // A finish that contradicts what the provider sent is its slip, not the model's reply:
      // the round is asked again, once, and nothing the reply carried is kept or run.
      if (res.warning === 'inconsistentReply' && resentAt !== i) {
        resentAt = i + 1
        logger.warn({ round: i, model: model?.id, detail: res.warningDetail }, '[loop] the provider\'s reply contradicts itself — asking the round again')
        emit('inconsistent_reply', { round: i, model: model?.id || 'unknown', warning: res.warning, detail: res.warningDetail })
        continue
      }
      throw new SporeError('the model stopped before finishing its reply', {
        type: 'MODEL_REPLY_INCOMPLETE',
        detail: `round ${i}${res.warning ? `: ${res.warning}` : ''}${res.warningDetail ? ` (${res.warningDetail})` : ''}`
      })
    }
    const calling = res.status === 'tool_use'
    if (calling !== Boolean(res.toolCalls?.length)) {
      throw new SporeError('the model reply and its tool calls disagree', {
        type: 'MODEL_REPLY_INCONSISTENT',
        detail: `round ${i}: status ${res.status} with ${res.toolCalls?.length ?? 0} tool calls`
      })
    }

    if (calling) {
      const assistantMsg = { role: 'assistant', content: assistantContent(res), toolCalls: res.toolCalls }
      append(assistantMsg)

      // Observed, not filtered: the guard reports and the loop decides. What it
      // decides is the wrap above, on the next round.
      guard.observe(res.toolCalls)
      const calls = res.toolCalls

      // A terminal tool ends the turn, so nothing after it in the batch may run.
      // The kernel schedules readers together and mutators after them, so batch
      // order is not execution order: `[ask, wsexec]` wrote the file and only then
      // returned the question — which matters most when the question is asking for
      // permission to do exactly that.
      const terminalAt = calls.findIndex(tc => terminalTools.has(tc.name))
      const running = terminalAt === -1 ? calls : calls.slice(0, terminalAt + 1)
      const shelved = terminalAt === -1 ? [] : calls.slice(terminalAt + 1)

      const toolResults = await executeTools({
        toolCalls: running, toolFns, describe, emitter, mutators, signal, logger
      })
      guard.record(toolResults)
      for (const tr of toolResults) append(tr)
      // Answered rather than dropped: a tool call with no result leaves the
      // transcript malformed for the next turn that replays it.
      for (const tc of shelved) {
        emitter.emit('tool_block', { name: tc.name, reason: 'turn ended' })
        const skipped = refusedResult(tc.id, tc.name, `not run — "${calls[terminalAt].name}" ended the turn before it. Ask again next turn if it is still what you want.`)
        append(skipped)
      }

      // A stop during the batch wins over a terminal tool in it: readers run first, so a
      // `quiet` could have answered before the stop, and the turn did not end on its terms.
      if (signal?.aborted) {
        if (walled()) return release(i + 1, 'hard:wall')
        emitter.emit('complete', { output: null, usage, rounds: i + 1, cancelled: true, stopReason: 'cancelled' })
        return { output: null, messages, rounds: i + 1, usage, cancelled: true, stopReason: 'cancelled', spent: spent(i + 1) }
      }

      if (terminalAt !== -1) {
        const terminated = calls[terminalAt]
        const { stopReason, says } = terminalTools.get(terminated.name)
        const terminalResult = toolResults.find(tr => tr.toolCallId === terminated.id)
        const text = terminalResult ? textOf(terminalResult) : null
        // A call the tool refused does not end the turn. Ending it on one would hand the
        // user an error message and, for a question, wait for them to answer it.
        if (!(terminalResult && marked(terminalResult, REFUSED))) {
          // `says` is whether the result is what the turn tells its user. A quiet turn's
          // result is its reason, which is for the record and must reach nobody as an answer.
          const ended = says ? { output: text } : { output: null, because: text }
          emitter.emit('complete', { ...ended, usage, rounds: i + 1, terminal: true, stopReason })
          return { ...ended, messages, rounds: i + 1, usage, terminal: true, stopReason }
        }
      }

      continue
    }

    // A reply that only told the person what it is about to do is not the answer: it goes back
    // as said, and the model goes on, within the bound an empty reply has.
    if (!res.output && res.commentaryParts?.length && emptyState.retries < MAX_EMPTY_RETRIES) {
      emptyState.retries++
      logger.info({ round: i, retry: emptyState.retries }, '[loop] commentary without an answer — going on')
      append({ role: 'assistant', content: assistantContent(res) })
      continue
    }

    // Degenerate completion (no tool call, no text): nudge for a real answer
    // (bounded) instead of returning empty.
    if (resolveEmptyCompletion(res, { emptyState, emit, append, logger, round: i })) continue

    // Still nothing once the nudges are spent. A turn already wrapping, or holding an answer its
    // check sent back, has an ending of its own; any other has failed, and is recorded so, since
    // a turn that ended `answer` with nothing said can be neither read nor carried on.
    const blank = isBlank(res.output)
    if (blank && held === null && !wrapped) {
      throw new SporeError('the model gave no answer', {
        type: 'MODEL_REPLY_EMPTY',
        detail: `round ${i}: ${emptyState.retries + 1} replies running with nothing in them`
      })
    }

    // An answer that says something will happen later is false while the schedule meant to make
    // it happen will not fire, and the turn that wrote it is the one that can still put it right.
    // Told once a turn; an answer given after that goes out, with the refusal in the event log.
    const refused = refusedSchedules()
    if (refused.length) {
      emit('schedule_refused', { round: i, schedules: refused, answered: toldOfSchedules })
      if (!toldOfSchedules) {
        toldOfSchedules = true
        logger.info({ round: i, schedules: refused.map(s => s.name) }, '[loop] a schedule written this turn will not fire — going on')
        append({ role: 'assistant', content: assistantContent(res) })
        append(mark({
          role: 'user',
          content: `[System: a schedule you wrote this turn will not fire as written:\n${refused.map(s => `- ${s.path}: ${s.why}`).join('\n')}\nFix it with write, which checks a schedule before it lands, or remove it. Then answer again, and say nothing will happen later unless a schedule that fires makes it happen.]`
        }, SCHEDULE_NOTICE))
        continue
      }
    }

    // Told once a turn, like a schedule: the answer given after that goes out whatever its check
    // says of it. A first answer on the round that reaches a hard limit is not checked: no round
    // is left to correct it in.
    if (checkAnswer && !blank && (held !== null || !crossed('hard', spent(i + 1)))) {
      const verdict = await checkAnswer(res.output, signal)
      if (signal?.aborted) {
        if (walled()) return release(i + 1, 'hard:wall')
        emitter.emit('complete', { output: null, usage, rounds: i + 1, cancelled: true, stopReason: 'cancelled' })
        return { output: null, messages, rounds: i + 1, usage, cancelled: true, stopReason: 'cancelled', spent: spent(i + 1) }
      }
      const told = Boolean(verdict.tell) && held === null
      emit('answer_check', {
        round: i,
        by: verdict.by,
        check: verdict.check,
        verdict: verdict.tell ? 'tell' : verdict.failed ? 'failed' : 'ok',
        ...(verdict.tell ? { tell: verdict.tell } : {}),
        ...(verdict.failed ? { why: verdict.failed } : {}),
        told,
        afterTelling: held !== null
      })
      if (verdict.failed) logger.warn({ round: i, by: verdict.by, why: verdict.failed }, '[loop] the answer check gave no verdict — the answer goes out')
      if (told) {
        held = res.output
        logger.info({ round: i, by: verdict.by }, '[loop] the answer check sent the answer back — going on')
        append({ role: 'assistant', content: assistantContent(res) })
        append(mark({
          role: 'user',
          content: `[System: before this answer goes out: ${verdict.tell}\nCorrect it, then answer again. Your next answer is what the person receives, in place of the one above: give the whole answer, corrected, not only the part that changed.]`
        }, ANSWER_NOTICE))
        continue
      }
    }

    if (blank && held !== null) return release(i + 1, 'no answer followed')
    const output = blank ? null : res.output
    emitter.emit('complete', { output, usage, rounds: i + 1, stopReason: ended() })
    return { output, messages, rounds: i + 1, usage, stopReason: ended(), ...asked(), spent: spent(i + 1) }
  }
}

// Roundtrip the model's reasoning for providers that need it: DeepSeek V4 rejects a round whose
// assistant message lacks its `reasoning_content`, and a model whose provider carries reasoning
// as encrypted parts (`reasoningParts`) re-plans from scratch every round without them. What it
// wrote for the person (`commentaryParts`) goes back with its phase, so it is never read as an
// answer. With none of these, a plain string keeps the message compact.
function assistantContent (res) {
  const text = res.output || ''
  const reasoning = [...(res.reasoningParts ?? []), ...(res.reasoning ? [{ type: 'reasoning', text: res.reasoning }] : [])]
  const commentary = res.commentaryParts ?? []
  if (!reasoning.length && !commentary.length) return text
  return [...reasoning, ...commentary, ...(text || !commentary.length ? [{ type: 'text', text }] : [])]
}
