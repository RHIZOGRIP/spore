/**
 * The transcript as the model is about to see it, before every call:
 *   - a tool result over the current model's budget is cut down — results replayed from turns
 *     on a model with a larger context can be over it;
 *   - a tool call with no result is answered as interrupted — an agent killed mid-batch leaves
 *     one, and a provider refuses a call without its result;
 *   - a picture that can no longer be read is replaced by a note saying so — an image part
 *     replays by its path, so a file removed after it was looked at would fail every later call;
 *   - every picture is replaced by a note when the model takes none — a picture looked at on
 *     a model that took it, or before its catalog entry said otherwise, would fail every later call;
 *   - the oldest pictures are replaced by a note once those on disk pass `PICTURES_HIGH` bytes,
 *     down to `PICTURES_LOW` — every picture is sent whole on every call, so a long scanned file
 *     read page by page would grow the request past what a provider takes. Down to a low mark
 *     rather than one at a time, so what is sent ahead of the newest messages stays the same
 *     between two drops and a provider's prompt cache holds.
 */

import { accessSync, constants, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { effectiveContextLimit } from 'mohdel'

import { textOf } from '../core/message.js'
import { refusedResult } from '../core/refusal.js'

import { silent } from '../observability/logger.js'

const FALLBACK_MAX_RESULT_SIZE = 50000
const RESULT_BUDGET_RATIO = 0.10 // 10% of context per single tool result
const CHARS_PER_TOKEN = 4
const TRUNCATION_NOTICE = '\n\n[truncated — output exceeded size limit]'
const PICTURES_HIGH = 8 * 1024 * 1024
const PICTURES_LOW = 4 * 1024 * 1024

/**
 * Compute max tool result size from model context limit.
 * @param {number} contextTokenLimit
 */
export function maxResultSizeForContext (contextTokenLimit) {
  if (!contextTokenLimit) return FALLBACK_MAX_RESULT_SIZE
  return Math.max(4000, Math.floor(contextTokenLimit * RESULT_BUDGET_RATIO * CHARS_PER_TOKEN))
}

/**
 * Compute context/budget figures from a model proxy: the `compactIfNeeded`
 * threshold and the transcript truncation cap `loop()` applies each round.
 *
 * @param {object} model — mohdel model proxy
 * @returns {{ contextLimit: number, maxResultSize: number }}
 */
export function computeBudget (model) {
  const contextLimit = effectiveContextLimit(model.info())
  const maxResultSize = maxResultSizeForContext(contextLimit)
  return { contextLimit, maxResultSize }
}

/**
 * Cut a result down to size without making it unreadable. A call record keeps its
 * shape and loses its largest field; anything else is a string and gets sliced.
 */
function compactResult (content, limit) {
  try {
    const record = JSON.parse(content)
    if (record && typeof record === 'object' && !Array.isArray(record)) {
      const widest = Object.entries(record)
        .filter(([, value]) => typeof value === 'string')
        .sort((a, b) => b[1].length - a[1].length)[0]
      if (widest) {
        const [key] = widest
        const kept = { ...record, [key]: undefined, dropped: `${key} (${widest[1].length} chars) — over the ${limit} character budget, read it from the file` }
        const compacted = JSON.stringify(kept)
        if (compacted.length <= limit) return compacted
      }
    }
  } catch {}
  return content.slice(0, limit) + TRUNCATION_NOTICE
}

function unreadable (fileUri) {
  if (typeof fileUri !== 'string' || !fileUri.startsWith('file:')) return null
  try {
    accessSync(fileURLToPath(fileUri), constants.R_OK)
    return null
  } catch (err) {
    return err.code === 'ENOENT' ? 'is no longer on disk' : `can no longer be read (${err.code})`
  }
}

function withoutLostPictures (msg, blind, logger) {
  if (!Array.isArray(msg.content)) return
  let lost = false
  const content = msg.content.map(part => {
    if (part?.type !== 'image') return part
    if (blind) {
      lost = true
      logger.warn({ model: blind }, '[transcript] a picture looked at earlier goes to a model that takes none — replaying a note in its place')
      return { type: 'text', text: `[a picture was looked at here, which ${blind} cannot be shown: it takes no images]` }
    }
    const why = unreadable(part.fileUri)
    if (!why) return part
    lost = true
    const path = fileURLToPath(part.fileUri)
    logger.warn({ path, why }, '[transcript] a picture looked at earlier is gone — replaying a note in its place')
    return { type: 'text', text: `[a picture was looked at here: ${path}, which ${why}]` }
  })
  if (lost) msg.content = content
}

function withoutOldPictures (messages, logger) {
  const held = []
  for (const msg of messages) {
    if (!Array.isArray(msg.content)) continue
    msg.content.forEach((part, at) => {
      if (part?.type !== 'image' || typeof part.fileUri !== 'string' || !part.fileUri.startsWith('file:')) return
      const path = fileURLToPath(part.fileUri)
      held.push({ msg, at, path, bytes: statSync(path).size })
    })
  }
  let bytes = held.reduce((sum, picture) => sum + picture.bytes, 0)
  if (bytes <= PICTURES_HIGH) return
  const sent = bytes
  let dropped = 0
  while (bytes > PICTURES_LOW && dropped < held.length - 1) {
    const { msg, at, path, bytes: size } = held[dropped++]
    msg.content = msg.content.with(at, { type: 'text', text: `[a picture was looked at here: ${path} — read it again to see it]` })
    bytes -= size
  }
  logger.info({ dropped, kept: held.length - dropped, bytes, was: sent }, '[transcript] pictures looked at earlier are past their bound — replaying a note in place of the oldest')
}

/**
 * Sanitize a messages array in-place before sending to the model.
 * Returns the same array (mutated) for convenience.
 *
 * @param {Array} messages
 * @param {object} [opts]
 * @param {number} [opts.maxResultSize=50000] — max chars per tool_result content
 * @param {string|null} [opts.blind] — the model's id when it takes no images
 * @param {object} [opts.logger]
 * @returns {Array} the sanitized messages array
 */
export function sanitizeTranscript (messages, { maxResultSize = FALLBACK_MAX_RESULT_SIZE, blind = null, logger = silent } = {}) {
  const resolvedCalls = new Set()

  for (const msg of messages) withoutLostPictures(msg, blind, logger)
  if (!blind) withoutOldPictures(messages, logger)

  for (const msg of messages) {
    if (msg.role !== 'tool') continue
    resolvedCalls.add(msg.toolCallId)

    // Truncate oversized content. Tools budget their
    // own result, so this is the backstop for anything that did not — and it has to
    // leave something the model can still read. Slicing a call record's JSON at a
    // byte count produced a truncation marker glued to half an object.
    // Truncating collapses parts to the text: a result too big to carry whole is one
    // whose image was the expensive half.
    const text = textOf(msg)
    if (text.length > maxResultSize) {
      logger.debug({ chars: text.length, limit: maxResultSize, tool: msg.toolName }, '[transcript] truncating tool_result')
      msg.content = compactResult(text, maxResultSize)
    }
  }

  // Add synthetic error results for unpaired toolCalls
  // Iterate backwards to keep splice indices stable
  for (let j = messages.length - 1; j >= 0; j--) {
    const msg = messages[j]
    if (msg.role !== 'assistant' || !msg.toolCalls?.length) continue

    // Find the end of tool_results that follow this assistant message
    let insertAt = j + 1
    while (insertAt < messages.length && messages[insertAt].role === 'tool') insertAt++

    // Add missing results at the end of the block (reverse order to maintain toolCall order)
    const missing = msg.toolCalls.filter(tc => !resolvedCalls.has(tc.id)).reverse()
    for (const tc of missing) {
      logger.debug({ toolCallId: tc.id, toolName: tc.name }, '[transcript] adding synthetic error result for unpaired toolCall')
      messages.splice(insertAt, 0, refusedResult(tc.id, tc.name, 'tool execution was interrupted (no result recorded)'))
      resolvedCalls.add(tc.id)
    }
  }

  return messages
}
