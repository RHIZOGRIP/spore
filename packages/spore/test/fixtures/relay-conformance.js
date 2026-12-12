/**
 * What every chat connector promises, as one suite. A connector's service test runs it with a
 * harness — its fake platform behind the interface below — against real spores: runners, the
 * agent, confinement and the records are real, and the model's replies are scripted.
 *
 * harness:
 *   spec                                   the adapter's description
 *   credentials                            { <variable>: <value> } its bot files name, the first bot's first —
 *                                          {} for a connector that has none;
 *                                          none reaches a turn's runner, its spore granting no plugin
 *   botFile(bot, table, fields)            a bot file for { <conversation>: { spore, details, show, brief,
 *                                          shared, people } } — `shared` a conversation many people
 *                                          share, whose `people`, left out, are everyone and, by id,
 *                                          whoever `say` writes as there unless told — with the bot's
 *                                          other `fields` (`react`, `brief`)
 *   conversation(n)                        the id of the nth conversation the suite talks in, and of the
 *                                          person who writes there: where the platform has a person's
 *                                          own conversation, theirs
 *   shared(n)                              the id of the nth conversation many people share — left out
 *                                          where the platform has none
 *   platform(root)                         a fresh fake platform, keeping what it writes under the
 *                                          test's `root`
 *   adapter(platform, bot, botFile)        the live adapter over it
 *   words(text)                            the person's words in what the spore was given for them
 *   formats                                whether the platform has a formatted mode beside a plain one
 *   oneFilePerMessage                      true where a message carries one file at most
 *   replyInPrivate                         false where, in a conversation with one person, an answer is
 *                                          a plain new message rather than a reply to the question
 *   say(platform, { conversation, text, files, id, shared, person })
 *                                          a person writes there, to the spore, `files` sent with
 *                                          it as [{ name, mime, data }], `id` repeating an
 *                                          earlier delivery, `shared` in a conversation many people
 *                                          share, `person` their id there; answers
 *                                          { id, message, from }: the delivery's id, the platform's id
 *                                          for what was said, and the `from` the spore should be told
 *   seen(platform, conversation)           what was done there, in order: { op: 'post', note, text,
 *                                          answering, formatted }, { op: 'edit', note, text },
 *                                          { op: 'remove', note }, { op: 'upload', path, caption },
 *                                          { op: 'react', message, emoji }, { op: 'typing' },
 *                                          { op: 'ask', note, text, choices: [{ label, data, style }] },
 *                                          { op: 'close', note, text }; `formatted` says the platform
 *                                          was asked to render Markdown, and an approval's `text` is
 *                                          what the platform was given to show, as text
 *   form(platform, { conversation, note, data, person })
 *                                          where `spec.can.fields` shows any: what `person` is given
 *                                          to fill in once they press the button carrying `data` on
 *                                          the question `note` — a text as { id, label, value,
 *                                          required }, a choice as { id, label, choices, least, most,
 *                                          value, look } — taking no press
 *   press(platform, { conversation, note, data, person, inputs })
 *                                          where `spec.can.choose`: `person` presses the button
 *                                          carrying `data` on the question `note`, having filled in
 *                                          `inputs`, { <field id>: <text, or the ids picked> }; answers
 *                                          { acknowledged() }, what the platform showed them once
 *                                          the press was answered — { text } — or undefined before
 *   fail(platform, op, error, times)       make `post`, `edit`, `remove`, `upload` or `fetch` fail
 *   retryable(retryAfter), refused(detail) the platform's errors
 *   command(verb, args)                    what a person types for a command
 *
 * `platformTests(ctx)` adds the connector's own cases inside the same setup.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createHmac } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'

import { startGate } from './model-server.js'
import { answers, calls, scriptedMo } from './scripted-model.js'
import { outsideRoot, withAuth } from './outside-ws.js'
import { definitionWith } from '../../src/testing.js'
import { approvalOf, outbox, readEvents, readInbox, readLock, readTurns, saidOf, statePath as databaseOf } from '../../src/core/spore-dir.js'
import { answerApproval } from '../../src/library/approvals.js'
import { CONFIG_FILE } from '../../src/library/config.js'
import { requestApproval } from '../../src/library/verbs.js'
import { send } from '../../src/core/send.js'
import { RUNNING, stateOf, stop } from '../../src/core/state.js'
import { createRelay } from '../../src/relay/index.js'

const WORKING = /^(working…|heard you — still working…)/
const TAKEN = '👨‍💻'

export function conformance (harness, platformTests = () => {}) {
  const { spec } = harness
  const [ONE, TWO, THREE, STRANGER] = [1, 2, 3, 99].map(harness.conversation)
  const namesStrangers = spec.refusal({ conversation: STRANGER, person: { id: STRANGER, name: 'U99', username: 'u99', groups: [] } }, 'bot.json') !== null
  const otherVariable = Object.keys(harness.credentials)[1]
  const replyOf = (asked) => harness.replyInPrivate === false ? null : asked.message
  const [ownKey, ownSection] = Object.entries(spec.conversations).find(([, section]) => !section.people) ?? []
  let root
  let ws
  let configFile
  let saved
  let gate
  let reply
  let platform
  let logs
  let env
  let release
  let shaping
  let tests = 0
  const running = []

  const until = async (done, limitMs = 15000, state = () => '') => {
    const deadline = Date.now() + limitMs
    while (!done()) {
      if (Date.now() > deadline) throw new Error(`waited too long${state() && ` — ${state()}`}`)
      await new Promise(resolve => setTimeout(resolve, 20))
    }
  }
  const idle = (turns, state) => until(() => readTurns(ws).length === turns && stateOf(ws).state !== RUNNING, 15000, state)

  const start = (opts = {}) => {
    const controller = new AbortController()
    const relay = createRelay({
      adapter: shaping(harness.adapter(platform, 'triage', join(root, spec.kind, 'triage.json'))),
      botFile: join(root, spec.kind, 'triage.json'),
      statePath: saved,
      env,
      log: (line) => logs.push(line),
      configFile,
      sleep: () => new Promise(resolve => setTimeout(resolve, 5)),
      editEveryMs: 50,
      typingEveryMs: 50,
      followEveryMs: 100,
      ...opts
    })
    const done = relay.run(controller.signal)
    const handle = { done, stop: async () => { controller.abort(); await done } }
    running.push(handle)
    return handle
  }

  const routes = (table, other = {}, fields = {}) => {
    mkdirSync(join(root, spec.kind), { recursive: true })
    writeFileSync(join(root, spec.kind, 'triage.json'), JSON.stringify(harness.botFile('triage', table, fields)))
    writeFileSync(join(root, spec.kind, 'other.json'), JSON.stringify(harness.botFile('other', other)))
  }
  const defaultReplyTo = (conversation) => {
    gate.configure({ replyTo: { triage: `${spec.kind}:triage/${conversation}` } })
  }
  const savedState = () => (existsSync(saved) ? JSON.parse(readFileSync(saved, 'utf8')) : { cursors: {}, pending: {} })
  const say = (what) => harness.say(platform, what)
  const seen = (conversation) => harness.seen(platform, conversation)
  const posts = (conversation) => seen(conversation).filter(one => one.op === 'post')
  const notes = (conversation) => posts(conversation).filter(one => WORKING.test(one.text))
  const reactions = (conversation) => seen(conversation).filter(one => one.op === 'react')
  const taken = (conversation) => spec.can.edit ? notes(conversation) : reactions(conversation).filter(one => one.emoji === TAKEN)
  const posted = (conversation, text) => posts(conversation).some(one => one.text === text)
  const lastText = (conversation, note) => seen(conversation).filter(one => one.note === note && 'text' in one).at(-1).text
  const spore = (name) => {
    const made = join(root, 'home', name)
    mkdirSync(made, { recursive: true })
    writeFileSync(join(made, 'spore.cmk'), withAuth(definitionWith('anthropic/claude-haiku-4-5')))
    return made
  }
  /** The first person reaching `entry`, their section taking `spores`, each message for the spores `to()` names. */
  const reaching = (entry, to) => {
    const file = harness.botFile('triage', { [ONE]: { spore: 'triage' } })
    for (const id of Object.keys(file[ownKey])) file[ownKey][id] = entry
    writeFileSync(join(root, spec.kind, 'triage.json'), JSON.stringify(file))
    shaping = (adapter) => ({
      ...adapter,
      conversations: { ...adapter.conversations, [ownKey]: { ...ownSection, fields: [...ownSection.fields, 'spores'] } },
      listen: (given) => adapter.listen({ ...given, onMessage: (message) => given.onMessage({ ...message, addresses: to() }) })
    })
  }

  const ctx = {
    get root () { return root },
    get ws () { return ws },
    get platform () { return platform },
    get env () { return env },
    get logs () { return logs },
    replying: (fn) => { reply = fn },
    start,
    routes,
    defaultReplyTo,
    until,
    idle,
    say,
    seen,
    posts,
    posted,
    savedState
  }

  describe(`the ${spec.kind} connector`, () => {
    beforeEach(async () => {
      root = outsideRoot(`${spec.kind}-relay`)
      const home = join(root, 'home')
      ws = join(home, 'triage')
      mkdirSync(ws, { recursive: true })
      writeFileSync(join(ws, 'spore.cmk'), withAuth(definitionWith('anthropic/claude-haiku-4-5')))
      configFile = join(root, 'config.json')
      saved = join(root, 'state', `${spec.kind}.json`)
      routes({ [ONE]: { spore: 'triage' } })
      logs = []
      release = null
      shaping = (adapter) => adapter
      platform = harness.platform(root)
      reply = async () => answers('hello back')
      tests += 1
      gate = await startGate({ mo: scriptedMo((input, round, options) => reply(input, round, options)), name: `${spec.kind}-relay-${tests}` })
      gate.configure({ home }, configFile)
      env = {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        XDG_STATE_HOME: process.env.XDG_STATE_HOME,
        XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
        ...harness.credentials
      }
    })

    afterEach(async () => {
      const test = { root, ws, gate }
      release?.()
      await Promise.allSettled(running.splice(0).map(handle => handle.stop()))
      if (stateOf(test.ws).state === RUNNING) stop(test.ws)
      await until(() => stateOf(test.ws).state !== RUNNING, 20_000)
      await test.gate.close()
      rmSync(test.root, { recursive: true, force: true })
      rmSync(CONFIG_FILE, { force: true })
    }, 30_000)

    describe('a message', () => {
      it('is answered in a new message replying to it, its working message removed, by a runner that holds no credential', async () => {
        let environ = null
        reply = async () => {
          environ = readFileSync(`/proc/${readLock(ws).pid}/environ`, 'utf8')
          return answers('hello back')
        }
        start()
        const asked = say({ conversation: ONE, text: 'hello' })

        await until(() => posted(ONE, 'hello back'))
        expect(posts(ONE).find(one => one.text === 'hello back').answering).toBe(replyOf(asked))
        if (spec.can.edit) {
          const [note] = notes(ONE)
          await until(() => seen(ONE).some(one => one.op === 'remove' && one.note === note.note))
        } else {
          await until(() => reactions(ONE).length === 2)
          expect(reactions(ONE)).toEqual([{ op: 'react', message: asked.message, emoji: TAKEN }, { op: 'react', message: asked.message, emoji: null }])
          expect(notes(ONE)).toEqual([])
        }
        expect(environ).toContain(`HOME=${process.env.HOME}`)
        for (const variable of Object.keys(harness.credentials)) expect(environ).not.toContain(variable)
      })

      it.runIf(harness.formats)('is answered in the platform\'s formatting, while what the relay says itself stays plain', async () => {
        reply = async () => answers('**done**, see `report.md`')
        start()
        say({ conversation: ONE, text: 'hello' })
        const answer = (one) => !WORKING.test(one.text) && (harness.replyInPrivate === false || one.answering !== null)
        await until(() => posts(ONE).some(answer))
        expect(posts(ONE).find(answer).formatted).toBe(true)
        if (spec.can.edit) expect(notes(ONE)[0].formatted).toBe(false)
      })

      it('reaches the spore with who wrote it and where', async () => {
        start()
        const asked = say({ conversation: ONE, text: 'hello' })
        await until(() => posted(ONE, 'hello back'))
        const where = spec.can.upload ? asked.from.where : `${asked.from.where}, which gets no files`
        expect(readInbox(ws)[0]).toMatchObject({ fromName: asked.from.name, fromId: asked.from.id, fromWhere: where })
        expect(harness.words(readInbox(ws)[0].text)).toBe('hello')
      })

      it('reaches the spore under the trace the platform carried it with', async () => {
        const traceparent = '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01'
        shaping = (adapter) => ({ ...adapter, listen: (given) => adapter.listen({ ...given, onMessage: (message) => given.onMessage({ ...message, traceparent }) }) })
        start()
        say({ conversation: ONE, text: 'hello' })
        await until(() => posted(ONE, 'hello back'))
        expect(readInbox(ws)[0].traceparent).toBe(traceparent)
      })

      it('reaches its turn with a key added to the environment file after the service started, and never a credential', async () => {
        let environ = null
        reply = async () => {
          environ = readFileSync(`/proc/${readLock(ws).pid}/environ`, 'utf8')
          return answers('hello back')
        }
        start()
        writeFileSync(join(root, 'environment'), `LATE_KEY=added-after\n${otherVariable ? `${otherVariable}=from-the-file\n` : ''}`)
        say({ conversation: ONE, text: 'hello' })

        await until(() => posted(ONE, 'hello back'))
        expect(environ).toContain('LATE_KEY=added-after')
        if (otherVariable) expect(environ).not.toContain(otherVariable)
      })

      it('never gets an earlier answer for a turn that has none', async () => {
        reply = async (input, round) => (round === 0 ? answers('first') : calls('quiet', { because: 'nothing new' }))
        start()
        say({ conversation: ONE, text: 'one' })
        await until(() => posted(ONE, 'first'))
        await idle(1)

        const second = say({ conversation: ONE, text: 'two' })
        await idle(2)
        if (harness.replyInPrivate === false) {
          await until(() => posts(ONE).some(one => /^no answer · /.test(one.text)))
          expect(posts(ONE).filter(one => one.text === 'first')).toHaveLength(1)
          return
        }
        await until(() => posts(ONE).some(one => one.answering === second.message))
        expect(posts(ONE).find(one => one.answering === second.message).text).toMatch(/^no answer · /)
      })

      it('is taken once when the platform hands it over twice', async () => {
        start()
        const asked = say({ conversation: ONE, text: 'hello' })
        say({ conversation: ONE, text: 'hello', id: asked.id })
        await until(() => posted(ONE, 'hello back'))
        await idle(1)
        expect(readInbox(ws)).toHaveLength(1)
        expect(taken(ONE)).toHaveLength(1)
      })

      it('goes to the log as the platform delivered it while the bot file says trace, read again for each one', async () => {
        start()
        say({ conversation: ONE, text: 'unseen words' })
        await until(() => posted(ONE, 'hello back'))
        await idle(1)
        routes({ [ONE]: { spore: 'triage' } }, {}, { trace: true })
        say({ conversation: ONE, text: 'logged words' })
        await idle(2)
        expect(logs.filter(line => line.includes('unseen words'))).toEqual([])
        expect(logs.some(line => /^\S+ \S+: \{.*logged words/.test(line))).toBe(true)
      })

      it('that the spore refuses is told there', async () => {
        start()
        say({ conversation: ONE, text: 'hello' })
        await idle(1)
        chmodSync(databaseOf(ws), 0o444)
        try {
          say({ conversation: ONE, text: 'again' })
          await until(() => posts(ONE).some(one => /^not delivered — /.test(one.text)))
          expect(logs.some(line => /INBOX_UNWRITABLE/.test(line))).toBe(true)
        } finally {
          chmodSync(databaseOf(ws), 0o644)
        }
      })

      it.runIf(namesStrangers)('from a conversation nobody allowed gets silence, and the log says how to allow it', async () => {
        start()
        say({ conversation: STRANGER, text: 'hello' })
        await until(() => logs.some(line => line.startsWith('refused') && line.includes(STRANGER)))
        expect(seen(STRANGER)).toEqual([])
        expect(readInbox(ws)).toEqual([])
      })

      it.runIf(namesStrangers)('from a conversation nobody allowed is told to the owner once, where answers nobody asked for go', async () => {
        writeFileSync(configFile, JSON.stringify({ ...JSON.parse(readFileSync(configFile, 'utf8')), replyTo: { triage: `${spec.kind}:triage/${ONE}` } }))
        start()
        say({ conversation: STRANGER, text: 'hello' })
        say({ conversation: STRANGER, text: 'hello again' })
        await until(() => logs.filter(line => line.startsWith('refused') && line.includes(STRANGER)).length === 2)
        say({ conversation: ONE, text: 'hello' })
        await until(() => posted(ONE, 'hello back'))
        const hints = posts(ONE).filter(one => one.text.includes(STRANGER))
        expect(hints).toHaveLength(1)
        expect(hints[0].text).toMatch(/^U99 .* wrote from .*, which .*triage\.json does not name\.\nrefused .*99/)
        expect(seen(STRANGER)).toEqual([])
        expect(readInbox(ws).map(entry => harness.words(entry.text))).toEqual(['hello'])
      })

      it('with neither text nor a file is told what reaches a spore', async () => {
        start()
        say({ conversation: ONE, text: null })
        await until(() => posted(ONE, 'only text and files reach a spore'))
        expect(readInbox(ws)).toEqual([])
      })

      it.runIf(spec.can.edit)('shows a conversation that asked for details the command itself, and no other', async () => {
        routes({ [ONE]: { spore: 'triage', details: true }, [TWO]: { spore: 'triage' } })
        const shown = () => seen(ONE).some(one => one.op === 'edit' && one.text.includes('· running echo checked > data/check.txt'))
        reply = async (input, round) => {
          if (round === 0) return calls('wsexec', { command: 'echo checked > data/check.txt', out: 'data/log.txt' })
          await until(shown)
          return answers('checked')
        }
        start()
        say({ conversation: ONE, text: 'check' })
        await until(() => posted(ONE, 'checked'))
        expect(shown()).toBe(true)
      })

      it('shows the tools at work, and hands back what the turn put in data/out', async () => {
        const shown = () => seen(ONE).some(one => one.op === 'edit' && one.note === notes(ONE)[0].note && one.text.includes('· running a command'))
        reply = async (input, round) => {
          if (round === 0) return calls('wsexec', { command: 'mkdir -p data/out && echo report > data/out/report.md && echo done', out: 'data/log.txt' })
          if (spec.can.edit) await until(shown)
          return answers('wrote it')
        }
        start()
        say({ conversation: ONE, text: 'write me a report' })
        const handed = spec.can.upload ? (one) => one.op === 'upload' : (one) => one.op === 'post' && one.text === 'data/out/report.md is in the spore\'s workspace'
        await until(() => seen(ONE).some(handed))

        if (spec.can.edit) expect(shown()).toBe(true)
        expect(seen(ONE).some(one => one.text?.includes('mkdir'))).toBe(false)
        expect(posted(ONE, 'wrote it')).toBe(true)
        if (spec.can.upload) expect(seen(ONE).find(one => one.op === 'upload')).toMatchObject({ path: join(ws, 'data/out/report.md'), caption: 'data/out/report.md' })
      })

      it('says how many files it did not hand back, past the cap', async () => {
        reply = async (input, round) => round === 0
          ? calls('wsexec', { command: 'mkdir -p data/out && for i in $(seq 52); do echo $i > data/out/f$i.txt; done', out: 'data/log.txt' })
          : answers('wrote them')
        start()
        say({ conversation: ONE, text: 'write them all' })
        await until(() => posted(ONE, "and 2 more files in data/out/, in the spore's workspace"))
        expect(seen(ONE).filter(one => spec.can.upload ? one.op === 'upload' : / is in the spore's workspace$/.test(one.text ?? ''))).toHaveLength(50)
      })
    })

    describe.runIf(ownKey)('a person who reaches several spores', () => {
      it('reaches the one a message is for and no other, and is told of one they do not reach', async () => {
        const second = spore('second')
        let to = ['second']
        reaching({ spores: ['triage', 'second'] }, () => to)
        reply = async () => answers('from second')
        start()
        say({ conversation: ONE, text: 'hello second' })
        await until(() => posted(ONE, 'from second'))
        expect(readInbox(second)).toHaveLength(1)
        expect(readInbox(ws)).toEqual([])

        to = ['elsewhere']
        say({ conversation: ONE, text: 'hello stranger' })
        await until(() => posts(ONE).some(one => /does not reach .*elsewhere/.test(one.text)))
        expect(logs.some(line => line.includes('a message for "elsewhere", which it does not reach'))).toBe(true)
        expect(readInbox(second)).toHaveLength(1)
        expect(readInbox(ws)).toEqual([])
        await until(() => stateOf(second).state !== RUNNING)
      })

      it('reaches, with "*", every spore in home as it stands, and is asked which one a message naming none is for', async () => {
        let to = ['late']
        reaching('*', () => to)
        reply = async () => answers('from late')
        start()
        const late = spore('late')
        say({ conversation: ONE, text: 'are you there' })
        await until(() => posted(ONE, 'from late'))
        expect(readInbox(late)).toHaveLength(1)

        to = null
        say({ conversation: ONE, text: 'anyone' })
        await until(() => posts(ONE).some(one => /reaches every spore — say which one a message is for/.test(one.text)))
        expect(readInbox(late)).toHaveLength(1)
        expect(readInbox(ws)).toEqual([])
        await until(() => stateOf(late).state !== RUNNING)
      })
    })

    describe.runIf(spec.can.edit)('a connector that lays out a running turn itself', () => {
      const edits = []
      const live = (adapter) => ({
        ...adapter,
        can: { ...adapter.can, live: true },
        edit: (conversation, note, text, given) => {
          edits.push(given.live ?? null)
          return adapter.edit(conversation, note, text, given)
        }
      })
      beforeEach(() => edits.splice(0))

      it('is handed the turn as data with each edit of its working message, its calls and the answer so far', async () => {
        shaping = live
        const shown = () => edits.some(view => view?.calls.length === 1)
        reply = async (input, round) => {
          if (round === 0) return calls('wsexec', { command: 'echo checked > data/check.txt', out: 'data/log.txt' })
          await until(shown)
          return answers('checked')
        }
        start()
        say({ conversation: ONE, text: 'check' })
        await until(() => posted(ONE, 'checked'))
        expect(shown()).toBe(true)
        expect(edits.filter(view => view !== null).every(view => Array.isArray(view.notes) && typeof view.text === 'string')).toBe(true)
        expect(JSON.stringify(edits)).not.toContain('echo checked')
      })

      it('is handed, for a brief conversation, its calls by title and nothing of how they ran', async () => {
        routes({ [ONE]: { spore: 'triage', brief: true } })
        shaping = live
        reply = async (input, round) => round === 0 ? calls('wsexec', { command: 'sleep 0.4', out: 'data/slept.txt' }) : answers('slept')
        start()
        say({ conversation: ONE, text: 'sleep a little' })
        await until(() => posted(ONE, 'slept'))
        const views = edits.filter(view => view !== null)
        expect(views.some(view => view.calls.length === 1)).toBe(true)
        expect(views.every(view => view.notes.length === 0 && view.wrapping === null && view.calls.every(call => call.ending === null && call.startedAt === null && call.durationMs === null))).toBe(true)
        expect(JSON.stringify(edits)).not.toContain('sleep 0.4')
      })
    })

    describe.runIf(spec.can.react)('a turn shown with a reaction', () => {
      it('is marked taken and typed while it runs, and the mark comes off with the answer', async () => {
        routes({ [ONE]: { spore: 'triage', show: 'react' } })
        const opened = new Promise(resolve => { release = resolve })
        reply = async () => { await opened; return answers('hello back') }
        start()
        const asked = say({ conversation: ONE, text: 'hello' })
        await until(() => seen(ONE).some(one => one.op === 'typing'))
        release()
        await until(() => reactions(ONE).length === 2)
        expect(reactions(ONE)).toEqual([{ op: 'react', message: asked.message, emoji: TAKEN }, { op: 'react', message: asked.message, emoji: null }])
        expect(posts(ONE).find(one => one.text === 'hello back').answering).toBe(replyOf(asked))
        expect(notes(ONE)).toEqual([])
      })

      it.runIf(spec.can.edit)('is marked with the reaction the bot names when the turn ends without an answer, its working message beside it with both', async () => {
        routes({ [ONE]: { spore: 'triage', show: 'both' } }, {}, { react: { failed: '🤷' } })
        reply = async () => calls('quiet', { because: 'nothing new' })
        start()
        say({ conversation: ONE, text: 'hello' })
        await until(() => reactions(ONE).length === 2)
        expect(reactions(ONE).map(one => one.emoji)).toEqual(['👨‍💻', '🤷'])
        expect(posts(ONE).some(one => /^no answer · /.test(one.text))).toBe(true)
        expect(notes(ONE)).toHaveLength(1)
      })

      it.runIf(harness.shared)('is how a conversation many people share shows a turn by default, or as its entry says', async () => {
        const other = spec.showShared === 'react' ? 'working' : 'react'
        const [seven, eight] = [harness.shared(7), harness.shared(8)]
        routes({ [seven]: { spore: 'triage', shared: true }, [eight]: { spore: 'triage', shared: true, show: other } })
        start()
        const shows = async (conversation, show) => {
          say({ conversation, text: 'hello', shared: true })
          await until(() => posted(conversation, 'hello back'))
          if (show === 'react') {
            await until(() => reactions(conversation).length === 2)
            expect(notes(conversation)).toEqual([])
          } else {
            expect(notes(conversation)).toHaveLength(1)
            expect(reactions(conversation)).toEqual([])
          }
        }
        await shows(seven, spec.showShared)
        await idle(1)
        await shows(eight, other)
      })

      it('marks a message the spore refuses as failed', async () => {
        routes({ [ONE]: { spore: 'triage', show: 'react' } })
        start()
        say({ conversation: ONE, text: 'hello' })
        await idle(1)
        chmodSync(databaseOf(ws), 0o444)
        try {
          const refused = say({ conversation: ONE, text: 'again' })
          await until(() => reactions(ONE).some(one => one.message === refused.message))
          expect(reactions(ONE).filter(one => one.message === refused.message).map(one => one.emoji)).toEqual(['💔'])
        } finally {
          chmodSync(databaseOf(ws), 0o644)
        }
      })
    })

    describe('files', () => {
      const file = (name, text, mime = 'text/plain') => ({ name, mime, data: Buffer.from(text) })
      const kept = (entry) => entry.files.map(one => ({ name: one.name, bytes: one.bytes, read: one.path === null ? null : readFileSync(join(ws, one.path), 'utf8'), missing: one.missing ?? null }))

      it('reach the spore with what was said, each under its name, fetched by the bot', async () => {
        start()
        say({ conversation: ONE, text: 'what is in this', files: [file('report.txt', 'q3 numbers')] })
        await until(() => posted(ONE, 'hello back'))
        const [entry] = readInbox(ws)
        expect(harness.words(entry.text)).toBe('what is in this')
        expect(kept(entry)).toEqual([{ name: 'report.txt', bytes: 10, read: 'q3 numbers', missing: null }])
        expect(entry.files[0].path).toMatch(/^inbox\.d\/[^/]+\/report\.txt$/)
      })

      it.runIf(!harness.oneFilePerMessage)('reach the spore on their own, with nothing written, and two of one name are both kept', async () => {
        start()
        say({ conversation: ONE, text: null, files: [file('image.png', 'first'), file('image.png', 'second')] })
        await until(() => posted(ONE, 'hello back'))
        const [entry] = readInbox(ws)
        expect(readInbox(ws)).toHaveLength(1)
        expect(kept(entry).map(one => one.read)).toEqual(['first', 'second'])
        expect(entry.files.map(one => one.path.split('/').pop())).toEqual(['image.png', 'image-2.png'])
      })

      it.runIf(!harness.oneFilePerMessage)('over what the bot takes are told to the person and to the spore, and the rest still go', async () => {
        routes({ [ONE]: { spore: 'triage' } }, {}, { files: '1KB' })
        start()
        say({ conversation: ONE, text: 'both', files: [file('small.txt', 'fits'), file('big.bin', 'x'.repeat(2048), 'application/octet-stream')] })
        await until(() => posted(ONE, 'hello back'))
        expect(posts(ONE).some(one => /^big\.bin did not reach the spore: (2\.0KB, )?over the 1KB this bot takes$/.test(one.text))).toBe(true)
        const [entry] = readInbox(ws)
        const [small, big] = kept(entry)
        expect(small).toEqual({ name: 'small.txt', bytes: 4, read: 'fits', missing: null })
        expect(big).toMatchObject({ name: 'big.bin', read: null, missing: expect.stringMatching(/over the 1KB this bot takes$/) })
        expect([2048, null]).toContain(big.bytes)
        expect(saidOf(entry)).toMatch(/big\.bin did not come: .*over the 1KB this bot takes\]$/)
      })

      it('the bot takes none of are told so, and what was written still reaches the spore', async () => {
        routes({ [ONE]: { spore: 'triage' } }, {}, { files: false })
        start()
        say({ conversation: ONE, text: 'here', files: [file('notes.txt', 'n')] })
        await until(() => posted(ONE, 'hello back'))
        expect(posted(ONE, 'notes.txt did not reach the spore: this bot takes no files')).toBe(true)
        expect(readInbox(ws)[0].files[0]).toMatchObject({ path: null, missing: 'this bot takes no files' })
      })

      it('that cannot be fetched are told, and what was written still reaches the spore', async () => {
        harness.fail(platform, 'fetch', harness.refused('Not Found'), 5)
        start()
        say({ conversation: ONE, text: 'look', files: [file('gone.txt', 'g')] })
        await until(() => posted(ONE, 'hello back'))
        expect(posts(ONE).some(one => one.text.startsWith('gone.txt did not reach the spore: it could not be fetched — '))).toBe(true)
        expect(harness.words(readInbox(ws)[0].text)).toBe('look')
        expect(logs.some(line => line.includes('gone.txt from message'))).toBe(true)
      })
    })

    describe('a brief conversation', () => {
      it('is told the spore is working and that the turn gave no answer, and the log is told how it ended', async () => {
        routes({ [ONE]: { spore: 'triage' } }, {}, { brief: true })
        let asked = 0
        reply = async (input, round) => {
          asked += 1
          return round === 0 ? calls('wsexec', { command: 'sleep 30', out: 'data/sleep.txt' }) : answers('late')
        }
        start()
        say({ conversation: ONE, text: 'first' })
        await until(() => asked === 1 && taken(ONE).length === 1 && readEvents(ws).some(event => event.event === 'tool_start'))
        say({ conversation: ONE, text: harness.command('status') })
        await until(() => posted(ONE, 'working\n· running a command'))
        stop(ws)
        await until(() => posted(ONE, 'no answer this time'))
        expect(posts(ONE).some(one => /cancelled/.test(one.text))).toBe(false)
        expect(logs.some(line => /^turn 1 ended cancelled.* — not said in .*, which is brief$/.test(line))).toBe(true)
      })

      it('is never told where in the workspace a file it was not sent is, and the log is', async () => {
        routes({ [ONE]: { spore: 'triage' } }, {}, { brief: true })
        reply = async (input, round) => round === 0
          ? calls('wsexec', { command: 'mkdir -p data/out && echo report > data/out/report.md', out: 'data/log.txt' })
          : answers('wrote it')
        start()
        say({ conversation: ONE, text: 'write me a report' })
        const handed = spec.can.upload
          ? () => seen(ONE).some(one => one.op === 'upload')
          : () => logs.some(line => /^turn 1: data\/out\/report\.md is in the spore's workspace — not said in .*, which is brief$/.test(line))
        await until(() => posted(ONE, 'wrote it') && handed())
        expect(posts(ONE).some(one => /data\//.test(one.text ?? ''))).toBe(false)
      })
    })

    describe('delivering', () => {
      it('waits out a rate limit', async () => {
        const waited = []
        harness.fail(platform, 'post', harness.retryable(1))
        start({ sleep: (ms) => { waited.push(ms); return new Promise(resolve => setTimeout(resolve, 5)) } })
        say({ conversation: ONE, text: 'one' })
        await until(() => posted(ONE, 'hello back'))
        expect(waited).toContain(1000)
      })

      it.runIf(spec.can.edit)('drops progress under a rate limit, so the answer is not held behind it', async () => {
        const waited = []
        const opened = new Promise(resolve => { release = resolve })
        harness.fail(platform, 'edit', harness.retryable(30))
        reply = async (input, round) => {
          if (round === 0) return calls('wsexec', { command: 'echo one > data/one.txt', out: 'data/log.txt' })
          await opened
          return answers('done')
        }
        start({ sleep: (ms) => { waited.push(ms); return new Promise(resolve => setTimeout(resolve, 5)) } })
        say({ conversation: ONE, text: 'go' })
        await until(() => logs.some(line => /progress dropped/.test(line)))
        release()
        await until(() => posted(ONE, 'done'))
        expect(waited).not.toContain(30_000)
        expect(seen(ONE).filter(one => one.op === 'edit' && WORKING.test(one.text))).toEqual([])
      })

      it.runIf(spec.can.edit)('marks a working message answered when the platform will not remove it', async () => {
        harness.fail(platform, 'remove', harness.refused('message can\'t be deleted'))
        start()
        say({ conversation: ONE, text: 'one' })
        await until(() => posted(ONE, 'hello back'))
        const [note] = notes(ONE)
        await until(() => lastText(ONE, note.note) === 'answered below')
        expect(logs.some(line => /not removed/.test(line))).toBe(true)
      })
    })

    describe('turns nobody in a conversation started', () => {
      it('reach the spore\'s default conversation alone when a schedule fires, and nothing when the turn is quiet', async () => {
        routes({ [ONE]: { spore: 'triage' }, [TWO]: { spore: 'triage' } })
        defaultReplyTo(ONE)
        reply = async (input, round) => (round === 0 ? answers('two new papers') : calls('quiet', { because: 'no change' }))
        start()
        await until(() => savedState().cursors[ws])

        send(ws, 'Check.', { schedule: { name: 'digest', due: '2026-09-28T07:00:00Z' }, env })
        await until(() => posted(ONE, 'schedule "digest"\n\ntwo new papers'))

        send(ws, 'Check again.', { schedule: { name: 'digest', due: '2026-09-28T08:00:00Z' }, env })
        await idle(2)
        await until(() => savedState().cursors[ws].turn === 2)
        expect(seen(ONE)).toHaveLength(1)
        expect(seen(TWO)).toEqual([])
        expect(outbox(ws).map(entry => [entry.recipient, entry.state])).toEqual([[`${spec.kind}:triage/${ONE}`, 'delivered']])
      })

      it('hand the platform each answer\'s turn and what said it, and an adapter that shows a quiet end the turn nobody asked', async () => {
        const options = []
        const quiets = []
        shaping = (adapter) => ({
          ...adapter,
          post: (conversation, text, given) => {
            options.push(given)
            return adapter.post(conversation, text, given)
          },
          quiet: async (conversation, what) => { quiets.push({ conversation, ...what }) }
        })
        defaultReplyTo(ONE)
        writeFileSync(configFile, JSON.stringify({ ...JSON.parse(readFileSync(configFile, 'utf8')), replyTo: { triage: `${spec.kind}:triage/${ONE}` } }))
        reply = async (input, round) => (round === 1 ? calls('quiet', { because: 'no change' }) : answers(round === 0 ? 'two new papers' : 'nothing new'))
        start()
        await until(() => savedState().cursors[ws])

        send(ws, 'Check.', { schedule: { name: 'digest', due: '2026-09-28T07:00:00Z' }, env })
        await until(() => posted(ONE, 'schedule "digest"\n\ntwo new papers'))
        send(ws, 'Check again.', { schedule: { name: 'digest', due: '2026-09-28T08:00:00Z' }, env })
        await until(() => quiets.length === 1)
        expect(quiets).toEqual([{ conversation: ONE, turnNo: 2, origin: 'schedule "digest"' }])

        say({ conversation: ONE, text: 'anything new?' })
        await until(() => posted(ONE, 'nothing new'))
        const ending = { kind: 'answer', dimension: null, asked: false, said: true, partial: false, unfinished: false, error: null, detail: null }
        expect(options.filter(one => one.turn).map(({ turn, origin }) => ({ turn, origin }))).toEqual([
          { turn: { turnNo: 1, stopReason: 'answer', ending }, origin: 'schedule "digest"' },
          { turn: { turnNo: 3, stopReason: 'answer', ending }, origin: null }
        ])
        expect(quiets).toHaveLength(1)
      })

      it('reach a brief conversation as the answer alone, and the log with what said it', async () => {
        routes({ [ONE]: { spore: 'triage' } }, {}, { brief: true })
        defaultReplyTo(ONE)
        reply = async () => answers('tried once more')
        start()
        await until(() => savedState().cursors[ws])

        send(ws, 'Retry.', { schedule: { name: 'retry', due: '2026-09-28T07:00:00Z' }, env })
        await until(() => posted(ONE, 'tried once more'))
        expect(posts(ONE).some(one => /retry/.test(one.text ?? ''))).toBe(false)
        expect(logs.some(line => /^turn 1 answered schedule "retry" — not said in .*, which is brief$/.test(line))).toBe(true)
      })

      it('reach no conversation when a terminal asked, since the terminal follows the turn itself', async () => {
        defaultReplyTo(ONE)
        start()
        await until(() => savedState().cursors[ws])

        send(ws, 'from a terminal', { replyTo: 'terminal', env })
        await idle(1)
        await until(() => savedState().cursors[ws].turn === 1)
        expect(seen(ONE)).toEqual([])
      })

      it('are refused for a conversation that does not reach the spore, and for one the platform will not take', async () => {
        defaultReplyTo(THREE)
        start()
        await until(() => savedState().cursors[ws])

        send(ws, 'Check.', { schedule: { name: 'digest', due: '2026-09-28T07:00:00Z' }, env })
        await until(() => outbox(ws).some(entry => entry.state === 'refused'))
        expect(outbox(ws)[0].reason.startsWith(`${spec.noun} ${THREE} does not reach this spore`)).toBe(true)
        expect(seen(THREE)).toEqual([])
        await idle(1)

        defaultReplyTo(ONE)
        harness.fail(platform, 'post', harness.refused('Forbidden: bot was blocked by the user'))
        send(ws, 'Check again.', { schedule: { name: 'digest', due: '2026-09-28T08:00:00Z' }, env })
        await until(() => outbox(ws).filter(entry => entry.state === 'refused').length === 2)
        expect(outbox(ws)[1].reason).toMatch(/blocked/)
      })
    })

    describe('a restart', () => {
      it('in the middle of a turn still answers', async () => {
        const opened = new Promise(resolve => { release = resolve })
        reply = async () => { await opened; return answers('late answer') }
        const first = start()
        const asked = say({ conversation: ONE, text: 'take your time' })
        await until(() => spec.can.edit ? savedState().pending[ws]?.[0]?.note : savedState().pending[ws]?.[0])
        await first.stop()

        start()
        release()
        await until(() => posted(ONE, 'late answer'))
        expect(posts(ONE).find(one => one.text === 'late answer').answering).toBe(replyOf(asked))
        await until(() => Object.keys(savedState().pending).length === 0)
      })

      it('posts a turn that ended while the service was down', async () => {
        defaultReplyTo(ONE)
        const first = start()
        await until(() => savedState().cursors[ws])
        await first.stop()

        reply = async () => answers('done while you were away')
        send(ws, 'from a terminal', { env })
        await idle(1)

        start()
        await until(() => posted(ONE, 'sent from elsewhere\n\ndone while you were away'))
      })

      it('posts again, saying it may repeat itself, an answer it was posting when it stopped', async () => {
        defaultReplyTo(ONE)
        const first = start()
        await until(() => savedState().cursors[ws])
        await first.stop()

        reply = async () => answers('done while you were away')
        send(ws, 'from a terminal', { env })
        await idle(1)

        harness.fail(platform, 'post', harness.retryable(1))
        const posting = start({ sleep: (ms, signal) => new Promise(resolve => signal.addEventListener('abort', resolve, { once: true })) })
        await until(() => outbox(ws)[0].attemptedAt !== null)
        await posting.stop()
        expect(outbox(ws)[0].state).toBe('pending')

        start()
        await until(() => posted(ONE, '(this may repeat an earlier message)\n\nsent from elsewhere\n\ndone while you were away'))
        await until(() => outbox(ws)[0].state === 'delivered')
      })
    })

    describe('stop', () => {
      const where = () => JSON.stringify({
        posts: posts(ONE).map(one => one.text),
        inbox: readInbox(ws).map(entry => [entry.inboxNo, entry.text, entry.consumed, entry.setAside]),
        turns: readTurns(ws).map(turn => [turn.stopReason, turn.inboxTo]),
        state: stateOf(ws).state,
        err: existsSync(join(ws, 'spore.err')) ? readFileSync(join(ws, 'spore.err'), 'utf8').slice(-1500) : null,
        logs
      })

      const working = () => {
        let asked = 0
        reply = async (input, round) => {
          asked += 1
          return round === 0 ? calls('wsexec', { command: 'sleep 30', out: 'data/sleep.txt' }) : answers('late')
        }
        return () => asked
      }

      it('sets aside what the conversation said that the stopped turn had not read, which no turn then reads or answers', async () => {
        const asked = working()
        start()
        say({ conversation: ONE, text: 'first' })
        await until(() => asked() === 1 && taken(ONE).length === 1)
        say({ conversation: ONE, text: 'second' })
        await until(() => taken(ONE).length === 2)
        say({ conversation: ONE, text: harness.command('stop') })
        await until(() => posted(ONE, 'set aside 1 message you sent that no turn had read'), 15000, where)
        expect(readInbox(ws).map(entry => [harness.words(entry.text), entry.setAside])).toEqual([['first', false], ['second', true]])
        await until(() => posts(ONE).some(one => /^no answer · cancelled/.test(one.text)), 15000, where)
        const [, waited] = taken(ONE)
        const cleared = spec.can.edit
          ? (one) => one.op === 'remove' && one.note === waited.note
          : (one) => one.op === 'react' && one.message === waited.message && one.emoji === null
        await until(() => seen(ONE).some(cleared), 15000, where)
        expect(posted(ONE, 'stopping it')).toBe(true)
        expect(posted(ONE, 'late')).toBe(false)
        expect(asked()).toBe(1)
      })

      it('sets aside one message its person took back, unless the running turn has read it', async () => {
        const asked = working()
        let takeBack
        const said = []
        shaping = (adapter) => ({
          ...adapter,
          listen: (given) => {
            takeBack = given.onTakeBack
            return adapter.listen({ ...given, onMessage: (message) => { said.push(message.message); return given.onMessage(message) } })
          }
        })
        start()
        say({ conversation: ONE, text: 'first' })
        await until(() => asked() === 1 && taken(ONE).length === 1)
        say({ conversation: ONE, text: 'second' })
        await until(() => taken(ONE).length === 2)
        const [, waited] = taken(ONE)
        expect(await takeBack({ conversation: ONE, message: said[0] })).toEqual([{ spore: 'triage', setAside: false, refused: 'read' }])
        expect(await takeBack({ conversation: ONE, message: said[1] })).toEqual([{ spore: 'triage', setAside: true }])
        expect(await takeBack({ conversation: ONE, message: said[1] })).toEqual([])
        expect(readInbox(ws).map(entry => [harness.words(entry.text), entry.setAside])).toEqual([['first', false], ['second', true]])
        const cleared = spec.can.edit
          ? (one) => one.op === 'remove' && one.note === waited.note
          : (one) => one.op === 'react' && one.message === waited.message && one.emoji === null
        await until(() => seen(ONE).some(cleared), 15000, where)
        say({ conversation: ONE, text: harness.command('stop') })
        await until(() => posts(ONE).some(one => /^no answer · cancelled/.test(one.text)), 15000, where)
        expect(asked()).toBe(1)
      })

      it('sets aside what waited when the turn is stopped during its model call', async () => {
        const opened = new Promise(resolve => { release = resolve })
        let asked = 0
        reply = async () => { asked += 1; await opened; return answers('late') }
        start()
        say({ conversation: ONE, text: 'first' })
        await until(() => asked === 1 && taken(ONE).length === 1)
        say({ conversation: ONE, text: 'second' })
        await until(() => taken(ONE).length === 2)
        say({ conversation: ONE, text: harness.command('stop') })
        await until(() => posted(ONE, 'stopping it'), 15000, where)
        release()
        await until(() => posted(ONE, 'set aside 1 message you sent that no turn had read'), 15000, where)
        await until(() => posts(ONE).some(one => /^no answer · cancelled/.test(one.text)), 15000, where)
      })

      it('answers what the conversation said after the stop, while the turn waited on its model call', async () => {
        const opened = new Promise(resolve => { release = resolve })
        let asked = 0
        reply = async () => {
          asked += 1
          if (asked > 1) return answers('after')
          await opened
          return answers('late')
        }
        start()
        say({ conversation: ONE, text: 'first' })
        await until(() => asked === 1 && taken(ONE).length === 1)
        say({ conversation: ONE, text: harness.command('stop') })
        await until(() => posted(ONE, 'stopping it'), 15000, where)
        say({ conversation: ONE, text: 'third' })
        await until(() => taken(ONE).length === 2)
        release()
        await until(() => posted(ONE, 'after'), 15000, where)
        expect(readInbox(ws).map(entry => [harness.words(entry.text), entry.setAside])).toEqual([['first', false], ['third', false]])
      })

      it('is written down, having read what it read, when stopped from elsewhere as its model call ends', async () => {
        const opened = new Promise(resolve => { release = resolve })
        let asked = 0
        reply = async () => { asked += 1; await opened; return answers('late') }
        start()
        say({ conversation: ONE, text: 'first' })
        await until(() => asked === 1 && taken(ONE).length === 1)
        say({ conversation: ONE, text: 'second' })
        await until(() => taken(ONE).length === 2)
        stop(ws)
        release()
        await idle(1, where)
        const [turn] = readTurns(ws)
        expect(['cancelled', 'answer']).toContain(turn.stopReason)
        expect(turn.inboxTo).toBe(1)
      })

      it('with nothing running, sets aside what waited for the next turn', async () => {
        const asked = working()
        start()
        say({ conversation: ONE, text: 'first' })
        await until(() => asked() === 1 && taken(ONE).length === 1)
        say({ conversation: ONE, text: 'second' })
        await until(() => taken(ONE).length === 2)
        stop(ws)
        await idle(1, where)
        say({ conversation: ONE, text: harness.command('stop') })
        await until(() => posted(ONE, 'nothing is running — set aside 1 message that waited'), 15000, where)
        expect(readInbox(ws).map(entry => entry.setAside)).toEqual([false, true])
        expect(asked()).toBe(1)
      })
    })

    describe('an approval', () => {
      const SECRET = 'hook-secret'
      const OPTIONS = [{ id: 'apply', label: 'Apply', style: 'positive' }, { id: 'cancel', label: 'Cancel' }]
      let hook
      let heard
      let answering

      const ask = (request = {}) => requestApproval({
        ws,
        configFile,
        request: { to: `${spec.kind}:triage/${ONE}`, by: [ONE], options: OPTIONS, body: { default: { text: 'Apply the new **value**?', facts: [['Now', '82 %']] } }, hook: 'kpi', ...request }
      }).approval
      const approval = (id) => approvalOf(ws, id)
      const questions = (conversation = ONE) => seen(conversation).filter(one => one.op === 'ask')
      const closing = (conversation = ONE) => seen(conversation).find(one => one.op === 'close')
      const press = (question, label, person, conversation = ONE, inputs) =>
        harness.press(platform, { conversation, note: question.note, data: question.choices.find(one => one.label === label).data, person, inputs })
      const acknowledged = async (pressed) => {
        await until(() => pressed.acknowledged() !== undefined)
        return pressed.acknowledged().text
      }

      beforeEach(async () => {
        heard = []
        answering = () => ({ status: 200, body: {} })
        hook = createServer((request, response) => {
          const chunks = []
          request.on('data', chunk => chunks.push(chunk))
          request.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8')
            const expected = createHmac('sha256', SECRET).update(`${request.headers['x-spore-timestamp']}.${raw}`).digest('hex')
            heard.push({ payload: JSON.parse(raw), signed: request.headers['x-spore-signature'] === `sha256=${expected}` })
            const { status, body } = answering(heard.at(-1).payload)
            response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
          })
        })
        await new Promise(resolve => hook.listen(0, '127.0.0.1', resolve))
        const secret = '${KPI_HOOK_SECRET}' // eslint-disable-line no-template-curly-in-string
        gate.configure({ home: join(root, 'home'), approvals: { kpi: { url: `http://127.0.0.1:${hook.address().port}/hook`, secret } } }, configFile)
        env.KPI_HOOK_SECRET = SECRET
      })

      afterEach(() => new Promise(resolve => hook.close(resolve)))

      it.runIf(spec.can.choose)('is posted with its choices, taken from someone it names, the hook told, the question closed, and the spore told once', async () => {
        let environ = null
        reply = async () => {
          environ = readFileSync(`/proc/${readLock(ws).pid}/environ`, 'utf8')
          return answers('noted')
        }
        answering = () => ({ status: 200, body: { tell: '82 % is in' } })
        start({ approveEveryMs: 50 })
        const id = ask()
        await until(() => questions().length === 1)
        const [question] = questions()
        expect(question.choices.map(one => one.label)).toEqual(['Apply', 'Cancel'])
        expect(question.text).toContain('82 %')

        expect(await acknowledged(press(question, 'Apply', ONE))).toBe('Apply — recorded')
        await until(() => posted(ONE, 'noted'))
        expect(heard).toHaveLength(1)
        expect(heard[0].signed).toBe(true)
        expect(heard[0].payload).toMatchObject({ approval: id, spore: 'triage', place: `${spec.kind}:triage/${ONE}`, outcome: 'answered', choice: { id: 'apply', label: 'Apply' }, by: { id: ONE, platform: spec.kind } })
        expect(closing().note).toEqual(question.note)
        expect(closing().text).toMatch(/Apply — /)
        expect(approval(id)).toMatchObject({ state: 'answered', choice: 'apply', outcome: 'confirmed', tell: '82 % is in', told: true })
        const told = readInbox(ws).filter(entry => entry.approval === id)
        expect(told).toHaveLength(1)
        expect(told[0]).toMatchObject({ requestId: `approval:${id}`, replyTo: `${spec.kind}:triage/${ONE}`, fromId: `${spec.kind}:${ONE}` })
        expect(told[0].text).toMatch(/chose "Apply", and the host confirmed it\.\n\nThe host adds:\n82 % is in$/)
        expect(environ).not.toContain('KPI_HOOK_SECRET')
      })

      it.runIf(spec.can.choose)('hands the platform who may answer and until when, which press was taken, and how it ended', async () => {
        const asked = []
        const settled = []
        const acks = []
        shaping = (adapter) => ({
          ...adapter,
          ask: (conversation, shown, choices, options) => {
            asked.push(options)
            return adapter.ask(conversation, shown, choices, options)
          },
          settle: (conversation, note, replacement, options) => {
            settled.push(options)
            return adapter.settle(conversation, note, replacement, options)
          },
          listen: (given) => adapter.listen({
            ...given,
            onChoice: (choice) => given.onChoice({ ...choice, acknowledge: (text, how) => { acks.push([text, how]); return choice.acknowledge(text, how) } })
          })
        })
        start({ approveEveryMs: 50 })
        const id = ask()
        await until(() => questions().length === 1)
        expect(asked).toEqual([{ as: 'triage', fields: [], approval: { id, by: [ONE], until: approval(id).until } }])

        await acknowledged(press(questions()[0], 'Apply', ONE))
        await until(() => approval(id).told)
        await acknowledged(press(questions()[0], 'Cancel', ONE))
        expect(acks).toEqual([['Apply — recorded', { taken: true }], ['this was answered already', undefined]])
        expect(settled).toEqual([{ ended: { approval: id, state: 'answered', choice: 'apply', by: { id: ONE, name: approval(id).answererName }, outcome: 'confirmed', reason: null } }])
      })

      it.runIf(spec.can.choose && harness.shared)('takes no press from someone it does not name, none once it is answered, and each on its own approval', async () => {
        const group = harness.shared(5)
        routes({ [group]: { spore: 'triage', shared: true, people: ['41', '42'] } })
        start({ approveEveryMs: 50 })
        const first = ask({ to: `${spec.kind}:triage/${group}`, by: ['41'], hook: undefined })
        const second = ask({ to: `${spec.kind}:triage/${group}`, by: ['41'], hook: undefined })
        await until(() => questions(group).length === 2)
        const [a, b] = questions(group)

        expect(await acknowledged(press(a, 'Apply', '42', group))).toBe('this is not yours to answer')
        expect(await acknowledged(press(b, 'Cancel', '41', group))).toBe('Cancel — recorded')
        await until(() => approval(second).told)
        expect(approval(second)).toMatchObject({ state: 'answered', choice: 'cancel', outcome: null })
        expect(approval(first).state).toBe('posted')
        expect(await acknowledged(press(b, 'Apply', '41', group))).toBe('this was answered already')
        expect(logs.some(line => line.startsWith(`approval ${first} of triage: refused a press by `) && line.includes('(42)'))).toBe(true)
        expect(heard).toEqual([])
      })

      it.runIf(spec.can.choose)('tells the spore it was not confirmed when the hook refuses it', async () => {
        answering = () => ({ status: 409, body: { error: 'stale' } })
        start({ approveEveryMs: 50 })
        const id = ask()
        await until(() => questions().length === 1)
        await acknowledged(press(questions()[0], 'Apply', ONE))
        await until(() => approval(id).told)
        expect(approval(id)).toMatchObject({ outcome: 'failed', reason: expect.stringMatching(/answered 409/) })
        expect(closing().text).toMatch(/not confirmed/)
        expect(readInbox(ws).find(entry => entry.approval === id).text).toMatch(/the host did not confirm it — .*answered 409/)
      })

      it.runIf(spec.can.choose)('expires when nobody answers in time: the question closed, the hook and the spore told', async () => {
        start({ approveEveryMs: 50 })
        const id = ask({ within: '1s' })
        await until(() => approval(id).told)
        expect(approval(id).state).toBe('expired')
        expect(heard.map(one => one.payload.outcome)).toEqual(['expired'])
        expect(closing().text).toMatch(/expired — nobody answered/)
        const told = readInbox(ws).find(entry => entry.approval === id)
        expect(told.fromName).toBe(null)
        expect(told.text).toMatch(/^Nobody answered it by /)
      })

      it('is refused, the hook told, where its conversation does not reach the spore or nothing in it can be shown there', async () => {
        start({ approveEveryMs: 50 })
        const nowhere = ask({ to: `${spec.kind}:triage/${TWO}` })
        const unseen = ask({ body: { elsewhere: { html: 'x' } } })
        await until(() => approval(nowhere).settledAt && approval(unseen).settledAt)
        expect(approval(nowhere)).toMatchObject({ state: 'refused', reason: expect.stringMatching(/does not reach this spore/) })
        expect(approval(unseen)).toMatchObject({ state: 'refused', reason: expect.stringMatching(spec.can.choose ? /no body for/ : /cannot ask for an approval yet/) })
        expect(heard.map(one => one.payload.outcome)).toEqual(['refused', 'refused'])
        expect(questions()).toEqual([])
        expect(readInbox(ws).some(entry => entry.approval)).toBe(false)
      })

      it.runIf(spec.can.choose)('is seen through by the next run when the last stopped between the press and its end, the spore told once', async () => {
        answering = () => ({ status: 200, body: { tell: 'applied' } })
        const first = start({ approveEveryMs: 50 })
        const id = ask()
        await until(() => questions().length === 1)
        await first.stop()
        expect(answerApproval(ws, id, { choice: 'apply', inputs: null, person: { id: ONE, name: 'U1' } })).toEqual({ taken: true })
        const second = start({ approveEveryMs: 50 })
        await until(() => approval(id).told)
        await second.stop()
        start({ approveEveryMs: 50 })
        await new Promise(resolve => setTimeout(resolve, 300))
        expect(heard).toHaveLength(1)
        expect(readInbox(ws).filter(entry => entry.approval === id)).toHaveLength(1)
        expect(closing().text).toMatch(/Apply — U1/)
      })

      const form = (question, label, person = ONE, conversation = ONE) =>
        harness.form(platform, { conversation, note: question.note, data: question.choices.find(one => one.label === label).data, person })

      it.runIf(spec.can.fields.text)('shows its fields, takes no press without one it requires, and hands on what was filled in', async () => {
        start({ approveEveryMs: 50 })
        const id = ask({ fields: [{ id: 'value', label: 'Value', value: '82 %', required: true }, { id: 'reason', label: 'Why?' }] })
        await until(() => questions().length === 1)
        const [question] = questions()
        expect(await form(question, 'Apply')).toEqual([{ id: 'value', label: 'Value', value: '82 %', required: true }, { id: 'reason', label: 'Why?', value: null, required: false }])

        expect(await acknowledged(press(question, 'Apply', ONE, ONE, { value: ' ', reason: 'checked' }))).toBe('fill in "Value" first')
        expect(approval(id).state).toBe('posted')
        expect(await acknowledged(press(question, 'Apply', ONE, ONE, { value: '84 %', reason: 'checked' }))).toBe('Apply — recorded')
        await until(() => approval(id).told)
        expect(approval(id).inputs).toEqual({ value: '84 %', reason: 'checked' })
        expect(heard.map(one => one.payload.inputs)).toEqual([{ value: '84 %', reason: 'checked' }])
        expect(readInbox(ws).find(entry => entry.approval === id).text).toContain('\n\nWhat they filled in:\n- Value: "84 %"\n- Why?: "checked"')
      })

      it.runIf(spec.can.fields.text)('takes an option that skips the fields without them, though one is required', async () => {
        start({ approveEveryMs: 50 })
        const id = ask({ options: [OPTIONS[0], { id: 'cancel', label: 'Cancel', skip: true }], fields: [{ id: 'reason', label: 'Why?', required: true }] })
        await until(() => questions().length === 1)
        expect(await acknowledged(press(questions()[0], 'Cancel', ONE))).toBe('Cancel — recorded')
        await until(() => approval(id).told)
        expect(approval(id)).toMatchObject({ choice: 'cancel', inputs: null })
        expect(heard[0].payload).not.toHaveProperty('inputs')
        expect(readInbox(ws).find(entry => entry.approval === id).text).not.toContain('filled in')
      })

      it.runIf(spec.can.fields.choice)('shows its choices as a list or a menu, takes a press picking within their bounds, and hands on the ids picked', async () => {
        const choices = (...ids) => ids.map(one => ({ id: one, label: one.toUpperCase() }))
        start({ approveEveryMs: 50 })
        const id = ask({
          fields: [
            { id: 'env', kind: 'choice', label: 'Where', choices: choices('prod', 'stage', 'dev'), value: ['stage'] },
            { id: 'run', kind: 'choice', label: 'Run', choices: choices('lint', 'unit', 'e2e'), least: 1, most: 3, look: 'menu' }
          ]
        })
        await until(() => questions().length === 1)
        const [question] = questions()
        expect(await form(question, 'Apply')).toEqual([
          { id: 'env', label: 'Where', choices: choices('prod', 'stage', 'dev'), least: 0, most: 1, value: ['stage'], look: 'list' },
          { id: 'run', label: 'Run', choices: choices('lint', 'unit', 'e2e'), least: 1, most: 3, value: [], look: 'menu' }
        ])

        expect(await acknowledged(press(question, 'Apply', ONE, ONE, { env: ['prod'], run: [] }))).toBe('pick one in "Run" first')
        expect(await acknowledged(press(question, 'Apply', ONE, ONE, { env: ['prod'], run: ['lint', 'e2e'] }))).toBe('Apply — recorded')
        await until(() => approval(id).told)
        expect(approval(id).inputs).toEqual({ env: ['prod'], run: ['lint', 'e2e'] })
        expect(heard.map(one => one.payload.inputs)).toEqual([{ env: ['prod'], run: ['lint', 'e2e'] }])
        expect(readInbox(ws).find(entry => entry.approval === id).text).toContain('\n\nWhat they filled in:\n- Where: PROD\n- Run: LINT, E2E')
      })

      it.runIf(spec.can.fields.choice)('is refused where its choices are more than this platform shows', async () => {
        start({ approveEveryMs: 50 })
        const count = (spec.can.fields.choice.list ?? 0) + 1
        const id = ask({ fields: [{ id: 'env', kind: 'choice', label: 'Where', choices: Array.from({ length: count }, (_, i) => ({ id: `c${i}`, label: `C${i}` })), look: 'list' }] })
        await until(() => approval(id).settledAt)
        expect(approval(id)).toMatchObject({ state: 'refused', reason: `a ${spec.label} bot cannot show the ${count} choices of "Where" as a list` })
        expect(questions()).toEqual([])
      })

      it.runIf(spec.can.choose && !spec.can.fields.choice)('is refused where it has choices to pick from, which this platform cannot show', async () => {
        start({ approveEveryMs: 50 })
        const id = ask({ fields: [{ id: 'env', kind: 'choice', label: 'Where', choices: [{ id: 'prod', label: 'Production' }] }] })
        await until(() => approval(id).settledAt)
        expect(approval(id)).toMatchObject({ state: 'refused', reason: `a ${spec.label} bot cannot show choices to pick from, and it needs "Where"` })
        expect(questions()).toEqual([])
      })

      it.runIf(spec.can.choose && !spec.can.fields.text)('is refused where it needs a field this platform cannot show, and posted without those it can go without', async () => {
        start({ approveEveryMs: 50 })
        const needs = ask({ fields: [{ id: 'value', label: 'Value', required: true }, { id: 'reason', label: 'Why?' }] })
        const optional = ask({ fields: [{ id: 'reason', label: 'Why?' }] })
        await until(() => approval(needs).settledAt && questions().length === 1)
        expect(approval(needs)).toMatchObject({ state: 'refused', reason: `a ${spec.label} bot cannot show fields to fill in, and it needs "Value"` })

        expect(await acknowledged(press(questions()[0], 'Apply', ONE))).toBe('Apply — recorded')
        await until(() => approval(optional).told)
        expect(heard.map(one => [one.payload.approval, one.payload.outcome])).toEqual([[needs, 'refused'], [optional, 'answered']])
        expect(heard[1].payload).not.toHaveProperty('inputs')
      })

      it.runIf(spec.can.choose)('leaves the conversation going while it is open: what is said meanwhile is answered, and a press after it still counts', async () => {
        let replies = 0
        reply = async () => answers(++replies === 1 ? 'hello back' : 'noted')
        start({ approveEveryMs: 50 })
        const id = ask()
        await until(() => questions().length === 1)
        say({ conversation: ONE, text: 'meanwhile' })
        await until(() => posted(ONE, 'hello back'))

        expect(await acknowledged(press(questions()[0], 'Apply', ONE))).toBe('Apply — recorded')
        await until(() => posted(ONE, 'noted'))
        expect(approval(id)).toMatchObject({ state: 'answered', choice: 'apply', told: true })
        const shown = seen(ONE).filter(one => one.op === 'ask' || one.op === 'close' || (one.op === 'post' && !WORKING.test(one.text)))
        expect(shown.map(one => one.op === 'post' ? one.text : one.op)).toEqual(['ask', 'hello back', 'close', 'noted'])
      })

      it.runIf(spec.can.choose)('is closed with the body the hook answers', async () => {
        answering = () => ({ status: 200, body: { body: { default: { text: 'Done: 82 % is in' } } } })
        start({ approveEveryMs: 50 })
        const id = ask()
        await until(() => questions().length === 1)
        await acknowledged(press(questions()[0], 'Apply', ONE))
        await until(() => approval(id).told)
        expect(closing().text).toContain('Done: 82 % is in')
        expect(closing().text).not.toContain('Apply the new')
      })
    })

    describe('commands', () => {
      it('say what the spore is doing, stop only what is running, and say what they are', async () => {
        start()
        say({ conversation: ONE, text: harness.command('status') })
        say({ conversation: ONE, text: harness.command('stop') })
        say({ conversation: ONE, text: harness.command('help') })
        say({ conversation: ONE, text: harness.command('continue') })
        await until(() => posts(ONE).length === 4)
        expect(posts(ONE)[0].text).toMatch(/^spore · anthropic\/claude-haiku-4-5\nidle · 0 turns · \$0\.0000/)
        expect(posts(ONE)[1].text).toBe('nothing is running')
        expect(posts(ONE)[2].text).toBe(spec.usage.help)
        expect(posts(ONE)[3].text).toBe('it has had no turn to carry on')
        expect(readInbox(ws)).toEqual([])
      })

      it.runIf(harness.shared)('stop, wrap or extend a turn in a conversation many people share only for someone its people name, not everyone "*" lets talk', async () => {
        const group = harness.shared(5)
        routes({ [group]: { spore: 'triage', shared: true, people: ['41', '*'] } })
        start()
        const command = (person, verb, args) => say({ conversation: group, text: harness.command(verb, args), shared: true, person })
        command('42', 'stop')
        await until(() => posted(group, `only the people this ${spec.noun} lists may stop a turn`))
        command('42', 'extend', 'wall 30m')
        await until(() => posted(group, `only the people this ${spec.noun} lists may extend a turn`))
        command('42', 'status')
        await until(() => posts(group).some(one => /^spore · /.test(one.text)))
        command('41', 'stop')
        await until(() => posted(group, 'nothing is running'))
        expect(logs.filter(line => /^refused (stop|extend) from .* \(42\) .*add "42" to its people/.test(line))).toHaveLength(2)
        expect(readInbox(ws)).toEqual([])
      })

      it('in a brief conversation say only what state the spore is in, and offer no extend', async () => {
        routes({ [ONE]: { spore: 'triage', brief: false }, [TWO]: { spore: 'triage' } }, {}, { brief: true })
        start()
        say({ conversation: ONE, text: harness.command('status') })
        say({ conversation: TWO, text: harness.command('status') })
        say({ conversation: TWO, text: harness.command('extend', 'wall 30m') })
        say({ conversation: TWO, text: harness.command('help') })
        await until(() => posts(ONE).length === 1 && posts(TWO).length === 3)
        expect(posts(ONE)[0].text).toMatch(/^spore · /)
        expect(posts(TWO).map(one => one.text)).toEqual(['idle', spec.usage.briefHelp, spec.usage.briefHelp])
        expect(spec.usage.briefHelp).not.toMatch(/extend/)
        expect(readInbox(ws)).toEqual([])
      })

      it('change the running turn\'s limits, and say why when nothing changes', async () => {
        start()
        say({ conversation: ONE, text: harness.command('wrap') })
        say({ conversation: ONE, text: harness.command('extend', 'wall 30m') })
        say({ conversation: ONE, text: harness.command('extend') })
        say({ conversation: ONE, text: harness.command('extend', 'time 1h') })
        await until(() => posts(ONE).length === 4)
        expect(posts(ONE).map(one => one.text)).toEqual([
          'nothing is running',
          'nothing is running',
          spec.usage.extend,
          'a turn\'s limits are rounds, cost, wall, not "time" — as spore extend <name> wall 30m'
        ])
        expect(readInbox(ws)).toEqual([])
      })
    })

    platformTests(ctx)
  })
}
