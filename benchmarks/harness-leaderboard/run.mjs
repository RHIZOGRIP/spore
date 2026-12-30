/**
 * Adapter for a disposable task container. The released Spore package owns the
 * agent, tools, loop and model broker. The caller supplies the outer sandbox.
 */
import { randomUUID } from 'node:crypto'
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const pkg = require.resolve('@rhizogrip/spore/package.json')
const { version } = require(pkg)
const alias = 'local/trial'
const sporangium = 'default'

export function catalog ({ model, baseURL, effort, context, output, modalities }) {
  const url = new URL(baseURL)
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/v1' || url.username || url.password || url.search || url.hash) throw Error('Expected the local leaderboard meter')
  if (typeof model !== 'string' || !model.trim() || typeof effort !== 'string' || !/^[a-z0-9_-]+$/i.test(effort)) throw Error('Missing model or effort')
  if (![context, output].every(x => Number.isSafeInteger(x) && x > 0)) throw Error('Invalid model limits')
  if (!Array.isArray(modalities) || !modalities.includes('text')) throw Error('Expected text input')
  return {
    [alias]: {
      provider: 'local',
      creator: 'custom',
      sdk: 'openai',
      model,
      baseURL,
      contextTokenLimit: context,
      outputTokenLimit: output,
      inputFormat: modalities,
      ...(effort === 'default' ? {} : { defaultThinkingEffort: effort, thinkingEffortLevels: { [effort]: 0 } })
    }
  }
}

export function definition (taskDir) {
  if (/[\r\n,[\]]/.test(taskDir)) throw Error('Task path cannot be represented in spore.cmk')
  const source = readFileSync(join(dirname(pkg), 'sporangia', sporangium, 'spore.cmk'), 'utf8')
  const split = source.indexOf('\n---\n')
  if (split < 0) throw Error(`Missing ${sporangium} identity`)
  // Harbor owns the task deadline. Spore requires finite soft/hard pairs, so
  // leave room beyond a three-hour trial even at several model calls a second.
  // The local model is unpriced in Spore. The external meter owns spending.
  const head = source.slice(0, split)
    .replace(/^tools: .*$/m, 'tools: [read, write, edit, exec, wsexec]')
    .replace(/^rounds: .*$/m, 'rounds: [100000, 100005]')
    .replace(/^wall: .*$/m, 'wall: [4h, 5h]')
  return head + `\nmodel: ${alias}\nwrites: [project=${taskDir}]\nunconfined: true` + source.slice(split)
}

function content (message) {
  const body = message.content
  if (typeof body === 'string') return body
  return (body ?? []).map(part => part.type === 'text' ? part.text : `[${part.type}]`).join('')
}

// Link observations to their own calls, including parallel tool batches.
export function trajectory (messages, { model, effort, id }, turn) {
  const steps = []
  const calls = new Map()
  for (const message of messages) {
    if (message.role === 'tool') {
      const owner = calls.get(message.toolCallId)
      if (!owner) throw Error('Missing tool call in transcript')
      owner.observation ??= { results: [] }
      owner.observation.results.push({ source_call_id: message.toolCallId, content: content(message) })
      continue
    }
    const source = message.role === 'assistant' ? 'agent' : message.role
    const step = { step_id: steps.length + 1, source, message: content(message) }
    if (source === 'agent') {
      step.model_name = model
      step.reasoning_effort = effort
      if (message.toolCalls?.length) {
        step.tool_calls = message.toolCalls.map(call => {
          calls.set(call.id, step)
          return { tool_call_id: call.id, function_name: call.name, arguments: call.arguments }
        })
      }
    }
    steps.push(step)
  }
  return {
    schema_version: 'ATIF-v1.7',
    session_id: id,
    agent: { name: 'spore', version, model_name: model },
    steps,
    extra: { sporangium, ...(turn && { stop_reason: turn.stopReason, rounds: turn.rounds }) },
    ...(turn && {
      final_metrics: {
        total_steps: steps.length,
        total_prompt_tokens: turn.inputTokens + turn.cacheReadTokens + turn.cacheWriteTokens,
        total_cached_tokens: turn.cacheReadTokens,
        total_completion_tokens: turn.outputTokens + turn.thinkingTokens
      }
    })
  }
}

async function run (args) {
  const [flag, configFile, taskFile, logs] = args
  if (flag !== '--isolated-container' || !logs || args.length !== 4) throw Error('For disposable task containers only: --isolated-container CONFIG TASK_FILE LOG_DIR')
  if (process.getuid() === 0 || process.geteuid() === 0) throw Error('Spore needs a non-root task user with a writable checkout')
  accessSync('.', constants.R_OK | constants.W_OK | constants.X_OK)
  const key = process.env.MOHDEL_LOCAL_API_SK
  if (!key) throw Error('Missing MOHDEL_LOCAL_API_SK')
  const config = JSON.parse(readFileSync(configFile, 'utf8'))
  const models = catalog(config)
  const task = readFileSync(taskFile, 'utf8')
  if (!task.trim()) throw Error('Empty task')
  const root = mkdtempSync(join(tmpdir(), 'spore-trial-'))
  const ws = join(root, 'agent')
  const dir = join(root, 'config')
  process.env.XDG_CONFIG_HOME = dir
  delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT
  const { openWorkspace, runBatch, readTranscript, stop, endingOf } = await import('@rhizogrip/spore')
  mkdirSync(join(dir, 'mohdel'), { recursive: true })
  writeFileSync(join(dir, 'mohdel/curated.json'), JSON.stringify(models))
  mkdirSync(ws)
  const checkout = realpathSync('.')
  const cmk = definition(checkout)
  if (existsSync(join(checkout, '.git'))) {
    // The collector retains ownership. Trust only this checkout in the
    // disposable agent's own Git config. Never run Git as the launcher.
    mkdirSync(join(ws, 'home'))
    writeFileSync(join(ws, 'home/.gitconfig'),
      `[safe]\n\tdirectory = ${JSON.stringify(checkout)}\n[user]\n\tname = Spore\n\temail = spore@example.invalid\n`)
  }
  writeFileSync(join(ws, 'spore.cmk'), cmk)
  writeFileSync(join(ws, 'sporangium.json'), JSON.stringify({ sporangium }))
  const opened = openWorkspace(ws, { allowGranted: true })
  if (opened.error) throw Error(opened.error)
  const env = { HOME: root, XDG_CONFIG_HOME: dir, PATH: process.env.PATH, MOHDEL_LOCAL_API_SK: key }
  const id = randomUUID()
  const target = join(logs, 'trajectory.json')
  mkdirSync(logs, { recursive: true })
  writeFileSync(join(logs, 'spore.cmk'), cmk, { mode: 0o600 })
  let seen = -1
  const save = turn => {
    const messages = readTranscript(ws)
    if (!messages.length && turn && endingOf(turn).kind === 'answer') throw Error('No transcript for completed turn')
    if (!messages.length || (!turn && seen === messages.length)) return
    const trace = trajectory(messages, { ...config, id }, turn)
    const json = JSON.stringify(trace, (_, value) => typeof value === 'string' ? value.replaceAll(key, '[redacted]') : value)
    const pending = target + '.' + randomUUID()
    writeFileSync(pending, json + '\n', { mode: 0o600, flag: 'wx' })
    renameSync(pending, target)
    seen = messages.length
  }
  const cancel = () => stop(ws)
  process.once('SIGINT', cancel)
  process.once('SIGTERM', cancel)
  // Snapshots can race a transcript append. Retry on the next tick and
  // require a successful, complete export once the runner has stopped.
  const timer = setInterval(() => {
    try { save() } catch {}
  }, 1000)
  try {
    const { ended } = await runBatch([{ ws, id, label: 'trial', messages: [task] }], { env, pollMs: 150 })
    const turn = ended[0].turns[0]
    save(turn)
    if (!turn) throw Error('Spore runner crashed')
    if (endingOf(turn).kind !== 'answer') throw Error([turn.stopReason, turn.error, turn.detail].filter(Boolean).join(' — '))
    console.log(turn.output.replaceAll(key, '[redacted]'))
  } finally {
    clearInterval(timer)
    process.off('SIGINT', cancel)
    process.off('SIGTERM', cancel)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run(process.argv.slice(2)).catch(err => {
    console.error(err.message.replaceAll(process.env.MOHDEL_LOCAL_API_SK || '\0', '[redacted]'))
    process.exitCode = 1
  })
}
