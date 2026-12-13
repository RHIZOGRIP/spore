/**
 * A chat connector's promises, kept once for every platform: a message reaches its spore once, a
 * finished turn reaches its conversation at least once and never mixed with another's, a restart
 * loses nothing, and nothing fails in silence. The platform is the adapter's — its transport, its
 * API, what it calls a conversation and a person — and the contract between them is
 * `docs/relay.md`.
 *
 * `env` is the environment the service was started with, before `environment` beside
 * `config.json` was read: that file is read again for every turn, so a key added to it reaches the
 * next turn without a restart, and a variable the service was started with still wins.
 */

import { existsSync, statSync } from 'node:fs'
import { basename, resolve } from 'node:path'

import { attemptOutbox, changeText, continueTurn, extendTurn, flush, isWorkspace, lastEventSeq, loadEnvironment, outbox, readConfig, readInbox, RUNNING, send, setAside, setAsideMessage, settleOutbox, stateOf, stop, turnsSince, watchAll, workspaceFor, wrapTurn, CONFIG_FILE, databaseOf, endingOf, errorText } from '../index.js'
import { createApprovals } from './approvals.js'
import { EVERY, filesOf, namesOf, reactionsOf, routesOf, traceOf } from './bot-file.js'
import { createDelivery } from './delivery.js'
import { announce, endingTold, leftOut, notCome, originOf, pieces, reply, statusText, waiting } from './render.js'
import { bytesText, sizeSpelling } from '../core/units.js'
import { createFollower, liveView, renderLive } from '../library/live.js'
import { isZone, runningLimits } from '../core/spore-dir.js'
import { loadState, saveState } from './state.js'

const TAKES_ARGUMENTS = new Set(['extend', 'wrap'])
const OPERATING = new Set(['stop', 'wrap', 'extend', 'flush'])
const WORKING = 'working…'
const STILL_WORKING = 'heard you — still working…'
const ANSWERED = 'answered below'
const SET_ASIDE = 'set aside'
const SETTLE_EVERY_MS = 1000
const MAY_REPEAT = '(this may repeat an earlier message)'
const FILES_MOST = 10
const FETCH_TRIES = 3

const pause = (ms, signal) => new Promise(resolve => {
  const timer = setTimeout(resolve, ms)
  signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
})

const firstLine = (text) => text.split('\n')[0].slice(0, 200)

/** Whether `people` — ids, `role:<id>` and `*` — lets `person` address the spores. */
const admits = (people, person) =>
  people.includes('*') || people.includes(person.id) || person.groups.some(group => people.includes(`role:${group}`))

/**
 * What a message is to the spores its conversation reaches, decided in one place: `pass`, said to
 * them; `overhear`, given to them as said around them, where the routing overhears; or dropped at
 * the gate named — `unaddressed`, a message naming none of them, and `unlisted`, from someone the
 * routing's people do not name. Only someone who may address a spore is overheard by it.
 */
const admission = (message, routed) => {
  if (message.spore !== null) return 'pass'
  const listed = routed.people === null || admits(routed.people, message.person)
  if (message.addresses?.length === 0) return listed && routed.overhear ? 'overhear' : 'unaddressed'
  return listed ? 'pass' : 'unlisted'
}

/**
 * Whether the person may stop, wrap or extend a turn: anyone in a conversation of their own, and in
 * one many people share, someone its people name by id or role — not everyone `*` lets talk.
 */
const operates = (message, routed) =>
  !message.shared || routed.people === null || admits(routed.people.filter(who => who !== '*'), message.person)

export function createRelay ({ adapter, botFile, statePath, env, log, configFile = CONFIG_FILE, sleep = pause, editEveryMs = adapter.limits.editEveryMs, typingEveryMs = adapter.limits.typingEveryMs, followEveryMs = 1000, approveEveryMs = 1000 }) {
  const { kind, noun } = adapter
  const prefix = `${kind}:${basename(botFile, '.json')}/`
  const environment = () => {
    const fresh = { ...env }
    loadEnvironment(configFile, fresh)
    return fresh
  }
  const state = loadState(statePath, adapter)
  const stopping = new AbortController()
  const delivery = createDelivery({ sleep: (ms) => sleep(ms, stopping.signal), signal: stopping.signal })
  const notes = new WeakMap()
  const shown = new Map()
  const painted = new WeakMap()
  const limitedUntil = new Map()
  const hinted = new Set()
  let followed = new Map()
  let detailed = new Set()
  let briefed = new Set()
  let routeFailure = null

  const save = () => saveState(statePath, state, adapter)
  if (adapter.stateFields.length) adapter.restore(state, save)
  const noteOf = (entry) => notes.get(entry) ?? Promise.resolve(entry.note)
  const where = (conversation) => `${noun} ${conversation}`
  const keyOf = (conversation) => adapter.routeOf ? adapter.routeOf(conversation) : conversation

  const route = () => ({ config: readConfig(configFile), table: routesOf(adapter, botFile), react: adapter.can.react ? reactionsOf(adapter, botFile) : null, files: filesOf(adapter, botFile) })
  const approvals = createApprovals({
    adapter,
    prefix,
    botFile,
    configFile,
    keyOf,
    where,
    followed: () => followed,
    delivery,
    environment,
    env,
    log,
    sleep: (ms) => sleep(ms, stopping.signal),
    signal: stopping.signal
  })
  const sporeOf = (name, config) => {
    const ws = workspaceFor(name, { config }).path
    return isWorkspace(ws) ? ws : null
  }

  /** What the relay says itself, under the spore `as` names, or the bot's own name for null. */
  const tell = (conversation, text, as = null) => delivery.to(conversation, async (attempt) => {
    for (const part of pieces(text, adapter.limits.message)) await attempt(() => adapter.post(conversation, part, { as }))
  }).catch(err => log(`${where(conversation)}: not delivered — ${errorText(err)}`))

  /** Whom a post about `entries` answers: each person and the first line of what they said. */
  const forOf = (entries) => entries.map(entry => ({ person: entry.person, said: entry.said }))

  const change = (conversation, act, as, brief) => {
    let answer
    try {
      answer = act()
    } catch (err) {
      return tell(conversation, errorText(err), as)
    }
    return tell(conversation, changeText(answer, { brief }), as)
  }

  const messages = (n) => `${n} message${n === 1 ? '' : 's'}`

  /**
   * `stop`: the running turn signalled, and what this conversation said before it and no turn has
   * read set aside, so no turn reads it later, and its `working…` message and reaction go. The
   * turn's end sets it aside, and a turn may start at once for what was said after the stop, so
   * the wait is on the fate of these messages and not on the spore falling quiet. With no turn to
   * do it, the relay does: up to the last of its messages it passed, once nothing holds the spore.
   * Followed in the background: a turn may wait on its model calls.
   */
  const stopTurn = async (conversation, ws, name) => {
    const replyTo = `${prefix}${conversation}`
    const waiting = (state.pending[ws] ?? []).filter(entry => entry.conversation === conversation).map(entry => entry.inbox)
    const upto = Math.max(0, ...waiting)
    const fates = () => readInbox(ws, { after: Math.min(...waiting) - 1, upto }).filter(entry => waiting.includes(entry.inboxNo))
    try {
      const { stopped } = stop(ws, { replyTo })
      if (stopped) tell(conversation, 'stopping it', name)
      if (upto === 0) {
        if (!stopped) tell(conversation, 'nothing is running', name)
        return
      }
      const settled = () => fates().every(entry => entry.consumed || entry.setAside)
      let marked = null
      while (!stopping.signal.aborted) {
        if (!settled() && stateOf(ws).state !== RUNNING) setAside(ws, { replyTo, upto })
        if (settled()) {
          marked = fates().filter(entry => entry.setAside).map(entry => entry.inboxNo)
          break
        }
        await sleep(SETTLE_EVERY_MS, stopping.signal)
      }
      if (marked === null) return
      const gone = (state.pending[ws] ?? []).filter(entry => marked.includes(entry.inbox))
      for (const entry of gone) {
        delivery.to(conversation, async (attempt) => {
          await retire(attempt, conversation, await noteOf(entry), SET_ASIDE, forOf([entry]))
          if (entry.taken) await mark(attempt, conversation, entry.asked, () => [null, entry.taken])
        })
      }
      forget(ws, gone)
      if (!stopped) return tell(conversation, marked.length ? `nothing is running — set aside ${messages(marked.length)} that waited` : 'nothing is running', name)
      if (marked.length) tell(conversation, `set aside ${messages(marked.length)} you sent that no turn had read`, name)
    } catch (err) {
      log(`${where(conversation)}: nothing set aside — ${errorText(err)}`)
      tell(conversation, `nothing set aside — ${errorText(err)}`, name)
    }
  }

  /**
   * A person took back what they said, `message` in `conversation`: each spore it still waits on
   * sets it aside, unless a turn has read it or is about to, and its `working…` message and
   * reaction go. Answers one `{ spore, setAside, refused? }` per spore it waited on, `refused` as
   * `setAsideMessage` says it — none when it waits on no spore, answered or never passed.
   */
  const takeBack = async ({ conversation, message }) => {
    const answers = []
    for (const [ws, entries] of Object.entries(state.pending)) {
      const entry = entries.find(one => one.conversation === conversation && one.asked === message)
      if (!entry) continue
      const { setAside: aside, refused } = setAsideMessage(ws, entry.inbox)
      answers.push({ spore: followed.get(ws).name, setAside: aside, ...(aside ? {} : { refused }) })
      if (!aside) continue
      delivery.to(conversation, async (attempt) => {
        await retire(attempt, conversation, await noteOf(entry), SET_ASIDE, forOf([entry]))
        if (entry.taken) await mark(attempt, conversation, entry.asked, () => [null, entry.taken])
      }).catch(err => log(`${where(conversation)}: message ${message} taken back, its working message left — ${errorText(err)}`))
      forget(ws, [entry])
    }
    return answers
  }

  const NOT_CARRIED_ON = {
    running: 'it is working',
    nothing: 'it has had no turn to carry on',
    question: 'it asked a question — answer it',
    finished: 'its last turn finished, and nothing waits unread'
  }

  const obey = (conversation, ws, name, verb, args, brief, person, from) => {
    if (verb === 'continue') {
      try {
        const went = continueTurn(ws, { replyTo: `${prefix}${conversation}`, from, env, configFile })
        return tell(conversation, went.refused ? NOT_CARRIED_ON[went.refused] : 'carrying on', name)
      } catch (err) {
        return tell(conversation, `not carried on — ${errorText(err)}`, name)
      }
    }
    if (verb === 'flush') {
      try {
        flush({ ws, by: `${person.name} in ${where(conversation)}` })
      } catch (err) {
        return tell(conversation, `not flushed — ${errorText(err)}`, name)
      }
      return tell(conversation, 'flushed — what comes next starts over; nothing is forgotten', name)
    }
    if (verb === 'stop') {
      stopTurn(conversation, ws, name)
      return
    }
    if (verb === 'status') return tell(conversation, statusText(ws, configFile, { brief, level: levelOf(conversation) }), name)
    if (verb === 'wrap') {
      const mine = (state.pending[ws] ?? []).find(entry => entry.conversation === conversation)
      return change(conversation, () => wrapTurn(ws, args.trim() || undefined, mine ? { inboxNo: mine.inbox } : {}), name, brief)
    }
    if (verb === 'extend' && !brief) {
      const [dimension, amount] = args.trim().split(/\s+/)
      if (!dimension) return tell(conversation, adapter.usage.extend, name)
      return change(conversation, () => extendTurn(ws, dimension, amount), name)
    }
    return tell(conversation, brief ? adapter.usage.briefHelp : adapter.usage.help, name)
  }

  /**
   * What only shows a turn at work — progress, typing — is the one thing the relay drops: a call
   * the platform turns away for now is not tried again, and none is tried in that conversation
   * until the wait it named has passed, so an answer never queues behind one.
   */
  const droppable = (conversation, what, act) => delivery.to(conversation, async () => {
    if (Date.now() < (limitedUntil.get(conversation) ?? 0)) return
    try {
      await act()
    } catch (err) {
      if (!err.retryable) throw err
      if (err.context?.retryAfter) limitedUntil.set(conversation, Date.now() + err.context.retryAfter * 1000)
      log(`${where(conversation)}: ${what} dropped — ${errorText(err)}`)
    }
  }).catch(err => log(`${where(conversation)}: ${what} not shown — ${errorText(err)}`))

  /**
   * The bot's reaction on a person's message changed — `pick()` answers `[emoji, was]`, the one to
   * put or null for none and the one it put before — or logged when it cannot be.
   */
  const mark = (attempt, conversation, message, pick) => attempt(() => adapter.react(conversation, message, ...pick()))
    .catch(err => log(`${where(conversation)}: the reaction on message ${message} not changed — ${errorText(err)}`))

  const follows = (ws) => {
    if (state.cursors[ws]) return false
    state.cursors[ws] = { seq: lastEventSeq(ws), turn: stateOf(ws).lastTurnNo, database: databaseOf(ws) }
    return true
  }

  const requestOf = (message, name) => `${kind}:${message.id}${message.addresses ? `:${name}` : ''}`
  /** The person's clock, where the platform says it; one this Node does not know goes unsaid, and logged. */
  const zoneOf = ({ person, conversation }) => {
    if (person.zone === undefined || person.zone === null) return {}
    if (isZone(person.zone)) return { zone: person.zone }
    log(`${where(conversation)}: ${person.name}'s clock, ${JSON.stringify(person.zone)}, is no time zone this Node knows — their message goes without it`)
    return {}
  }

  const fromOf = (message) => ({
    name: message.person.name,
    id: `${kind}:${message.person.id}`,
    where: adapter.can.upload ? message.where : `${message.where}, which gets no files`,
    ...zoneOf(message)
  })

  /**
   * `show` is the conversation's, or, where the bot file leaves it, the platform's own for a
   * conversation many people share (`showShared`), and for one with a single person `working`, so
   * they are shown what the turn does — or `react` where the platform cannot edit what it posted.
   * What the platform adds for one spore (`aside`) follows the text.
   */
  const pass = (message, name, ws, { table, react }, attach, next = false) => {
    const { conversation } = message
    const routed = table.get(keyOf(conversation))
    const show = routed.show ?? (message.shared ? adapter.showShared : adapter.can.edit ? 'working' : 'react')
    const taken = show === 'working' ? null : react.taken
    const aside = adapter.aside ? adapter.aside(message, name) : null
    if (follows(ws)) save()
    let sent
    try {
      sent = send(ws, [message.text, aside].filter(Boolean).join('\n\n'), {
        attach,
        requestId: requestOf(message, name),
        replyTo: `${prefix}${conversation}`,
        from: fromOf(message),
        next,
        ...(message.traceparent ? { traceparent: message.traceparent } : {}),
        env,
        configFile
      })
    } catch (err) {
      log(`${where(conversation)}: send to ${name} refused — ${err.type} ${errorText(err)}`)
      if (taken) delivery.to(conversation, attempt => mark(attempt, conversation, message.message, () => [react.failed, null]))
      const busy = err.type === 'ADMISSION_FULL'
      if (routed.brief) return tell(conversation, busy ? 'busy — try again in a while' : 'not delivered — tell whoever runs me', name)
      return tell(conversation, busy ? `busy — ${errorText(err)}` : `not delivered — ${errorText(err)}`, name)
    }
    if (sent.repeated) return log(`${where(conversation)}: message ${message.id} was already said to ${name}, as inbox ${sent.inbox}`)

    const entry = { inbox: sent.inbox, conversation, asked: message.message, person: message.person.id, said: firstLine(message.text ?? message.files.map(file => file.name).join(', ')), note: null, taken }
    ;(state.pending[ws] ??= []).push(entry)
    save()
    if (taken) delivery.to(conversation, attempt => mark(attempt, conversation, message.message, () => [taken, null]))
    if (show === 'react') return
    notes.set(entry, delivery.to(conversation, attempt => attempt(() => adapter.post(conversation, sent.started ? WORKING : STILL_WORKING, { as: name, for: forOf([entry]) })))
      .then(note => note, err => {
        log(`${where(conversation)}: no working message — ${errorText(err)}`)
        return null
      })
      .then(note => {
        entry.note = note
        save()
        return note
      }))
  }

  /**
   * Said around the spore and not to it: in its inbox for the next turn, which starts for it no
   * sooner and owes it nothing. What came with it is named and not fetched.
   */
  const overhear = (message, name, ws) => {
    if (message.text === null && !message.files.length) return
    const attach = message.files.map(file => ({ name: file.name, mime: file.mime, bytes: file.bytes, missing: 'said around you, so not fetched' }))
    try {
      send(ws, message.text ?? '', { attach, requestId: requestOf(message, name), from: fromOf(message), overheard: true })
    } catch (err) {
      log(`${where(message.conversation)}: what ${message.person.name} said was not given to ${name} — ${err.type} ${errorText(err)}`)
    }
  }

  /**
   * Someone in a conversation the bot file does not name is told nothing; the bot's owner is told,
   * once per conversation while the service runs, in each conversation of this bot that a spore's
   * `replyTo` default names and that is not brief, with the line that would let them in.
   */
  const hint = (message, { config, table }) => {
    if (hinted.has(message.conversation)) return
    hinted.add(message.conversation)
    const places = new Set(Object.values(config.replyTo ?? {})
      .filter(place => place.startsWith(prefix))
      .map(place => place.slice(prefix.length))
      .filter(conversation => table.has(keyOf(conversation)) && !table.get(keyOf(conversation)).brief))
    for (const place of places) tell(place, `${message.person.name} wrote from ${message.where}, which ${botFile} does not name.\n${adapter.refusal(message, botFile)}`)
  }

  /**
   * A conversation the bot file does not name: the line that would let it in, logged and told to the
   * owner — or nothing, where the platform shows the bot conversations that are none of its business,
   * and for what was not said to the bot at all.
   */
  const unnamed = (message, read) => {
    if (message.addresses?.length === 0) return
    const refused = adapter.refusal(message, botFile)
    if (refused === null) return
    log(refused)
    hint(message, read)
  }

  const fetchFile = async (ref, most) => {
    for (let tried = 1; ; tried++) {
      try {
        return await adapter.fetch(ref, { most })
      } catch (err) {
        if (!err.retryable || tried === FETCH_TRIES || stopping.signal.aborted) throw err
        await sleep(1000, stopping.signal)
      }
    }
  }

  /**
   * The files a message brought, fetched with the bot's credential up to `most` bytes each and
   * `FILES_MOST` a message, as `send`'s `attach`: what did not come is kept there with why, and
   * the conversation is told.
   */
  const gather = async (message, most, as) => {
    const attach = []
    for (const [i, file] of message.files.entries()) {
      const missing = (why) => attach.push({ name: file.name, mime: file.mime, bytes: file.bytes, missing: why })
      const over = (bytes) => `${bytes ? `${bytesText(bytes)}, ` : ''}over the ${sizeSpelling(most)} this bot takes`
      if (i >= FILES_MOST) missing(`only ${FILES_MOST} files of a message reach a spore`)
      else if (most === 0) missing('this bot takes no files')
      else if (file.ref === null) missing(file.why)
      else if (file.bytes !== null && file.bytes > most) missing(over(file.bytes))
      else {
        try {
          attach.push({ name: file.name, mime: file.mime, data: await fetchFile(file.ref, most) })
        } catch (err) {
          log(`${where(message.conversation)}: ${file.name} from message ${message.id} not fetched — ${errorText(err)}`)
          missing(err.type === 'FILE_TOO_LARGE' ? over(err.context?.bytes) : `it could not be fetched — ${err.detail ?? err.message}`)
        }
      }
    }
    const lost = attach.filter(one => one.missing !== undefined)
    if (lost.length) tell(message.conversation, notCome(lost), as)
    return attach
  }

  const handle = async (given) => {
    const next = given.command?.verb === 'next' && Boolean(given.command.args)
    const message = next ? { ...given, text: given.command.args, command: null } : given
    const { conversation } = message
    let read
    try {
      read = route()
    } catch (err) {
      return log(`refused ${where(conversation)}: the bot file is unreadable — ${errorText(err)}`)
    }
    const routed = read.table.get(keyOf(conversation))
    if (!routed) return unnamed(message, read)
    const gate = admission(message, routed)
    if (gate === 'unaddressed') return
    const allow = `add "${message.person.id}" to its people in ${botFile}`
    if (gate === 'unlisted') return log(`refused ${message.person.name} (${message.person.id}) in ${where(conversation)} — to allow them, ${allow}`)

    let names
    try {
      names = namesOf(routed, read.config)
    } catch (err) {
      log(`${where(conversation)}: ${errorText(err)}`)
      return tell(conversation, `${err.message} — tell whoever runs me`)
    }
    if (message.addresses === null && routed.spores.includes(EVERY)) return tell(conversation, `this ${noun} reaches every spore — say which one a message is for`)
    const reached = []
    for (const name of message.addresses?.length ? message.addresses : names) {
      if (!names.includes(name)) {
        log(`${where(conversation)}: a message for "${name}", which it does not reach`)
        if (gate === 'pass') tell(conversation, `this ${noun} does not reach "${name}"`)
        continue
      }
      let ws
      try {
        ws = sporeOf(name, read.config)
      } catch (err) {
        log(`${where(conversation)}: "${name}" — ${errorText(err)}`)
        if (gate === 'pass') tell(conversation, `this ${noun} points at "${name}", which is not a spore name — tell whoever runs me`, name)
        continue
      }
      if (!ws) {
        log(`${where(conversation)}: no spore "${name}"`)
        if (gate === 'pass') tell(conversation, `there is no spore called "${name}" — tell whoever runs me`, name)
        continue
      }
      reached.push({ name, ws })
    }
    if (gate === 'overhear') return reached.forEach(({ name, ws }) => overhear(message, name, ws))
    if (!reached.length) return

    const [first] = reached
    if (message.text === null && !message.files.length) return tell(conversation, 'only text and files reach a spore', first.name)
    if (message.command && reached.length === 1 && (!message.command.args || TAKES_ARGUMENTS.has(message.command.verb))) {
      const verb = routed.brief && message.command.verb === 'extend' ? 'help' : message.command.verb
      if (OPERATING.has(verb) && !operates(message, routed)) {
        log(`refused ${verb} from ${message.person.name} (${message.person.id}) in ${where(conversation)} — only someone its people name may ${verb} a turn: ${allow}`)
        return tell(conversation, `only the people this ${noun} lists may ${verb} a turn`, first.name)
      }
      return obey(conversation, first.ws, first.name, verb, message.command.args ?? '', routed.brief, message.person, fromOf(message))
    }
    const attach = message.files.length ? await gather(message, read.files, first.name) : []
    for (const { name, ws } of reached) pass(message, name, ws, read, attach, next)
  }

  const listen = () => adapter.listen({
    onMessage: async (message) => {
      try {
        await handle(message)
      } catch (err) {
        log(`${where(message.conversation)}: message ${message.id} — ${errorText(err)}`)
        tell(message.conversation, `that failed — ${err.message}`)
      }
    },
    onChoice: async (choice) => {
      try {
        await approvals.choose(choice)
      } catch (err) {
        log(`${where(choice.conversation)}: a press — ${errorText(err)}`)
      }
    },
    onTakeBack: takeBack,
    formOf: (press) => approvals.form(press),
    trace: (what, raw) => {
      let on
      try {
        on = traceOf(adapter, botFile)
      } catch (err) {
        return log(`${what} not traced: the bot file is unreadable — ${errorText(err)}`)
      }
      if (on) log(`${what}: ${JSON.stringify(raw)}`)
    },
    signal: stopping.signal,
    log,
    sleep: (ms) => sleep(ms, stopping.signal)
  })

  const spores = () => {
    let read
    try {
      read = route()
      routeFailure = null
    } catch (err) {
      if (routeFailure !== err.message) log(`bot file: ${errorText(err)} — following the spores it last named`)
      routeFailure = err.message
      return [...followed.keys()]
    }
    detailed = new Set([...read.table].filter(([, routed]) => routed.details).map(([conversation]) => conversation))
    briefed = new Set([...read.table].filter(([, routed]) => routed.brief).map(([conversation]) => conversation))
    const next = new Map()
    for (const [conversation, routed] of read.table) {
      let names
      try {
        names = namesOf(routed, read.config)
      } catch {
        // Told to the conversation, and logged, when someone there next writes.
        continue
      }
      for (const name of names) {
        let ws
        try {
          ws = sporeOf(name, read.config)
        } catch {
          // Told to the conversation, and logged, when someone there next writes.
          continue
        }
        if (!ws) continue
        const one = next.get(ws) ?? { name, conversations: new Set() }
        one.conversations.add(conversation)
        next.set(ws, one)
      }
    }
    let moved = false
    for (const ws of Object.keys(state.cursors)) {
      if (next.has(ws)) continue
      delete state.cursors[ws]
      delete state.pending[ws]
      moved = true
    }
    for (const ws of next.keys()) moved = follows(ws) || moved
    if (moved) save()
    followed = next
    return [...next.keys()]
  }

  const levelOf = (conversation) => detailed.has(keyOf(conversation)) ? 'details' : briefed.has(keyOf(conversation)) ? 'brief' : 'plain'
  const textFor = (live, entry, now) => renderLive(live, { level: levelOf(entry.conversation), now }).join('\n')
  const viewFor = (live, entry) => adapter.can.live === true ? liveView(live, { level: levelOf(entry.conversation) }) : null
  const paintOf = (live, entry, now) => {
    const text = textFor(live, entry, now)
    const view = viewFor(live, entry)
    return { text, view, key: view === null ? text : JSON.stringify([text, view]) }
  }

  /** The running turn's default rendering, edited into each `working…` message whose text it changes. */
  const repaint = (ws) => {
    const lines = shown.get(ws)
    lines.timer = null
    lines.at = Date.now()
    for (const entry of state.pending[ws] ?? []) {
      const { conversation } = entry
      const { text, view, key } = paintOf(lines.live, entry, lines.at)
      if (key === painted.get(entry)) continue
      droppable(conversation, 'progress', async () => {
        const note = await noteOf(entry)
        if (note === null || !state.pending[ws]?.includes(entry)) return
        await adapter.edit(conversation, note, text, { for: forOf([entry]), ...(view === null ? {} : { live: view }) })
        painted.set(entry, key)
      })
    }
  }

  const startedAtOf = (ws) => {
    try {
      return runningLimits(ws)?.startedAt ?? null
    } catch (err) {
      log(`${ws}: when its turn started is not known, so its working message shows no time — ${errorText(err)}`)
      return null
    }
  }

  /**
   * The platform's typing, renewed in each conversation that shows its turns with a reaction while
   * a spore is running a turn one of its messages waits on. A message from the bot clears it, so it
   * is never renewed past the answer.
   */
  const type = () => {
    for (const [ws, entries] of Object.entries(state.pending)) {
      const reacting = new Set(entries.filter(entry => entry.taken).map(entry => entry.conversation))
      if (!reacting.size) continue
      try {
        if (stateOf(ws).state !== RUNNING) continue
      } catch (err) {
        log(`${ws}: not known to be running — ${errorText(err)}`)
        continue
      }
      for (const conversation of reacting) {
        droppable(conversation, 'typing', async () => {
          if (state.pending[ws]?.some(entry => entry.taken && entry.conversation === conversation)) await adapter.typing(conversation)
        })
      }
    }
  }

  const follower = createFollower({ startedAt: startedAtOf })

  /** Lets go of the working messages' view of `ws` once it is no longer the one its events are folded into. */
  const unshow = (ws) => {
    if (shown.get(ws)?.live === follower.live(ws)) return
    clearTimeout(shown.get(ws)?.timer)
    shown.delete(ws)
  }

  const onEvent = (ws, event) => {
    const { live } = follower.take(ws, event)
    unshow(ws)
    if (live === null || !state.pending[ws]?.length) return
    if (!shown.has(ws)) shown.set(ws, { live, timer: null, at: 0 })
    const lines = shown.get(ws)
    if (lines.timer) return
    const now = Date.now()
    if (state.pending[ws].every(entry => paintOf(lines.live, entry, now).key === painted.get(entry))) return
    lines.timer = setTimeout(() => repaint(ws), Math.max(0, editEveryMs - (now - lines.at)))
  }

  const forget = (ws, gone) => {
    const kept = (state.pending[ws] ?? []).filter(note => !gone.includes(note))
    if (kept.length) state.pending[ws] = kept
    else delete state.pending[ws]
    save()
  }

  /**
   * The files a turn handed back, uploaded where the platform takes them. One that is not names
   * its place in the workspace, which only the operator can reach, so a brief conversation is not
   * told it and the log is.
   */
  const hand = async (attempt, conversation, ws, as, { files, more }, { brief, turnNo }) => {
    const mention = (text) => brief
      ? log(`turn ${turnNo}: ${text} — not said in ${where(conversation)}, which is brief`)
      : attempt(() => adapter.post(conversation, text, { as }))
    for (const file of files) {
      const path = resolve(ws, file.path)
      if (!existsSync(path)) {
        await mention(`${file.path} is no longer there`)
        continue
      }
      const bytes = statSync(path).size
      if (!adapter.can.upload) {
        await mention(`${file.path} is in the spore's workspace`)
        continue
      }
      if (bytes > adapter.limits.file) {
        await mention(`${file.path} is ${(bytes / 1024 / 1024).toFixed(0)} MB, more than ${adapter.label} takes; it is in the spore's workspace`)
        continue
      }
      await attempt(() => adapter.upload(conversation, { path, mime: file.mime }, file.path, { as }))
    }
    if (more) await mention(leftOut(more))
  }

  /**
   * A `working…` message whose answer is posted below it, or whose message was set aside: removed,
   * or, where the platform will not remove it, edited to say so. The answer is already there, so
   * nothing here can fail the delivery.
   */
  const retire = async (attempt, conversation, note, text, answered) => {
    if (note === null) return
    if (adapter.can.remove) {
      try {
        return await attempt(() => adapter.remove(conversation, note))
      } catch (err) {
        log(`${where(conversation)}: working message ${note} not removed — ${errorText(err)}`)
      }
    }
    await attempt(() => adapter.edit(conversation, note, text, { for: answered }))
      .catch(err => log(`${where(conversation)}: working message ${note} not marked ${text} — ${errorText(err)}`))
  }

  /**
   * One outbox entry of this bot's posted to its conversation — the answer a new message, so it
   * notifies however long the turn ran, replying to the message it answers — and settled:
   * delivered once the platform took it, refused when the conversation does not reach this spore
   * or the platform will not take it. One the platform still did not take when its retries ran out
   * stays pending for the next pass. It is marked before its first post, so one found marked —
   * the service stopped between posting and settling, or an earlier pass ran out of retries — may
   * have been posted already, and says so. True when it is settled.
   */
  const deliver = async (ws, entry) => {
    const conversation = entry.recipient.slice(prefix.length)
    const mine = (state.pending[ws] ?? []).filter(note => note.conversation === conversation && entry.answers.includes(note.inbox))
    if (!followed.get(ws)?.conversations.has(keyOf(conversation))) {
      const reason = `${where(conversation)} does not reach this spore through ${botFile}`
      settleOutbox(ws, entry.outboxNo, { refused: reason })
      log(`turn ${entry.turnNo} of ${ws}: refused — ${reason}`)
      forget(ws, mine)
      return true
    }
    const turn = turnsSince(ws, entry.turnNo - 1).ended[0]
    const heard = turn.asked.filter(message => entry.answers.includes(message.inboxNo))
    const brief = briefed.has(keyOf(conversation))
    const askedHere = heard.some(message => message.replyTo)
    const answer = askedHere ? reply(turn, { brief }) : announce({ record: turn.record, asked: heard }, { brief })
    if (brief && !askedHere) log(`turn ${entry.turnNo} answered ${originOf(heard)} — not said in ${where(conversation)}, which is brief`)
    if (brief) unsaid(turn, conversation)
    const answered = Boolean(turn.record.output) || endingOf(turn.record).kind === 'quiet'
    const text = entry.attemptedAt === null ? answer : `${MAY_REPEAT}\n\n${answer}`
    const handed = { files: turn.record.deliverables ?? [], more: turn.record.deliverablesMore ?? 0 }
    const answering = mine.at(-1)?.asked ?? null
    const { name } = followed.get(ws)
    const formatted = async (part, options) => {
      try {
        return await adapter.post(conversation, part, { ...options, markdown: true })
      } catch (err) {
        if (!err.context?.formatRefused) throw err
        log(`${where(conversation)}: ${adapter.label} refused the formatting (${errorText(err)}), sent as plain text`)
        return adapter.post(conversation, part, options)
      }
    }
    attemptOutbox(ws, entry.outboxNo)
    try {
      await delivery.to(conversation, async (attempt) => {
        const [first, ...rest] = pieces(text, adapter.limits.message)
        await attempt(() => formatted(first, { answering, for: forOf(mine), as: name, turn: { turnNo: entry.turnNo, stopReason: turn.record.stopReason, ending: { ...endingOf(turn.record), ...(brief ? { detail: null } : {}) } }, origin: askedHere ? null : originOf(heard) }))
        for (const part of rest) await attempt(() => formatted(part, { as: name }))
        await hand(attempt, conversation, ws, name, handed, { brief, turnNo: entry.turnNo })
        for (const note of mine) {
          await retire(attempt, conversation, await noteOf(note), ANSWERED, forOf([note]))
          if (note.taken) await mark(attempt, conversation, note.asked, () => [answered ? null : reactionsOf(adapter, botFile).failed, note.taken])
        }
      })
    } catch (err) {
      if (err.retryable || stopping.signal.aborted) {
        log(`turn ${entry.turnNo} of ${ws}: not delivered to ${where(conversation)} yet — ${errorText(err)}`)
        return false
      }
      settleOutbox(ws, entry.outboxNo, { refused: errorText(err) })
      log(`turn ${entry.turnNo} of ${ws}: ${where(conversation)} refused it — ${errorText(err)}`)
      forget(ws, mine)
      return true
    }
    settleOutbox(ws, entry.outboxNo)
    forget(ws, mine)
    return true
  }

  /**
   * This bot's pending outbox entries of `ws`, delivered in order, and none once the service is
   * stopping, since a post cut off by the exit is one that may repeat: the messages still owed an
   * answer, or null when the spore's database could not be read or written — a busy one — and
   * what it holds waits for the next pass.
   */
  const drain = async (ws) => {
    const owed = new Set()
    try {
      for (const entry of outbox(ws, { kind, state: 'pending' })) {
        if (!entry.recipient.startsWith(prefix)) continue
        if (stopping.signal.aborted || !(await deliver(ws, entry))) entry.answers.forEach(inboxNo => owed.add(inboxNo))
      }
    } catch (err) {
      log(`${ws}: its outbox could not be read or settled — ${errorText(err)}`)
      return null
    }
    return owed
  }

  /** How a turn ended, logged for the operator where a brief conversation is not told it. */
  const unsaid = (turn, conversation) => {
    const ending = endingTold(turn.record)
    if (ending) log(`turn ${turn.record.turnNo} ended ${ending} — not said in ${where(conversation)}, which is brief`)
  }

  const tellWaiting = async (attempt, entry, text, as) => {
    const note = await noteOf(entry)
    if (note === null) return attempt(() => adapter.post(entry.conversation, text, { as, for: forOf([entry]) }))
    try {
      await attempt(() => adapter.edit(entry.conversation, note, text, { for: forOf([entry]) }))
    } catch (err) {
      if (err.retryable) throw err
      log(`${where(entry.conversation)}: working message ${note} cannot be edited (${errorText(err)}), saying it anew`)
      await attempt(() => adapter.post(entry.conversation, text, { as, for: forOf([entry]) }))
    }
  }

  const onTurn = async (ws, turn) => {
    follower.close(ws, turn.record.turnId)
    unshow(ws)

    const read = new Set(turn.asked.map(entry => entry.inboxNo))
    const left = (state.pending[ws] ?? []).filter(entry => !read.has(entry.inbox))
    if (left.length && stateOf(ws).state !== RUNNING) {
      const { name } = followed.get(ws)
      const work = left.map(entry => {
        const brief = briefed.has(keyOf(entry.conversation))
        if (brief) unsaid(turn, entry.conversation)
        return delivery.to(entry.conversation, attempt => tellWaiting(attempt, entry, waiting(turn, { brief }), name))
      })
      for (const outcome of await Promise.allSettled(work)) {
        if (outcome.status === 'rejected') log(`turn ${turn.record.turnNo} of ${ws}: not told it is waiting — ${errorText(outcome.reason)}`)
      }
    }

    const owed = await drain(ws)
    if (owed) forget(ws, (state.pending[ws] ?? []).filter(note => read.has(note.inbox) && !owed.has(note.inbox)))
    if (endingOf(turn.record).kind === 'quiet' && adapter.quiet) await tellQuiet(ws, turn)
  }

  /**
   * A quiet turn that read what nobody in a conversation said — a schedule, a webhook, a job — told
   * to an adapter that shows one, in the spore's `replyTo` default where that is this bot's: the
   * core owes no conversation an answer for it, so nothing else reaches one.
   */
  const tellQuiet = async (ws, turn) => {
    const unprompted = turn.asked.filter(message => !message.replyTo)
    if (!unprompted.length) return
    const { name, conversations } = followed.get(ws)
    const place = readConfig(configFile).replyTo?.[name]
    if (!place?.startsWith(prefix)) return
    const conversation = place.slice(prefix.length)
    if (!conversations.has(keyOf(conversation))) return
    await delivery.to(conversation, attempt => attempt(() => adapter.quiet(conversation, { turnNo: turn.record.turnNo, origin: originOf(unprompted) })))
      .catch(err => log(`turn ${turn.record.turnNo} of ${ws}: its quiet end not shown in ${where(conversation)} — ${errorText(err)}`))
  }

  const follow = async () => {
    const { signal } = stopping
    for (const ws of spores()) await drain(ws)
    for await (const item of watchAll(spores, { cursors: state.cursors, tick: followEveryMs, signal })) {
      if (item.event) {
        onEvent(item.ws, item.event)
        continue
      }
      await onTurn(item.ws, item.turn)
      if (signal.aborted) break
      state.cursors[item.ws] = item.cursor
      save()
    }
  }

  /** What the platform readies before anyone writes — Discord's roles and webhooks — for every conversation the bot file names. */
  const prepare = async () => {
    let table
    try {
      table = routesOf(adapter, botFile)
    } catch (err) {
      return log(`bot file: ${errorText(err)}`)
    }
    await adapter.prepare(table, log)
  }

  const run = async (signal) => {
    signal.addEventListener('abort', () => stopping.abort(), { once: true })
    const failed = []
    const halt = (err) => {
      failed.push(err)
      stopping.abort()
    }
    const typing = adapter.can.typing ? setInterval(type, typingEveryMs) : null
    const approving = setInterval(approvals.pass, approveEveryMs)
    if (adapter.prepare) await prepare()
    await Promise.all([listen().catch(halt), follow().catch(halt)])
    clearInterval(typing)
    clearInterval(approving)
    for (const lines of shown.values()) clearTimeout(lines.timer)
    save()
    if (failed.length) throw failed[0]
  }

  return { run }
}
