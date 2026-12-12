import { describe, it, expect } from 'vitest'

import { endingLine, endingOf } from '../src/core/ending.js'

const record = (fields) => ({ stopReason: 'answer', concluded: true, output: 'done', error: null, detail: null, ...fields })

describe('how a turn ended', () => {
  it('reads an answer and a question as the turn\'s own, said in full', () => {
    expect(endingOf(record({}))).toEqual({ kind: 'answer', dimension: null, asked: false, said: true, partial: false, unfinished: false, error: null, detail: null })
    expect(endingOf(record({ stopReason: 'question', output: 'which one?' }))).toMatchObject({ kind: 'question', said: true, partial: false })
  })

  it('reads a quiet turn as one that said nothing', () => {
    expect(endingOf(record({ stopReason: 'quiet', output: null }))).toMatchObject({ kind: 'quiet', said: false, partial: false })
  })

  it('names the limit a turn ended at, and its answer there as partial', () => {
    expect(endingOf(record({ stopReason: 'soft:wall', output: 'so far' }))).toMatchObject({ kind: 'soft', dimension: 'wall', said: true, partial: true })
    expect(endingOf(record({ stopReason: 'hard:cost', concluded: false, output: null }))).toMatchObject({ kind: 'hard', dimension: 'cost', said: false, partial: false })
  })

  it('says which endings continue carries on', () => {
    const unfinished = (stopReason) => endingOf(record({ stopReason })).unfinished
    expect(['answer', 'question', 'quiet'].map(unfinished)).toEqual([false, false, false])
    expect(['soft:wall', 'hard:cost', 'cancelled', 'error'].map(unfinished)).toEqual([true, true, true, true])
  })

  it('says a turn wrapped up because it was asked to, which reaching its limit is not', () => {
    const asked = record({ stopReason: 'soft:wall', because: 'asked', output: 'so far' })
    expect(endingOf(asked)).toMatchObject({ kind: 'soft', dimension: 'wall', asked: true, partial: true })
    expect(endingLine(asked)).toBe('wrapped up as asked')
    expect(endingOf(record({ stopReason: 'soft:wall', output: 'so far' })).asked).toBe(false)
    expect(endingLine(record({ stopReason: 'soft:wall', output: 'so far' }))).toBe('soft:wall')
  })

  it('reads what a stopped turn had said as partial', () => {
    expect(endingOf(record({ stopReason: 'cancelled', concluded: false, output: 'half' }))).toMatchObject({ kind: 'cancelled', said: true, partial: true })
  })

  it('carries a failed turn\'s error and its detail', () => {
    expect(endingOf(record({ stopReason: 'error', concluded: false, output: null, error: 'KILLED', detail: 'the runner was killed' })))
      .toEqual({ kind: 'error', dimension: null, asked: false, said: false, partial: false, unfinished: true, error: 'KILLED', detail: 'the runner was killed' })
  })

  it('reads a record with no stop reason from whether it concluded', () => {
    expect(endingOf(record({ stopReason: null })).kind).toBe('answer')
    expect(endingOf(record({ stopReason: null, concluded: false, output: null })).kind).toBe('error')
  })

  it('names an ending on one line, the error beside the stop reason', () => {
    expect(endingLine(record({ stopReason: 'soft:wall' }))).toBe('soft:wall')
    expect(endingLine(record({ stopReason: 'error', error: 'KILLED' }))).toBe('error · KILLED')
  })
})
