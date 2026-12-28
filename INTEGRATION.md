# Driving spores from a program

Other docs: [README](packages/spore/README.md) (the command), [docs/operating.md](docs/operating.md)
(host setup), [docs/definition.md](docs/definition.md) (`spore.cmk`), [ARCHITECTURE.md](ARCHITECTURE.md)
(design).

## Choosing a way in

| | **The command** | **The library** | **The HTTP API** |
|---|---|---|---|
| Reach it with | `spore send … --json`, from any language, or over `ssh` | `import { send, watch } from '@rhizogrip/spore'` | `spore-api`, on a unix socket or a loopback port |
| Runs where | on the spores' host | in your Node process, on the spores' host | anywhere that can reach the socket or a proxy in front of it |
| Errors | an exit code, and the message on stderr | `SporeError`, branched on `err.type` | `{ "error": { "type", "message", "detail"? } }` and a status |
| Follows a turn with | JSON lines on stdout | an async iterator | NDJSON |
| Best for | scripts, CI, another machine over `ssh` | a long-lived service in front of many spores | a caller in a container or on another machine |

All three call the same functions: they refuse the same things, and a conversation started
through one continues through another.

- **A spore is its workspace.** A name like `triage` is a directory under the host's `home`
  (`spore config get home`). What the spore remembers, what it is doing and how its turns ended
  are read back from that directory.
- **Sending says something; a turn may or may not start.** A message is added to the spore's
  inbox. If no turn is running, one starts and reads it. If one is running, the message reaches it
  between rounds. The answer to send tells you which happened, and gives your message's inbox
  position (`inbox`). That position is how you find the turn that answered it.
- **A turn outlives its caller.** It runs detached. A caller that exits, crashes or loses its
  connection leaves the turn running, and follows it again from the event `seq` it last saw.

---

## The command

```bash
spore send triage "summarize the open tickets" --request-id job-41 --json
spore attach triage --json --after 1287
```

### `spore send … --json`

`--json` replaces the text with the event log, one JSON object per line ([Events](#events)). Two
lines are the command's own, and neither has a `seq`:

```
{"event":"sent","inbox":12,"started":true,"repeated":false}
…the turn's events, each with its seq…
{"event":"result","read":true,"turn":{"turnNo":7,"stopReason":"answer","concluded":true,"output":"…",…}}
```

- `sent` comes first. `inbox` is your message's inbox position. `started` is true when this
  command started a turn, and false when the message joined one already running or was a repeat.
  `repeated` is true when the request id had been sent before.
- `result` comes last. `turn` is the record of the finished turn that read your message, with its
  answer in `output` ([the turn record](#the-turn-record)). It is `null` and `read` is `false`
  while no turn has read the message.
- If the command is interrupted (SIGINT), the output ends without a `result` line.

The message is the arguments after the name. With no message argument, it is read from stdin:

```bash
printf '%s' "$BODY" | ssh host spore send triage --request-id job-41 --json
```

Over `ssh`, stdin is the only way a message reaches spore without the remote shell re-parsing it.
`--attach <file>` sends a file with the message and can be repeated.

### Exit codes

| exit | `spore send`, `spore fork --at <call>`, `spore attach` |
|---|---|
| 0 | the turn concluded: an answer, a question (`ask`), or `quiet` |
| 1 | the turn ended without concluding (a hard limit, `cancelled`, an error), or, with `--json` or for a repeated request id while nothing runs, nothing has read the message yet |
| 2 | the command refused: an option or an argument it does not take, a spore that does not exist, or a refusal from `send` (below) |
| 3 | the follower was interrupted; the turn is still running |
| 4 | the turn answered at a soft limit. The answer says what remains and stderr names the limit. Send again to carry on |

With `--json`, or for a repeated request id while nothing runs, the code is that of the turn
that read your message. A plain `spore send`, `spore fork --at <call>` and `spore attach`, and
`spore attach --json`, exit by the workspace's last turn once the turn they follow has ended. A fork
between turns starts none, and exits 0 once the copy is made. `spore stop
<name>` exits 0 once it has signalled the running turn, and 1 when nothing is running, as do
`spore wrap`, `spore extend`, `spore annotate` and `spore job stop`.

Every other verb exits with the same code with or without `--json`.

A refusal (exit 2) prints `spore: <message> — <detail>` on stderr. The error's `type` is not
printed. A program that has to branch on the type uses the library or the API.

### Retrying: `--request-id`

Under `--request-id <id>`, the message is taken once:

- Sent again while its turn runs, the command follows that turn.
- Sent again after a turn has read it, nothing runs. The command prints that turn's answer (with
  `--json`, the `sent` line with `repeated: true` and the `result` line), says on stderr that it
  was already sent, and exits as that turn did.

So a job that does not know whether its last attempt got through sends again with the same id. A
refusal after the message was said (see [`ADMISSION_FULL`](#refusals)) is also safe to retry this
way. The id is any non-empty string. It must be exactly the same on the retry.

### Carrying on: `spore attach --json --after <seq>`

`spore attach <name> --json` follows the running turn from now. `--after <seq>` starts from the
event after `seq` instead, and `--after 0` replays the whole log that retention kept. A caller
whose connection dropped keeps the last `seq` it saw and carries on from there:

```bash
spore attach triage --json --after 1287
```

If `send --json` ends with `read: false` (exit 1), the turn that was running ended before it read
your message. The spore reads it in its next turn. Follow that turn with `attach --json --after`
the last `seq` you saw.

### Talking to a running turn

`spore send` to a running spore puts the message in front of the agent between rounds; the
`sent` line says `started: false`. `spore send <name> stop` asks the agent to wrap up with what it
has. `spore wrap <name> [10m]` brings its wrap-up forward. `spore extend <name> wall 30m` raises a
limit, as far as the definition's `extend.*` allows. `spore annotate <name> <line>` shows a line of
yours under the turn's header wherever it is shown, until `--clear` or the turn's end. `spore stop
<name>` ends the turn mid-round, and the turn is recorded as `cancelled`.

The command takes no trace context. To trace across the boundary, use the library or the API
([Tracing](#tracing-across-the-boundary)).

---

## The library

```bash
npm install @rhizogrip/spore
```

Every function the command uses is exported from the package root; [docs/library.md](docs/library.md)
gives each one's signature, return value and errors.
A function that takes `{ ws }` accepts a name (resolved under `home`) or a path.
`send`, `watch`, `stateOf` and the other functions that take `ws` as their first argument want a
**path**: resolve a name with `workspaceFor(name).path`, and check `isWorkspace(path)` first, as
the command does.

Call `loadEnvironment()` once at start. It loads the `environment` file beside `config.json`
(`~/.config/spore/` unless `XDG_CONFIG_HOME` says otherwise) into `process.env` (a variable already
set wins), which is where the operator keeps provider keys and plugin settings. A turn started by
`send` inherits `process.env` unless you pass `env`.

A turn is always asynchronous: start it with `send`, `fork` or `runBatch`, then watch it or read
its record.

### Saying something and following it

| export | what it does |
|---|---|
| `send(ws, text, options)` | adds a message to the inbox, and starts a turn when none is running. Returns `{ ws, started, pid, inbox, repeated }` |
| `lastEventSeq(ws)` | the `seq` of the last event in the log. Read it **before** `send` to follow only what comes after |
| `watch(ws, { after, signal, grace, tick })` | an async iterator over the event log after `after`, ending when the turn ends. If no turn is seen running within `grace` (5000 ms), it ends with what was there |
| `readInbox(ws, { after, upto })` | the inbox entries with `inboxNo` in `(after, upto]` |
| `setAside(ws, { replyTo, upto })` | sets aside what `replyTo` said up to `upto` that no turn has read, so none will; `null` while a runner holds the workspace |
| `turnOfMessage(ws, entry)` | the finished turn that ended a message, `{ turn, read }`, or `null` while none has. `read: false` means a turn started after the message failed before reading anything |
| `outcome(ws)` | how the spore's last turn ended: `{ stopReason, concluded, rounds, treeUsd, workUnits, deliverables, deliverablesMore, endedAt }`, or `null` |
| `follow(ws, { lines, out, err })` | writes the running turn's text output to two streams, as `spore send` does in a terminal. Returns `'ended'` or `'detached'` (on SIGINT) |

`send` options: `requestId` (taken once, see [Rules](#rules-an-integrator-keeps)); `attach`, a
list of `{ name, mime, data }` with `data` a Buffer; `replyTo`, where the answer goes
([Delivering answers](#delivering-answers-elsewhere)); `from`, who said it and where, as `{ name,
id, where, zone? }` — how the person shows, `<kind>:<their id>`, the conversation as a person would
name it, and the IANA zone of their clock where the platform says it (`Asia/Dubai`) — which the
turn reads in a line above the text, with when they said it in their time; `traceparent`; `env`, the environment the
turn's runner starts with; `start: false`, which says the message and starts nothing — a turn
running reads it at its next round, and with none running it waits for the next turn something
else starts; `overheard: true`, a message said where the spore is and not to it, which starts
nothing, is owed no answer and takes `from` and no `replyTo` — the next turn reads it as context.

```js
import { isWorkspace, lastEventSeq, loadEnvironment, readInbox, RUNNING, send, stateOf, turnOfMessage, watch, workspaceFor } from '@rhizogrip/spore'

loadEnvironment()
const ws = workspaceFor('triage').path
if (!isWorkspace(ws)) throw new Error('no spore called triage')

let seq = lastEventSeq(ws)
const { inbox } = send(ws, 'summarize the open tickets', { requestId: 'job-41' })

let found = null
while (!found) {
  for await (const event of watch(ws, { after: seq })) {
    seq = event.seq
    if (event.event === 'stream' && event.kind === 'message') process.stdout.write(event.delta)
  }
  const [entry] = readInbox(ws, { after: inbox - 1, upto: inbox })
  found = turnOfMessage(ws, entry)
  if (!found && stateOf(ws).state !== RUNNING) break
}
if (found?.read) console.log(found.turn.stopReason, found.turn.output)
```

The loop ends without a turn when the message was said and nothing running read it; the spore's
next turn reads it. `watch` reads the log, so several watchers each keep their own `seq` and do
not interfere. Pass an `AbortSignal` as `signal` to stop following; the turn is not affected.

### A service in front of many spores

A chat bot or an application serving many users follows all its spores with one iterator, and
saves one cursor per spore so that a restart repeats and misses nothing.

| export | what it does |
|---|---|
| `watchAll(spores, { cursors, signal, tick })` | follows every spore in `spores` (a list of paths, or a function returning one, read again on every wake). Yields `{ ws, event, cursor }` for each event and `{ ws, turn, cursor }` for each finished turn |
| `turnsSince(ws, turnNo)` | every turn finished after `turnNo`: `{ turn, ended: [{ record, asked }] }`, where `asked` is the inbox entries that turn answered |

`cursor` is `{ seq, turn, database }`: the last event and the last turn handled, and which
database they belong to. Save the whole object and pass it back in `cursors`, keyed by path. A
spore without a cursor starts where it is now. A cursor from another database (the spore was made
again) is dropped, and the spore is followed from its start.

```js
import { send, watchAll } from '@rhizogrip/spore'

const { inbox } = send(ws, 'where is order 4471?', { requestId: `chat-${messageId}` })

for await (const item of watchAll(() => mySpores(), { cursors: loadCursors(), signal })) {
  if (item.turn?.asked.some(entry => entry.inboxNo === inbox)) await reply(item.turn.record.output)
  saveCursor(item.ws, item.cursor)
}
```

Save a cursor only once what it covers has been handled: a cursor saved before a reply that then
fails moves past that turn, and a restart does not see it again. Saved after, a crash between the
two repeats the item, so make the reply safe to send twice — keyed by the turn's `turnId`, for
example — or deliver through the spore's outbox ([Delivering answers](#delivering-answers-elsewhere)).

Match a reply to what your user said through `inbox`: the turn that answered it is the one whose
`asked` holds it, which is the one with `inboxFrom < inbox <= inboxTo`. The inbox does not record
who said what; your service keeps that, keyed by `inbox`.

A service that starts turns is their parent process. Under systemd it runs with
`KillMode=process`, so a restart of the service does not kill the turns it started. A service
that schedules every turn itself chooses caller admission ([Who admits turns](#who-admits-turns)).

### Delivering answers elsewhere

A message may carry `replyTo`: `terminal`, or `<kind>:<place>` such as `chat:support-eu/42`. When
a turn is made final, one outbox entry is written per distinct `replyTo` among the messages it
read. A message with none uses the spore's default from `replyTo` in `config.json`
([docs/operating.md](docs/operating.md#replyto)). A `quiet` turn addresses nothing.

| export | what it does |
|---|---|
| `outbox(ws, { kind, state })` | outbox entries, oldest first: `{ outboxNo, at, turnId, turnNo, recipient, answers, state, settledAt, reason, attemptedAt }`. `answers` is the inbox positions answered; `state` is `pending`, `delivered` or `refused` |
| `attemptOutbox(ws, outboxNo)` | marks a pending entry as about to be posted (`attemptedAt`), the first time only. An entry found marked may have been posted already |
| `settleOutbox(ws, outboxNo, { refused })` | marks a pending entry delivered, or refused with the reason given. Returns false when it was not pending |
| `readTurns(ws)` | every finished turn's record, in order. The answer of an outbox entry is the `output` of the record with its `turnNo` |

An entry's content is the turn record; nothing is copied into the outbox. `terminal` entries are
written `delivered`. Every other entry stays `pending` until whoever serves its kind settles it,
once.

```js
for (const entry of outbox(ws, { kind: 'chat', state: 'pending' })) {
  const turn = readTurns(ws).find(t => t.turnNo === entry.turnNo)
  const text = entry.attemptedAt ? `(this may repeat an earlier message)\n\n${turn.output}` : turn.output
  attemptOutbox(ws, entry.outboxNo)
  try {
    await postTo(entry.recipient, text)
    settleOutbox(ws, entry.outboxNo)
  } catch (err) {
    settleOutbox(ws, entry.outboxNo, { refused: err.message })
  }
}
```

### Asking a person to approve

An answer a spore reads as text can be faked by the spore: a "yes" it was told is a "yes" it could
have written. An **approval** is a choice your program asks named people to make, in a
conversation a spore is reached in, that counts only as a press of a button the spore's chat
service posted, by one of those people as the platform vouches for them. The spore can read
that an approval exists and how it ended, and nothing it does makes one, answers one or changes
one ([ARCHITECTURE §Approvals](ARCHITECTURE.md#approvals)).

```js
import { requestApproval } from '@rhizogrip/spore'

const { approval, until } = requestApproval({
  ws: 'finance',
  request: {
    to: 'teams:ops/<their object id>',
    by: ['<their object id>'],
    options: [{ id: 'apply', label: 'Apply', style: 'positive' }, { id: 'cancel', label: 'Cancel' }],
    body: { default: { text: 'Apply the new **monthly churn** value?', facts: [['Was', '79 %'], ['Now', '82 %']] } },
    fields: [{ id: 'reason', label: 'Why?' }],
    within: '2wd',
    calendar: { tz: 'Europe/Paris' },
    hook: 'kpi'
  }
})
```

The same request is `spore approval ask <spore> request.json` and `POST
/v1/spores/<name>/approvals`. What is shown is yours: `body` takes one entry per platform — an
Adaptive Card for `teams`, `{ html }` for `telegram` — or `default`, text and facts each
platform draws its own way, and the service adds the buttons. A body of your own may carry no
button that answers back by itself (in Teams no `Action.Submit`, `Action.Execute` or `refresh`),
nor a field of its own (in Teams no `Input.*`).

What the person fills in is `fields`, beside the options: at most five, each a text or a choice.

- **A text**, `{ id, label, value?, required?, lines? }`: `value` what it starts with — a reason
  for a rejection, or a value to correct before approving — and `lines` more than 1 for a long one.
- **A choice**, `{ id, kind: "choice", label, choices: [{ id, label }], least?, most?, value?,
  look? }`: 1 to 100 choices, `least` and `most` how many may be picked (0 and 1 when unsaid: one
  of them, or none), `value` the ids picked at first, `look` `list` (every choice shown — radios,
  or checkboxes where several may be picked) or `menu` (a dropdown). Left out, the service shows a
  list where the platform holds that many choices in one, and a menu otherwise.

The service draws them with the buttons and takes a press only with every `required` text filled
in and each choice picked within its bounds; what was filled in comes with the press as `inputs`,
`{ "reason": "<text>", "env": ["prod"] }` — a choice's ids always as an array. An option with
`"skip": true` is taken without the fields, required or not: a Cancel needs no reason.

Each platform shows what it can, and an approval that does not fit is refused there, saying why —
never shown cut down:

| | text | choice |
|---|---|---|
| Teams | yes, on the card | yes: a list of 20, a menu of 100, several or one; a bound the card cannot hold is said in its label |
| the console | yes | yes: a list of 20, a menu of 100, several or one, for your program to draw |
| Discord | yes, in a form its buttons open | yes: a list of 10, a menu of 25, several or one |
| Slack, Telegram, WhatsApp | no | no |

A required text or any choice a platform cannot show refuses the approval there; an optional text
it cannot show is left out.

The service of the place `to` names posts it. A press by someone `by` names is written down —
the first one; any other is answered "this is not yours to answer" or "this was answered
already" — and then:

1. **Your hook is told**, if the request names one: `config.json`'s `approvals` names it by its URL
   and the variable holding its secret ([docs/operating.md](docs/operating.md#approvals)). The
   POST carries `approval`, `spore`, `place`, `outcome` (`answered`, `expired` or `refused`),
   `choice`, `by`, `inputs`, `shown` (what was shown, exactly, buttons included), `asked`, `until`
   and `answeredAt`. Check its signature, apply the change, and answer `{ "body"?, "tell"? }`:
   `body` replaces the question, `tell` is what the spore should know. A network failure or a 5xx
   is tried again for about a minute; anything else fails it, and the spore is told it was not
   confirmed. The same approval may reach your hook twice (the service restarted on the way):
   key on `approval`.
2. **The question is closed**: replaced by your `body`, or kept with its buttons gone and who chose
   what below it.
3. **The spore is told**, once, in the same conversation — who chose what, what they filled in,
   whether you confirmed it, and your `tell` — and answers there.

```js
import { createHmac, timingSafeEqual } from 'node:crypto'

const signed = (raw, headers, secret) => {
  const expected = `sha256=${createHmac('sha256', secret).update(`${headers['x-spore-timestamp']}.${raw}`).digest('hex')}`
  const given = headers['x-spore-signature'] ?? ''
  return given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected))
}
```

Nobody pressing by `until` expires it: the question says so, your hook is told, and so is the
spore. One that cannot be posted — the conversation does not reach that spore, the platform
carries no approvals, there is nothing to show there — is refused, and only
your hook is told. `listApprovals({ ws })`, `spore approval ls` and `GET
/v1/spores/<name>/approvals/<id>` read where each one is.

### Serving approvals yourself

A program that shows the conversation itself — an application with its own interface, no chat
platform between — serves its own kind of place through the HTTP API. `api.json` gives the
caller `"serves": ["app"]`, and an approval asked with `to: "app:<conversation>"` is then that
caller's to show, answer and close. Spore keeps the record and the rules; it calls nothing and
runs nothing in between, so the caller reads when it wants to know.

1. **Read what waits for you**: `GET /v1/spores/<name>/approvals?open=true` lists the approvals
   of your kinds that need something. `asked` is to be shown, `answered` and `expired` are to be
   settled. An approval past its `until` ends at this read: one never shown is refused and
   leaves the list, one shown becomes `expired`.
2. **Show it**, then `POST …/<id>/posted` with `shown`, the payload as you drew it, and `note`,
   your id for the message. One you cannot show: `POST …/<id>/refused` with the `reason`.
3. **Report a press**: `POST …/<id>/answer` with the option's id as `choice`, the `person` and
   what they filled in as `inputs`. That the person is who they say is yours to have checked.
   Spore takes the press as it takes a platform's: only from someone `by` names, on one of the
   options, with the fields filled in as they must be, the first one, before `until`. Anything
   else answers `{ "taken": false, "reason" }` and changes nothing.
4. **Apply the choice and settle**: `POST …/<id>/settled` with `outcome` (`confirmed`, or
   `failed` with a `reason`) and `tell`, what the spore should know. For an expired one, send
   `{}` or a `tell`. Spore then tells the spore once, as it does after a platform's press, and
   the spore answers under `replyTo: app:<conversation>`. Sending `settled` again changes
   nothing and tells nobody twice.

No hook is called on this path, since the caller is the program a hook would tell: a request
naming a `hook` for a place a caller serves is refused, `APPROVAL_HOOKED`. A step on an approval
in a place you do not serve is `403 APPROVAL_NOT_SERVED`, and a step it is not ready for is
`409 APPROVAL_STATE`. Each kind of place is served by one caller.

### Reading what exists

Nothing here starts anything. Most take `{ ws }` (a name or a path; omitted, the current
directory) and `configFile`, and throw `NOT_A_WORKSPACE` for a spore that is not there; the
signature of each, and every error it throws, is in [docs/library.md](docs/library.md).

| export | returns |
|---|---|
| `list({ where, disk })` | `{ home, paused, workspaces: [{ ws, state, lastTurnNo, last, … }], missing }` — what `spore ls` prints |
| `show({ ws })` | one spore in detail: its state, definition, limits, how many messages are waiting, schedules, running jobs, last `deliverables` |
| `log({ ws })` | one entry per turn (`endedAt`, `stopReason`, `concluded`, `treeUsd`, `asked`), what is `waiting`, schedules `held` |
| `usage({ ws, days, since, until, tz })` | spend per local day and by origin, model, outcome and precursor. Without `ws`, every spore |
| `precursors({ ws })`, `schedules({ ws })`, `jobs({ ws })` | what it can delegate to, its schedules and where each stands, its jobs |
| `sql({ ws, query, json })` | a read-only query over the workspace's views, as `spore sql` |
| `grantOf(ws)` | the model, tools and limits a turn starts with |
| `stateOf(ws)` | `{ state, lastTurnNo, treeUsd, last, pid?, startedAt?, draining? }`; `state` is `running`, `idle`, `waiting`, `wrapped`, `halted`, `cancelled`, `failed` or `crashed` |
| `readTranscript(ws)`, `textOf(message)` | the conversation as the model last saw it, and a message's text |
| `readEvents(ws, { after, event, limit })` | events past `after` without following |
| `isWorkspace(dir)`, `workspacesIn(dir)`, `workspaceFor(asked)` | finding spores, and what a name or a path given for one points at |
| `readConfig()`, `settings()`, `getKey(key)` | the host's `config.json` |
| `sporangia()`, `defaultModel()` | what a spore can be made from, and the model new spores get |
| `paused()` | the pause in force (`{ at, why? }` or `null`) |

### Making and changing spores

| export | what it does |
|---|---|
| `define({ ws, sporangium, definition, from, model, plugins })` | makes a spore, or revises one's `spore.cmk`, keeping its conversation and `data/` |
| `remake({ ws })`, `remove({ ws, yes })` | made again from its sporangium; removed (refused while it runs, and without `yes` once it has turns) |
| `switchModel({ ws, model })`, `setDefaultModel(model)` | the model a spore runs on from its next turn, among those its definition offers; the model new spores get |
| `setSchedule({ ws, name, source })`, `removeSchedule({ ws, name })` | installs or removes `schedules/<name>.cmk`, checked first |
| `extend({ ws, dimension, amount })`, `wrap({ ws, wait })` | raises a running turn's `rounds`, `cost` or `wall`; brings its wrap-up forward. Each returns the change or `{ refused, … }`; `changeText(answer)` says it in words |
| `stop(ws, { replyTo, requestId })` | SIGTERM to the running turn, which records it as `cancelled`: `{ stopped, pid, marked }`; with `requestId`, only the turn answering that message, else `{ stopped: false, refused }` |
| `pause({ why })`, `unpause()` | stops every turn and job of the spores `list` finds and refuses new turns to all the user's spores; lifts that |
| `stopJob({ ws, name })`, `upgrade({ ws, all })` | stops a running job; replaces a spore's root documents with the installed ones |

### Forking a spore

`fork({ run, into })` makes `into` as `run` stands after its last turn — its conversation, records
and files, not its schedules — and starts nothing; `at: 'turn:3'` cuts after turn 3 instead.
`fork({ run, at: '0003', into, definition, replay })` makes `into` as `run` stood when the round of
call `at` came back, and carries the turn on from there, returning once the runner has started,
like `send`. `forkWorkspace` makes either copy without starting it, and `readFork(ws)` reads what
a fork was cut from. It refuses with `FORK_REFUSED`
([docs/commands.md](docs/commands.md#forking-a-spore-spore-fork)).

### Many spores at once

`runBatch(errands, { atOnce, deadline, pollMs, report })` runs many spores, at most `atOnce` at a
time, and waits. An errand is `{ ws, messages, label, id }`: a workspace that already has its
definition, the messages to send one at a time, and an `id` you keep stable. Message *i* is sent
under the request id `errand:<id>:<i>`, so calling `runBatch` again with the same ids after an
interruption carries on and sends nothing twice. A start refused with `ADMISSION_FULL` is tried
again at the next poll.

```js
import { runBatch, stop } from '@rhizogrip/spore'

const { stuck, ended } = await runBatch([
  { ws: '/srv/spores/north', messages: ['summarize data/', 'now chart the totals'], label: 'north', id: 'q3-north' },
  { ws: '/srv/spores/south', messages: ['summarize data/', 'now chart the totals'], label: 'south', id: 'q3-south' }
], { atOnce: 4, deadline: Date.now() + 3_600_000 })

for (const errand of stuck) stop(errand.ws)
for (const { errand, turns, crashed } of ended) console.log(errand.label, crashed ?? turns.map(t => t.stopReason))
```

`turns[i]` is the record of the turn that answered message *i*, never whatever the spore did last.
`crashed: true` means a runner died while one of the errand's messages was outstanding.

### The machine

| export | what it does |
|---|---|
| `doctor()` | what is wrong on this machine for spore: `{ findings: [{ area, subject, severity, problem, fix }], needsTick, replies }` |
| `boundary()` | async: each way out a confined command tried on this host, and how it ended: `{ boundary: [{ tried, outcome, why }], findings }` |
| `describeHost()` | this machine as confinement sees it: versions, system, kernel, Landlock, AppArmor, containment, container or VM |
| `modelFindings()` | async: each model a spore names that cannot run, or runs unpriced, with the `mo` command that fixes it |
| `checkSqlite()` | Node's SQLite version, or `SQLITE_TOO_OLD` |
| `loadEnvironment()` | loads the `environment` file beside `config.json`: `{ path, loaded }`, or `ENVIRONMENT_INVALID` |

### Errors and tracing helpers

`SporeError` is the one error class: `type` (the tag to branch on), `message`, `detail`,
`severity`, `retryable`, and `retryAfterMs` when known; its `toJSON()` is its shape on a wire.
`formatTraceparent(span)` and `parseTraceparent(header)` convert between an OpenTelemetry span and a W3C `traceparent`.
`cliLogger(debug)` and `silent` are the two loggers the command uses.

### A terminal for your application

`@rhizogrip/spore-cli` carries the terminal screen `spore tui` opens. It is reachable from an
application by its file path. It is not a declared entry point yet: the path and the options may
change in a release without notice.

```js
import { runTui } from '@rhizogrip/spore-cli/tui/index.js'

const code = await runTui({
  ws: '/srv/spores/triage',
  greeting: 'connected to triage',
  commands: [{
    name: 'ticket',
    description: 'attach the current ticket',
    argumentHint: '<id>',
    run: async (args, { ws, notice, send }) => notice(`sending ticket ${args[0]}`)
  }],
  renderTool: (tool, { expanded, width }) => null
})
```

`commands` are added to the built-in ones. Each `run(args, context)` gets `{ ws, notice, send,
outside, confirm, running }`: `notice(text)` shows a line, `send(text)` says something to the
spore, `outside(fn)` runs `fn` on the bare terminal (a pager, an editor) and comes back,
`confirm(title, text)` resolves true on Enter, and `running()` says whether a turn runs.
`renderTool(tool, { expanded, width })` gets `{ callId, name, args, done, durationMs, error }` and
returns lines, or `null` for the default. `runTui` resolves with an exit code.

---

## The HTTP API

`spore-api` serves the library's verbs over HTTP to a caller elsewhere. Running it and writing
`api.json` (where it listens, each caller's token and the spores each caller reaches) is the
operator's: [docs/operating.md](docs/operating.md#the-http-api-service).

### Authentication

Every request, on the socket too, carries the caller's token:

```
Authorization: Bearer <token>
```

A missing or unknown token is `401 API_UNAUTHORIZED`. A spore outside the caller's names is
answered as one that does not exist, `404 NOT_A_WORKSPACE`.

### Routes

All under `/v1`, JSON in and out.

| route | body | answer |
|---|---|---|
| `POST /v1/spores/<name>/messages` | `{ "text", "requestId"?, "replyTo"?, "next"?, "from"?: { "name", "id", "where" }, "attach"?: [{ "name", "mime", "data": "<base64>" }] }`; `"next": true` says it for the turn after the one running | `202 { "inbox", "started", "repeated", "seq" }`, `seq` the last event of the spore's log as the message was taken |
| `GET /v1/spores/<name>/messages/<inbox>?wait=<seconds>` | — | `200 { "read", "setAside", "turn" }`: the finished turn that ended the message at `inbox`, its record with `ending` (`endingOf`), and whether it read it; `turn` is `null` while none has. With `wait`, at most 900, the request is held until one has, the message is set aside (`setAside` true, `turn` null: no turn will answer it) or the time is up |
| `POST /v1/spores/<name>/messages/<inbox>/aside` | — | `200 { "setAside": true }`: the message is set aside, so no turn reads it, starts for it or answers it, whether or not a turn runs; or `200 { "setAside": false, "refused" }`, `refused` being `read` (the running turn has read it, or is starting and will) or `answered` (a finished turn read it); `404` for a number the inbox does not have. A message is read or set aside, never both |
| `GET /v1/spores/<name>/turns/<turnNo>/files?path=<path>` | — | `200`, the bytes of a file that turn handed back, `path` as its `deliverables` name it; `404` for any other path, and for a file since removed |
| `GET /v1/spores/<name>/outbox?state=<state>` | — | `200 { "outbox": [...] }`: the answers addressed to the kinds of place the caller serves, oldest first, each with its `turn` (`{ turnNo, stopReason, ending, output, deliverables, deliverablesMore }`); `state=pending` for those still to deliver |
| `GET /v1/outbox?state=<state>&wait=<seconds>` | — | `200 { "outbox": [...] }`: the same, across every spore the caller reaches, each entry with its `spore`. With `wait`, at most 900, the request is held until there is one: how a service with many spores learns that any of them has an answer for it, on one connection |
| `POST /v1/spores/<name>/outbox/<outboxNo>/attempted` | — | `200 { "attempted" }`: marked as about to be posted, the first time only — one found `false` may have reached its place already |
| `POST /v1/spores/<name>/outbox/<outboxNo>/settled` | `{ "refused"?: "<why>" }` | `200 { "settled" }`: delivered, or refused saying why; `false` when it was not pending |
| `GET /v1/spores/<name>/events?after=<seq>` | — | `200`, `application/x-ndjson`: every event after `seq`, then each new one until the turn running (or about to start) ends |
| `GET /v1/spores/<name>/events?after=<seq>&follow=false` | — | the events after `seq` that exist now, then the stream ends |
| `GET /v1/spores/<name>/live?level=<level>` | — | `200 { "live", "lines", "seq" }`: the running turn as a person is shown it ([ARCHITECTURE §What a running turn shows](ARCHITECTURE.md#what-a-running-turn-shows)) — `lines` its default rendering at `brief`, `plain` (the default) or `details`, `seq` its last event, to follow on from with `/events?after=<seq>`; `{ "live": null, "lines": [], "seq": null }` when nothing runs |
| `GET /v1/spores/<name>/live?follow=true&level=<level>` | — | `200`, `application/x-ndjson`: the running turn followed as data, a line per item of `watchLive` ([docs/library.md](docs/library.md#watchlive)) — where it stands, then each change, the answer by what was added, how each turn ended, and a `{ "seq" }` line every 10 seconds while a turn runs. Open it again after a drop: the first line is always the whole of where it stands |
| `GET /v1/spores/<name>` | — | `200`, what `show` returns |
| `GET /v1/spores` | — | `200 { "spores": [{ "name", "state", "turns" }] }`: the spores under `home` the caller reaches |
| `POST /v1/spores/<name>/annotate` | `{ "text" }`: a line of yours, 1 to 200 characters, or `null` to take it away | `200 { "seq" }`, or `{ "refused": "idle" }` while nothing runs |
| `POST /v1/spores/<name>/continue` | `{ "requestId"?, "replyTo"?, "from"? }` | `202 { "started", "inbox", "seq" }`: a turn goes on with what the last one left, `inbox` null when it was started for a message already there, `seq` the last event of the spore's log as the turn was started, to follow from; or `200 { "started": false, "refused" }`, `refused` being `running`, `nothing`, `question` or `finished` |
| `POST /v1/spores/<name>/stop` | `{ "replyTo"?, "requestId"? }`: whose queue the stop covers; the message whose turn it stops, and no other | `200 { "stopped", "pid", "marked" }`, or `{ "stopped": false, "pid": null, "refused"? }` |
| `POST /v1/spores/<name>/wrap` | `{ "wait"?, "requestId"? }`: `wait` as `"10m"`, none is now; `requestId` the message whose turn it wraps, and no other | `200`, the change or `{ "refused", … }`; with `requestId`, `refused` may be `unknown`, `aside`, `answered` or `waiting` (the message waits for the next turn, so the running one is not its own) |
| `POST /v1/spores/<name>/extend` | `{ "dimension", "amount" }`, as `"wall"`, `"30m"` | `200`, the change or `{ "refused", … }` |
| `POST /v1/spores/<name>/flush` | `{ "by" }`: who asked, as the record and the agent read it | `200 { "entryNo", "by", "open" }`, what `flush` returns: `open` is what was still open, which the agent is told; `409` while a turn runs (`SPORE_RUNNING`) or after one that crashed (`SPORE_CRASHED`) |
| `POST /v1/spores/<name>/approvals` | an approval's request ([§Asking a person to approve](#asking-a-person-to-approve)) | `201 { "approval", "until" }` |
| `GET /v1/spores/<name>/approvals` | — | `200 { "approvals": [record] }`, oldest first |
| `GET /v1/spores/<name>/approvals?open=true` | — | `200 { "approvals": [record] }`: those asked in a place you serve that still need you ([§Serving approvals yourself](#serving-approvals-yourself)) |
| `GET /v1/spores/<name>/approvals/<id>` | — | `200`, the approval's record, as `approvalsIn` has it |
| `POST /v1/spores/<name>/approvals/<id>/posted` | `{ "shown", "note"? }`: what you showed, buttons included, and your id for the message | `200 { "posted": true }` |
| `POST /v1/spores/<name>/approvals/<id>/refused` | `{ "reason" }`: why you cannot show it | `200 { "refused": true }` |
| `POST /v1/spores/<name>/approvals/<id>/answer` | `{ "choice", "person": { "id", "name" }, "inputs"? }` | `200 { "taken": true }`, or `{ "taken": false, "reason" }` with what to tell the person |
| `POST /v1/spores/<name>/approvals/<id>/settled` | `{ "outcome"?, "reason"?, "tell"?, "replaced"? }` | `200 { "settled", "told": true }` |
| `POST /v1/spores/<name>/deliveries` | `{ "delivery", "text"?, "payload"?, "attach"?, "hop"? }` ([below](#delivering-from-a-program)) | `202 { "delivery", "outcome", "started", "inbox" }`, `inbox` where the delivery is in the spore's inbox, or `null` while it is held |
| `POST /v1/spores/<name>/interactions/<id>/outcome` | the outcome of an interaction the spore asked for, sent by its handler ([docs/interactions.md](docs/interactions.md#service--spore-the-outcome)) | `200 { "inbox", "repeated" }` |

`text` is required and must not be blank. `after` is a whole number; `0` replays what retention
kept. A request body is at most 32 MiB.

### Sending and following a message

```bash
curl --unix-socket /run/spore/api.sock -H "Authorization: Bearer $T" \
  -H "traceparent: 00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01" \
  -d '{"text": "summarize today", "requestId": "job-41"}' \
  http://spore/v1/spores/support-eu/messages
# {"inbox":12,"started":true,"repeated":false,"seq":431}

curl --unix-socket /run/spore/api.sock -H "Authorization: Bearer $T" \
  "http://spore/v1/spores/support-eu/events?after=$LAST_SEQ"
```

1. Send the message under a `requestId`. Keep `inbox` from the answer.
2. Ask `GET …/messages/<inbox>?wait=<seconds>`: it answers once a turn has ended the message, with
   that turn — its `output` is the answer, its `ending` how it ended — and `read`, false when the
   turn failed before reading it. `turn: null` means the wait ran out: ask again.

To show the turn while it runs, open `GET …/live?follow=true` beside it. To read every event, open
`events` after the `seq` the send answered, and update it with each line.

A whole web chat on these routes — a server that relays the running turn to a page, delivers the
answers from the outbox and offers continue and stop — is in
[`packages/spore/examples/web-chat/`](packages/spore/examples/web-chat/), about two hundred lines
to read, and run by the API's tests.

If a connection drops, ask again: both routes answer from where the spore stands. Sending again
under the same `requestId` answers the first message's `inbox` with `repeated: true`, and starts
nothing if a turn has already read it.

### Delivering from a program

A message is a person speaking through your program. When your program hands a spore work of its
own instead — a document to analyse, a batch to check — deliver it:

```bash
curl --unix-socket /run/spore/api.sock -H "Authorization: Bearer $T" \
  -d '{"delivery": "upload-8812", "text": "Summarize this report.", "payload": {"file": "q3.pdf"}}' \
  http://spore/v1/spores/report-q3/deliveries
# {"delivery":"upload-8812","outcome":"started","started":true}
```

The spore reads it as the operator's own message: its `text`, with `payload` attached as
`payload.json` and the files of `attach` (as a message takes them) after it. It names no person, so
the answer goes to the spore's default reply-to. Who delivered it is the inbox's `api` column, for
the operator. `delivery` is your id for it, letters, digits, `.`, `_`, `:` and `-`: the same id
twice is delivered once (`"outcome": "already received"`). A delivery carries a text, a payload or a
file at least; an attached file may not be called `payload.json` beside a payload. Your
`traceparent` is the parent of the turn it starts; while spores are paused the answer is `503`.

`hop` is how many deliveries led to this one, a whole number from 0, kept in the inbox's `hop`
column. A program that delivers what spores send it — a turn's call to a source, say — reads the
hop that turn passed on (`{hop}` in the source's header,
[docs/operating.md](docs/operating.md#sources-sourcesjson)) and sends it back on what it delivers, so a chain of
spores waking each other stops where the program says.

A spore may hold a delivery before any turn reads it. When its definition names a program that
prepares deliveries from your caller (`prepare: [api:<caller>=<plugin>/<program>]`,
[docs/definition.md](docs/definition.md#prepare)), the delivery is held while it runs —
`"outcome": "held — prepared by <plugin>/<program>"` — and released with what it attached; the
program reads `payload.json` on its stdin, or nothing without one. When the spore keeps a router or
a triage cell for `api:<caller>`, it may keep the delivery waiting, at most your caller's `maxWait`
in `api.json` ([docs/operating.md](docs/operating.md#the-http-api-service)) —
`"outcome": "held — timed by <router>"`. `started` is then false: the turn starts on release.
spore releases a held delivery itself when its step ends; one whose release is refused then — every
turn slot taken — waits for a `spore tick` pass, and a host that runs none never releases it
([Who admits turns](#who-admits-turns)).

### Errors

An error is `{ "error": { "type", "message", "detail"? } }`.

| status | `type` |
|---|---|
| 400 | `API_BAD_REQUEST` (a body that is not a JSON object, a message without text, a malformed `attach` or `after`), and any other refusal from a verb, such as `LIMIT_UNKNOWN`, `LIMIT_AMOUNT`, `PLUGIN_NOT_ALLOWED`, `REQUEST_ID_INVALID` |
| 401 | `API_UNAUTHORIZED` |
| 404 | `NOT_A_WORKSPACE`, `API_NOT_FOUND`, `INTERACTION_UNKNOWN` |
| 403 | `APPROVAL_NOT_SERVED` |
| 409 | `INTERACTION_ANSWERED`, `INTERACTION_CLOSED`, `SPORE_RUNNING`, `SPORE_CRASHED`, `APPROVAL_STATE`, `APPROVAL_HOOKED` |
| 405 | `API_METHOD` |
| 413 | `API_TOO_LARGE` |
| 503 | `ADMISSION_FULL`, `PAUSED` |
| 500 | anything else; `API_FAILED` when the error carried no type |

An error after the event stream has started ends the stream without an error object.

### `traceparent`

A `traceparent` header on a request is the parent of the request's span, `spore.api.<route>`. A
message is sent with that span's context, so the turn it starts is in your trace
([Tracing](#tracing-across-the-boundary)). JSON responses carry the span's `traceparent` when
there is one: when tracing is exported, or when the request carried one. The NDJSON event stream
does not carry it.

---

## Events

The command's `--json`, the library's `watch` and `watchAll`, and the API's `events` route all hand
out the same event objects.
Every consumer outside the turn's process follows a turn through this event log, including one that renders
an answer as it streams.

### The envelope

Every event carries `v` (the schema version, `1`, exported as `EVENT_SCHEMA`), `seq`, `at`,
`runId`, `turnId` and `event`, with its payload's fields beside them. `EVENTS` lists every name.

- **`seq`** is the workspace's count, and only increases. Resume from the last `seq` you handled.
  Retention (`retain` in the definition) drops old runs' events, and `seq` is never reused, so a
  cursor older than what is kept gets what is left.
- **Fields are only added, and names never change meaning.** Ignore an event or a field you do not
  know.
- `PROMISED` lists names the schema reserves and nothing emits yet; none today.

### The event schema

A turn's events open with `turn_start` and close with `turn_end`; a turn that failed before its
agent started has only the second. All but `annotation` and `turn_end` are written by the agent's loop. `annotation` is written by an
embedder, from outside the turn. `turn_end` is written by the supervisor.

| event | payload |
|---|---|
| `turn_start` | `startedAt`: the turn's first event |
| `round` | `index` |
| `stream` | `kind`, `delta`. `kind` is the model library's delta type: `message` is the answer's text; other kinds carry other streamed parts. Lines are batched (up to 100 ms or 4096 characters per line), and their size is not a contract |
| `tool_start` | `name`, `args`, `callId`, and how the call is shown: `title`, `category`, `detail` ([ARCHITECTURE §Describing a call](ARCHITECTURE.md#describing-a-call)) |
| `tool_end` | `name`, `callId`, `durationMs`, `error`, `outcome`, `result` (its first 200 characters) — `outcome` is `ok`; `exit` with `exit`, a command that ran to its end and exited non-zero; `killed` with `killed` (`deadline` or `idle`); `signal` with `signal`; `spawn`; or `refused` |
| `tool_block` | `name`, `reason` |
| `heartbeat` | `phase` (`answer` or `tool`), `elapsedMs`, `tool` |
| `cells` | `cells`, each `{ precursor, started, ended, usd }`: how many cells of each precursor have started, how many have ended and what they have spent so far, as the turn's runner counts them; written while a call runs, when any of it changes |
| `cell_start` | `precursor`, `ws`: a cell of that precursor started in that directory, a path from where it was spawned, which is the spore's workspace unless the command changed directory. Written by the root while the call that spawned it runs or once it is over, so its `at` is when the root heard, up to a heartbeat late |
| `cell_end` | `precursor`, `ws`, `stopReason`, `answered`, `usd`: that cell's turn is over, how it ended, whether it left an answer (a wrapped answer its precursor discards is none) and what it spent. A cell killed before its worker could say so has no `cell_end` |
| `mohdel_idle` | `sinceMs`: the provider has said nothing for that long in a model call, reported every 30 s while it stays silent |
| `usage` | one model call of the loop's own: `model`, `input`, `output`, `thinking`, `cacheWrite`, `cacheRead`, `cost` (as the provider priced it, unsettled), `elapsedMs`, `maxInterFrameMs` (the provider's longest silence in the call), `idleEventCount` and `idleMaxMs` (its `mohdel_idle` reports) |
| `wrap` | `dimension`, the spend at that point, and for a stall `tool` and `because` |
| `unwrap` | `dimension`, `soft`, `hard`: the limit the turn was wrapping at was raised, and it carries on |
| `interject` | `round`: a message reached the running turn |
| `inbox_read` | `inboxTo`: how far the turn has read the inbox, at its start and whenever it reads more between rounds |
| `set_aside` | `inboxNo`: a message set aside by itself, which no turn will read; written by whoever set it aside, inside a turn's events when one runs and with no `runId` otherwise |
| `complete` | `output`, `usage`, `rounds`, `stopReason`, `cancelled`, `terminal`, and `because` for a `quiet` turn |
| `deliverables` | `files`, each `{ path, bytes, mtime, mime }`, and `more` |
| `recall` | `hits`, `scores`, or `failed` |
| `request_check` | `ms` and either `suggestion` or `failed`. The optional request cell ran before the worker's first round. Its suggestion is separate from the user's message. |
| `compaction_started` | `messages` to summarize, `kept` word for word, `estimated`, `sent`, `budget`: the summary is asked for, before the turn's first round |
| `compaction` | `summaryChars`, `firstKeptIndex` |
| `compaction_failed` | `why`, `estimated`, `sent`, `budget`: the history was over its bound and was not summarized |
| `estimate_drift` | `round`, `model`, `estimated`, `sent`: once a turn, the provider counted far more than the estimate |
| `empty_completion`, `recovery` | what the loop did about a bad or failed model answer |
| `schedule_refused` | `round`, `schedules` (each `{ path, why }`), `answered`: at the model's answer, files changed under `schedules/` this turn will not fire as written, a file not named `<name>.cmk` among them; `answered` false when the turn was told and went on, true when the answer went out anyway |
| `answer_check` | `round`, `check` (its name, `answer` for the spore's own), `by` (`program` or `cell`), `verdict` (`ok`, `tell` or `failed`), `tell` or `why`, `told`, `afterTelling`: the answer check read an answer that was about to end the turn. A cell whose precursor names a `check` has these in its own workspace. `told` true means the answer went back to the model and the turn went on, so text streamed for it is not the turn's answer: discard it, as `applyEvent` does. With `released: true` and `because`, the answer that had been sent back went out after all, since the turn could not finish correcting it |
| `inconsistent_reply` | `round`, `model`, `warning` (`inconsistentReply`), `detail` (the provider's finish as it came, such as `end_turn`): the provider ended a reply in a way that contradicts what it sent, such as a normal end on a reply carrying a tool call. Nothing of that reply is kept or run and the round is asked again, once, as the next round; its spend counts. Text streamed for it is not the turn's answer: discard it, as `applyEvent` does. A second such reply in a row ends the turn with `MODEL_REPLY_INCOMPLETE` |
| `annotation` | `text`: the embedder's line shown under the running turn's header, or `null` once taken away. Its `runId` is absent when it was written before the turn's first event |
| `turn_end` | `turnNo`, `stopReason`, `concluded`, `error`, `detail`, `rounds`, `ownUsd`, `treeUsd`, `workUnits`, `settled`, `inboxFrom`, `inboxTo` |

`tool_start` and `tool_end` carry the agent's arguments and the start of its results: paths,
queries, command lines. Filter them before sending them off the machine. A call's `title` and
`category` carry none of it beyond what its describing row captures — a source's name, for the
runtime's rows — and are what a chat relay shows; its `detail` is the path or the command line.

### `complete` and `turn_end`

Use `complete` to show an answer as soon as it exists. Use `turn_end` to bill, count, match a
sender's message, or close the turn.

| | `complete` | `turn_end` |
|---|---|---|
| written by | the agent | the supervisor |
| when | as the agent's loop ends, before the turn is final | in the same transaction that makes the turn final |
| carries | the answer, `output` | no answer; the final `stopReason`, `concluded`, `turnNo`, the inbox range |
| money | the loop's own `usage`: no cell's, and no call settled after it | `ownUsd` and `treeUsd` as settled; `settled` says whether a ledger counted them |
| how the turn ended | may differ from the record: a wall reached reads `cancelled` here and `hard:wall` in the record, and an agent killed after it is recorded by the runner | the record, and agrees with `readTurns` and the `turns` view |
| after a crash | can be in the log for a turn that is not final until the next runner starts | absent until the turn is final, on recovery if need be, with `settled` false |
| a turn that never started its agent | absent | present, with `error` (`START_FAILED`, `KILLED`, …) |

### `deliverables`

Written once per turn, before the turn is made final: what the turn hands back, the files it
wrote under the workspace's `data/out/` that are still there, newest first, each
`{path, bytes, mtime, mime}`. Nothing else the turn wrote is listed. At most 50 are listed;
`more` counts the rest. `path` is relative to the workspace. The same list is on the turn
record as `deliverables` and `deliverablesMore`.

### The turn record

Events are pruned with retention, and an event that fails to write is only logged. A finished
turn's facts are read from its **record**: `readTurns(ws)`, `turnOfMessage`, `watchAll`'s
`turn.record`, the `result` line of `spore send --json`. Its fields include `turnNo`, `turnId`,
`runId`, `startedAt`, `endedAt`, `stopReason`, `concluded`, `because`, `output` (the answer),
`error`, `detail`, `rounds`, `ownUsd`, `treeUsd`, `workUnits`, token counts, `inboxFrom`,
`inboxTo`, `settled`, `deliverables`, `deliverablesMore`, `model` and `traceparent`.

`stopReason` is `answer`, `question` (the agent called `ask`; `output` is the question), `quiet`
(nothing to say; `output` is null, `because` says why), `soft:<dimension>` (answered at a soft
limit), `hard:<dimension>` (stopped at a hard limit), `cancelled` or `error`
(`error` names it). `concluded` is true when the turn left an `output` or ended `quiet`. See the
[README §How a turn ends](packages/spore/README.md#how-a-turn-ends).

---

## Tracing across the boundary

A caller that is tracing hands its context with the message, and the turn joins its trace.

- **Library:** `send(ws, text, { traceparent })`, a W3C `traceparent` string.
  `formatTraceparent(span)` makes one from an OpenTelemetry span of yours. A malformed one is
  refused with `TRACEPARENT_INVALID`.
- **HTTP API:** a `traceparent` request header. The message carries the context of the API's own
  span, which is its child.
- **The command:** none.

The context is kept on the inbox entry, never shown to the agent. The runner's `spore.turn` span
takes as parent the first message it answers that carries one, and links the other traced messages
it answers. A turn that answers no traced message is a trace of its own. Below `spore.turn` come
the agent's `spore.dispatch`, each cell's, and each model call.

Spans are exported only when `OTEL_EXPORTER_OTLP_ENDPOINT` is set in the environment of the runner,
which is the `env` given to `send` (by default `process.env`); `OTEL_SERVICE_NAME` names the
service, `spore` unless set, for the runner, the agent and its cells alike. Without the endpoint
nothing is exported, and the context still passes through, so the agent is traced under your span
in your own exporter's view. Details:
[ARCHITECTURE §Tracing](ARCHITECTURE.md#tracing).

---

## Setting up models for your user

A spore runs on the model its definition names, through [`mohdel`](https://www.npmjs.com/package/mohdel).
To set up models for your user from your application, use these re-exports of mohdel's checks and
its `mo` command:

| export | what it does |
|---|---|
| `MO` | the path of the `mo` command spore is installed with, to run with `process.execPath` |
| `loadMohdelEnvironment()` | loads `~/.config/mohdel/environment`, where `mo onboard` writes keys. Call it before a reading |
| `providerReadiness(provider)` | async: `{ provider, credential, models, ready, fix }` |
| `modelsOf(provider)` | async: the catalog's models, or one provider's, each `{ model, type, tags, billing, priced }` |
| `modelReadiness(model)` | async: `{ model, inCatalog, priced, billing, credential, ready, fix }` |
| `upstream(provider)` | async: what the provider lists beyond the catalog, each `{ id, label, inputPrice, outputPrice }`, or `null` when mohdel cannot list it |
| `curate(provider, ids)` | async: adds those ids to the catalog, each `{ model, priced }`. Throws a plain `Error` naming why when it cannot |
| `mohdexRecommended({ tool, bar })` | async: the models that meet a bar at a tool, each `{ key, version }`. Throws when mohdex.dev cannot be reached or answers badly |
| `mohdexEntries(provider)` | async: the catalog entries mohdex.dev serves for a provider, by catalog key |
| `addFromMohdex(picked)` | async: writes each `{ key, entry }` to the catalog, all or none. Throws a plain `Error` naming the field when the catalog would reject one |
| `tagModel(model, tag)` | async: adds a tag to a catalog entry. Throws when the catalog does not hold the model |
| `PROVIDER_INFO` | what setup shows about each provider: `{ [provider]: { label, description, url, hint, free } }` |

```js
import { spawnSync } from 'node:child_process'
import { loadMohdelEnvironment, MO, modelReadiness, modelsOf, setDefaultModel } from '@rhizogrip/spore'

spawnSync(process.execPath, [MO, 'onboard', 'openrouter'], { stdio: 'inherit' })
loadMohdelEnvironment()

const choices = await modelsOf('openrouter')
const picked = choices[0].model
const ready = await modelReadiness(picked)
if (!ready.ready) throw new Error(`not ready: ${ready.fix}`)
setDefaultModel(picked)
```

`modelsOf` is the list to offer your user. Instead of `setDefaultModel`, a single spore takes the
model at `define({ ws, model })`. `fix` is the `mo` command that closes the first thing missing.
A model with `priced: false` runs, and its calls count as $0, so `cost` never stops
it: offer `fix` before relying on them. `modelFindings()` checks every model the host's spores name. mohdel's own
INTEGRATION.md, §Setting up your user, has the rest.

---

## Rules an integrator keeps

### One runner per workspace

Never start a turn yourself, and never add a row to the inbox by hand. Always go through `send`: it
decides whether to start a turn or deliver to the one running.
([PRINCIPLES 16](PRINCIPLES.md#16-every-message-lands-in-the-same-inbox),
[18](PRINCIPLES.md#18-each-rule-is-written-once))

### The workspace is the state

Keep nothing about a spore that the workspace already holds. What is running is `stateOf`, what was
said is the inbox, how a turn ended is its record. Your service keeps a cursor per spore and the
inbox positions of its own messages, and nothing else.
([PRINCIPLES 15](PRINCIPLES.md#15-the-folder-is-the-spore),
[17](PRINCIPLES.md#17-spore-watches-it-runs-no-central-service))

### A turn outlives its caller

`send` returns once the runner has started. Exiting, crashing or aborting a `watch` does not stop
the turn; `stop(ws)` does. spore never retries a refused `send` or a failed turn; retrying is up to
you.

### A follower that leaves

Closing an `events` stream, or ending a `watch`, detaches and nothing more: the turn goes on, and
any number of other followers still read it. spore keeps no list of who follows, so it never stops
a turn because a reader left.

A service that does want to stop a turn nobody reads any more calls `stop` with the `requestId` of
the message it followed. That stops the turn answering that message and no other: a stop that
arrives after its turn ended is refused `answered` and leaves alone whatever runs by then. It does
not tell two followers of the same message apart. If your service can hand a message's follow from
one worker to another, the worker that lost it must not stop the turn: check your own lease before
calling `stop`.

A running turn writes a `heartbeat` event every 10 seconds while it waits on the model or on a
tool, so a followed `events` stream is never silent for longer while a turn runs. The `events`
route sends its headers at once. If you relay the stream and filter events, relay the heartbeat or
write a line of your own in its place: a proxy or an HTTP client that sees nothing for its idle
time — often 300 seconds — closes the connection.

### Who admits turns

Two modes, set once for every spore of the user by `admission` in `config.json`
([docs/operating.md](docs/operating.md#configjson)):

- **spore admission** (`"admission": "spore"`, the default) — spore bounds how many of the user's
  turns run at once, `turns` of them (8 unless set), because nothing else does when many programs
  start turns — chat services, webhooks, `spore tick` — and none knows the others. It holds what it
  cannot start yet and releases it on a `spore tick` pass.
- **caller admission** (`"admission": "caller"`) — one program starts every turn on the host and
  decides itself how many run: a scheduler, a job queue. spore takes no slot and holds nothing for
  later: a turn starts now, or the program gets a refusal it can retry.

| | spore admission | caller admission |
|---|---|---|
| who bounds the turns running at once | spore, `turns` slots | your program |
| more turns than that | `ADMISSION_FULL` | never refused for that |
| a caller's or a hook's `maxWait` and `perHour`, a spore's `jobs.maxWait` | allowed | refused when the service, or the turn, starts |
| needs `spore tick` | for what it holds, schedules and dreams | for schedules and dreams only |
| fits | a machine where many programs start turns | one program starts every turn |

Left at spore admission behind a scheduler, the slots are a second gate under yours, which your
scheduler cannot see: past it `send`, `fork` and the API refuse `ADMISSION_FULL`, and a delivery
whose release finds every slot taken waits for a pass. Under caller admission your program owns the
bound on the machine: how many turns it admits must fit the host's memory and CPU
([ARCHITECTURE §What a turn holds](ARCHITECTURE.md#what-a-turn-holds)), and nothing in spore stops
it admitting more. `turns` is refused beside `"admission": "caller"`. A pause holds in both modes.

### Idempotency

Send every message that might be sent twice under a `requestId` (`--request-id`, `"requestId"`).
The inbox takes it once. A repeat returns the first message's `inbox` with `repeated: true`, and
starts nothing when a finished turn has already read it. A repeat of a message that was said and
never read starts a turn for it. `runBatch` does this for you, under `errand:<id>:<i>`.

### Refusals

Refusals are `SporeError`s. Branch on `err.type`, never on the message. These are the ones a
program driving spores meets most; every function's own list is in [docs/library.md](docs/library.md).

| `type` | from | meaning |
|---|---|---|
| `ADMISSION_FULL` | `send`, `fork` | every one of the user's turn slots is held. Nothing was said, unless the error's `detail` says the message is in the inbox (a running turn let go at that moment); the next turn reads it then. Never under caller admission ([Who admits turns](#who-admits-turns)). `retryable` |
| `PAUSED` | `send`, `fork` | `spore pause` is in force. Clears with `unpause` ([docs/operating.md](docs/operating.md#pausing-every-spore)) |
| `NOT_A_WORKSPACE` | the read verbs, the API | no spore by that name, or the caller does not reach it |
| `CONFIG_NO_HOME`, `CONFIG_BAD_NAME` | `workspaceFor` | a name with no `home` set; a name that is not one path segment |
| `PLUGIN_NOT_ALLOWED`, `PLUGIN_CHANGED` | `send` | the definition names a plugin the host has not allowed, or one that changed since it was |
| `MESSAGE_EMPTY` | `send` | no text and no file |
| `REQUEST_ID_INVALID`, `TRACEPARENT_INVALID` | `send` | a request id that is not a non-empty string; a malformed `traceparent` |
| `INBOX_UNWRITABLE` | `send` | the inbox could not be written |
| `DEFINITION_INVALID` | `show`, `log`, `grantOf`, `extend` | the spore's `spore.cmk` does not parse |
| `LIMIT_UNKNOWN`, `LIMIT_AMOUNT` | `extend`, `wrap` | not `rounds`, `cost` or `wall`; an amount or wait that does not read |
| `ANNOTATION_INVALID` | `annotate` | not a line of 1 to 200 characters, and not `null` |
| `MODEL_NOT_OFFERED` | `switchModel` | the definition does not offer that model |
| `FORK_REFUSED` | `fork` | the cut cannot be made ([docs/commands.md](docs/commands.md#forking-a-spore-spore-fork)) |
| `BATCH_USAGE` | `runBatch` | an errand without an `id` or messages, or a bad `atOnce` |
| `SQLITE_TOO_OLD` | `checkSqlite` | Node's SQLite is older than spore needs |

`retryable` is true on `ADMISSION_FULL` and `PAUSED`.

A turn that fails is not a thrown error. It is a record with `stopReason: 'error'`, `error`
naming why and `detail` saying it in a sentence, both also on its `turn_end` event, and its
message waits unread for the next turn. A turn stopped by a hard limit ends `hard:<dimension>`
([PRINCIPLES 12](PRINCIPLES.md#12-a-soft-limit-asks-to-wrap-up-a-hard-limit-stops)).

| `error` | the turn |
|---|---|
| `START_FAILED` | could not be started: its definition, its plugins, its grants or its agent process |
| `ROOT_REFUSED` | was asked to run as root |
| `DISK_FULL` | had no room to write its state |
| `CONTAIN_FAILED` | could not be confined |
| `KILLED` | had its agent killed by a signal |
| `AGENT_EXITED` | had its agent exit without recording the turn |
| `SUPERVISOR_DIED` | lost its runner, and was written down by the next one |
| `MODEL_REPLY_INCOMPLETE`, `MODEL_REPLY_INCONSISTENT` | was given a reply by the provider that could not be used, twice |
| `NOTHING_SAID` | ended with no answer and no call |
| a provider's or a refusal's own type | failed inside the loop: the error's `type` as it was thrown |

The list grows: a reader takes an `error` it does not know as a failure, and shows its `detail`.

`endingOf(record)` reads a record's ending for a surface, so none parses `stopReason`:
`{ kind, dimension, asked, said, partial, unfinished, error, detail }`. `asked` is true for a turn that wrapped up because its owner asked it to (`wrap`), which otherwise ends `soft` on `wall` as one that reached its limit does. `kind` is `answer`, `question`, `quiet`,
`soft`, `hard`, `cancelled` or `error`; `dimension` is the limit of a `soft` or `hard` ending;
`said` is whether the turn has an answer; `partial` is an answer that is not the finished one —
given at a soft limit, or left by a turn that was stopped; `unfinished` is a turn that continue
carries on: one that ended at a limit, was stopped or failed.
