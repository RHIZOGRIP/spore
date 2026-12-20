# The definition format

A `.cmk` file declares an agent. There are four kinds:

| file | what it declares |
|---|---|
| `spore.cmk`, at the workspace root | the spore: its identity, model, tools, limits and grants |
| `precursors/<name>.cmk` | a precursor, what a cell is made from when the spore spawns one |
| `schedules/<name>.cmk` | a schedule, a message the clock says to the spore |
| `checks/answer.cmk` | the cell of the spore's answer check (§[An answer check](#an-answer-check)) |

The spore and a precursor share one grammar and one list of fields. Some fields are accepted
at one level and refused at the other. A schedule uses the same grammar with three fields of its
own (§[A schedule](#a-schedule)).

The parser is `rust/definition` (`src/lib.rs`, `src/schedule.rs`). The JavaScript runtime and the
Rust runner both call it. Why the format is shaped this way is
in [ARCHITECTURE §Precursors](../ARCHITECTURE.md#format) and
[PRINCIPLES.md](../PRINCIPLES.md).

A definition is parsed when it is written by `spore define --definition` or `spore edit`, when a
turn starts, when a precursor is listed or spawned, and wherever a plugin carrying precursors is
checked: when it is allowed, listed or shown, and at each turn start of a spore using it. `spore edit` installs a `spore.cmk` only once it parses. `spore schedule set` checks a
schedule before installing it, and `write` and `edit` check one the agent writes.

## The file

```
---
name: summarize
tools: [read]
rounds: [5, 7]
cost: [0.10, 0.15]
wall: [2m, 3m]
on-wrap: discard
---

You reduce a document to its essentials.
```

The file opens with a `---` line as its first bytes. The frontmatter follows, then another `---`
line, then the body. A file not opening this way is refused: *must open with a --- frontmatter
block*.

### Frontmatter

Each non-blank line is `key: value`. The line is split at its first colon, so a value may contain
colons (`when: at 2026-10-01T09:00:00+02:00`). Both key and value are trimmed. A line with no colon
is refused.

A value has one of two forms:

- **`key: [a, b]`, a list.** A value beginning with `[` must end with `]`. Items are split on
  commas and trimmed, and empty items are dropped, so `[]` is the empty list. There is no quoting
  or escaping, so an item cannot contain a comma.
- **`key: scalar`, anything else**, taken as written. Quotes are part of the value.

The grammar has nothing else: no nesting, no multi-line values, no defaults.

- **Comments.** A line whose first non-blank character is `#` is skipped. Only whole lines are
  comments. Text after a value belongs to the value, so `tools: [read]  # note` is refused as
  *list is not closed*.
- **A key written twice** is refused.
- **An unknown field** is refused, and the message lists every field. A dotted key `a.b` that is
  not one of the named fields is read as [`<enzyme>.with`](#enzymewith) when `a` is an enzyme
  the file grants, and as [`<check>.with`](#check) when `a` is the check it names. A single value is read as [`<plugin>.<option>`](#pluginoption), and refused
  when `a` is not a plugin the file uses. A list is read as [`<source>.<param>`](#sourceparam),
  and refused when `a` is not a source the file grants. So a plugin's source and its options
  share the plugin's name and never collide. A dotted key whose first part is a field with
  dotted keys of its own, like `extend.time`, is refused as an unknown field.
- **A list field written as a scalar** is refused (*"tools" must be a list, as tools: [a, b]*).
  This applies to `tools`, `enzymes`, `reads`, `writes`, `sources`, `plugins`, `models`,
  `cell-models` and `jobs.writes`. An empty `tools:` is a scalar. Write `tools: []`, or leave the
  line out.
- **A single-value field written as a list** is refused (*"retain" takes one value, not a list*).

### How values are read

| kind | syntax | used by |
|---|---|---|
| count | digits only: `40` | `rounds`, `extend.rounds` |
| amount | dollars as `<digits>` or `<digits>.<digits>`: `0.50`, `5`, `5.00`. Not `.5`, not `$0.50` | `cost`, `extend.cost` |
| duration | digits and one unit, `s`, `m` or `h`: `90s`, `10m`, `3h`. No days, fractions or combinations (`1h30m` is refused; write `90m`). A bare number is not a duration | `wall`, `extend.wall`, `schedules`, `jobs`, `jobs.maxWait`, `prepare.timeout`, a schedule's `late` |
| size | digits and an optional unit, `B`, `KB`, `MB` or `GB` in any case: `10MB`, `512kb`. Units are 1024-based, and a bare number is bytes | `images`, `prepare.attach` |
| whole number | digits only, at least 1: `64000` — not `64k`, `6.4e4`, `+5` or `2.0` | `retain`, `history`, `push`, `pull`, the counts of `images`, `schedules`, `jobs` and `prepare.attach`, `jobs.perDay` |
| name | a letter, then letters, digits, `-` and `_` | enzymes, `reads` and `writes` names, sources and their parameters, `cell-models` names, a precursor's `model` |
| model id | `<provider>/<name>` with no whitespace: `anthropic/claude-sonnet-5-5` | `model`, `models`, `cell-models`, `embedding` |

### Body

The body is the agent's **identity**: the whole of what the agent is told it is, addressed to the
agent ("You …"). It is trimmed, and an empty identity is refused.
For a schedule, the body is the message instead (§[A schedule](#a-schedule)).

Two kinds of line in a `spore.cmk` or precursor body are block markers rather than text:
`:::enzyme <name>` opens a block, and `:::` alone on a line closes it. Blocks describe enzymes
(§[`:::enzyme` blocks](#enzyme-blocks)) and are cut out of the identity. A `spore.cmk` grants no
enzymes, so a block there is refused, and so is a `:::` line with no block open. Lines may end in LF or
CRLF.

## Every field

**spore.cmk** and **precursor** say whether the field is *required*, *optional* or *refused* at
that level. **Absent** says what leaving the field out means where it is accepted.

| field | value | spore.cmk | precursor | absent | meaning | mechanism |
|---|---|---|---|---|---|---|
| [`name`](#name) | scalar | required | required | — | the definition's name; a precursor's is its file name | [Format](../ARCHITECTURE.md#format) |
| [`description`](#description) | scalar | optional | optional | none | one line for a person; never told to the model | — |
| [`model`](#model) | model id / name | required¹ | optional | precursor: the spore's model | spore: what it runs on; precursor: a `cell-models` name | [Defining a spore](../ARCHITECTURE.md#defining-a-spore) |
| [`models`](#models) | list of model ids | optional | refused | only `model` | what a person may switch the spore to | [How a precursor actually runs](../ARCHITECTURE.md#how-a-precursor-actually-runs) |
| [`cell-models`](#cell-models) | list of `name=id` | optional | refused | cells run on the spore's model | the names a precursor's `model` may give | [How a precursor actually runs](../ARCHITECTURE.md#how-a-precursor-actually-runs) |
| [`living-cells`](#living-cells) | whole number | optional | refused | 3 | how many kept cells the spore may have alive at once | [Kept cells](../ARCHITECTURE.md#kept-cells) |
| [`auth`](#auth) | scalar | required³ | refused | calls are spore's own | whom the spore's model calls are for on a shared gate | [The model broker](../ARCHITECTURE.md#the-model-broker) |
| [`tools`](#tools) | list | optional | optional | no tools | which of the seven built-ins are offered | [Grants, limits…](../ARCHITECTURE.md#grants-limits-and-how-a-turn-ends) |
| [`enzymes`](#enzymes) | list of `name=path` | refused | optional | none | programs of the spore a cell may run by name | [Format](../ARCHITECTURE.md#format) |
| [`<enzyme>.with`](#enzymewith) | list of paths | refused | optional | the program alone | files and directories an enzyme needs beside itself | [Format](../ARCHITECTURE.md#format) |
| [`rounds`](#rounds-cost-wall) | `[soft, hard]` counts | required | required | — | model rounds per turn | [Grants, limits…](../ARCHITECTURE.md#grants-limits-and-how-a-turn-ends) |
| [`cost`](#rounds-cost-wall) | `[soft, hard]` amounts | required | required | — | dollars per turn; the spore's covers its cells | [The model broker](../ARCHITECTURE.md#the-model-broker) |
| [`wall`](#rounds-cost-wall) | `[soft, hard]` durations | required | required | — | elapsed time per turn | [Grants, limits…](../ARCHITECTURE.md#grants-limits-and-how-a-turn-ends) |
| [`on-wrap`](#on-wrap) | `keep` or `discard` | refused | required | — | what a cell's wrapped answer is worth | [Format](../ARCHITECTURE.md#format) |
| [`check`](#check) | name | refused | optional | not checked | the answer check of the spore that reads this cell's answer | [Answer checks](../ARCHITECTURE.md#answer-checks) |
| [`<check>.with`](#check) | list of paths | refused | optional | the program alone | files and directories the check needs beside itself | same |
| [`extend.rounds`](#extend) | count | optional | refused | cannot be raised | ceiling for raising hard `rounds` mid-turn | [Changing a running turn's limits](../ARCHITECTURE.md#changing-a-running-turns-limits) |
| [`extend.cost`](#extend) | amount | optional | refused | cannot be raised | ceiling for raising hard `cost` mid-turn | same |
| [`extend.wall`](#extend) | duration | optional | refused | cannot be raised | ceiling for raising hard `wall` mid-turn | same |
| [`reads`](#reads) | list of `name=path` | optional | optional | none | corpora linked in, read-only | [Material it does not own](../ARCHITECTURE.md#material-it-does-not-own) |
| [`writes`](#writes) | list of `name=path` | optional | refused | none | directories linked in and changed in place | same |
| [`sources`](#sources) | list of names | optional | optional | none | endpoints called by name through the source broker | same |
| [`<source>.<param>`](#sourceparam) | list | optional | optional | parameter free | the values a source may be asked for | same |
| [`memory`](#memory) | `bm25` or `vectors` | optional | refused | no long-term memory | the recall backend | [Memory](../ARCHITECTURE.md#what-a-definition-declares) |
| [`push`](#push-and-pull) | whole number | with `memory` | refused | — | chunks recalled unasked before each turn | same |
| [`pull`](#push-and-pull) | whole number | with `memory` | refused | — | chunks `$SPORE_RECALL` retrieves | same |
| [`floor`](#floor) | number ≥ 0 | optional | refused | any score above zero | the score a hit must pass | same |
| [`embedding`](#embedding) | model id | with `vectors` | refused | — | the model that makes the vectors | same |
| [`retain`](#retain) | whole number | optional | refused | every turn's trail kept | turns of trail kept | [Retention](../ARCHITECTURE.md#retention) |
| [`history`](#history) | whole number | optional | refused | 256k tokens | tokens of earlier turns re-sent word for word | [Retention](../ARCHITECTURE.md#retention) |
| [`images`](#images) | `[count, size]` | optional | optional | cannot look at images | images `read` may show per turn | [Looking at a picture is a read](../ARCHITECTURE.md#looking-at-a-picture-is-a-read) |
| [`reasoning`](#reasoning) | list of `summaries`, `raw` | optional | optional | neither asked for | what each model call asks for besides the answer | [What a running turn shows](../ARCHITECTURE.md#what-a-running-turn-shows) |
| [`cache`](#cache) | `5m` or `1h` | optional | refused | `5m` | how long the provider keeps the prompt cached between calls | [Prompt caching](../ARCHITECTURE.md#prompt-caching) |
| [`schedules`](#schedules) | `[count, interval]` | optional | refused | `schedules/` read-only to the agent | lets the agent write its own schedules, bounded | [Turns the clock starts](../ARCHITECTURE.md#turns-the-clock-starts) |
| [`jobs`](#jobs) | `[count, wall]` | optional | refused | no jobs | work a turn starts that outlives it | [Jobs](../ARCHITECTURE.md#jobs) |
| [`jobs.maxWait`](#jobsmaxwait) | duration | optional² | refused | released once timed | longest the spore's router or triage cell may keep a job's delivery waiting | [Deliveries nobody typed](../ARCHITECTURE.md#deliveries-nobody-typed) |
| [`jobs.perDay`](#jobsperday) | whole number | optional² | refused | 100 | triage cells a job's deliveries may start a day | same |
| [`jobs.writes`](#jobswrites) | list of `writes` names | optional² | refused | none | `writes` directories a job may write | [Jobs](../ARCHITECTURE.md#jobs) |
| [`interactions`](#interactions) | whole number | with `interactions.handlers` | refused | no interactions | interactions one turn may create | [Interactions](../ARCHITECTURE.md#interactions) |
| [`interactions.handlers`](#interactionshandlers) | list of handler names | with `interactions` | refused | — | handlers `config.json` describes that the spore may ask | same |
| [`dream`](#dream) | `[turns, quiet]` | optional | refused | never dreams | when a dream is due: the turns and the quiet that together make it | [Dreams](../ARCHITECTURE.md#dreams) |
| [`dream.cost`](#dreamcost-and-dreamwall) | `[soft, hard]` amounts | with `dream` | refused | — | dollars one dream may spend | same |
| [`dream.wall`](#dreamcost-and-dreamwall) | `[soft, hard]` durations | with `dream` | refused | — | how long one dream may hold the spore | same |
| [`dream.precursor`](#dreamprecursor) | precursor name | with `dream` | refused | — | the precursor a dream runs | same |
| [`plugins`](#plugins) | list of names | optional | refused | none | allowed plugins the spore uses | [Plugins](../ARCHITECTURE.md#plugins) |
| [`<plugin>.<option>`](#pluginoption) | one value | optional | refused | the plugin's default | how a used plugin serves the spore | same |
| [`prepare`](#prepare) | list of `origin=plugin/program` | optional | refused | none | the program that prepares each origin's deliveries | [Deliveries nobody typed](../ARCHITECTURE.md#deliveries-nobody-typed) |
| [`prepare.timeout`](#preparetimeout) | duration | with `prepare` | refused | — | how long one prepare step may run | same |
| [`prepare.attach`](#prepareattach) | `[count, size]` | with `prepare` | refused | — | the files and bytes one prepare step may attach | same |
| [`unconfined`](#unconfined) | `true` or `false` | optional | refused | confined | the spore's turns run with no Landlock, seccomp filter or namespaces | [Sandbox](../ARCHITECTURE.md#sandbox) |

¹ A sporangium's `spore.cmk`, the template spores are made from, may leave `model` out
(§[`model`](#model)).
² Only beside `jobs`. Declared without it, the file is refused.
³ On a host that sets `gate` ([operating](operating.md)); elsewhere optional and unused.

## Identity and model

### `name`

```
name: summarize
```

Required at both levels: a non-empty scalar. A precursor's `name` must equal its file name
without `.cmk`. This is checked when the precursor is spawned and when a plugin carrying it is
allowed, and a mismatch is refused. A spore's `name` is free text; the spore itself is named by
its directory.

### `description`

```
description: Literature work over a local corpus and a search endpoint
```

Optional at both levels: one line, non-empty, for a person choosing among definitions. It is never
part of what the model is told. Written but empty, or written as a list, it is refused.

### `model`

In `spore.cmk`:

```
model: anthropic/claude-sonnet-5-5
```

In a precursor:

```
model: low
```

**In `spore.cmk`**, `model` is required: a single model id, `<provider>/<name>`, which is what the
spore runs on. Left out, the file is refused (*declares no model*). A
sporangium's `spore.cmk` is a template, not a spore, and may leave `model` out. A spore made from
it then runs on the model in the operator's default sporangium — only its `model:` line is read
for that — which `spore config set model <provider>/<name>` writes.

A model id may end in `:<effort>`, how hard the model thinks on every call of the spore:

```
model: openai/gpt-6.1-sol:high
```

The levels are the ones the model's catalog entry lists (`mo model show <provider>/<name>`). Left
out, the model runs at the catalog's default for it. A level the entry does not list, or an
effort on a model that takes none, fails the turn with mohdel's `SESSION_INVALID_OUTPUT_EFFORT`.
The same suffix is accepted wherever a model id is: `models` and the values of `cell-models`.

**In a precursor**, `model` is optional and is a **name** from the spore's
[`cell-models`](#cell-models), never a model id. It must be a name (letter first; letters,
digits, `-`, `_`), so `model: openai/gpt-6.1-sol` is refused. Left out, the cell runs on the
spore's model. When the spawn is planned, the name is resolved:

- If the spore declares `cell-models`, a name it does not have refuses the spawn.
- If the spore declares none, the name is ignored and the cell runs on the spore's model.

### `models`

```
models: [anthropic/claude-haiku-4-5]
```

`spore.cmk` only. These are the models a person may switch the spore to, beside `model`, through
`spore model` or `/model` in the terminal. Switching rewrites `model:` and keeps the model it
leaves in `models`. Each entry must be `<provider>/<name>` with no whitespace, and no entry may
appear twice.

### `cell-models`

```
cell-models: [low=anthropic/claude-haiku-4-5, strong=openai/gpt-6.1-sol]
```

`spore.cmk` only. Each entry is `<name>=<provider>/<model>`. The name follows the name rule and
the model must contain `/`. Names are unique. A precursor's `model:` gives one of these names.

The runner's model broker refuses a call to any model this file does not name, whether through
`model`, `models` or a `cell-models` value. Neither the agent nor a precursor it wrote can reach
another model ([How a precursor actually runs](../ARCHITECTURE.md#how-a-precursor-actually-runs)).
The `embedding` model is not held by this check.

### `living-cells`

```
living-cells: 5
```

`spore.cmk` only. A whole number, `0` or more; absent, it is 3. It is the most cells made with
`spawn --keep` that the spore has alive at one time. One more is refused when it is spawned, with
the names and places of those alive. `0` keeps none: the turn serves no cell socket and
`spawn --keep` is refused.

A cell stops counting when the spore deletes or moves its directory. The definition is the only
place this number is set: no command takes it as an option
([Kept cells](../ARCHITECTURE.md#kept-cells)).

### `auth`

```
auth: thread-7f3a
```

`spore.cmk` only. On a host that calls its models through a shared mohdel gate, every call the
spore and its cells make goes there as this `authId`: the gate resolves keys and quotas by it. One
id of at most 128 bytes. The agent can read it and cannot change it. A host with a gate refuses a
turn of a spore that names none; on a host without one it is unused. A precursor declaring it is
refused, since a cell's calls go through its spore's.

## Tools and enzymes

### `tools`

```
tools: [read, write, edit, exec, wsexec, ask, quiet]
```

An allow-list over the seven built-in tools: `read`, `write`, `edit`, `exec`, `wsexec`, `ask`,
`quiet`. A tool not listed is not offered. Absent or `[]` means no tools, which suits a cell that
works from its prompt alone. Any other name is refused.

**A precursor may not grant `ask` or `quiet`.**

### `enzymes`

```
enzymes: [plot=data/tools/plot.py, data/tools/lint]
```

**Precursor only.** In `spore.cmk` it is refused. An enzyme is a program of the spore that a cell
may run by name. The cell never sees the program's path or file.

- **Entry form.** An entry is `name=path`, or a bare path named by its last segment. That segment
  must itself be a valid name, so a file with an extension needs `name=`: a bare
  `data/tools/plot.py` is refused because `plot.py` is not a name.
- **Names.** The name is what the cell calls, with `node "$SPORE_ENZYME" <name>`. Names are unique
  within the precursor, and a name may not also be one of the file's [`sources`](#sources).
- **Paths.** A path is relative to the spawning spore's workspace. When the spawn is planned, it
  must exist and be executable, or the spawn is refused.
- **Running them.** Granting enzymes requires `exec` or `wsexec` in `tools`.
- **Descriptions.** Every enzyme needs an [`:::enzyme` block](#enzyme-blocks) in the body.

When a cell starts, each enzyme is hashed, and a call is refused once the program changes
([Format](../ARCHITECTURE.md#format)).

### `:::enzyme` blocks

```
:::enzyme plot
plot — reads a CSV with a header row on stdin, writes a PNG on stdout.
Exit 0 on success; any other code means the CSV was malformed.
:::
```

A block describes one enzyme to the cell, and the description is all the cell is told about it.
Two precursors may grant one program under two names and frame it two ways.

- **Markers.** The opening line is `:::enzyme`, spaces or tabs, the enzyme's name, and nothing
  else. The closing line is `:::` alone. Trailing spaces or tabs are allowed on both.
- **Placement.** Blocks may sit anywhere in the body. They are removed from the identity, and
  their text is trimmed.
- **Matching blocks to grants.** Every enzyme in `enzymes` needs exactly one non-empty block, and
  every block must name an enzyme in `enzymes`.
- **Refused:** a block opened inside another, a block left open, a `:::` with nothing open, and a
  name described twice.

### `<enzyme>.with`

```
plot.with: [data/tools/palette.py, data/tools/templates/]
```

The files and directories an enzyme needs beside itself, such as a module it imports or a
template it reads. The key is an enzyme name from `enzymes` followed by `.with`. No other key
follows an enzyme's name: `plot.needs` is refused.

- **Value.** A non-empty list of paths, relative to the workspace like the enzyme's own path. A
  directory carries everything under it.
- **When the spawn is planned**, a listed path that does not exist refuses the spawn. The listed
  paths are hashed with the program.
- **Cloning.** `spore define --from` carries exactly the program and these paths
  ([Cutting a spore from another](../ARCHITECTURE.md#cutting-a-spore-from-another)).

## Limits

### `rounds`, `cost`, `wall`

```
rounds: [40, 45]
cost: [0.50, 0.75]
wall: [10m, 12m]
```

Required at both levels. Each is a two-item list `[soft, hard]`. Soft must be greater than zero,
and hard must be strictly greater than soft. A limit that is missing, a scalar, one item, three
items, unreadable or inverted is refused, and the message names it.

- **`rounds`**: two counts.
- **`cost`**: two amounts, in dollars.
- **`wall`**: two durations.

Crossing a **soft** limit tells the agent to answer with what it has and say what remains, and the
turn ends `soft:<dim>`. Crossing a **hard** limit stops the turn as `hard:<dim>` and writes a
continuation record ([README §How a turn ends](../packages/spore/README.md#how-a-turn-ends)).

`cost` at the spore level is one limit for the whole tree: the spore's own model calls and every
cell's. Once settled spend reaches the hard cost, the broker refuses new calls, and calls already
running finish and are paid. A precursor's `cost` sizes one cell
([Where the ceiling lives](../ARCHITECTURE.md#where-the-ceiling-lives)).

### `on-wrap`

```
on-wrap: discard
```

**Required in a precursor and refused in `spore.cmk`.** The value is `keep` or `discard`. It says
what a cell's answer is worth when the cell wrapped at a soft limit instead of finishing:

- `keep` writes that answer to `--answer`.
- `discard` throws it away and writes the continuation record instead.

Choose `discard` when a partial result cannot be told from a complete one by whatever reads it.

### `check`

```
check: extraction
extraction.with: [data/schema.json]
```

**A precursor's alone.** It names an answer check the spore keeps: `checks/extraction.check`, an
executable program, or `checks/extraction.check.js`, run with node. Before the cell ends on a
plain-text answer, the program reads it, under the contract of
[an answer check](#an-answer-check): it gets the answer on its standard input, prints
`{ "ok": true }` or `{ "tell": "<what is wrong>" }`, and has 10 seconds. On `tell` the answer goes
back to the cell once, and the cell's next answer is the one written to `--answer`. A program
that fails, runs out of time or prints anything else lets the answer out.

- **No `check`, no check.** The spore's own `checks/answer.check` reads the spore's answers and
  never a cell's.
- **`<check>.with`** lists what the program needs beside itself, as
  [`<enzyme>.with`](#enzymewith) does: paths relative to the spore's workspace, hashed with the
  program when the cell starts. A change to any of them while the cell runs refuses the check,
  and the answer goes out unchecked.
- **Where it runs.** The cell cannot reach `checks/`, so its supervisor runs the program, as it
  runs an enzyme: in the cell's workspace, not read-only. The program finds its files from its
  own location.
- **Program only.** A check that prints `{ "ask": true }` gave no verdict: a cell starts no cell.
- **Refused when the spawn is planned:** a name the spore keeps no program for, a `.check` that
  is not executable, a `<check>.with` path that is missing, and a name an enzyme or a source of
  the same precursor already has.
- **The correction is the cell's.** It costs a round of the cell's `rounds`, `cost` and `wall`.
- **Recorded** as `answer_check` events in the cell's workspace, each with `check`, and as
  `check` (name and hash) in the cell's frame.

### `extend.*`

```
extend.rounds: 100
extend.cost: 5.00
extend.wall: 3h
```

**`spore.cmk` only.** Each line is a single value, read as its limit is read: `extend.rounds` as a
count, `extend.cost` as an amount, `extend.wall` as a duration. Each must be strictly greater than
the matching hard limit. It is the highest that hard limit may be raised to while a turn runs,
through `spore extend`, the Telegram plugin or the HTTP API. A dimension with no `extend` line
cannot be raised. `spore wrap` only tightens, so it needs no grant
([Changing a running turn's limits](../ARCHITECTURE.md#changing-a-running-turns-limits)).

## Material

The material grants are `reads`, `writes` and `sources`
([Material it does not own](../ARCHITECTURE.md#material-it-does-not-own)). What a source name
means is the host's, in [operating.md §Sources](operating.md#sources-sourcesjson).

### `reads`

```
reads: [papers=/srv/papers, ~/corpora/law]
```

Accepted at both levels. Each entry is a corpus, a directory linked into the workspace under its
name. The agent may read it and never write it.

- **Entry form.** An entry is `name=path`, or a bare path named by its last segment (a trailing
  `/` is ignored).
- **Names.** The name follows the name rule. It may not be one the workspace already uses:
  `data`, `home`, `calls`, `precursors`, `schedules`, `node_modules`, `lock`. Names are unique
  across `reads` and `writes` together, since both become links in one directory.
- **Paths.** Absolute, or from `~`, the home directory of the user spore runs as; a relative path is
  refused. A path is normalized lexically: `.` and `..` are resolved without touching the disk.
  Existence is not checked here.

In a precursor, `reads` is enforced on the cell itself, unlike `sources` below.

### `writes`

```
writes: [here=/home/me/proj]
```

**`spore.cmk` only.** In a precursor it is refused. Entries take the same form, name rules and path
reading as `reads`, in the same namespace.

A `writes` directory is linked in and changed in place. `write`, `edit` and `wsexec` reach it, and
`exec` still only reads it. When a turn starts, the runner refuses one that is not a directory, or
that overlaps the workspace, the runtime, `~/.config/spore/` or a `reads` path
([Material it does not own](../ARCHITECTURE.md#material-it-does-not-own)). `spore here` makes a spore granted
`writes: [here=<dir>]`.

### `sources`

```
sources: [pubmed, tracker]
```

Accepted at both levels. Each entry is the name of an endpoint the runner calls for the agent
through `$SPORE_SOURCE`. The agent never learns the URL or the credential.

- **Names.** Each follows the name rule, and none may appear twice. `extend` and `jobs` are refused
  as names. A source may not share a name with an enzyme of the same file.
- **What a name means** comes from `~/.config/spore/sources.json` or from a plugin's manifest
  ([operating.md §Sources](operating.md#sources-sourcesjson)). When a turn starts, a granted name
  the host does not describe is refused.
- **In a precursor**, `sources` picks which of the spore's sources the cell is told about and
  filled in for; it does not restrict the cell. A precursor naming a source the spore was not granted fails at spawn.

### `<source>.<param>`

```
pubmed.collection: [acme-2024, acme-archive]
```

Narrows what a granted source may be asked for. The key is a source the same file lists in
`sources`, a dot, and a parameter name; the parameter follows the name rule. The value is a
non-empty list. A plugin's source is narrowed the same way, once the file lists it in `sources`.

- For a parameter, membership is exact, with no patterns.
- `path` narrows a source's paths rather than a query parameter: each value is a path pattern
  (`*` one segment, `**` one or more) within the host's `paths`, and a call must match one. A
  pattern the host does not allow, or `path` on a source called at one address, is refused at
  start.
- A single value is filled in by the broker, and the agent need not pass it.
- A parameter the host marks `requires` must be narrowed, or the turn is refused at start.
- A key naming a source the file does not grant is refused: *narrows "…" without granting the
  source*.
- **In a precursor**, the values are a choice among the spore's: a cell is filled in and answered
  within them. A value the spore's own definition does not allow fails the spawn
  (`SOURCE_OUT_OF_SCOPE`), so a precursor can narrow what `spore.cmk` narrowed and never widen it.

## Memory

`memory`, `push`, `pull`, `floor` and `embedding` are the root definition's: a precursor declaring
`memory` is refused, since a cell runs once and has nothing earlier to recall.
[ARCHITECTURE §Memory](../ARCHITECTURE.md#what-a-definition-declares) explains how recall uses
them. Declaring `push`, `pull`, `floor` or `embedding` without `memory` is refused.

```
memory: bm25
push: 5
pull: 20
floor: 0.371
```

### `memory`

`bm25` or `vectors`. Any other value is refused. Absent, a workspace keeps nothing beyond its
transcript.

`vectors` keeps its index in a vector store the host describes in `~/.config/spore/memory.json`.
A turn is refused at start when that file is missing or the store does not answer
([operating.md §Vector store](operating.md#vector-store-memoryjson)).

### `push` and `pull`

Both are required once `memory` is declared, and both are whole numbers. `push` is how many chunks
are recalled unasked before each turn, further capped at a thousand tokens of recall. `pull` is how
many chunks `$SPORE_RECALL` retrieves. Neither has a default.

### `floor`

Optional: a number, at least 0, decimals allowed. A hit must score past it to be surfaced. Absent,
any hit scoring above zero qualifies. BM25 and cosine scores are on different scales, so a floor
means something only for the backend it was tuned on.

### `embedding`

```
memory: vectors
push: 5
pull: 20
embedding: openai/text-embedding-3-small
```

A single model id with no whitespace. Required with `memory: vectors`, and refused with
`memory: bm25`. The parser does not consult the catalog. At run time, a model the catalog does not
know, or whose entry gives no `dimensions`, is refused when memory is first used. Each embedding
model has its own collection, so changing `embedding` starts a new one.

## Trail

### `retain`

```
retain: 10
```

**`spore.cmk` only.** A whole number: how many turns of trail survive, counting the current one.
Before each turn starts, the runner drops older runs' call records, events and `calls/<runId>/`
streams. The inbox, the turns and the transcript are never pruned. Absent, every turn's trail is
kept ([Retention](../ARCHITECTURE.md#retention)).

### `history`

```
history: 64000
```

**`spore.cmk` only.** A whole number of tokens: how much of the earlier turns each round re-sends
word for word. Past it, all but the latest 24k tokens (or half of `history`, when that is less) are
summarized into a compaction entry, and the transcript keeps them all; the history then grows back
for many turns before it is summarized again. The history is measured by what the provider counted
for the last call, cached tokens included. Absent, the runtime carries up to 256k tokens. Either
way it is capped at half the model's context window ([Retention](../ARCHITECTURE.md#retention)).

## Looking

### `images`

```
images: [4, 10MB]
```

Accepted at both levels. A two-item list: at most `count` images, together at most `size` bytes,
that `read` may show the model in one turn. `count` is a whole number, and `size` is a size of at
least one byte. This pair is intake per turn, not a soft/hard pair. Absent, `read` on an image is
refused with that reason. A model whose catalog entry lists no `image` among its input formats
cannot look either: `read` refuses and names the model
([Looking at a picture is a read](../ARCHITECTURE.md#looking-at-a-picture-is-a-read)).

### `reasoning`

```
reasoning: [summaries]
```

Accepted at both levels. What each model call of a turn asks the model for besides its answer:
`summaries`, a summary of its reasoning, streamed into the event log as `stream` kind
`reasoning_summary` and shown as the running turn's headline; `raw`, its raw reasoning, streamed as
kind `reasoning`, kept in the log and never shown. Each comes only where the provider gives it, and
a summary from OpenAI or ChatGPT only for a key whose account may ask for one — `reasoningSummaries`
in mohdel's `providers.json`. Asking for summaries delays the answer: about 2.5 s a round on a
Claude model that thinks. Absent, neither is asked for; what the model writes for the person while
it works (`commentary`) comes either way.

### `cache`

```
cache: 1h
```

Root only. How long the provider keeps the spore's prompt — its system prompt and the conversation
behind it — cached between calls: `5m`, the default, or `1h`. A cached prefix is read back for a
fraction of the input price and written for more than it: on Anthropic's prices a quarter more
for `5m`, twice it for `1h`. Rounds inside a turn are seconds apart, so `5m` holds them; `1h`
pays when turns come minutes apart, a person answering in a chat or a schedule firing often,
where on `5m` every turn writes the whole prefix again. Only a provider that takes a lifetime honours it — Anthropic's;
one that caches a repeated prefix on its own ignores it. A cell's calls are seconds apart, so a
precursor declaring it is refused, and every cell caches for `5m`.

## The clock, jobs and interactions

### `schedules`

```
schedules: [4, 1h]
```

**`spore.cmk` only.** A two-item list: `count`, a whole number, and `interval`, a duration of at
least `1m`. It makes `schedules/` writable by the agent, within these bounds:

- at most `count` schedule files that can still fire;
- no two consecutive slots of one schedule closer than `interval`;
- at most `count` firings within any `interval`, across all schedules.

`write` and `edit` refuse a schedule file that breaks these bounds, and the tick pass holds a
firing that would. Absent, `schedules/` is read-only to the agent: only its operator writes it, and
nothing is counted ([Turns the clock starts](../ARCHITECTURE.md#turns-the-clock-starts)). The
schedule files themselves are §[A schedule](#a-schedule).

### `jobs`

```
jobs: [2, 2h]
```

**`spore.cmk` only.** A two-item list: `count`, a whole number of jobs that may run at once, and
`wall`, a duration greater than zero after which each job is stopped. A job is started with
`node "$SPORE_JOB" start <name> -- <command>`. It writes only `data/jobs/<name>/`, and the `writes`
directories that `jobs.writes` names. Absent, the runner serves no job socket
([Jobs](../ARCHITECTURE.md#jobs), [operating.md §Jobs](operating.md#jobs-jobs-and-spore-job)).

### `jobs.maxWait`

```
jobs.maxWait: 30m
```

A single duration greater than zero: the longest the spore's router or triage cell for a job
(`data/routes/job-<name>.route`, `precursors/route-job-<name>.cmk`) may keep its delivery waiting.
Absent, a job's delivery waits for nothing: it is released as soon as it is timed, or at once when
the spore keeps neither ([Deliveries nobody typed](../ARCHITECTURE.md#deliveries-nobody-typed)).

### `jobs.perDay`

```
jobs.perDay: 20
```

A single whole number: how many triage cells a job's deliveries may start in a day. Absent, the
runtime's default is 100.

### `jobs.writes`

```
jobs.writes: [here]
```

A list of names, each one a [`writes`](#writes) grant of the same file. A name `writes` does not
grant is refused. A job may write these directories as well as read them. Absent, a job reads the
`writes` directories and writes none of them.

`jobs.maxWait`, `jobs.perDay` and `jobs.writes` each require `jobs`. Declared without it, the file
is refused.

### `interactions`

```
interactions: 2
```

**`spore.cmk` only.** A whole number from 1: how many interactions one turn may create,
supersessions included. An interaction hands data to a handler the operator describes in
`config.json`, through `node "$SPORE_INTERACT" create <handler> <dir>`, and its outcome comes back
as a message. The bound is per turn because any program the agent runs can reach the socket. Absent,
the runner serves no interact socket. A cell declaring it is refused: its outcome comes back to the
spore, and a cell has gone by then ([Interactions](../ARCHITECTURE.md#interactions),
[interactions.md](interactions.md)).

### `interactions.handlers`

```
interactions.handlers: [review, to-file]
```

**`spore.cmk` only.** A list of handler names, each once, each a name of letters, digits, `.`, `-`
and `_`, starting with a letter or digit, at most 64: the handlers the spore may ask. A turn is
refused when it starts if one is not described under `interactions` in `config.json`
([operating.md §`interactions`](operating.md#interactions)). `interactions` and
`interactions.handlers` each require the other; declared alone, the file is refused.

## Dreams

### `dream`

```
dream: [50, 1h]
```

**`spore.cmk` only.** A two-item list: `turns`, a whole number from 1, and `quiet`, a duration
greater than zero. A dream is due when the turns since the last dream, weighed by how much `data/`
grew, times the time since the last turn, reaches `turns × quiet`: 50 turns after an hour without
one, 100 after half an hour, 13 after about four hours. Neither counts below a quarter of its own: fewer
than 13 turns never make a dream due, and nor do 15 minutes of quiet. A dream holds the spore:
what is sent while it runs waits for its end. Absent, the spore never dreams
([Dreams](../ARCHITECTURE.md#dreams)).

### `dream.cost` and `dream.wall`

```
dream.cost: [0.50, 1.00]
dream.wall: [10m, 15m]
```

Required with `dream`, in the shape of [`cost` and `wall`](#rounds-cost-wall): what one dream may
spend, and how long it may hold the spore. They bound a dream whatever its precursor declares:
the agent may rewrite its precursors, so a dream may ask for more and never gets it.

### `dream.precursor`

```
dream.precursor: tidy
```

Required with `dream`: the precursor a dream runs, `precursors/tidy.cmk`. Its body is what the
dream is told, and its model and tools are its own; what a dream may reach, and the limits above,
are not its to change. A name with no precursor is refused when the dream starts.

A dream reaches what the spore's own agent reaches, one notch lower: it sees the spore at
`spore/`, and what `writes` grants and the precursors — the dream's own among them — it reads and
never writes. So it writes `spore/data/` and `spore/home/`, and `spore/schedules/` when the spore
may write its own. Beside its prompt it finds `transcript.md`,
what was said since the last dream, and `facts.json`, what those directories hold: sizes by
directory, files untouched for 30 days, empty files, the memory notes. The `perennial` sporangium
ships one, [`precursors/tidy.cmk`](../packages/spore/sporangia/perennial/precursors/tidy.cmk), with
the `dream` lines that run it.

## `plugins`

```
plugins: [browser, ssh]
```

**`spore.cmk` only.** Cells the spore spawns get none of the plugin's programs, variables or
modules. Each entry is a plugin's
name after `spore-plugin-`: lowercase letters, digits, `.`, `-` and `_`, starting with a letter or
digit, at most 64. No entry may appear twice. These are what the spore's turns get; a plugin that only
[`prepare`](#prepare) names needs no entry. A plugin must also be allowed on the machine
(`spore plugin allow <name>`), or `send` refuses the turn before anything is said
([Plugins](../ARCHITECTURE.md#plugins),
[operating.md §Plugins on the host](operating.md#plugins-on-the-host)).

### `<plugin>.<option>`

```
plugins: [browser]
browser.profile: persistent
```

Chooses how a plugin the file lists in `plugins` serves this spore. The key is the plugin's
name, a dot, and an option the plugin declares. The value is one value, never a list: a list
under the same name is a [`<source>.<param>`](#sourceparam). An option the file leaves out
gets the plugin's default. `spore plugin show <name>` lists a plugin's options, their values
and the default.

- A key naming a plugin the file does not use is refused: *sets "…" without using the plugin*.
- An empty value is refused.
- An option the plugin does not declare, or a value it does not offer, is refused when a turn
  starts (`PLUGIN_OPTION_UNKNOWN`, `PLUGIN_OPTION_INVALID`).
- A plugin that only [`prepare`](#prepare) names takes no options, and runs on its defaults.

## Preparing deliveries

### `prepare`

```
plugins: [pdf]
prepare: [hook:scans=pdf-pages/SPORE_PDF_PAGES, api:pipeline=pdf-pages/SPORE_PDF_PAGES]
prepare.timeout: 45s
prepare.attach: [20, 200MB]
```

**`spore.cmk` only.** A list of `<origin>=<plugin>/<program>`, the program the variable of one of
the plugin's `programs`: for each origin, a delivery nobody typed — `hook:<name>`, `api:<caller>`
or `job:<name>`, each a name that hook, caller or job can have — is held and the program runs on
it before any turn reads it, the files it writes attached to the delivery. The plugin must offer the program among its `programs` ([plugins
§Programs that prepare deliveries](plugins.md#programs-that-prepare-deliveries)), and be allowed on
the machine: `send` refuses a turn when it is not, as for [`plugins`](#plugins), and a delivery
whose program cannot start carries a line saying so. It need not be in `plugins`: named only here,
it gives the spore's turns nothing, and what it hides (`contain`) is hidden from every process of
the spore. One program prepares an origin: an origin named
twice is refused. A step reads the plugin, the delivery and this file's [`reads`](#reads) grants,
never its `writes` or the workspace ([Deliveries nobody
typed](../ARCHITECTURE.md#deliveries-nobody-typed)).

### `prepare.timeout`

A single duration greater than zero: how long one step may run before it is stopped and the
delivery goes on without what it would have attached. A timeout past the host's `prepareCeiling`
(an hour unless the operator sets it, [operating](operating.md)) runs no step: the delivery says
so and goes on.

### `prepare.attach`

A two-item list: a whole number of files, at most 100, and a size, at most `256MB`: what one step
may attach. A step that writes more attaches nothing, and the delivery says why.

`prepare.timeout` and `prepare.attach` are both required beside `prepare`, and each is refused
without it. A [source](#sources) named `prepare` is refused.

## Confinement

### `unconfined`

```
unconfined: true
```

**`spore.cmk` only.** The spore's agent starts without `confine` and applies no Landlock of its
own: no seccomp filter and no namespaces, so what `wsexec` runs reaches whatever the user can.
Its cells, jobs, routers and prepare steps are confined as they are for any spore. It is for a
host that cannot confine — `spore doctor` says when one cannot — or for a spore meant to work on
the machine itself; put it in the default sporangium's `spore.cmk` for every spore made after.
`false` is the same as leaving it out. The runner reads it when it starts, so an edit holds from the next
runner on, and `spore show` and the line `send` prints when a turn starts say when a spore is
unconfined.

## A schedule

```
---
when: 0 9 * * 1-5
tz: Europe/Paris
late: 3h
---

Check the sources in data/memory/watchlist.md for what changed since your last report.
If nothing did, end with quiet.
```

A schedule is `schedules/<name>.cmk` in a spore's workspace, where the file name is the schedule's
name. It is written by its operator (`spore schedule set <spore> <name> <file>`, or by hand), or by
the agent under a [`schedules`](#schedules) grant. It uses the same frontmatter grammar as a
definition, including whole-line `#` comments, and takes three fields. Any other field is refused.

| field | value | required | meaning |
|---|---|---|---|
| `when` | a cron expression, or `at <instant>` | yes | when it fires |
| `tz` | an IANA zone, as `Europe/Paris` | with a cron `when`; refused with `at` | the zone whose wall clock a cron expression is read on |
| `late` | duration | no | a firing more than this past its slot is skipped |

- **`when: <cron>`** is five fields: minute, hour, day of month, month, day of week. Seconds and
  years are not accepted. A cron `when` requires `tz`. Daylight saving follows the zone. A slot the
  clock skips runs right after the jump, and a slot the clock repeats runs on the first pass only.
- **`when: at <instant>`** fires once. The instant carries its own offset, as
  `at 2026-10-01T09:00:00+02:00` or `at 2026-10-01T07:00:00Z`, so `tz` is refused beside it. Once
  its time has passed it no longer counts against a `schedules` grant.
- **`late`** is a duration greater than zero. Absent, a firing runs however late it is.

**The body is the message**, said to the spore word for word when the schedule fires. It is
trimmed and must not be empty. It has no identity and no block syntax.

A schedule fires once for its latest slot, however many slots were missed. It does not fire for a
slot before the file's last change. It waits while the spore is running, has asked a question, or
failed its last turn ([README §Turns the clock starts](../packages/spore/README.md#turns-the-clock-starts),
[ARCHITECTURE §Turns the clock starts](../ARCHITECTURE.md#turns-the-clock-starts)).

## An answer check

A spore may keep a check on its own answers, in `checks/` at the workspace root. Before a turn
ends on a plain-text answer, the check reads it. When the check finds something wrong, the answer
goes back to the model once, with what the check said, and the model answers again.

| file | what it is |
|---|---|
| `checks/answer.check` | a program, executable; or `checks/answer.check.js`, run with node |
| `checks/answer.cmk` | a cell, run when there is no program or the program answers `{ "ask": true }` |

These two read the spore's own answers. A cell's answer is read only by the check its precursor
names ([`check`](#check)), another program in the same directory.

The agent can read `checks/` and cannot write it. Put the files in the sporangium the spore is
made from (`sporangia/<name>/checks/`), or in the workspace yourself.

**The program** gets the answer on its standard input and prints one JSON object:

| it prints | what happens |
|---|---|
| `{ "ok": true }` | the answer goes out |
| `{ "tell": "<what is wrong>" }` | the answer goes back to the model with that text, once a turn |
| `{ "ask": true }` | `checks/answer.cmk` decides |

It runs in the workspace, read-only, as a command under `exec` does, and has 10 seconds. A
program that fails, runs out of time or prints anything else lets the answer out.

```sh
#!/bin/sh
if grep -q 'TODO'; then
  printf '{"tell":"the answer still holds a TODO"}'
else
  printf '{"ok":true}'
fi
```

**The cell** is defined like a precursor, with `name: answer`. Its prompt is the answer, and its
reply must be the same JSON object, `ok` or `tell`. It runs on the spore's model unless it names
one of the spore's `cell-models`, and what it spends counts against the turn's `cost`.

```
---
name: answer
rounds: [3, 4]
cost: [0.05, 0.10]
wall: [1m, 2m]
on-wrap: discard
---

You check an answer before it is sent. Say what is wrong only when a claim in it has no source.
```

The answer the model gives after being told goes out whatever the check says of it. A wrapped
turn's answer is checked like any other. A first answer given on the round that reaches a hard
limit is not: no round is left to correct it in. `spore upgrade` does not replace the files in `checks/`;
change them in the workspace. Why it works this way is in
[ARCHITECTURE §Answer checks](../ARCHITECTURE.md#answer-checks).

## Checked after parsing

A file that parses is checked again later:

**When a precursor is spawned:**

- its `name` differs from its file name;
- its `model` names a cell model the spore's `cell-models` lacks;
- an enzyme's path is missing or not executable, or a `<enzyme>.with` path is missing;
- its `check` names no program in `checks/`, or a `<check>.with` path is missing;
- it names a source outside the spore's grant.

**When a turn starts:**

- a `writes` path is not a directory, or overlaps what it must not;
- a source is not described by the host, a `requires` parameter is not narrowed, or a host default
  lies outside the narrowed values;
- a plugin is not allowed, or has changed since it was allowed;
- a `<plugin>.<option>` names an option the plugin does not declare, or a value it does not offer;
- with `memory: vectors`, `memory.json` is missing or the store does not answer.

**On every model call:** the model broker refuses any model the spore's definition does not name.

**When a dream starts:** `dream.precursor` names a precursor that is missing, or does not parse.

**For a triage cell outside any turn:** a precursor named `route-<origin>.cmk` is also refused
`sources`, `enzymes` and `reads` when it runs
([A cell outside any turn](../ARCHITECTURE.md#a-cell-outside-any-turn)).

## Complete examples

### A spore

`spore.cmk`:

```
---
name: research
description: Literature work over a local corpus and a search endpoint
model: anthropic/claude-sonnet-5-5
models: [anthropic/claude-haiku-4-5]
cell-models: [low=anthropic/claude-haiku-4-5, strong=openai/gpt-6.1-sol]
tools: [read, write, edit, exec, wsexec, ask, quiet]
rounds: [40, 45]
cost: [0.50, 0.75]
wall: [10m, 12m]
extend.wall: 3h
extend.cost: 5.00
# the corpus is read-only; the review directory is worked in place
reads: [papers=/srv/papers]
writes: [here=~/projects/review]
sources: [pubmed]
pubmed.collection: [acme-2024, acme-archive]
memory: bm25
push: 5
pull: 20
retain: 10
history: 64000
images: [4, 10MB]
schedules: [4, 1h]
jobs: [2, 2h]
jobs.maxWait: 30m
jobs.writes: [here]
plugins: [browser]
---

You are a research assistant for one review, kept in here/.

The papers in papers/ are the corpus; search pubmed for what is not there. Write
findings into here/, and notes worth keeping into data/memory/.
```

### A precursor with an enzyme

`precursors/chart.cmk`, in the spore above:

```
---
name: chart
description: Turns one CSV table into a PNG chart
model: low
tools: [read, wsexec]
enzymes: [plot=data/tools/plot.py]
plot.with: [data/tools/palette.py]
rounds: [5, 7]
cost: [0.10, 0.15]
wall: [2m, 3m]
on-wrap: discard
---

You turn a table into a chart.

The table is data/table.csv in your workspace. Run plot on it, writing
data/chart.png, then reply with one line naming the chart's axes. If plot
refuses the table, reply with its diagnostic and stop.

:::enzyme plot
plot — reads a CSV with a header row on stdin, writes a PNG on stdout.
Exit 0 on success; any other code means the CSV was malformed, and stderr
says which row.
:::
```

The cell runs it as `node "$SPORE_ENZYME" plot < data/table.csv > data/chart.png` under `wsexec`.
For this spawn to be planned, `data/tools/plot.py` must be executable in the spore's workspace, and
`data/tools/palette.py` must exist.

### Two schedules

`schedules/digest.cmk`, every weekday at nine in Paris, skipped if it cannot start by noon:

```
---
when: 0 9 * * 1-5
tz: Europe/Paris
late: 3h
---

Check the sources in data/memory/watchlist.md for what changed since your last report.
If nothing did, end with quiet.
```

`schedules/deadline.cmk`, once:

```
---
when: at 2026-11-02T08:00:00+01:00
---

The review is due today. Say what is still open in here/.
```
