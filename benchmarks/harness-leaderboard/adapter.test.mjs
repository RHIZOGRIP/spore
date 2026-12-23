import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { parseDefinition } from '@rhizogrip/spore'
import { catalog, definition, trajectory } from './run.mjs'

const route = {
  model: 'vendor/example:provider',
  effort: 'max',
  baseURL: 'http://127.0.0.1:8787/v1',
  context: 100000,
  output: 8000,
  modalities: ['text', 'image']
}

test('catalog preserves the route, limits and explicit effort', () => {
  const entry = catalog(route)['local/trial']
  assert.equal(entry.model, route.model)
  assert.equal(entry.baseURL, route.baseURL)
  assert.equal(entry.contextTokenLimit, route.context)
  assert.equal(entry.outputTokenLimit, route.output)
  assert.deepEqual(entry.inputFormat, route.modalities)
  assert.equal(entry.defaultThinkingEffort, 'max')
  assert.deepEqual(entry.thinkingEffortLevels, { max: 0 })
  const automatic = catalog({ ...route, effort: 'default' })['local/trial']
  assert.equal(automatic.defaultThinkingEffort, undefined)
  assert.equal(automatic.thinkingEffortLevels, undefined)
})

test('misconfigured endpoints and incomplete routes fail before model access', () => {
  for (const baseURL of ['https://example.org/v1', 'http://key@127.0.0.1/v1', 'http://127.0.0.1/v1?key=x']) {
    assert.throws(() => catalog({ ...route, baseURL }), /local leaderboard meter/)
  }
  for (const key of Object.keys(route)) assert.throws(() => catalog({ ...route, [key]: undefined }))
})

test('benchmark limits leave room for Harbor while preserving the default identity and memory', () => {
  const require = createRequire(import.meta.url)
  const dir = dirname(require.resolve('@rhizogrip/spore/package.json'))
  const tools = ['read', 'write', 'edit', 'exec', 'wsexec']
  const opts = { knownTools: [...tools, 'ask', 'quiet'] }
  const original = parseDefinition(readFileSync(join(dir, 'sporangia/default/spore.cmk'), 'utf8'), { ...opts, seed: true })
  const task = parseDefinition(definition('/app'), opts)
  assert(!original.error && !task.error)
  assert.deepEqual(task, {
    ...original,
    model: 'local/trial',
    limits: {
      rounds: { soft: 100000, hard: 100005 },
      wall: { soft: 4 * 3600000, hard: 5 * 3600000 },
      cost: original.limits.cost
    },
    tools,
    writes: [{ name: 'project', path: '/app' }],
    unconfined: true
  })
  for (const path of ['/app\nmodel: another', '/app,other=/dir', '/app]']) assert.throws(() => definition(path))
})

test('ATIF observations stay with the right calls across parallel and repeated IDs', () => {
  const call = id => ({ id, name: 'read', arguments: { path: 'project/README' } })
  const result = (toolCallId, text) => ({ role: 'tool', toolCallId, content: [{ type: 'text', text }] })
  const messages = [
    { role: 'user', content: 'Read the file.' },
    { role: 'assistant', toolCalls: [call('A'), call('B')] },
    result('B', 'second'),
    result('A', 'first'),
    { role: 'assistant', toolCalls: [call('A')] },
    result('A', 'again'),
    { role: 'assistant', content: 'Done.' }
  ]
  const config = { ...route, id: 'session' }
  const draft = trajectory(messages.slice(0, 2), config)
  assert.equal(draft.extra.sporangium, 'default')
  assert.equal(draft.final_metrics, undefined)
  const trace = trajectory(messages, config, {
    inputTokens: 12, cacheReadTokens: 4, cacheWriteTokens: 2, outputTokens: 10, thinkingTokens: 3
  })
  assert.equal(trace.extra.sporangium, 'default')
  assert.deepEqual(trace.steps.map(s => s.step_id), [1, 2, 3, 4])
  assert.deepEqual(trace.steps[1].observation.results, [
    { source_call_id: 'B', content: 'second' },
    { source_call_id: 'A', content: 'first' }
  ])
  assert.deepEqual(trace.steps[2].observation.results, [{ source_call_id: 'A', content: 'again' }])
  assert.deepEqual(trace.final_metrics, {
    total_prompt_tokens: 18, total_cached_tokens: 4, total_completion_tokens: 13, total_steps: 4
  })
  assert.throws(() => trajectory([result('X', 'orphan')], config), /Missing tool call/)
})
