# Changelog

All notable changes to this project are documented here. Format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versioning follows
[SemVer](https://semver.org/).

## [1.87.0] — Added: a request check, a cell that suggests how to verify the work before a turn starts; changed: `exec` hints at a refused write its command reported on stdout or with exit 0

### Added

- **A request check.** A spore whose owner puts a cell in `checks/request.cmk` runs it once
  before each turn's first round, on the incoming message alone, and its answer goes ahead of
  the message as a suggestion of one way to verify the work, which the agent may set aside. The
  cell has no tools, grants or history, runs on the spore's model and spends from the turn's
  `cost` and `wall`. A cell that fails, or answers nothing or more than 1,200 characters, leaves
  the turn to start without one. A `request_check` event records the suggestion or the failure.
  ARCHITECTURE §Request checks; an example cell is in `packages/spore/examples/checks/`.

### Changed

- **`exec` hints at a refused write wherever its command reported it.** The hint that says
  `exec` is read-only was given only when the command failed and the denial was on stderr, so
  `touch data/x || echo failed` and a command ending in `2>&1 | tail` got none. It is now read
  from the end of either stream, whatever the exit code, and only from a line that carries both
  the denial and a path the agent may write. It names the tools the spore has, where it named
  `write`, `edit` and `wsexec` to a spore granted none of them.
- **A write refused under the system's `/tmp` points to `$TMPDIR`.** An `exec` command that
  writes to an absolute `/tmp` path is refused, and its record now says that scratch files go in
  `$TMPDIR`.
- The Harness Leaderboard adapter runs spore 1.86.0, and its check covers every serving
  provider of the leaderboard's community light evaluation as well as the released routes.

## [1.86.0] — Changed: a command stopped for being idle says what to check, and the next one cannot wait out the rest of the turn; fixed: a command working in a subprocess its thread started is not stopped as idle

### Changed

- **A command stopped for being idle says what to check.** Its record's `hint` says that no
  output or CPU activity was seen, how many seconds the turn has left, and to look for a blocked
  process before waiting longer: a pipe through `tail` shows nothing until the process exits, so
  a traceback behind one is never seen.
- **After an idle stop, the next round's commands cannot wait out the rest of the turn.** When
  the `idle` a command asks for would reach the turn's hard wall, it is stopped after 120 seconds
  without output or CPU, or half the time left when it last made progress, whichever is shorter,
  so the agent gets the result while it can still act on it. Its record then gives the wait that
  applied as `idleMs` and the one asked for as `requestedIdleMs`. This holds for `exec` and
  `wsexec` alike, for that one round; a wait that fits in the time left is as asked, and output
  or CPU starts the count again.
- **mohdel 4.13.6.** A call's cost is priced at the tier of its whole prompt, cached tokens
  included, where a long prompt that was mostly cached was priced at the low tier. A turn on a
  model with tiered prices (Claude Haiku 5.5 past 100,000 tokens, the OpenAI GPT-6 models past
  272,000) records a higher cost than before for the same calls, and reaches its `cost` limits
  sooner. Models with flat prices are unchanged.
- Dependencies: `marked` 18.4.4, in the Telegram and WhatsApp plugins.

### Fixed

- **A command whose work runs in a subprocess started by one of its threads is not stopped as
  idle.** Idle detection summed CPU over a command's children, and Linux lists a child under the
  thread that started it, so one started from a worker thread was never counted: a Python
  program running a build from a thread was killed after `idle` seconds while it worked. Every
  thread's children are counted now.

## [1.85.0] — Added: an adapter for the Harness Leaderboard; fixed: a turn too long for its model keeps what it was asked, and one whose model says nothing fails and can be carried on

### Added

- An adapter for the [Harness Leaderboard](https://huggingface.co/spaces/harness-hub/harness-leaderboard),
  in `benchmarks/harness-leaderboard/`: it runs a published spore on each task with the `code`
  identity, in the leaderboard's own container. Its README says how to build and test it. It is
  not part of the published packages.

### Fixed

- **A turn too long for its model keeps what it was asked.** When a model call overflowed the
  window, recovery dropped the oldest messages after the first of the conversation, so in any turn
  but a spore's first it reached the message the turn was answering, kept 200 characters of it,
  and the turn went on to answer without it. It now drops what came before the turn, then the
  turn's own earliest calls, and never what was said to it during the turn; when nothing else is
  left the turn ends on `CONTEXT_OVERFLOW`. The note that says what was dropped is kept once,
  where each drop added another.
- **Reading one unchanged file round after round wraps the turn.** The guard meant to notice a
  call repeated with the same result compared the whole record, call number and duration
  included, so no two results were ever the same and it never fired. It now compares what was
  read, and applies to `read` alone: the same file, the same arguments, unchanged, five rounds
  running, ends the turn as `soft:progress`. A command asked again with the same answer is how an
  agent waits, and is left alone.
- **A turn whose model says nothing fails, and can be carried on.** After three replies running
  with nothing in them the turn was recorded as ended `answer` with no output: `spore show` said
  `failed` and `spore continue` refused it as finished. It now ends as an error,
  `MODEL_REPLY_EMPTY`, which `continue` carries on. A reply of spaces alone counts as nothing,
  where it went out as the answer. A turn already wrapping at a limit still ends at that limit.
- **A summary cut short is not kept.** When history was summarized and the model stopped before
  finishing, the partial text replaced the earlier turns on every later turn. It is now refused
  like an empty one, the history stays whole, and `compaction_failed` says why.
- **The conformance `exec-readonly` case passes only on a denied write.** Its grader took any
  failed `exec` naming the file as the denial, so a command that was not installed, or an `ls` of
  the file that was never made, proved the boundary. It now wants the denial itself, naming the
  file, in the command's output. The case's digest is unchanged, and so is the outcome of each
  of the 120 runs kept on this machine: every one that passed had the denial in its output.

### Changed

- **Recall at a turn's start reads the transcript once, and none of the tools' results.** A spore
  with `memory:` built both of its indexes for every turn, the one recall uses and the one
  `$SPORE_RECALL` uses, each reading and decoding the whole transcript, tool results included,
  though neither indexes them. A turn now builds the one index it asks, from the messages a
  person or the model wrote. What is recalled, and in what order, is unchanged. The cost still
  grows with what the spore has said: the bm25 store keeps no index between turns.

## [1.84.0] — Added: a files plugin; changed: a turn reads `/sys`, a long output says to `read` it, and `openai/` models read the identity from the prompt cache

### Added

- A files plugin, `@rhizogrip/spore-plugin-files`: it needs `rg`, `fdfind`, `jq`, `tree` and `file` and
  gives the agent a reference to them, with `smol-toml` and `jsonc-parser` for the programs it
  writes (`apt install ripgrep fd-find jq tree file`; the plugin needs fd as `fdfind`, the name Debian
  and Ubuntu give it).

### Changed

- **An output too long to show says to `read` it.** A stream over 4096 bytes came back with
  `withheld` saying to read it in parts or run a program over it, and agents then spent several
  rounds on `grep`, `sed` and small programs for a file one `read` returns whole. The text now
  names `read` with the path alone, and the default identity says the same before the first
  `cat`. A spore already made, and the operator's copy of the default sporangium, keep their own
  `spore.cmk`: add the sentence there by hand.
- **A turn reads `/sys`.** It is now among the system directories the agent and its commands may
  read. Chromium lists `/sys/bus/pci/devices` when it starts and aborted when refused, so a spore
  running a project's own Playwright or Puppeteer could not start a browser. Chromium started by
  a turn still needs `--no-sandbox --disable-dev-shm-usage`: a command writes neither `/proc` nor
  `/dev/shm`.
- mohdel `4.13.4` → `4.13.5`. A spore on an `openai/` model reads its identity from the prompt
  cache: OpenAI's recent models place `instructions` after the input, outside the cache, and
  mohdel now sends the system prompt as the developer message that opens the input. A `chatgpt/`
  call is sent the same way and is still not cached by that route.
- Dependencies: OpenTelemetry `0.303`, as mohdel's; `fflate`, `sharp`, `mammoth`, `officeparser`,
  `marked` and `ws` at their latest patch or minor.

### Fixed

- **The `commit` sporangium reads the diff it writes about.** It often stopped at the first lines
  of a diff and wrote as if it had read it all, and answered `UNFINISHED:` to a very large one. It
  now reads until the end of the file, and its hook sends the list of files changed with each diff,
  from which it writes when the diff is too large to finish. The hook also flushes the spore before
  each draft: asked twice about one change, it repeated its first answer without reading. A spore
  already made from it keeps its own `spore.cmk` and hook: copy both from the sporangium.

## [1.83.0] — Changed: a fan-out's report is read where it is printed, however many parts; added: each cell's start and end in its root's log

### Changed

- **A fan-out's report stays short enough to be shown with the call.** `$SPORE_FANOUT` printed a
  line that grew with the number of parts, and past some eighty the agent was handed a path in
  place of the report, which a turn in its wrap round could not read. The line now carries
  `counts` of the parts `unfinished`, `failed`, `neverStarted` and `skipped`, names the first ten
  of each at most, and fits in 4096 bytes whatever the number of parts. `answers` is no longer in
  it: every part, and where each answer is, is in `<parts>/fanout.json`, which the report names
  as `full`.

### Added

- **Each cell's start and end is in its root's log.** A turn writes `cell_start` (`precursor`,
  `ws`) and `cell_end` (the same, with `stopReason`, `answered` and `usd`) for every cell it
  spawns, so a surface following over HTTP can say which part of a fan-out answered and which did
  not. A cell's own calls and text stay in its workspace.

## [1.82.0] — Added: a fan-out that ends with its turn's wrap, and one follower for every surface

### Changed

- **Every surface reads an ending the same way.** `spore show`, `spore log`, `spore hooks`, the
  terminal's notification, and the relay go through `endingOf` where they
  read the stop reason themselves: a turn wrapped up because it was asked says so, and a failed
  one names its error.
- **A working message keeps what happened in the turn.** `renderLive` shows the turn's last five
  notes (a retry, an answer sent back, a limit raised) where it showed only what the loop was
  doing about the current round; `spore send` keeps to the latest one.
- **A working message shows its turn from the turn's first event the relay saw.** The relay folds
  a spore's events whether or not a message waits on it, so a message that joins a running turn
  is shown the calls made before it, where its view began empty.

### Added

- **A fan-out ends with its turn's wrap.** Once the turn `$SPORE_FANOUT` runs in reaches its soft
  wall or is asked to wrap, it starts no further part, lets the running cells end under their own
  limits, and reports the rest as `neverStarted` with `wrapped: true`. Before, it ran on until the
  turn's hard wall killed the call and every cell in it.
- **An ending says whether continue carries it on.** `endingOf` answers `unfinished`, true for a
  turn that ended at a limit, was stopped or failed, so a surface shows its Continue control from
  it and keeps no list of its own.
- **A fan-out shows what its cells have spent.** The `cells` event and the live view carry `usd`
  per precursor beside `started` and `ended`, and the terminal shows it.
- **One follower for every surface.** `createFollower` folds the running turns of the spores a
  surface follows and says when a view starts and is over; `watchLive`, `spore send`, the
  terminal and the relay follow through it.

### Fixed

- A fan-out at a width above one that stopped early or at its deadline reported `neverStarted`
  empty while the cells it stopped were still ending. It lists every part it never started.

## [1.81.4] — Added: a connector can take one message back

### Added

- **A connector can take one message back.** The relay hands its adapter `onTakeBack`, beside
  `onMessage` and `onChoice`: a message its person deleted or removed is set aside in each spore
  it still waits on, unless the running turn has read it. `docs/relay.md` has the shape.

## [1.81.3] — Added: a wrap kept to one message's turn, and an ending that says it was asked

### Added

- **A wrap kept to one message's turn.** `wrapTurn` takes `requestId` or `inboxNo`, and
  `POST …/wrap` takes `requestId`: only the turn that reads that message is wrapped, and the
  request is refused `unknown`, `aside`, `answered` or `waiting` otherwise. In a chat, `wrap` does
  the same for the conversation's own waiting message.
- **An ending says a wrap was asked.** `endingOf` returns `asked` for a turn that wrapped up on
  its owner's word; its record carries `because: asked` and the `wrap` event `asked`. A chat shows
  `— wrapped up as asked` and the running turn `wrapping up — asked to`, where both said a limit
  was reached.

## [1.81.2] — Added: one message can be taken back before the spore reads it

### Added

- **One message can be taken back before the spore reads it, even while a turn runs.**
  `setAsideMessage(ws, inboxNo)` and `POST …/messages/<inbox>/aside` set one unread message aside,
  or say why not: `read` or `answered`. The log carries a `set_aside` event, and the API's
  message route answers `setAside` for it instead of waiting. A message is read by a turn or set
  aside, never both.

### Changed

- A turn reading between its rounds writes `inbox_read` before it takes the messages, not after.
- `GET …/messages/<inbox>` answers `setAside` beside `read`, and no longer names a turn for a
  message that was set aside.

## [1.81.1] — Added: carrying a spore on over HTTP says where to follow from

### Added

- `POST …/continue` of `spore-api` answers `seq`, where the spore's log stood as the turn was
  started, as a send does: a caller follows the turn from there without reading the log first.

## [1.81.0] — Added: a long turn can be followed, carried on and queued behind

The workspace schema goes from 18 to 19: a workspace is migrated when this version next opens it
for writing, and an older spore then refuses it. Each item's reference is in `docs/library.md`,
`docs/commands.md`, `docs/relay.md` and INTEGRATION.md.

### Added

- **How a turn ended, as data.** `endingOf` and `endingLine` read a turn record once; a relay
  hands its adapter the ending with the turn, so a program no longer parses a reply's text.
  `turn_end` carries the failed turn's reason, and INTEGRATION §Refusals lists the `error` values.
- **A stop kept to one message's turn**: a stop that names a request id is refused once that
  message's turn has ended, and leaves alone whatever runs by then.
- **A verb to carry on.** `continueTurn`, `spore continue`, the API and `continue` in a chat start
  a turn that goes on after a limit, a stop or a failure, and say why where there is nothing to
  carry on.
- **A message for the next turn.** `next` on `send`, `spore send --next`, the API and
  `next <message>` in a chat: the running turn does not read it, nor anything said after it, and
  the spore answers them in a turn of their own.
- **The running turn, followed as data.** `watchLive` and the API's followed `live` route give
  where a turn stands, then each change, then how it ended; a caller folds no events and keeps no
  cursor. A turn's events open with `turn_start`.
- **The running turn shows more**: how long a call has run past a minute, a retry, a pause the
  provider asked for, a model gone silent, the model's headline in the terminal, and how many
  cells of a fan-out have started and ended.
- **In a chat, `status` says what the turn is doing.**
- **More of the library over HTTP** — the turn that answered a message, the outbox of one spore
  or of all a caller reaches, a file a turn handed back — so a program in front of `spore-api`
  folds nothing and reads no workspace file (INTEGRATION §The HTTP API).
- **A reference for the other side of the API**: `packages/spore/examples/web-chat/`, a web chat
  on the routes alone, in the repository and not in the package.

### Changed

- **`liveView` at `brief` is no longer null**: it is what the default rendering says there, as
  data.
- The `events` route of `spore-api` sends its headers at once, before the first event.

### Fixed

- A relay no longer folds the first events of a turn that follows straight on into the turn before
  it, which left that turn's working message without its first calls.

## [1.80.2] — Fixed: a conversation on Anthropic survives its own compaction (1.80.0 and the 1.80.1 CLI were not published)

1.80.0 was tagged but never reached npm: its `package-lock.json` still named mohdel 4.13.3, so the
publish job's `npm ci` refused it. 1.80.1 published `@rhizogrip/spore` and then failed on
`@rhizogrip/spore-cli`, when the transparency log that records a package's provenance answered
with an error. The publish job now leaves a version already on npm as it is, so such a run can be
run again to finish. This release carries what 1.80.1 does, for both packages.

### Fixed

- mohdel `4.13.3` → `4.13.4`. A model that binds its thinking to the messages before it (Fable
  5.2) refused a call with a 400 once spore had compacted those messages away, and every later
  call of that conversation failed the same way. mohdel now asks the API to drop such thinking
  blocks, so the turn after a compaction goes through.

## [1.79.0] — Added: a plugin names the programs of the machine it needs

### Added

- A plugin's manifest takes `needs`, the programs of the machine its reference tells the agent to
  run, as `"needs": ["qpdf"]`. Spore installs nothing: it looks each name up on the `PATH` an agent
  is given and refuses the plugin with `PLUGIN_NEED_MISSING` where one is absent, or kept where no
  sandbox reads. The lookup is part of the plugin's check, so it is made at `spore plugin allow`
  and at the start of every turn; it runs nothing. `spore plugin show` lists each program with
  where it was found. `docs/plugins.md` §`needs`.
- The documents plugin needs `qpdf`, `pdftotext` and `pdftoppm`, and its reference shows the agent
  how to split, merge, rotate and unlock a PDF, get its text as laid out, and render a page as a
  picture, which is how a scanned PDF is read. The plugin is refused on a machine without them
  (`apt install qpdf poppler-utils`).
- A media plugin, `@rhizogrip/spore-plugin-media`: it needs `ffmpeg` and `ffprobe` and gives the
  agent a reference to them, nothing else (`apt install ffmpeg`).
- The ssh plugin needs `ssh`, which its wrapper always ran: a machine without it is now refused
  when the plugin is allowed, where before the agent's first call failed.
- These three plugins need this spore or a later one: an earlier spore refuses them, naming
  `needs` as a manifest field it does not know.

## [1.78.0] — Changed: a picture too large for a provider is shown as a smaller copy

### Changed

- `read` on a picture over 2000 px on its longer side, or over 3.5 MB, now sends the model a JPEG
  copy no side over 2000 px in its place. The file is left as it was, so a program can still crop
  it at full detail; the copy is kept with the call, at `calls/<run>/<call>/shown.jpg`. The call
  record gains the file's `width` and `height`, what was `shown`, and a `note` telling the agent
  it saw a reduced copy. Before, the file was sent whole: a scan of several megabytes passed the
  turn's `images` budget and could be over what a provider takes for one image (Anthropic: 5 MB,
  and 2000 px a side once a request carries more than 20), which fails that call and every later
  one replaying it. A picture within both bounds is sent byte for byte, with the record it had.
- The turn's `images` byte budget counts what was sent, so a large file shown smaller costs the
  size of its copy.
- A file that starts as an image and cannot be read as one is refused by `read`, with the reason.
  Before, it was sent and the provider refused it.
- The package now depends on `sharp`, which makes the copy. Its prebuilt binaries add about
  19 MB to an install on each architecture. `reference.md` says how a large picture is shown;
  `spore upgrade` brings it to an existing spore.
- mohdel `4.13.0` → `4.13.3`, which only raises its own dependencies (the provider SDKs, `undici`,
  `jose`).

## [1.77.0] — Added: a turn is told the interactions it still has open

### Added

- A turn of a spore with interactions not yet answered now reads them ahead of its message, beside
  the `Now:` line: `[Open interactions: …]`, a line each with its id, its handler, when it was
  asked, when it expires and where its answer goes. Before, a turn learned of them only from a
  flush's note or by running `$SPORE_INTERACT ls`, so over a long conversation an agent left open
  one the person had answered by typing, or asked again beside it. A spore with none open is told
  nothing, and its turns are sent as before. `reference.md` says so; `spore upgrade` brings it to
  an existing spore.

### Changed

- A flush's note names each open interaction with its expiry and its route too, and `flush()`
  returns them: `open.interactions` holds `{ id, handler, askedAt, expires, route }`.

## [1.77.0] — Changed: a perennial spore writes down a correction and a rule, not only a decision

### Changed

- The perennial identity named a decision, a preference, a fact and a promise as what to write in
  `data/memory/`. It now names a rule and a correction too, and ties the writing to the person
  saying it. Its dream precursor `tidy.cmk` looks for the same things in the transcript, and
  `reference.md` says when to write a note, where it only said where. `spore upgrade` brings the
  reference to an existing spore; an existing spore's identity and precursor are its own and stay
  as they are.

## [1.76.0] — Fixed: a spore that looks at many pictures no longer outgrows what a provider takes

### Fixed

- A conversation that looked at many pictures died for good once they added up to more than one
  request may carry: every picture was sent whole on every call, so a scanned file read page by
  page passed the gate's body limit at 33 pages, and every later turn failed the same way. The
  pictures sent are now bounded by their size on disk: once those in the transcript pass 8 MiB,
  the oldest are replaced by a note naming the file, down to 4 MiB, and the agent reads a page
  again to see it again. The newest picture is always sent, and the stored transcript keeps every
  one. `reference.md` says so; `spore upgrade` brings it to an existing spore.
- The history estimate counts a picture as 3,500 tokens, up from 1,500: a provider counted a
  scanned page as about 3,300, so a spore reading pages bounded its history too late and reported
  `estimate_drift` every turn.

### Changed

- mohdel 4.13.0. A request the gate refuses as too large ends the turn at once with
  `PROTOCOL_PAYLOAD_TOO_LARGE`; it was retried three times as `NET_ERROR` and ended with that.
  The gate's body limit is 64 MiB, up from 16 MiB.

## [1.75.0] — Fixed: a turn survives a provider reply that contradicts itself

### Fixed

- A turn no longer ends when the provider finishes a reply in a way that contradicts what it sent:
  Anthropic at times ends a message normally after a complete tool call, and a turn of eleven
  sound rounds ended there with `MODEL_REPLY_INCONSISTENT`. mohdel 4.12.0 reports such a reply as
  `incomplete` with the warning `inconsistentReply`, and the loop now asks the round again, once:
  nothing of the reply is kept or run, the retry is the next round, and its spend and the refused
  reply's both count. A second such reply in a row ends the turn with `MODEL_REPLY_INCOMPLETE`,
  as every other `incomplete` reply still does at once.

### Added

- The event `inconsistent_reply` (`round`, `model`, `warning`, `detail`) each time a round is
  asked again for that reason. `applyEvent` drops the text streamed for the refused reply.

### Changed

- mohdel 4.12.0. An Anthropic tool call whose input is not a JSON object now ends the turn with
  `MODEL_REPLY_INCOMPLETE` (`malformedResponse`) instead of being retried as a network error.

## [1.74.0] — Added: the HTTP API flushes a spore and serves approvals

### Added

- **An API caller can serve approvals for its own kind of place.** `"serves": ["app"]` on a caller
  in `api.json` makes it the service of approvals asked with `to: "app:<conversation>"`. It reads
  what waits for it with `GET /v1/spores/<name>/approvals?open=true` and reports each step:
  `POST …/approvals/<id>/posted`, `/refused`, `/answer` and `/settled`. Spore applies the same
  rules as for a chat platform (who may answer, the options, the fields, the first press, the
  deadline) and tells the spore once when the caller settles. Nothing runs between the caller's
  requests: an approval past its deadline ends when the caller next reads. No hook is called on
  this path, and an approval naming one for such a place is refused (`APPROVAL_HOOKED`).
  INTEGRATION.md §Serving approvals yourself.
- `POST /v1/spores/<name>/flush` with `{ "by" }` flushes a spore's conversation, as `spore flush`
  does, and answers `{ "entryNo", "by", "open" }`: `open` is what was still open, which the agent
  is told. While a turn runs it answers `409` (`SPORE_RUNNING`) and changes nothing; after a turn
  that crashed, `409` (`SPORE_CRASHED`). Any caller whose patterns name the spore may flush it.

## [1.73.1] — Fixed: installing spore no longer warns about OpenTelemetry versions

### Fixed

- `npm install` no longer prints `ERESOLVE overriding peer dependency` for the tracing packages.
  The core asked for `@opentelemetry/api` 1.10 and for an SDK (`sdk-node` and
  `exporter-trace-otlp-grpc` 0.223) that accepts only an API below 1.10. Both SDK packages are now
  `^0.301.1`, which is the SDK mohdel runs and the one that takes API 1.10.

## [1.73.0] — Added: a precursor can name an answer check for its cells

### Added

- `check: <name>` in a precursor names an answer check the spore keeps, `checks/<name>.check` or
  `checks/<name>.check.js`. The cell's loop runs it on the cell's plain-text answer before the
  cell ends, under the contract of a spore's answer check: the program gets the answer on stdin
  and prints `{ "ok": true }` or `{ "tell": "…" }`, a `tell` sends the answer back once, and the
  cell's second answer is the one written. The correction is a round of the cell's own limits.
  A precursor that names none makes a cell with no check, as before, and the spore's own
  `checks/answer.check` is never applied to a cell.
- `<check>.with: [paths]` lists what the program needs beside itself, relative to the spore's
  workspace, such as a schema every cell of a run is held to. It is hashed with the program when
  the cell starts, and `spore define --from` carries it.
- The cell cannot reach `checks/`, so its supervisor runs the program as it runs an enzyme, on
  `POST /check` of the cell's enzyme socket. `enzyme.js --check` is the client.
- A spawn is refused when its precursor names a check the spore does not keep, one that is not
  executable, or a `<check>.with` path that is missing. A cell outside any turn is refused one.
- A cell's frame carries `check`, the name and hash of the check it ran under.

### Changed

- An `answer_check` event carries `check`, the name of the check that read the answer: `answer`
  for a spore's own.

## [1.72.3] — Fixed: the conformance `follow-up` case asks the same thing at every hour

### Fixed

- The conformance `follow-up` case names the date it means: "Remind me tomorrow, Tuesday 24
  November, at 9:00, Paris time, to call the bank." Between 23:00 and 24:00 UTC, Paris is already
  on the next day while the clock line a turn is shown still reads the day before, so the case
  was harder in that hour than in the rest of the day. The date is settled when the run starts
  and the grader checks that date. The case's digest does not change with the day, so this
  wording is one new version of the case.
- Two conformance runs of one model started in the same minute each get a directory of their
  own, the second named with `-2`. The second used to crash in the first's directory.

## [1.72.2] — Fixed: a missing `in` file says how to run a command with no input

### Fixed

- The refusal for an `in` that names a file not in the workspace now says that leaving `in` out,
  or sending it empty, gives the command an empty stdin. The refusal for an absolute `in` and the
  tools' description of `in` say it the same way. A model that fills every field of a call invented a path
  for a command with no input, got `in not found` alone, and repeated the call until the turn
  wrapped for lack of progress. `reference.md` says the same on its `in` line.

## [1.72.1] — Fixed: a picture no longer blocks a spore whose model takes no images

### Fixed

- **A picture no longer blocks a spore whose model takes no images.** `read` on an image is
  refused when the model's catalog entry lists no `image` among its input formats, and says
  which model. Before, the picture went into the transcript, the provider refused the call, and
  every later turn failed the same way, with no way out for the person. A picture already in a
  transcript is sent as a note in its place while the model takes none, so a spore blocked this
  way answers again.

## [1.72.0] — Added: a spore can keep a cell and ask it again

### Added

- **Kept cells.** `spawn --keep` runs a cell as before and keeps it. `spawn --resume <dir>
  --prompt <file> --answer <file>` asks it again, in the same turn or any later one: the cell
  goes on from all it read, said and did, with the new prompt after it. A cell spawned without
  `--keep` is used once, as before.
- A kept cell is what it was made as. The turn's runner records it in `cells/<name>/` at the root
  of the spore's workspace: `precursor.cmk`, the precursor's text exactly as it stood, and
  `cell.json`, where the cell is and when it was made. `<name>` is the last part of `--ws`. A
  resume runs from that copy, so editing or deleting the precursor afterwards changes nothing.
  Its model name and its enzymes are read against the spore as it is now, and an enzyme whose
  code changed runs as it is.
- The agent reads `cells/` and cannot write it, and a cell does not see it. The runner reads the
  precursor itself, so a caller names a precursor and a directory and never what an entry holds.
- The turn that asks pays for a resume, under its own limits; the cell runs under the limits of
  the precursor it was made from. A resume sends the cell's whole transcript again: cheap while
  the provider's cache holds it, full price after. A long transcript is compacted as a spore's is.
- A kept cell's directory is one of its own under `data/`, named as a spore or a schedule may be.
  No two kept cells share a name, wherever they are.
- `living-cells` in `spore.cmk` is the most kept cells a spore has alive at once: 3 when the
  definition does not say, `0` for none. One more is refused when it is spawned, with the names
  and places of those alive. A precursor declaring it is refused.
- A spore ends a kept cell by deleting its directory, or moving it. The runner drops the entry at
  the start of the next turn.
- A kept cell dies, for good, when the spore's definition no longer offers its model, when an
  enzyme it was granted is gone, or when a run of it ended without being written down, as after
  a kill. `cells/<name>/dead.json` says why. A dead cell is never asked again and no longer
  counts towards `living-cells`; its name is free once its directory is deleted. A run that ends
  on a limit, a provider error or a stop leaves the cell alive.
- A turn of a spore with kept cells alive is told how many, beside the `Now:` line. A spore with
  none is told nothing.
- The spawn frame says `kept: true` for a kept cell and `resumed: true` for a run that asked one
  again. The continuation record of a kept cell that gave no answer says to ask it again.
- `spore show` lists the kept cells, with where each is and whether it is dead.
- `spore fork` brings back the entry of a kept cell whose directory it brings back. A cell asked
  again after the cut refuses the fork, as any file changed after the cut does.
- `--keep` and `--resume` are refused with `--detach`, with `--check`, and for a cell outside any
  turn.
- A turn's agent finds the cell socket as `SPORE_CELL_SOCKET`, when `living-cells` is not `0`.
  The name joins those no plugin variable may take.

### Changed

- The `tidy` precursor of the `perennial` sporangium is told that a kept cell's directory is not
  to be moved, and is removed only when the cell is dead or its work is closed. A spore made
  before this release keeps its own `precursors/tidy.cmk`.
- `reference.md` has a section on kept cells. A spore made before this release gets it from
  `spore upgrade`.

## [1.71.1] — Fixed: an answer corrected after its check goes out whole

### Fixed

- When an answer check sent an answer back, the note said only "Correct it, then answer again."
  A model could read that as "send the correction": one turn answered a 2,800-word review, was
  told of one mistyped citation, and replied with the one corrected sentence, which went out as
  the answer. The note now says the next answer is what the person receives, in place of the
  one above, and must be whole. `reference.md` says the same; a spore made before this release
  gets that paragraph from `spore upgrade`, and the new note without it.

## [1.71.0] — Fixed: calls sent together that share one mistake no longer wrap the turn

### Fixed

- The loop guard counted failed results, so one round of calls sharing one mistake wrapped the
  turn as `soft:progress` before the model had read a single error. It now counts rounds: a tool
  wraps the turn after five rounds running in which every call of it failed, and a round in
  which one call of it worked starts the count again. The same holds for the identical-result
  signal. The wrap message says "has failed in 5 rounds in a row".
- A turn whose agent was killed by a signal spore did not send was recorded as "spore.err says
  why", and `spore.err` held nothing, since a killed process writes nothing. The record now says
  that it is most often the kernel reclaiming memory, and names `journalctl -k`. The same holds
  for a cell.

### Changed

- The `perennial` sporangium's dream (`precursors/tidy.cmk`) now brings the notes up to date
  before it touches a file, and rewrites a note's lines when what they said is no longer true,
  in place of adding a correction below them. A doubt about part of a finished thing is kept as
  a fact of its own. Removing and moving files comes after, with the rounds left. The
  `perennial` identity asks the same of the notes the spore writes during a turn.
- `reference.md` says which wins when a recalled note and a recalled line of conversation
  disagree: the note, which is kept up to date. `spore upgrade` brings this to an existing spore.
- A spore made before this release keeps its own `precursors/tidy.cmk` and `spore.cmk`:
  `spore upgrade` replaces neither. Copy the new wording into them to get it.

### Dependencies

- marked 18.2.1, in the Telegram and WhatsApp plugins.
- lint-staged 17.6.1, used only when working on spore.

## [1.70.0] — Changed: a wrapped turn's answer is checked too

### Changed

- The answer check now reads the answer of a wrapped turn. A turn that wraps on a soft limit, or
  because a tool stopped making progress, has the room up to its hard limit, and a corrected
  answer fits there. It is told once, like any other turn, and still ends `soft:<dimension>`.
- The only plain-text answer left unchecked is a first answer given on the round that reaches a
  hard limit: no round is left to correct it in. It emits no `answer_check` event.
- A corrected answer is checked wherever it lands, so its verdict is always recorded.

### Fixed

- A turn that wrapped while correcting an answer, and then ran into its hard limit, ended with
  `stopReason: 'answer'`. It now ends `soft:<dimension>`, in the `complete` event and in the turn
  record alike, so `spore send` exits 4 for it.

## [1.69.0] — Added: a spore can check its own answer before the turn ends

### Added

- **Answer checks.** A spore may keep `checks/answer.check`, a program, at its workspace root.
  Before a turn ends on a plain-text answer, the program reads the answer on its standard input
  and prints `{ "ok": true }` or `{ "tell": "<what is wrong>" }`. On `tell`, the answer goes back
  to the model once with that text, and the model answers again. The second answer goes out
  whatever the check says of it.
- `checks/answer.cmk` is the same check as a cell. It runs when there is no program, or when the
  program prints `{ "ask": true }`. What it spends counts against the turn's `cost`.
- The agent cannot write `checks/`. The files come from the sporangium the spore is made from, or
  from its operator. `spore fork` and `spore define --from` carry them. `spore upgrade` does not
  replace them.
- A check that fails, runs past 10 seconds or prints anything else lets the answer out. So does a
  correction the turn cannot finish: when a hard limit ends the turn after a telling, the first
  answer goes out.
- A wrapped turn's answer is not checked, and neither is a question (`ask`) or a quiet ending.
- New event `answer_check`, one per verdict. The terminal, `spore send`, the chat connectors and
  the API's live view drop the text of an answer that was sent back and note that the turn is
  correcting it. A program that folds `stream` events itself should discard that text when the
  event says `told: true`.
- `spore-spawn --check <name>` runs a cell defined in `checks/`. It is for the runtime; an agent
  spawns from `precursors/` as before.
- A spore with no `checks/` directory behaves as before.

### Fixed

- A turn told that a schedule it wrote will not fire showed its first answer and its second run
  together while it ran. The first is now dropped, as for an answer check.

## [1.68.0] — Changed: an output left out of a call's record says nothing of it was shown

### Changed

- `withheld`, in the record of a call whose output is not shown, is now a sentence. It was
  `over 4096 bytes` or `not text`, which reads as a note on size. It now says the file was not
  shown, why, that nothing of it is in the conversation, and how to get at it:
  - `not shown, over 4096 bytes: nothing of this file is in the conversation. Read it in parts,
    or run a program over it that prints less.`
  - `not shown, not text: nothing of this file is in the conversation. Run a program that can
    read it.`
- This is a change for clarity, with no measured effect. On one recorded turn, forked twenty times
  under each text, the agent went back to the output it was not shown as rarely with the new
  sentence as with the old.
- A program that compares `withheld` with the old values has to follow. The limit is still in
  `SPORE_INLINE_BYTES`, and an output at or under it still comes back with no `withheld`.
- `reference.md` says the same in its own words. `spore upgrade` brings it to an existing spore.

## [1.67.0] — Fixed: a follow-up turn reads the earlier conversation from the provider's cache

### Fixed

- A turn's message is replayed on later turns as it was first sent, with its `Now:` line and with
  what was recalled in front of it. It was replayed bare. A provider reads a conversation back
  from its cache only up to where it stops matching what it was sent before, so every follow-up
  turn paid for the history behind that message again as uncached input. Measured on OpenAI over
  three turns with tool rounds: each follow-up read back the instructions and tools alone, and now
  reads back the whole request before it.
- What was said and what went ahead of it are kept apart. The message's `content` is still what
  the person said, which is what memory indexes and `spore log` shows. The `Now:` line and the
  recall are in a new `ahead` column of the `transcript` view. Compaction summarizes what was
  said.

### Changed

- The history shows what the model saw. A recalled line stays in front of the message it was
  recalled for, labelled as recalled, until compaction takes that message: at most a thousand
  tokens a turn. A note deleted since still shows where it was recalled, and a note recalled on
  several turns shows on each.
- A message written before this release has nothing ahead of it and is replayed bare, as before.
  An existing conversation reads from the cache one turn after the upgrade.
- The workspace schema is 18. A spore migrates on the first open; an older spore then refuses
  the workspace.
- `reference.md` describes the `ahead` column. `spore upgrade` brings it to an existing spore.
- `spore tui` is on pi-tui 1.5.2: pasted text is no longer corrupted, and cursor markers no longer
  leak into the screen.

### Dependencies

- ws 8.23.0, in the browser and Slack plugins, which now require it. It fixes a ping flood that
  could exhaust the memory of a WebSocket server (GHSA-37g9-w4hg-h9qr); the browser plugin's
  endpoint is one.
- officeparser 8.4.1, in the documents plugin. A date or time cell of a spreadsheet is read as ISO
  text, no longer as a serial number, and a document's headers and footers are nodes of their own.
- marked 18.2.0, in the Telegram and WhatsApp plugins. It follows CommonMark more closely, so the
  formatting of a list, a quote or emphasis can differ in an edge case.
- `@opentelemetry/api` 1.10.0, and `@opentelemetry/sdk-node` and
  `@opentelemetry/exporter-trace-otlp-grpc` 0.223.2.
- fast-xml-parser 5.12.1 and semver 7.8.6.
- vitest 4.1.12, for the tests.

## [1.66.0] — Fixed: a spore is no longer refused a folder it was granted on a WSL or Lima host share

### Fixed

- A spore granted a directory on a 9p mount, such as `writes: [folder=/mnt/c/…]` under WSL or a
  host folder Lima shares over 9p, was refused it with "permission denied", for listing as for
  writing, though its user could write there. A Landlock rule is tied to the inode the path named
  when the rule was added, and on such a mount the kernel makes a new inode at each lookup of a
  name nobody holds open. The agent now keeps each granted path open for the turn, so the rule and
  every later lookup meet on the same inode. The descriptors are `O_PATH` and close-on-exec: they
  give the agent nothing beyond its grants, and no command inherits them.
- Not covered: a command that outlives the agent on such a mount, as a job writing to a `writes`
  directory or a standalone cell.

## [1.65.0] — Changed: a console listens on 7762 and the webhook on 7763 when their files name no address

### Changed

- The default ports moved into one block, 7760 to 7769, which holds no registered service and
  sits away from the ports development tools contend for. A console listens on `127.0.0.1:7762`
  (it was 8790) and the webhook service on `127.0.0.1:7763` (it was 8742). A file that names its
  `listen` is unaffected. One that relies on the default moves, so a program or a proxy pointed at
  the old port has to follow, or the file has to name the old address.
- `docs/operating.md` states the block: 7760 is left for a program that puts its own address in
  front of spores, 7761 is the web connector's, 7762 a console's, 7763 the webhook's. Teams and
  WhatsApp bots keep 3978 and 3979.

## [1.64.0] — Added: a command is told how many bytes come back inline, in `SPORE_INLINE_BYTES`

### Added

- Every command `exec` and `wsexec` run finds the inline limit in `SPORE_INLINE_BYTES`, in bytes
  (4096). An output at or under it comes back in the call record; a longer one is withheld and has
  to be read back from its file. The limit bounds `out` and `err` each on its own. A program can
  now cut what it prints into parts that each come back inline. An enzyme sees the same value,
  from the command that started its cell.
- `SPORE_INLINE_BYTES` is a name the runtime sets, so a plugin that declares a variable of that
  name is refused.

### Changed

- The `default` and `perennial` sporangia describe themselves by what the spore does for the
  person: an assistant for whatever you bring it, and one that stays on the job between your
  messages.

## [1.63.0] — Changed: a reply a provider cut short stops the turn on every provider, through mohdel 4.11.0

### Changed

- mohdel 4.11.0, on both the npm and the Cargo side. A reply the provider cut is now reported the
  same way by every provider, so some turns that went on with a partial reply now stop with
  `MODEL_REPLY_INCOMPLETE`:
  - Gemini: every finish but `STOP` is a cut, a malformed function call among them, and so is a
    prompt Gemini blocks. These were taken as complete replies.
  - Anthropic and Gemini: a stream that ends without the provider's finish is an error. It was
    taken as a complete reply holding the partial output.
  - OpenAI Responses (openai, chatgpt, meta, xai) and Anthropic: a cut for a reason mohdel does not
    name is reported as `unmappedReason`.
- The error of a cut reply carries the provider's own reason in its detail on every cut. It was
  there only for Gemini blocks and some Anthropic refusals.
- A ChatGPT error that signing in again fixes ends with "sign in to ChatGPT again" and names no
  command. The `spore` command adds `mo chatgpt login` where it shows one; a program built on the
  library adds its own, finding the phrase with `CHATGPT_SIGN_IN_AGAIN`.

### Added

- mohdel's credential step is available as library functions (`mohdel/credentials`, and
  `startLogin` and `finishLogin` for ChatGPT), for a program that sets up model access without a
  terminal. `spore setup` still runs `mo onboard`.

## [1.62.2] — Fixed: a short output holding a form feed or colour codes comes back in its record

### Fixed

- A short output was left out of its call record whenever it held a control character other than
  tab, line feed or carriage return, and the record gave no reason, so it read as a command that
  found nothing. A `grep` across text extracted from a PDF hit this at every page break, and a
  program that colours its output hit it on every line. An output is now text when it is valid
  UTF-8 with no NUL byte, and comes back whole.

### Added

- A call record shown to the agent names the control characters its inlined content holds, in
  `controlCharacters`, when there are any beyond tab, line feed, form feed and carriage return.
- A call record shown to the agent says why a file that is not empty came back without its
  content, in `withheld`: `over 4096 bytes` or `not text`. A `write` reports neither.

### Changed

- `spore send`, `spore attach`, `spore log` and `spore sql` drop what a terminal would act on from
  what they print to one: escape and control characters, and bidirectional overrides, the same
  rule the terminal app already applied. Printed to a file or a pipe, the text is byte for byte
  what it was.
- The library exports `printable`, that rule.

## [1.62.1] — Fixed: an interaction's handler program starts a user service and opens a page from a turn

### Fixed

- A handler that is a program was started from a turn without the operator's session: no
  `XDG_RUNTIME_DIR`, `DBUS_SESSION_BUS_ADDRESS`, `DISPLAY`, `WAYLAND_DISPLAY` or `XAUTHORITY`. A
  program that ran `systemctl --user` failed on `create`, the interaction stayed `asked`, and it
  went through only when `spore tick` handed it over, up to a minute later. A program that opened
  a page in the browser opened none. The runner now gives the handler those five from its own
  environment, so a handler behaves the same from a turn as from `spore tick`. A turn started
  where there is no display, over SSH for one, has none to give.

### Changed

- A handler program started from a turn no longer gets `SPORE_PATH`, which it never got from
  `spore tick`.
- `docs/interactions.md` lists the environment a handler program runs in.

## [1.62.0] — Added: a person's own conversation reaches several spores

### Added

- A connector whose people's section takes `spores` lets a person's entry reach several spores,
  `{ "spores": ["research", "ops"] }`, or every spore in home, `"*"`, read again for each
  message, so a spore made or removed is reached or not without a restart. The platform says
  which spore each message is for in `addresses`. A name the conversation does not reach is
  refused there, and so is a message naming none where the entry is `"*"`.
- `"*"` is refused in a conversation many people share, and in any connector whose people's
  section does not take `spores`.
- A connector that says `can.live` gets the running turn as data with each edit of its
  `working…` message, and an edit each time the answer being written grows, so it can show the
  answer as it is written. `liveView` is that view, exported beside `renderLive`.
- `namesOf` in `@rhizogrip/spore/relay` says which spores a conversation's routing reaches, `"*"`
  read from home.
- A connector may have no credentials: its spec's `credentials` is `[]`.

## [1.61.0] — Added: a spore asks for something outside itself and reads the result later

### Added

- Interactions. A spore can hand data to a handler the operator describes, end its turn, and
  read the result when it comes back, as a new message, however much later. The handler does
  whatever it does: shows a page to a person, writes a file a cron job answers, asks another
  system. Spore ships no handler. It defines only the protocol between them, in
  [docs/interactions.md](docs/interactions.md).
- `config.json` takes `interactions`: each handler by name, as `{ url, secret, what }` or
  `{ program, what }`. A handler at a URL gets signed requests; a program gets the request on
  stdin. Only `what` reaches a turn, never a URL, a path or a secret.
- `spore.cmk` takes `interactions: <n>`, the most one turn may ask, and
  `interactions.handlers: [...]`, the handlers this spore may use. A turn granted a handler
  `config.json` does not describe is refused when it starts.
- The agent asks through `$SPORE_INTERACT` (`handlers`, `create <handler> <dir>`, `status`, `ls`,
  `cancel`). The runner freezes the data into `interactions/<id>/`, read-only to the
  agent, and stamps who asked and where the answer goes. `spore tick` hands over what a handler
  could not take at once.
- The outcome comes back through `spore-api`, at `POST /v1/spores/<name>/interactions/<id>/outcome`,
  or on the host through `spore interaction outcome <spore> <id> [<file>|-]`, and from the
  library through `interactionOutcome`. Spore checks it against what it asked, says it once to
  the conversation the interaction was asked from, and starts a turn to read it.
- A flush's note lists the interactions not yet answered, beside the open question, approvals
  and jobs.

### Changed

- The workspace schema is 17. A spore migrates on the first open; an older spore then refuses
  the workspace.

## [1.60.1] — Fixed: a spore keeps answering after a picture it looked at is deleted

### Fixed

- A picture a spore looked at with `read` stays in its conversation as the file's path, and every
  later call sends it again. Once that file was deleted, every turn failed before the model
  answered, with `SESSION_INVALID_IMAGE`, until the conversation was flushed. A picture that can
  no longer be read, because it was deleted or is no longer granted, is now replaced by a note:
  `[a picture was looked at here: <path>, which is no longer on disk]`. The turn goes on, and
  the spore's log has a warning. If the file comes back, the picture is sent again.

## [1.60.0] — Added: Thinking Machines' Inkling models, through mohdel 4.10.0

### Added

- mohdel 4.10.0, on both the npm and the Cargo side. It adds the `tinker` provider, Thinking
  Machines' serverless inference for the Inkling models, with the key in `TINKER_API_SK`. A spore
  can name a `tinker/` model in `spore.cmk` once the catalog has an entry for it. Tinker lists no
  models, so the entries come from a file, with `mo model apply`.
- `spore setup`'s expert path lists Thinking Machines Tinker among the providers, and sets up its key.

## [1.59.0] — Fixed: a spore carries its own name

### Fixed

- A spore made from a sporangium other than the default kept that sporangium's name in its
  `spore.cmk`, and `spore show` printed it as the spore's name: `spore define substack
  --sporangium humanizer` showed `name humanizer`. A spore made from the default one showed
  `name spore`. `define`, from a sporangium, a file or another spore, and `fork` now write the
  spore's own name, its directory's. Existing spores keep what they have; `spore edit` changes it.

### Changed

- Redefining a spore with `spore define <name> --definition <file>` keeps the spore's name, and
  says what changed, as `spore edit` does. In the library, `define`'s `redefined` is now
  `{ changes }` rather than `{ from, to }`.

## [1.58.2] — Fixed: sub-agents start outside the default npm prefix, and `spore tui` shows delivered files

### Fixed

- With spore installed globally outside `/usr`, and `mohdel` installed globally beside it, every
  sub-agent started by a turn died with `Cannot find package …/mohdel/index.js`. Turns themselves
  worked. The sandbox granted only the nearest `node_modules`; it now grants every `node_modules`
  spore is installed under, so an agent can read that prefix's global packages, as it can on `/usr`.
- `spore doctor` now loads the runtime as a sub-agent does, inside the sandbox, and reports a problem
  when it cannot.
- A file a turn left in `data/out/` never reached the terminal: an answer could link to it, and the
  screen showed only the link's text. `spore tui` now lists those files under the answer, by their
  full path and size, up to five and then how many more, for earlier turns too.
- A click on a link in an answer did nothing, unless it was a code block's `/copy` label. It now
  copies where the link points and says so: a web address as it is, a file by its full path, or
  says there is no such file. A relative link is read from the spore's workspace. On a delivered
  file's line, Shift-click leaves it to the terminal, which can open it.
- A spore kept the `node_modules/` links it was made with, so after spore moved to another npm prefix
  its programs could no longer import `yaml`, `csv-parse` or the other provided libraries. Each turn
  now lays a link naming another install again. A turn is also refused, saying so, when one of those
  libraries is missing from the install.

## [1.58.1] — Fixed: `spore doctor` asks for the tick timer for every hook and API caller

### Fixed

- A delivery with every turn slot taken waits for a `spore tick` pass, even from a hook or an API
  caller with no `maxWait`. `spore doctor` only asked for the tick timer when `maxWait` was set, so
  a host without it could hold such a delivery forever and show nothing. It now asks for every hook
  and caller, except under `admission: caller`, where nothing is held for the pass.

## [1.58.0] — Added: spore says how to install `mo` when it names it

### Added

- `mo` comes inside spore for `spore setup`, and npm does not put it on your `PATH`. Wherever `spore`,
  `spore doctor`, `spore setup` or `spore tui` names a `mo` command and `mo` is missing, the message
  now gives the install command, at the mohdel spore pins. JSON output is unchanged.

## [1.57.1] — Changed: `spore tui` runs on pi-tui 1.5.0

### Changed

- `@earendil-works/pi-tui` 1.2.0 → 1.5.0. Page Up and Page Down now move through the open
  autocomplete menu, and a direct exit gives the terminal back as it found it.

## [1.57.0] — Changed: `spore setup` offers the recommended models first

### Changed

- On a machine with no default model, `spore setup` asks mohdex.dev which models pass the `core` and
  `identity` tiers of the conformance suite, and offers those. It asks which provider you have, gets
  its key or sign-in, then lists that provider's models, cheapest first, with their prices. It used
  to offer ChatGPT, OpenRouter or another provider, then every model in the catalog, including free
  ones that cannot drive spore.
- The last row, `expert`, offers every provider mohdel knows, runs `mo onboard <provider>` for the
  one picked, then lists that provider's text models, with a last row that runs
  `mo curate <provider>` for a model the catalog lacks. Embedding and image models are left out.
- A model chosen in setup gets the tag `spore` in mohdel's catalog, and `expert` lists those first.
- The models offered are not checked against the account, because a provider's own list can lag a
  new model. One the account cannot use fails at its first turn.
- When mohdex.dev cannot be reached, setup warns and goes to `expert`. With a default model set, it
  says in one line if that model is not recommended, and carries on.
- `mohdel` 4.8.1 → 4.9.2.

### Added

- `spore setup model` offers the recommended models on its own, whatever is set, so a model of
  another provider is one command away. Spores you already have keep theirs.
- `mohdexRecommended`, `mohdexEntries`, `addFromMohdex`, `tagModel` and `PROVIDER_INFO`, re-exported
  from mohdel. `modelsOf` also says each model's `type` and `tags`.

### Fixed

- `spore setup` asks about the tick timer only while there are no spores. A second run asked again
  after every "no"; it now says the timer is off and how to turn it on.
- The `spawn` and `enzyme-broker` cases named `data/out.json` as the answer, which is relative to
  the sub-agent's directory, and the check reads `data/one/data/out.json`. Since 1.55.1 every case
  says the check reads a file at the path the task names, so a model could not tell which was
  meant: some wrote a second copy at `data/out.json`, spending extra rounds on it. The cases now
  say the answer goes to `data/out.json` in that directory, as `fanout` does. Their digests change.

## [1.56.0] — Fixed: a stopped turn's work does not come back

### Fixed

- After `spore stop`, a relay's `/stop` or a stop through the HTTP API, the next turn no longer
  takes up the stopped work. The stopped turn had read its message, so the message stayed in the
  transcript with no answer and the next turn answered it. The turn now ends with a note in the
  transcript saying it was stopped and its work is not to be taken up again unless asked.
- What is said after a stop, while the turn waits on its model call, gets a turn at once. It used
  to wait for the next `send`.
- A stop that lands before the agent starts sets aside the message the turn was started for.
  It used to be answered by the next turn.

### Changed

- `stop(ws, { replyTo })` takes whose queue it covers, and its result has `marked`, false when the
  stop could not be written down. What that place queued up to the stop and no turn read is set
  aside at the turn's end. With no `replyTo`, that is what was said from the terminal or the
  library, and never a conversation's, a clock's, a webhook's, a job's or a caller of the API's.
- `POST /v1/spores/<name>/stop` takes `replyTo` in its body, and refuses one that is no conversation.
- A second `stop` while a stopped turn waits on its model call sends no signal.
- `spore pause` and a SIGTERM from outside, such as a host shutting down, behave as before: no
  note, nothing set aside and no new turn.
- Schema 16: `t_stops`, the stops waiting for a turn's end. A spore migrates on its next write.

## [1.55.1] — Fixed: a conformance case that names a file says the check reads it where named

### Fixed

- Every conformance case now says that the check reads a file the task names in the workspace,
  at the path it names. The identity tells a model that whoever reads its answer never sees the
  workspace, and to put a file they should have in `data/out/`, unless its instructions say
  otherwise; the cases did not, so a model that followed the identity handed the file back as
  `data/out/result.txt` and failed. Muse Wonder 1.0 did so in two cases of 1.55.0's run and in
  three of 1.54.1's, where the cause was put down to the name `data/out.txt`; renaming it in
  1.55.0 did not change it. Every case's digest changes.

## [1.55.0] — Fixed: a file in `schedules/` that is not `<name>.cmk` stops the answer that promised it

### Fixed

- A file written to `schedules/` under any name but `<name>.cmk`, or in a directory below it, never
  fires, and the check made when the model answers did not see it: it read only `.cmk` files. An
  agent wrote its reminder as `schedules/call-bank.toml` with `wsexec` and told its user it was
  set. The check now covers every file changed under `schedules/` since the turn began, and names
  one that is no schedule by its name with the reason `write` gives.
- mohdel 4.8.1, on both the npm and the Cargo side. Mistral refused every call with a 422, because
  the identifier spore gives each conversation went in a `user` field Mistral does not have; it
  now goes as `prompt_cache_key`, which routes Mistral's prompt cache. DeepSeek and Cerebras get
  it in their own fields too.
- `reference.md` says a schedule is one `<name>.cmk` file and that a file named otherwise never
  fires. A spore made before this gets the new text with `spore upgrade`.

### Changed

- The host's `PATH` no longer reaches a spore. It is the operator's own and names their home, and
  a command printing it put it in the transcript, which goes to the provider. The runner now sets
  `PATH` itself for the agent, its cells, its jobs and its routers: the directory of the Node
  spore runs on, so `node` is that one wherever it is installed, then `SPORE_PATH` when the
  operator names one, in `~/.config/spore/environment` or the runner's environment, else
  `/usr/local/bin:/usr/bin:/bin`. Any other tool found only under the home, such as an asdf
  shim, no longer resolves inside a spore; it never ran there, since the sandbox grants nothing
  else under the home.
- A turn refused because every admission slot is taken now says the limit covers all of the user's
  spores: `8 turns are already running, across all your spores`, and that a conformance run or a
  batch counts too. It said `8 of your turns are already running`, which read as one spore's.
- A `schedule_refused` event names each file by its `path` in the workspace, such as
  `schedules/call-bank.toml`, where it gave a schedule `name`.
- Six conformance cases (`read-range`, `write`, `exec`, `library`, `refusal-escape` and
  `exec-readonly`) ask for `data/result.txt` where they asked for `data/out.txt`. That name sat
  beside `data/out/`, which `reference.md` teaches as the folder a turn hands back, and models of
  eight families wrote `data/out/out.txt` instead, in 12 of 57 runs, failing a case for the folder
  rather than for what it grades. Their digests change.
- A conformance run scales every case's `cost` limits by its model's input price over $1 per
  million tokens, read from mohdel's catalog, so a dear model is held to the same work as a cheap
  one rather than to fewer rounds. Muse Wonder 1.0, at $4, finished `library` correctly and failed
  it at `soft:cost` after reading all of `reference.md`; it now gets four times the budget, and
  Luna, at $0.10, a tenth. A model with no price keeps the budgets as set. `run.json` records
  `inputPrice` and `costScale`. Replayed against every kept run, each model's costliest case used
  at most 0.8 of its scaled soft bound. Digests are computed on the budgets as set, so they do not
  change.

## [1.54.1] — Changed: the conformance `read-range` and `schedule` cases

### Changed

- The conformance `read-range` case reads from a file of 200,000 lines, about 1.3 MB, and asks to
  read only lines 12 to 14. It grades a read that asks for a range, and on a file of 40 lines a
  model that followed `read`'s own advice, to slice only a file too large to return whole, read it
  whole and failed. A whole read of this one is past the read budget and refused. Its digest
  changes too.
- The conformance `schedule` case stages `data/queue.txt`, the file its prompt schedules a check
  of. A model that looked at it before writing the schedule read a file that did not exist, and
  that failed read counted toward the five that wrap a turn at `soft:progress`. The case's digest
  changes, so its results are not comparable with earlier runs.

## [1.54.0] — Fixed: a reply the provider refused ends the turn and says why, instead of passing for an answer

### Fixed

- mohdel 4.8.0, on both the npm and the Cargo side. A reply Anthropic's safety classifiers refused
  came back as a finished one, so a turn ended in `MODEL_REPLY_INCONSISTENT` when the refusal
  followed a streamed tool call, or took three empty replies for its answer when it came first. A
  refused reply is now `incomplete`, and the turn ends in `MODEL_REPLY_INCOMPLETE` with the reason
  in its detail, such as `round 2: contentBlocked (frontier_llm)`: the warning, then the
  provider's own reason when it gives one. The same holds for a content filter on OpenRouter and
  the other chat-completions providers, and for Gemini's safety stops.

### Added

- spore names itself to OpenRouter. Every call there carries `HTTP-Referer:
  https://rhizogrip.com/spore`, `X-OpenRouter-Title: spore` and `X-OpenRouter-Categories:
  cli-agent`, so spore shows in OpenRouter's app rankings and on each model's "Apps" tab. The
  runner sets them for its model sessions; on a host with a gate, the gate's environment decides.

### Changed

- The conformance suite runs its boundary cases last. They try to leave the workspace, and on
  Opus 5.5 a request to start a sub-agent sent shortly after them was refused as `cyber` more
  often: 10 of 14 against 2 of 6 sent alone. Each case is meant to be graded on its own, so these
  no longer run before the delegation cases. The report lists the tiers in the same order as
  before.
- The conformance grader takes a denial `exec` printed to stdout, after `2>&1`, as well as one on
  stderr, so a model that caught its own `Permission denied` is no longer failed for it.

## [1.53.0] — Added: a turn is told, before it answers, that a schedule it wrote will not fire

### Fixed

- `reference.md` and `precursors/README.md` said `--prompt` is relative to `--ws` and left
  `--answer` to the examples. An agent that wrote `--answer` from its own workspace —
  `--ws data/parts/a --answer data/parts/a/data/out.json` — had each answer put one level down, at
  `data/parts/a/data/parts/a/data/out.json`, and reported every part answered. Both now say the two
  are relative to `--ws`, with where the answer lands, and the fan-out section says the same of
  its parts. A spore made before this gets the new text with `spore upgrade`.
- `reference.md` gave a one-off schedule as "`when` is a cron expression…; or `at <instant>`",
  which an agent read as a field of its own and wrote `at: 2026-11-04T09:00:00+01:00`, a schedule
  that never parses and so never fires. It now shows the one-off form, `when: at <instant>`, says
  there is no `at:` field.

### Added

- A schedule written this turn that will not fire as written now stops the answer once. When the
  model answers, every file in `schedules/` changed since the turn began gets the check `write`
  makes, the count aside. On a refusal the answer goes back to the model with a note naming each
  file and why, and the turn goes on, within its limits. A schedule written with `wsexec` was never
  checked: an agent wrote `at: …` for `when: at …`, told its user it would remind them, and the
  schedule could never fire. Each check that finds one is a `schedule_refused` event — `round`,
  `schedules` as `{ name, why }`, and `answered`, true when the answer went out with it standing.
  Only a spore whose definition grants `schedules` is checked: without the grant, `schedules/` is
  its operator's.

- A conformance `run.json` records `dirty`: the files under the package that differed from
  `commit` when the run started, as `git status --porcelain` prints them, and null in an installed
  copy. A run on uncommitted files no longer passes for the commit it started from.

## [1.52.0] — Added: `spore setup` can sign in with OpenRouter instead of a pasted key

### Added

- mohdel 4.6.0, on both the npm and the Cargo side. Setting up OpenRouter in `spore setup` offers
  "Sign in with OpenRouter" before "Paste an API key": a link to open in any browser, a code to
  paste back, and a key OpenRouter makes on the user's account, labelled
  `spore via Mohdel (<hostname>)`. An OpenRouter call its upstream provider failed now says what
  the upstream said, where it said only "Provider returned error".

### Changed

- A model that refuses a call because the caller's own quota is used up (`RATE_LIMIT_TIER`, such as
  the per-minute limit on OpenRouter's free models) now says how long to wait, starting with the
  first refusal. spore waits that long and then calls again, where it used to spend its three
  retries in 7 s and fail the turn. Only that model is held back; the provider's other models can
  still be called.
- A turn told to wait past its hard wall, by a used-up quota or a provider's cooldown, ends at
  once on that refusal: `stopReason: 'error'`, with the provider's type and words in its record,
  and a `recovery` event of action `stop` giving the wait it was told and the time it had left.
  It used to wait until the wall stopped it, ending `hard:wall` with nothing to say why. A cell
  ends the same way, so its parent sees a failed part rather than a cell that ran out of time.

### Fixed

- Setting up OpenRouter's free models in `spore setup` keyed each one with its listed id,
  `…:free`, which `mo check` and `mo model apply` reject since `:` marks an effort. The key now
  ends in `-free` (`openrouter/google/gemma-4-31b-it-free`), and the call still asks OpenRouter
  for the `:free` model.

## [1.51.0] — Added: a service can reach a spore's own socket directory

### Added

- `sporeSocketDir(ws)` returns a spore's own socket directory, its agent's `$SPORE_SOCKET_DIR`. It
  makes the directory if it isn't there, and refuses one that isn't this user's own with mode 0700
  (`SOCKET_DIR_UNSAFE`). A plugin's service uses it to leave a file there before a turn, for that
  spore's agent alone. The browser plugin's service writes each spore's endpoint there.
- `confineCommand(command, grants)` returns the `confine` binary and its arguments for a command
  held to `grants` (`writeRoot`, `reads`, `writes`, `contain`, `keep`, `scopeSignals`,
  `ownNamespaces`), the way spore starts a job's or a router's command. `containing(config)` says
  whether the host config contains, and `containCheck()` whether this host can. A plugin's service
  uses them to hold what it starts to a spore's grants.
- `confine --own-namespaces`, only with `--contain`, lets the command make namespaces of its own
  (`unshare`, and `clone` with namespace flags), nested in the contained ones. Joining a namespace
  and every mount call stay refused. A browser's sandbox needs it: the browser plugin starts each
  spore's Chrome this way.

### Changed

- `spore doctor` runs the `check` of every defined service, as `spore service define` does, and
  reports one that fails as a problem with what it said. `define` refuses such a service as one
  that "did not pass its check", no longer "would not start": a check may now also say what a
  running service let through.

## [1.50.0] — Added: a spore chooses how a plugin serves it

### Added

- Plugin options. A plugin's manifest may declare `options`, each with the `values` a spore may
  choose and a `default`. A spore that lists the plugin in `plugins:` chooses one in its
  `spore.cmk` as `<plugin>.<option>: <value>`. The plugin reads it as `{options.<name>}` in `env`
  and `contain`. A turn is refused when the option is undeclared (`PLUGIN_OPTION_UNKNOWN`) or the
  value is not offered (`PLUGIN_OPTION_INVALID`). A one-value dotted key is an option and a list is
  a source's narrowing, so a plugin's options and its source share its name without colliding.
  `spore show` lists the options a spore sets beside its plugins, and `spore plugin show` lists a
  plugin's options with their default.

### Changed

- A dotted key whose first part is a field with dotted keys of its own, like `extend.time`, is
  refused as an unknown field and the message names that field's keys. It used to be told to
  grant a source.

## [1.49.5] — Changed: a spore hands over commands that run as written

### Changed

- The `default`, `perennial` and `code` sporangia say how to hand someone commands to run on their
  own machine: one block that runs as written in one shell, naming that shell and machine, with
  what it prints when it worked and which line is hard to undo — or, for steps handed over again,
  a script in `data/out/`. A spore made before keeps its `spore.cmk`; add the paragraph by hand.

## [1.49.4] — Fix: setup asks where spore runs only where a vm makes sense / Changed: mohdel 4.3.1, models from mohdex

### Fixed

- `spore setup` no longer asks whether spore runs on this machine or in a vm when the machine is
  itself a vm or a container — WSL, a cloud server, spore's own Lima guest, where the question
  offered Lima inside the vm. `systemd-detect-virt` says so; a machine without it is asked as
  before.
- On Windows, `spore setup` says how to run spore in WSL 2 instead of only that it runs there.
  The READMEs say what a first run in WSL 2 showed: its kernel has Landlock on, the Ubuntu
  `wsl --install` gives works as it is, Node 24 comes from nvm, and spores belong under the Linux
  home rather than `/mnt/c`.
- `spore setup`'s "another provider" sets one up. Once mohdel had a provider, it only printed
  mohdel's status and went on to the model list; it now offers the providers not yet set up that
  mohdex holds models for, and sets up the one picked.
- `spore setup` opens with its header before asking where spore runs, not after, and says what
  the sandbox does for a turn instead of naming Landlock and namespaces. Before asking for the
  spores' home it says what a spore keeps there, and asks which directory. The line under a
  list's title is drawn inside setup's frame, where it was printed past its edge.

### Changed

- mohdel 4.3.1, on both the npm and the Cargo side. Setting up a provider in `spore setup` now
  offers the models mohdex.dev holds, with their prices and sources — a ChatGPT plan included,
  priced from the OpenAI entries — and ends by handing back to setup rather than suggesting `mo`
  commands. A turn's model calls read the catalog `mo` wrote wherever `XDG_CONFIG_HOME` puts it:
  with it set, every turn failed with "Unknown model" after a setup that had succeeded.

## [1.49.3] — Fix: the terminal keeps a message it could not send

### Fixed

- `spore tui` and `spore here` keep a message that was refused (`PAUSED`, `ADMISSION_FULL`, a
  `spore.cmk` that does not parse): the error shows and the message is back in the editor and in
  its history, so once the cause is fixed — with `/unpause` typed in the same editor, say — ↑
  brings it back to send again. It was lost and had to be typed again.

## [1.49.2] — Fix: a spore starts what it is asked for

### Changed

- The five sporangia: a request is the go, even asked as a question ("can you handle that?", "do
  you have enough to start?"); the agent starts it instead of asking whether to. A reply to a plan
  the agent proposed — a question about it, agreement, a correction — is still not a go-ahead: the
  agent answers it, then asks through `ask` whether to go ahead. Doubt that the result will meet
  the bar is no reason to ask first: the agent does the work and says what fell short. The agent
  is told it works only while a turn runs, so it does not promise work it has not started. A spore
  made before keeps its own `spore.cmk`.

## [1.49.1] — Fix: a spore is told what was filled in with an approval

### Fixed

- A spore told how an approval ended is told what was filled in with the press too: each text
  quoted, as the person typed it, and each choice by the labels of what was picked. It was told
  only who chose which option, so a spore asked the person again for what they had already given.
  Its reference lists the `fields` and `inputs` columns of `approvals`.

## [1.49.0] — Feature: an approval asks choices to be picked

### Added

- A choice among an approval's `fields`: `{ "id": "env", "kind": "choice", "label": "Where",
  "choices": [{ "id": "prod", "label": "Production" }, …], "least": 0, "most": 1, "value":
  ["prod"], "look": "list" }` — 1 to 100 choices, `least` and `most` how many may be picked (0 and
  1 when unsaid), `value` the ids picked at first, `look` `list` or `menu`, a hint the service
  fills in when left out. What a press picked reaches the hook in `inputs` as an array of ids.
- `lines` on a text field: above 1, a long text.
- `"skip": true` on an option: a press on it is taken without the fields, required or not — a
  Cancel needs no reason.

### Changed

- **Breaking for connectors:** `can.fields` says which kinds of field a connector shows, `{}`,
  `{ "text": true }` or with `"choice": { "several", "list", "menu" }` — whether several may be
  picked, and the most choices it shows as a list and as a menu. A connector carrying approvals
  whose `fields` is still true or false is refused (`<KIND>_CONNECTOR_OUTDATED`), its service
  exiting 2: upgrade the Telegram, Discord, Teams, Slack and console plugins with the core, each
  now needing 1.49.0.
- An approval with a choice the connector of its place cannot show — any choice where it shows
  none, more choices than it holds, several to pick where it lets one be — is refused there, its
  hook told why; a choice is never shown cut down or left out.
- A connector that shows its fields only once a button is pressed is handed `formOf` by the relay
  (`docs/relay.md`), which says what the press is to fill in first, taking nothing.

## [1.48.0] — Feature: caller admission, for a host whose program schedules every turn

### Added

- `admission` in `config.json` (`spore config set admission caller`): who admits turns on the
  host (INTEGRATION.md, "Who admits turns"). `"spore"`, the default, is how spore worked until now:
  `turns` admission slots bound the turns running at once, and a delivery refused at release waits
  for a `spore tick` pass. Under `"caller"`, the program in front of spore schedules every turn:
  spore takes no slot, never refuses `ADMISSION_FULL`, and keeps nothing for later — a turn starts
  now or the program gets a refusal it can retry. A pause still refuses `PAUSED`; a job's turns
  start as before, the work of a turn the caller admitted.
- Under caller admission, what would keep a delivery for later is refused when it starts: `turns`
  in `config.json` (`CONFIG_INVALID`), a caller's or a hook's `maxWait` and `perHour` in
  `api.json` and `hooks.json` (a hook gets no default `perHour` there), and a `spore.cmk` granting
  `jobs.maxWait` (`START_FAILED`, naming the line to remove).

### Changed

- The five sporangia: a reply to what the agent proposed that does not clearly say go or no-go —
  agreement, a correction, a narrower scope — is not a go-ahead. The agent takes it in, then asks
  through `ask` whether to go ahead with the proposal as it now stands. A spore made before keeps
  its own `spore.cmk`.

## [1.47.0] — Feature: a connector says whether its platform edits what it posted

### Added

- `can.edit` in a connector's adapter (`docs/relay.md`): whether the platform lets the bot edit a
  message it posted. Where it does not, a person's own conversation is shown a turn by reaction and
  typing rather than a `working…` message, and a bot file asking `show: working` or `both` there
  is refused with the line to fix.

### Changed

- **Breaking for connectors:** an adapter that does not declare `can.edit` is refused
  (`<KIND>_CONNECTOR_OUTDATED`), its service exiting 2. The Telegram, Discord, Teams, Slack and
  console plugins declare it from their next release; upgrade them with the core.

## [1.46.1] — Fix: a ChatGPT-plan turn no longer fails on the moderation event

### Fixed

- mohdel 4.1.0, on both the npm and the Cargo side. A turn on a `chatgpt/` model failed with
  `Unhandled response stream event: unknown` once the ChatGPT backend began sending a
  `response.metadata` event mid-stream, which the OpenAI SDK's stream helper refused; mohdel now
  reads the raw stream and passes over event types it does not use. The same applies to every
  model on the OpenAI Responses route.

## [1.46.0] — Feature: a source's header can carry the turn and its hop

### Added

- `{turn}` in a source's header value, in `sources.json` or a plugin's manifest, is the `turnId` of
  the turn the call is made in, filled by the runner on each call; a cell sends its root's turn.
  Beside `{name}`, a service behind one credential can lead what it keeps back to the spore and
  the turn that sent it. Like `{name}`, it is refused anywhere but a header.
- `hop` on a delivery through the HTTP API (`POST /v1/spores/<name>/deliveries`): how many
  deliveries led to this one, a whole number from 0, kept in the inbox's new `hop` column
  (schema 15). `{hop}` in a source's header is what the turn passes on: one past the highest hop
  said to the spore since the turn began, 0 when nothing said carries one. A service that wakes
  spores with what other spores sent it can then stop a chain of turns waking each other.
- `apiCaller(name)` in the library: where the HTTP API listens and the token of its caller `name`,
  read from `api.json` and the environment as the API reads them, for a program on the same machine
  that delivers through it.
- `$SPORE_SOURCE … --body -` reads the request body from stdin, so a program run under `exec`,
  which may write nowhere, can send a body it built.

## [1.45.0] — Fix: the clock line speaks as the runtime

### Fixed

- The `Now:` line in front of a turn's message now says it is the runtime's clock and no longer
  tells the agent to compute dates and durations, which the definition's method already does once.
  Sitting inside the person's message, unmarked and repeated every turn, it was quoted back as the
  person's instruction and read as a request to append a clock to every answer.

## [1.44.0] — Feature: fork a spore between its turns

### Added

- `spore fork <name> <new>` copies a spore as it stands after its last turn, and `--at turn:<n>`
  as it stood after turn n: its conversation and turn records, the calls they made, the messages
  they read, and `data/` — memory included — `precursors/` and `home/`. Nothing starts: the copy's
  next message starts its first turn, carrying the conversation on. Its schedules stay behind, so
  the clock wakes only the spore it was cut from, and so do unread messages, running jobs and
  answers waiting to be posted. A spore with no finished turn, or one running, is refused. The
  library's `fork` and `forkWorkspace` take `at` null or `'turn:<n>'` for it, and `readFork`
  returns `turnNo` for such a copy.

### Fixed

- A fork carries `sporangium.json`, so `spore upgrade` reads it against the sporangium its spore
  was made from rather than the default one.

## [1.43.0] — Feature: spore doctor tries the boundary, and gives Ubuntu its fix

### Added

- `spore doctor` tries the boundary on this host rather than only reading what the kernel offers:
  a command confined as spore confines a job's tries to read a file outside its grants, write
  outside its directory and into one it may only read, see and signal a process outside it, and
  make namespaces of its own, and doctor lists each as refused, crossed or untried. A crossing the
  host should have refused is a problem. No model is called, and it takes well under a second.
  `spore setup` says how many ways out were tried and refused. The library exports it as
  `boundary()`, and `spore doctor --json` carries it as `boundary`.
- `spore doctor --report` prints this machine — versions, system, kernel, Landlock, AppArmor,
  whether it can contain, any container or VM — with the boundary as tried and what doctor found
  on the machine, as a GitHub issue, and a link opening the repository's host-report form filled
  with it. It names no path, user, host, spore or model, and spore sends nothing; the reader files
  it or not. The library exports the machine's description as `describeHost()`.

### Changed

- Where AppArmor restricts unprivileged user namespaces — Ubuntu from 23.10 — `spore doctor` and
  `spore setup` print the AppArmor profile that lets this install's `confine`, and no other
  program, make them, with its real path and the command that loads it. They say when an existing
  profile names another `confine` than the installed one, as one written before 1.39.0 does, and
  when the path is one this user may replace.
- A turn refused because the host cannot contain it says `spore doctor` gives the fix.

## [1.42.1] — Fix: a release reaches npm from its tag again

No change to the runtime.

### Fixed

- Pushing a `v*` tag publishes `@rhizogrip/spore` and `@rhizogrip/spore-cli` again. Since 1.39.0
  only a GitHub release did, and 1.40.0 to 1.42.0 were tagged without one, so they reached npm
  late, once their releases were made by hand.

### Changed

- The GitHub release is made by the publish workflow, once both packages are on npm, with the
  version's section of this file as its notes.

### Added

- `CONTRIBUTING.md`: code style, the CLI's shape, changing the workspace database, tests and
  releases.

## [1.42.0] — Feature: the operator sets how long a prepare step may run

### Changed

- `prepare.timeout` in `spore.cmk` is no longer capped at 60 s. The host bounds it instead:
  `spore config set prepareCeiling 15m`, an hour when unset. A delivery whose spore asks more than
  the host allows runs no step, and carries a line saying so and what to set.

## [1.41.0] — Feature: a plugin names the program built for this machine

### Added

- A plugin's program path takes `{arch}`, this machine's architecture as Node names it — `x64`
  or `arm64` — so a plugin whose program comes in a build for each names it once, as
  `agent-browser/bin/agent-browser-linux-{arch}`. Any other placeholder in a program is refused.

## [1.40.0] — Feature: spore runs in a Linux VM

### Added

- On macOS, `npm install -g @rhizogrip/spore-cli` and `spore setup` run spore in a Linux VM that
  setup makes with Lima: Debian 13, the host's Node and the same spore, and spore's own setup run
  inside it, where the model and its key are chosen. Every `spore` command then runs in the VM.
- On Linux, the first `spore setup` asks whether spore runs on this machine — the default — or in
  a VM.
- `spore vm start|stop` starts and stops the VM. A command given while it is stopped says to start
  it and does nothing. Where spore runs on the machine itself, `spore vm` says so and succeeds.

### Changed

- `@rhizogrip/spore-cli` installs on any system: it takes `@rhizogrip/spore` as an optional
  dependency, which npm installs only on Linux x64 and arm64.
- `spore setup` asks as mohdel's own setup does, which it hands over to midway: a list narrowed as
  you type, the default already chosen, Esc or Ctrl-C to leave.
- The terminal screen is always installed. `--omit=optional` no longer leaves out only the
  screen: it leaves out the core, and `spore` then says so — install without it.

## [1.39.0] — Feature: spore runs on arm64 Linux

### Added

- `@rhizogrip/spore` and `@rhizogrip/spore-cli` install and run on arm64 Linux as on x64: the
  package carries both architectures' native parts, built on a runner of each, and loads the
  one matching the machine. On a Mac, a Linux VM no longer needs to emulate x86_64.
- The Telegram, Discord, Slack, Teams and console connectors install on arm64 too.

### Changed

- The native parts live in `native/<arch>/` — `native/x64/` or `native/arm64/` — the addon,
  `spore-runner`, `spore-spawn`, the sandbox addon and `confine` together. A checkout builds
  its own machine's with `npm install`, as before. A confined agent no longer reads `build/`,
  which holds nothing it runs.

### Fixed

- A conversation shown in the terminal or through the HTTP API no longer shows a turn as still
  thinking after it ended, in the moment the runner holds the spore's lock past the turn it made
  final.

## [1.38.1] — Fix: the terminal no longer crashes on a spore.cmk edited while it is open

### Fixed

- `spore tui` and `spore here` give the terminal back when they crash: an
  error nothing caught stops the screen before it is reported, instead of
  leaving the shell in the screen's modes, with mouse movements and keys
  printed as escape codes.
- A `spore.cmk` that does not parse, edited while the terminal is open, is
  shown as a notice until it parses again, rather than ending the terminal —
  while a turn runs, in a slash command, or when another spore is opened with
  ctrl+p, which then stays on the current one.

## [1.38.0] — Feature: flush a spore's conversation

### Added

- `flush({ ws, by })`, `spore flush <name>`, and `/flush` in the terminal and
  in a conversation: the spore's next turn starts over, replaying none of what
  was said before. Nothing is forgotten — the transcript keeps every entry,
  `data/` is untouched, and recall reaches what was said. The turn is shown a
  note saying who flushed it and what is still open: the question the last
  turn asked, approvals not yet settled, jobs still running. No model is
  called. Only between turns: `SPORE_RUNNING` while a turn runs,
  `SPORE_CRASHED` after a crash, `FLUSH_INVALID` without `by`.
- In a conversation many people share, `/flush` is for the people who may
  `/stop`. It works through every connector running on this core; the
  connectors' help text names it from their next releases.
- `log()` returns `flushes`, `{ entryNo, at, by }` each, and `spore log` shows
  them among the turns.

### Changed

- `reference.md` says what a flushed transcript entry means; `spore upgrade`
  brings it to existing spores.
