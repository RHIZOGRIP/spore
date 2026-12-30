/** Offline wire test. Only the scripted loopback server supplies tool calls. */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const [install, parent, keep, routes] = process.argv.slice(2).map(p => resolve(p))
assert(install && parent, 'Usage: node smoke.mjs INSTALL SCRATCH_PARENT [ARTIFACT_DIRECTORY [ROUTES_JSON]]')
const binary = join(install, 'node_modules/node-linux-x64/bin/node')
const identity = readFileSync(join(install, 'node_modules/@rhizogrip/spore/sporangia/default/spore.cmk'), 'utf8').split('\n---\n')[1].trim()
const task = 'Change the greeting in greeting.txt to hello. Check the file.\nLeave the literal $(echo untouched) alone.'
const key = randomUUID()
const cases = routes
  ? JSON.parse(readFileSync(routes, 'utf8'))
  : ['low', 'high', 'default', 'max'].map(effort => ({
      model: 'org/Test.Model-1:provider', effort, context: 123457, output: 76543, modalities: ['text']
    }))
assert(cases.length)
const tool = (name, args) => ({ index: 0, id: 'call-' + name, type: 'function', function: { name, arguments: JSON.stringify(args) } })
const script = [
  tool('read', { path: 'project/greeting.txt' }),
  tool('write', { path: 'project/greeting.txt', content: 'hello\n' }),
  tool('wsexec', { command: 'cd project && cat greeting.txt' })
]

async function trial (route, index) {
  const { effort, model } = route
  const temp = mkdtempSync(join(tmpdir(), 'spore-probe-'))
  const cwd = mkdtempSync(join(parent, 'project-'))
  const config = join(temp, 'config.json')
  const prompt = join(temp, 'prompt.md')
  const logs = keep ? join(keep, String(index)) : join(temp, 'logs')
  const requests = []
  // Cross the shipped 40/45 round limits once before attempting the write.
  const callsBeforeWrite = index === 0 ? 45 : 0
  const reads = Array.from({ length: callsBeforeWrite }, (_, i) => {
    const file = `note-${i}.txt`
    writeFileSync(join(cwd, file), `Note ${i}\n`)
    return { ...tool('read', { path: `project/${file}` }), id: `read-${i}` }
  })
  const replies = [...reads, ...script]
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks))
    const call = replies[requests.length]
    requests.push({ path: req.url, auth: req.headers.authorization === 'Bearer ' + key, body })
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const delta = call ? { role: 'assistant', tool_calls: [call] } : { role: 'assistant', content: 'Done.' }
    const chunk = data => res.write('data: ' + JSON.stringify({ id: 'fake', model, object: 'chat.completion.chunk', created: 1, ...data }) + '\n\n')
    chunk({ choices: [{ index: 0, delta, finish_reason: null }] })
    chunk({ choices: [{ index: 0, delta: {}, finish_reason: call ? 'tool_calls' : 'stop' }] })
    chunk({ choices: [], usage: { prompt_tokens: 1000, completion_tokens: 18, total_tokens: 1018, completion_tokens_details: { reasoning_tokens: 6 } } })
    res.end('data: [DONE]\n\n')
  })
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const baseURL = `http://127.0.0.1:${server.address().port}/v1`
    writeFileSync(config, JSON.stringify({ ...route, baseURL }))
    writeFileSync(prompt, task)
    writeFileSync(join(cwd, 'greeting.txt'), 'hi\n')
    mkdirSync(logs, { recursive: true })
    const child = spawn(binary, [join(install, 'launch.mjs'), '--isolated-container', config, prompt, logs], {
      cwd,
      env: { HOME: temp, PATH: '/usr/local/bin:/usr/bin:/bin', TMPDIR: temp, MOHDEL_LOCAL_API_SK: key },
      timeout: 30000
    })
    let out = ''
    child.stdout.on('data', s => { out += s })
    child.stderr.on('data', s => { out += s })
    const [code] = await once(child, 'close')
    const stderr = join(logs, 'spore-stderr.txt')
    if (existsSync(stderr)) out += readFileSync(stderr, 'utf8')
    assert(!out.includes(key))
    assert.equal(code, 0, out)
    assert.equal(readFileSync(join(logs, 'spore.txt'), 'utf8').trim(), 'Done.')
    assert.equal(requests.length, replies.length + 1)
    assert(requests[0].body.messages.some(m => m.role === 'system' && m.content.includes(identity)), 'Expected the published default prompt')
    assert.equal(readFileSync(join(logs, 'spore.cmk'), 'utf8').split('\n---\n')[1].trim(), identity)
    for (const { path, auth, body } of requests) {
      assert.equal(path, '/v1/chat/completions')
      assert(auth)
      assert.equal(body.model, model)
      assert.equal(body.reasoning_effort, effort === 'default' ? undefined : effort)
      assert.equal(body.temperature, effort === 'default' ? 0 : undefined)
      assert.equal(body.max_tokens, undefined)
      assert.equal(body.max_completion_tokens, undefined)
      assert(body.stream)
      assert(body.messages.some(m => m.role === 'user' && JSON.stringify(m).includes('$(echo untouched)')))
      assert(!JSON.stringify(body).includes(key))
      assert(body.tools.some(t => t.function.name === 'wsexec'))
      assert(!body.tools.some(t => ['ask', 'quiet'].includes(t.function.name)))
    }
    const trace = readFileSync(join(logs, 'trajectory.json'), 'utf8')
    assert(!trace.includes(key))
    const { steps, agent, extra, final_metrics: metrics } = JSON.parse(trace)
    assert.equal(extra.sporangium, 'default')
    assert.equal(extra.stop_reason, 'answer')
    assert.equal(extra.rounds, requests.length)
    assert.equal(agent.model_name, model)
    assert.equal(metrics.total_prompt_tokens, 1000 * requests.length)
    assert.equal(metrics.total_completion_tokens, 18 * requests.length)
    assert.equal(metrics.total_steps, steps.length)
    assert.equal(steps.find(s => s.source === 'user').message, task)
    assert.equal(steps.at(-1).message, 'Done.')
    const calls = steps.filter(s => s.tool_calls)
    assert.equal(calls.length, replies.length)
    for (const step of calls) assert.equal(step.observation.results[0].source_call_id, step.tool_calls[0].tool_call_id)
    assert.match(calls.at(-1).observation.results[0].content, /hello/)
    assert.equal(readFileSync(join(cwd, 'greeting.txt'), 'utf8'), 'hello\n')
    console.log(model, effort, 'passed', requests.length, 'requests')
  } finally {
    server.close()
    rmSync(cwd, { force: true, recursive: true })
    rmSync(temp, { force: true, recursive: true })
  }
}

for (const [index, route] of cases.entries()) await trial(route, index)
