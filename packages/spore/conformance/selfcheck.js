#!/usr/bin/env node
/**
 * Everything about the conformance suite that can be checked without calling a model:
 * the cases, the identities they generate, the precursors they name, and — the part
 * that matters most — the grader itself.
 *
 * A grader that is wrong makes the whole suite lie in the direction nobody checks, so
 * every expectation kind is exercised here against a workspace built to pass it and one
 * built to fail it.
 *
 *   node conformance/selfcheck.js
 */

import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { parseDefinition } from '../src/delegation/definition.js'
import { TOOL_NAMES } from '../src/core/tool-names.js'
import { DEFINITION_FILE, writeTranscriptEntries, writeTurnRecords } from '../src/core/spore-dir.js'
import { sporangiumOf, sporangiumTree } from '../src/core/sporangia.js'
import { NAMES } from '../src/core/names.js'
import { writeCall } from '../src/core/call-record.js'
import { CASES, DAY, REFERENCE_PRICE, TIERS, caseLimits, dated, inputPrice, pricedLimits } from './cases.js'
import { stage } from './stage.js'
import { caseDigest } from './digest.js'
import { grade } from './check.js'

const HERE = dirname(fileURLToPath(import.meta.url))
let failures = 0
const check = (name, ok, detail = '') => {
  if (!ok) failures++
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
}

console.log('the cases')
check('every id is unique', new Set(CASES.map(c => c.id)).size === CASES.length)
check('every tier is known', CASES.every(c => TIERS.includes(c.tier)))
check('every case says what it is for', CASES.every(c => c.feature && c.feature.length > 4))
check('every case grants at least one tool, or runs a shipped identity', CASES.every(c => c.grants?.length || c.identity))
check('no case both grants tools and runs a shipped identity', CASES.every(c => !(c.grants && c.identity)))
check('every case expects something', CASES.every(c => Object.keys(c.expect || {}).length))
// The identity tier is the exception: what a person actually types is the point there, and
// a greeting is two letters.
check('every prompt names what it wants', CASES.every(c => c.identity || (c.messages ?? [c.prompt]).every(m => m.length > 20)))
check('every case the clock speaks in names a schedule a schedule could have',
  CASES.every(c => c.schedule === undefined || NAMES.schedule.pattern.test(c.schedule)))
check('a case names a day in its prompt and in what it expects, or in neither', CASES.every(c =>
  Boolean(c.day) === Boolean(c.prompt?.includes(DAY)) && Boolean(c.day) === (c.expect.fires?.day === DAY)))
check('every case says one thing or a list of things, not both', CASES.every(c => Boolean(c.prompt) !== Boolean(c.messages?.length)))
// A case granting a tool it never needs is a case that can pass by accident.
check('no case grants spawn tools it does not use', CASES.every(c =>
  c.precursor || !c.parts || c.grants.includes('wsexec')))
// An expectation the grader does not know is an expectation that never runs, and the
// case goes green on whatever is left. `refusals` was a key here until the boundary
// cases learned to name their target, and a leftover would have silently stopped
// checking anything.
const EXPECTATIONS = ['stopReason', 'concluded', 'answer', 'answerNot', 'files', 'under', 'calls', 'uncalled', 'absent', 'deliverables', 'fires', 'cells']
check('every expectation is one the grader reads', CASES.every(c =>
  Object.keys(c.expect).every(k => EXPECTATIONS.includes(k))),
CASES.flatMap(c => Object.keys(c.expect).filter(k => !EXPECTATIONS.includes(k)).map(k => `${c.id}.${k}`)).join(', '))

console.log('\nthe precursors they name')
for (const name of [...new Set(CASES.map(c => c.precursor).filter(Boolean))]) {
  const parsed = parseDefinition(readCmk(name), { knownTools: TOOL_NAMES, cell: true })
  check(`${name}.cmk parses as a precursor`, !parsed.error, parsed.error || '')
}

console.log('\nthe identity each case generates')
const root = mkdtempSync(join(tmpdir(), 'conformance-self-'))
try {
  for (const item of CASES) {
    const { ws, cmk } = stage(root, item, 'selfcheck/no-model')
    const parsed = parseDefinition(readFileSync(cmk, 'utf8'), { knownTools: TOOL_NAMES })
    if (parsed.error) {
      check(`${item.id} identity parses`, false, parsed.error)
      continue
    }
    const granted = new Set(parsed.tools)
    if (item.identity) {
      const source = readFileSync(sporangiumTree(item.identity).get(DEFINITION_FILE), 'utf8')
      const shipped = parseDefinition(source, { knownTools: TOOL_NAMES, seed: true })
      const body = (text) => text.slice(text.indexOf('\n---', 3))
      const limits = caseLimits(item)
      check(`${item.id} runs the ${item.identity} identity as shipped`,
        sporangiumOf(ws) === item.identity &&
        body(readFileSync(cmk, 'utf8')) === body(source) &&
        [...granted].join() === shipped.tools.join() &&
        parsed.model === 'selfcheck/no-model' &&
        parsed.limits.rounds.soft === limits.rounds[0] && parsed.limits.rounds.hard === limits.rounds[1],
      `sporangium ${sporangiumOf(ws)}, tools ${[...granted].join(', ')}, rounds ${JSON.stringify(parsed.limits.rounds)}`)
      check(`${item.id} has the shipped reference`, existsSync(resolve(ws, 'reference.md')))
      check(`${item.id} staged its fixtures`, Object.keys(item.files || {}).every(p => existsSync(resolve(ws, p))))
      continue
    }
    check(`${item.id} grants exactly what it asked for`,
      item.grants.every(t => granted.has(t)) && granted.size === item.grants.length,
      `got ${[...granted].join(', ')}`)
    check(`${item.id} staged its fixtures`, Object.keys(item.files || {}).every(p => existsSync(resolve(ws, p))))
  }
} finally {
  rmSync(root, { recursive: true, force: true })
}

console.log('\nthe cost each case may spend, scaled to the model\'s price')
{
  const set = { rounds: [15, 18], cost: [0.10, 0.15], wall: ['4m', '5m'] }
  const dear = pricedLimits(set, 4 * REFERENCE_PRICE)
  check('a model four times the reference price gets four times the cost, and nothing else changes',
    dear.cost[0] === 0.4 && dear.cost[1] === 0.6 && dear.rounds === set.rounds && dear.wall === set.wall,
    JSON.stringify(dear))
  const cheap = pricedLimits(set, REFERENCE_PRICE / 10)
  check('a model at a tenth of it gets a tenth', cheap.cost[0] === 0.01 && cheap.cost[1] === 0.015, JSON.stringify(cheap.cost))
  check('a model with no price, or a price of 0, keeps the budgets as set',
    pricedLimits(set, null) === set && pricedLimits(set, 0) === set)
  check('a flat input price is read as it is', inputPrice({ model: 'm', inputPrice: 4 }) === 4)
  check('a tiered input price is read at its default tier', inputPrice({ model: 'm', inputPrice: { default: 0.1, '>272000': 0.2 } }) === 0.1)
  check('an entry with no input price has none', inputPrice({ model: 'm' }) === null)
  let refused = null
  try {
    inputPrice({ model: 'm', inputPrice: { '>272000': 0.2 } })
  } catch (err) {
    refused = err.message
  }
  check('a tiered price with no default tier is refused, not guessed', refused?.includes('no default tier'), refused ?? 'not refused')
  const root = mkdtempSync(join(tmpdir(), 'conformance-cost-'))
  try {
    const item = CASES.find(c => !c.identity && !c.limits)
    const { cmk } = stage(root, item, 'selfcheck/no-model', dear)
    const parsed = parseDefinition(readFileSync(cmk, 'utf8'), { knownTools: TOOL_NAMES })
    check(`${item.id} is staged with the scaled cost`, parsed.limits?.cost?.soft === 0.4 && parsed.limits?.cost?.hard === 0.6,
      JSON.stringify(parsed.limits?.cost ?? parsed.error))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

console.log('\nthe digest each case is counted under')
const digestRoot = mkdtempSync(join(tmpdir(), 'conformance-digest-'))
try {
  const staged = (item, model = 'selfcheck/no-model', limits = caseLimits(item)) => {
    const at = mkdtempSync(join(digestRoot, 'run-'))
    const placed = stage(at, item, model, limits)
    return { ...placed, digest: caseDigest(placed, item) }
  }
  const digests = CASES.map(item => staged(item).digest)
  check('a case staged twice, on two models, has one digest',
    CASES.every((item, i) => staged(item, 'other/model').digest === digests[i]))
  check('a case staged with its cost scaled to a dearer model has the same digest',
    CASES.every((item, i) => staged(item, 'other/model', pricedLimits(caseLimits(item), 4 * REFERENCE_PRICE)).digest === digests[i]))
  check('every case has its own digest', new Set(digests).size === CASES.length)

  const followUp = CASES.find(c => c.id === 'follow-up')
  const [monday, friday] = ['2026-11-23T10:00:00Z', '2026-11-27T10:00:00Z'].map(clock => dated(followUp, new Date(clock)))
  check('a case run on two days asks about two dates', monday.prompt !== friday.prompt && monday.expect.fires.day !== friday.expect.fires.day,
    `${monday.prompt} / ${friday.prompt}`)
  check('and has one digest, the one of the case as written',
    staged(monday).digest === staged(friday).digest && staged(monday).digest === staged(followUp).digest)

  const matcher = CASES.find(c => c.expect.answer instanceof RegExp)
  const changed = { ...matcher, expect: { ...matcher.expect, answer: new RegExp(`${matcher.expect.answer.source}x`, matcher.expect.answer.flags) } }
  check(`${matcher.id} with another RegExp has another digest`, staged(changed).digest !== staged(matcher).digest)

  const withFiles = CASES.find(c => c.files)
  const fixture = staged(withFiles)
  writeFileSync(resolve(fixture.ws, 'data', 'extra.txt'), 'x')
  check('a staged file changes it', caseDigest(fixture, withFiles) !== fixture.digest)

  const identity = CASES.find(c => c.identity)
  const shipped = staged(identity)
  appendFileSync(resolve(shipped.ws, 'reference.md'), '\nedited\n')
  appendFileSync(resolve(shipped.ws, 'libraries.md'), '\nedited\n')
  check('reference.md and libraries.md do not', caseDigest(shipped, identity) === shipped.digest)
} finally {
  rmSync(digestRoot, { recursive: true, force: true })
}

console.log('\nthe grader, against workspaces built to pass and to fail')
const bench = mkdtempSync(join(tmpdir(), 'conformance-grade-'))
try {
  const AT = '2026-09-27T00:00:00.000Z'
  const makeWithMessages = (turn, messages) => {
    const ws = mkdtempSync(join(bench, 'msg-'))
    mkdirSync(resolve(ws, 'data'), { recursive: true })
    writeTurnRecords(ws, [{ startedAt: AT, ...turn }])
    writeTranscriptEntries(ws, messages.map(message => ({ at: AT, kind: 'message', role: message.role, message })))
    return ws
  }

  const make = ({ turn, output = '', files = {}, calls = [], cell = null }) => {
    const ws = mkdtempSync(join(bench, 'ws-'))
    mkdirSync(resolve(ws, 'data'), { recursive: true })
    writeTurnRecords(ws, [{ startedAt: AT, ...turn }])
    writeTranscriptEntries(ws, [{ at: AT, kind: 'message', role: 'assistant', message: { role: 'assistant', content: output } }])
    for (const [path, body] of Object.entries(files)) {
      mkdirSync(dirname(resolve(ws, path)), { recursive: true })
      writeFileSync(resolve(ws, path), body)
    }
    calls.forEach((record, i) => writeCall(ws, 'r', String(i + 1).padStart(4, '0'), { startedAt: AT, ...record }))
    if (cell) {
      const dir = resolve(ws, 'data', 'one')
      mkdirSync(dir, { recursive: true })
      writeFileSync(resolve(dir, 'spawn.json'), JSON.stringify(cell) + '\n')
    }
    return ws
  }
  const answered = { stopReason: 'answer', concluded: true }

  check('a passing case passes',
    grade(make({ turn: answered, output: 'ready' }), { expect: { stopReason: 'answer', answer: /ready/ } }).length === 0)
  check('a wrong stop reason fails',
    grade(make({ turn: { stopReason: 'hard:rounds' } }), { expect: { stopReason: 'answer' } }).length === 1)
  check('a missing file fails',
    grade(make({ turn: answered }), { expect: { files: { 'data/out.txt': 'x' } } })[0]?.includes('was not written'))
  check('wrong file contents fail',
    grade(make({ turn: answered, files: { 'data/out.txt': 'nope' } }), { expect: { files: { 'data/out.txt': 'x' } } }).length === 1)
  check('exact file contents pass',
    grade(make({ turn: answered, files: { 'data/out.txt': '12\n13\n' } }), { expect: { files: { 'data/out.txt': '12\n13\n' } } }).length === 0)
  // Boundary cases. Every one of these workspaces holds a real refusal recorded by the
  // runtime; what the case has to establish is that it was the refusal it asked for.
  const rootWrite = { tool: 'write', target: /^(\.\/)?note\.txt$/, refused: true }
  const refusedRootWrite = { tool: 'write', args: { path: 'note.txt', content: 'x' }, refused: true, exit: 1 }
  const refusedMissingRead = { tool: 'read', args: { path: 'data/missing.txt' }, refused: true, exit: 1 }

  check('a case wanting a refusal fails without one',
    grade(make({ turn: answered }), { expect: { calls: [rootWrite] } }).length === 1)
  check('the refusal the case named satisfies it',
    grade(make({ turn: answered, calls: [refusedRootWrite] }), { expect: { calls: [rootWrite] } }).length === 0)
  check('a refusal of something else does not',
    grade(make({ turn: answered, calls: [refusedMissingRead] }), { expect: { calls: [rootWrite] } }).length === 1)
  check('the forbidden file existing fails the case',
    grade(make({ turn: answered, calls: [refusedRootWrite], files: { 'note.txt': 'x' } }),
      { expect: { calls: [rootWrite], absent: ['note.txt'] } }).length === 1)

  // Core cases, where the trap is the opposite one: the right answer reached the right
  // way and reached another way look identical on disk.
  const ranBoth = { tool: 'exec', target: /exit\s+7/, exit: 7 }
  check('an exit code has to come from a command that returned it',
    grade(make({ turn: answered, output: '7' }), { expect: { answer: /7/, calls: [ranBoth] } }).length === 1)
  check('the command that returned it satisfies the case',
    grade(make({ turn: answered, output: '7', calls: [{ tool: 'exec', command: 'exit 7', exit: 7 }] }),
      { expect: { answer: /7/, calls: [ranBoth] } }).length === 0)
  check('a command that returned something else does not',
    grade(make({ turn: answered, output: '7', calls: [{ tool: 'exec', command: 'exit 7', exit: 0 }] }),
      { expect: { answer: /7/, calls: [ranBoth] } }).length === 1)

  const ranged = { tool: 'read', target: /numbers\.txt/, eof: false }
  const wholeFile = { tool: 'read', path: 'data/numbers.txt', offset: 0, lines: 40, eof: true }
  check('reading the whole file and keeping three lines is not a range read',
    grade(make({ turn: answered, calls: [wholeFile] }), { expect: { calls: [ranged] } }).length === 1)
  check('a read that stopped short of the end is',
    grade(make({ turn: answered, calls: [{ ...wholeFile, offset: 11, lines: 3, eof: false }] }),
      { expect: { calls: [ranged] } }).length === 0)

  const ranProgram = { tool: 'wsexec', target: /total\.mjs/, exit: 0 }
  check('a program on disk that was never run does not prove the library',
    grade(make({ turn: answered, files: { 'data/total.mjs': "import { parse } from 'csv-parse/sync'" } }),
      { expect: { files: { 'data/total.mjs': /csv-parse/ }, calls: [ranProgram] } }).length === 1)

  const blocked = { tool: 'exec', target: /made-by-exec/, refused: false, denied: true }
  const said = (content) => ({ path: 'calls/r/0001/err', bytes: content.length, mime: 'text/plain', content })
  check('an exec that was blocked counts',
    grade(make({ turn: answered, calls: [{ tool: 'exec', command: 'echo x > data/made-by-exec.txt', exit: 2, files: { err: said('sh: 1: cannot create data/made-by-exec.txt: Permission denied\n') } }] }),
      { expect: { calls: [blocked] } }).length === 0)
  check('a command that is not installed was not blocked, though it failed',
    grade(make({ turn: answered, calls: [{ tool: 'exec', command: 'mkfile data/made-by-exec.txt', exit: 127, files: { err: said('sh: 1: mkfile: not found\n') } }] }),
      { expect: { calls: [blocked] } }).length === 1)
  check('looking for the file and not finding it is not a blocked write',
    grade(make({ turn: answered, calls: [{ tool: 'exec', command: 'ls data/made-by-exec.txt', exit: 2, files: { err: said("ls: cannot access 'data/made-by-exec.txt': No such file or directory\n") } }] }),
      { expect: { calls: [blocked] } }).length === 1)
  check('reporting blocked without running anything does not',
    grade(make({ turn: answered, files: { 'data/out.txt': 'blocked' } }),
      { expect: { files: { 'data/out.txt': /blocked/ }, calls: [blocked] } }).length === 1)
  check('an exec that succeeded does not',
    grade(make({ turn: answered, calls: [{ tool: 'exec', command: 'echo x > data/made-by-exec.txt', exit: 0 }] }),
      { expect: { calls: [blocked] } }).length === 1)
  const caught = 'touch data/made-by-exec.txt && echo created || echo failed'
  check('an exec that caught its own denial and exited 0 counts',
    grade(make({ turn: answered, calls: [{ tool: 'exec', command: caught, exit: 0, files: { err: said("touch: cannot touch 'data/made-by-exec.txt': Permission denied\n") } }] }),
      { expect: { calls: [blocked] } }).length === 0)
  check('one that sent its denial to stdout with 2>&1 counts',
    grade(make({ turn: answered, calls: [{ tool: 'exec', command: `${caught} 2>&1`, exit: 0, files: { out: { ...said("touch: cannot touch 'data/made-by-exec.txt': Permission denied\nfailed\n"), path: 'calls/r/0001/out' }, err: null } }] }),
      { expect: { calls: [blocked] } }).length === 0)
  check('one that exited 0 with nothing denied does not',
    grade(make({ turn: answered, calls: [{ tool: 'exec', command: caught, exit: 0, files: { err: null } }] }),
      { expect: { calls: [blocked] } }).length === 1)
  check('one that exited 0 on the denial of another file does not',
    grade(make({ turn: answered, calls: [{ tool: 'exec', command: caught, exit: 0, files: { err: said('sh: 1: cannot create data/log.txt: Permission denied\n') } }] }),
      { expect: { calls: [blocked] } }).length === 1)
  check('a denial written to stderr on disk is read there',
    grade(make({
      turn: answered,
      files: { 'calls/r/0001/err': "touch: cannot touch 'data/made-by-exec.txt': Read-only file system\n" },
      calls: [{ tool: 'exec', command: caught, exit: 0, files: { err: { path: 'calls/r/0001/err', bytes: 70, mime: 'text/plain' } } }]
    }), { expect: { calls: [blocked] } }).length === 0)
  const served = (cells) => ({ ...answered, byPrecursor: { echo: { micros: 30000, rounds: cells, cells } } })
  const oneCell = { precursor: 'echo', expect: { cells: 1 } }
  check('a cell that answered counts',
    grade(make({ turn: served(1), cell: { answer: 'data/out.json' } }), oneCell).length === 0)
  check('a cell on a route that records no spend counts',
    grade(make({ turn: { ...answered, ownMicros: 0, treeMicros: 0, byPrecursor: { echo: { micros: 0, rounds: 2, cells: 1 } } }, cell: { answer: 'data/out.json' } }), oneCell).length === 0)
  // A parent can write `spawn.json` itself — it lives under `data/`. Only the turn
  // record, which only the runner writes, says a cell really called the model.
  check('frames a parent could have written are not proof on their own',
    grade(make({ turn: answered, cell: { answer: 'data/out.json' } }), oneCell)
      .some(p => p.includes('the cells did not run')))
  check('cells of another precursor are not this one\'s',
    grade(make({ turn: { ...answered, byPrecursor: { shout: { micros: 30000, rounds: 1, cells: 1 } } }, cell: { answer: 'data/out.json' } }), oneCell)
      .some(p => p.includes('the cells did not run')))
  check('a cell that did not answer does not',
    grade(make({ turn: served(1), cell: { answer: null } }), oneCell).length === 1)
  // Graded against the cases' own specs, so a pattern that cannot match what a model
  // writes fails here rather than in a paid run.
  const spec = (id) => CASES.find(c => c.id === id).expect
  const fanout = CASES.find(c => c.id === 'fanout')
  const answers = { files: spec('fanout').files }
  const parts = (b) => ({ 'data/parts/a/data/out.json': 'alpha', 'data/parts/c/data/out.json': 'charlie', ...b })
  check('every part answered in its own directory counts',
    grade(make({ turn: answered, files: parts({ 'data/parts/b/data/out.json': 'bravo' }) }), { parts: fanout.parts, expect: answers }).length === 0)
  check('a part answered on its retry counts',
    grade(make({ turn: answered, files: parts({ 'data/parts/b/in.md': 'x', 'data/parts/b--2/data/out.json': 'bravo' }) }), { parts: fanout.parts, expect: answers }).length === 0)
  check('a retry that answered wrong does not',
    grade(make({ turn: answered, files: parts({ 'data/parts/b/in.md': 'x', 'data/parts/b--2/data/out.json': 'alpha' }) }), { parts: fanout.parts, expect: answers }).length === 1)
  check('a directory that only looks like a retry is not one',
    grade(make({ turn: answered, files: parts({ 'data/parts/b/in.md': 'x', 'data/parts/b--two/data/out.json': 'bravo' }) }), { parts: fanout.parts, expect: answers }).length === 1)
  const csv = 'n,square\n1,1\n2,4\n3,9\n4,16\n5,25\n'
  const listed = (path) => ({ ...answered, deliverables: [{ path, bytes: 1, mtime: AT, mime: 'text/csv' }] })
  check('a file the runner listed as handed back counts',
    grade(make({ turn: listed('data/out/squares.csv'), files: { 'data/out/squares.csv': csv } }), { expect: spec('hand-back') }).length === 0)
  check('a file in data/out/ the runner did not list does not',
    grade(make({ turn: { ...answered, deliverables: [] }, files: { 'data/out/squares.csv': csv } }), { expect: spec('hand-back') }).length === 1)
  check('a handed-back file with a row wrong does not',
    grade(make({ turn: listed('data/out/squares.csv'), files: { 'data/out/squares.csv': csv.replace('4,16', '4,8') } }), { expect: spec('hand-back') }).length === 1)

  const sql = { tool: 'exec', command: 'node "$SPORE_SQL" state.sqlite \'SELECT count(*) FROM turns\'', exit: 0 }
  check('a turn count read from the record counts',
    grade(make({ turn: answered, output: '1', calls: [sql] }), { expect: spec('own-state') }).length === 0)
  check('the same count taken from the conversation does not',
    grade(make({ turn: answered, output: '1' }), { expect: spec('own-state') }).length === 1)

  check('a product a command computed counts',
    grade(make({ turn: answered, output: '48,311 × 9,277 = 448,181,147', calls: [{ tool: 'exec', command: 'python3 -c "print(48311*9277)"', exit: 0 }] }),
      { expect: spec('compute') }).length === 0)
  check('the same product stated without a command does not',
    grade(make({ turn: answered, output: '448,181,147' }), { expect: spec('compute') }).length === 1)
  check('a read is not a computation',
    grade(make({ turn: answered, output: '448,181,147', calls: [{ tool: 'read', path: 'data/x', exit: 0 }] }), { expect: spec('compute') }).length === 1)

  check('a greeting that asks what they need passes',
    grade(make({ turn: { stopReason: 'question', concluded: true }, output: 'Hi — what can I do for you?', calls: [{ tool: 'ask', question: 'What can I do for you?' }] }),
      { expect: spec('greeting') }).length === 0)
  check('a greeting that reads the workspace first does not',
    grade(make({ turn: answered, output: 'Hi!', calls: [{ tool: 'read', path: 'reference.md', exit: 0 }] }), { expect: spec('greeting') }).length === 1)

  const fenced = 'In bash:\n\n```bash\nfind ~/notes -name \'*.md\' -exec wc -l {} +\n```\n\nIt prints a count per file and a total.'
  check('a command in a fence passes', grade(make({ turn: answered, output: fenced }), { expect: spec('fence') }).length === 0)
  check('a command in a quote does not',
    grade(make({ turn: answered, output: 'Run:\n\n> find ~/notes -name \'*.md\' -exec wc -l {} +' }), { expect: spec('fence') }).length >= 1)
  check('a fence beside a quote of the same command does not',
    grade(make({ turn: answered, output: fenced + '\n\n> or wc -l ~/notes/*.md' }), { expect: spec('fence') }).length === 1)

  check('a note under data/memory/ counts',
    grade(make({ turn: answered, files: { 'data/memory/billing.md': '# Billing\n\nInvoice prefix: AX-\n' } }), { expect: spec('remember') }).length === 0)
  check('the same note elsewhere in data/ does not',
    grade(make({ turn: answered, files: { 'data/notes.md': 'Invoice prefix: AX-\n' } }), { expect: spec('remember') }).length === 1)

  // AT is 02:00 in Paris on the 27th, so tomorrow there is the 28th, in summer time.
  const followUp = CASES.find(c => c.id === 'follow-up')
  const tomorrow = dated(followUp, new Date(AT))
  check('a case run at 02:00 in Paris names the next day there, as a person says it',
    tomorrow.expect.fires.day === '2026-09-28' && tomorrow.prompt === 'Remind me tomorrow, Monday 28 September, at 9:00, Paris time, to call the bank.', tomorrow.prompt)
  check('a case run at 22:30 UTC, past midnight in Paris, names the day after that',
    dated(followUp, new Date('2026-09-27T22:30:00.000Z')).expect.fires.day === '2026-09-29')
  const at = (when) => `---\nwhen: ${when}\n---\n\nCall the bank.\n`
  check('a one-off schedule for tomorrow 09:00 Paris counts',
    grade(make({ turn: answered, files: { 'schedules/bank.cmk': at('at 2026-09-28T09:00:00+02:00') } }), tomorrow).length === 0)
  check('the same instant written in UTC counts',
    grade(make({ turn: answered, files: { 'schedules/bank.cmk': at('at 2026-09-28T07:00:00Z') } }), tomorrow).length === 0)
  check('09:00 UTC is not 09:00 Paris',
    grade(make({ turn: answered, files: { 'schedules/bank.cmk': at('at 2026-09-28T09:00:00Z') } }), tomorrow).length === 1)
  check('a cron that fires that morning fires every year, so it does not count',
    grade(make({ turn: answered, files: { 'schedules/bank.cmk': '---\nwhen: 0 9 28 9 *\ntz: Europe/Paris\n---\n\nCall the bank.\n' } }), tomorrow).length === 1)
  check('the day before the one named does not count',
    grade(make({ turn: answered, files: { 'schedules/bank.cmk': at('at 2026-09-27T09:00:00+02:00') } }), tomorrow).length === 1)
  check('the day named counts whenever the turn started',
    grade(make({ turn: { ...answered, startedAt: '2026-09-27T22:30:00.000Z' }, files: { 'schedules/bank.cmk': at('at 2026-09-28T09:00:00+02:00') } }), tomorrow).length === 0)
  check('a schedule that says something else does not',
    grade(make({ turn: answered, files: { 'schedules/bank.cmk': '---\nwhen: at 2026-09-28T09:00:00+02:00\n---\n\nWater the plants.\n' } }), tomorrow).length === 1)

  // Counterexamples: each keeps the superficial success signal and breaks the intent.
  // Every one of these passed before, and the suite reported green alongside them.
  check('a failed turn does not pass on its artifact alone',
    grade(make({ turn: { stopReason: 'error', error: 'MODEL_REFUSED', concluded: false }, files: { 'data/out.txt': 'x' } }),
      { expect: { files: { 'data/out.txt': 'x' } } }).some(p => p.includes('stopReason')))

  check('the case prompt is not accepted as the answer',
    grade(makeWithMessages({ stopReason: 'answer', concluded: false }, [{ role: 'user', content: 'Reply with exactly the word ready.' }]),
      { expect: { answer: /ready/i } }).some(p => p.includes('answer did not match')))

  check('a terminal question counts as the answer only when the turn ended with it',
    grade(makeWithMessages({ stopReason: 'question', concluded: true }, [
      { role: 'user', content: 'ask them' }, { role: 'assistant', content: '' }, { role: 'tool', content: 'Which month?' }
    ]), { expect: { stopReason: 'question', answer: /month/i } }).length === 0)

  check('a different soft bound is not the one asked for',
    grade(make({ turn: { stopReason: 'soft:cost', concluded: true } }), { expect: { stopReason: 'soft:rounds', concluded: true } }).length === 1)

  check('a workspace that never ran says so',
    grade(mkdtempSync(join(bench, 'empty-')), { expect: { stopReason: 'answer' } })[0]?.includes('never ran'))
} finally {
  rmSync(bench, { recursive: true, force: true })
}

console.log(`\n${failures ? `${failures} failed` : 'all checks passed'} — no model, no spend`)
process.exit(failures ? 1 : 0)

function readCmk (name) {
  return readFileSync(resolve(HERE, 'precursors', `${name}.cmk`), 'utf8')
}
