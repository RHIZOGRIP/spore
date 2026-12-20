# files — `rg`, `fdfind`, `jq`, `tree`, `file`, and two formats

Five commands of this machine, run with `exec`, for finding a file and reading only the part of
it you need. The examples below are run by the plugin's own tests, and the output shown is the
output you get.

```sh
mkdir -p data/site/src data/site/vendor data/site/.cache
printf 'export const port = 8080 // TODO: read it from the environment\n' > data/site/src/server.js
printf 'TODO: nothing, this is a copy\n' > data/site/vendor/lib.js
printf 'TODO: stale\n' > data/site/.cache/last.txt
printf 'vendor/\n' > data/site/.ignore
printf '{"name":"site","scripts":{"start":"node src/server.js"},"dependencies":{"express":"^5.1.0","ws":"^8.18.0"}}\n' > data/site/package.json
printf '%%PDF-1.7\n' > data/site/notes.txt
rg -n TODO data/site
rg -n --no-ignore --hidden --sort path TODO data/site
fdfind -e js . data/site
jq -r '.dependencies | to_entries[] | "\(.key) \(.value)"' data/site/package.json
jq -c '{name, start: .scripts.start}' data/site/package.json
tree -a --charset ascii --noreport data/site
file -b --mime-type data/site/notes.txt data/site/package.json
```
```
data/site/src/server.js:1:export const port = 8080 // TODO: read it from the environment
data/site/.cache/last.txt:1:TODO: stale
data/site/src/server.js:1:export const port = 8080 // TODO: read it from the environment
data/site/vendor/lib.js:1:TODO: nothing, this is a copy
data/site/src/server.js
express ^5.1.0
ws ^8.18.0
{"name":"site","start":"node src/server.js"}
data/site
|-- .cache
|   `-- last.txt
|-- .ignore
|-- notes.txt
|-- package.json
|-- src
|   `-- server.js
`-- vendor
    `-- lib.js
application/pdf
application/json
```

The lines up to the first `rg` only make files to work on.

**`rg` and `fdfind` do not look everywhere.** Both skip hidden files and directories, what an
`.ignore` file names, and, inside a git repository only, what `.gitignore` names. The first `rg`
above finds one of the three files that hold the word. So nothing found is not proof of nothing
there: before you conclude a thing is absent, ask again with `--no-ignore --hidden` (`rg`) or
`-H -I` (`fdfind`). Of a binary file `rg` says only that it matches; `-a` shows the lines.

- **`rg <pattern> <path>`** searches file contents; the pattern is a regular expression, and `-F`
  takes it literally. `-n` numbers lines, `-l` lists only the files, `-c` counts per file, `-i`
  ignores case, `-C 2` adds two lines around each match, `-g '*.md'` keeps to names that match and
  `-t js` to a language. `rg --files <path>` lists what it would search. **It exits 1 when nothing
  matches**, which is an answer and not a failure, and 2 on an error.
- **`fdfind <pattern> <path>`** searches names; the pattern is a regular expression over the file name,
  and `.` matches all. `-e js` keeps an extension, `-t f` files, `-t d` directories, `-d 2` two
  levels, `-g` takes a glob. It exits 0 with nothing found.
- **Order.** Both search several files at once, so the order of results changes from run to run.
  `rg --sort path` and `fdfind … | sort` give the same order every time.
- **`jq <filter> <file>`** reads JSON: take the one field you need out of a large file before
  reading any of it. `-r` prints strings without quotes, `-c` one value per line, `keys` and
  `length` say what an object or a list holds, and `-e` makes a `null` or `false` result exit 1.
- **`tree <dir>`** shows a directory in one call. `-L 2` stops at two levels, `-a` includes
  hidden entries, `-I 'node_modules|.git'` leaves names out, `-d` shows directories only, and
  `--gitignore` leaves out what a `.gitignore` names. `--charset ascii --noreport` keeps the output
  the same on every machine. Bound a large one with `-L`: it has no limit of its own.
- **`file <path>`** says what a file is from its first bytes, whatever its name: above,
  `notes.txt` is a PDF. `-b` leaves the name out and `--mime-type` gives the type alone. Ask before
  you `read` a file you were sent or downloaded, when its name may be wrong.

## TOML and JSON with comments

Your programs can import two libraries, by name, no path, for formats that `JSON.parse` and the
`yaml` library do not read.

`smol-toml` reads and writes TOML: `Cargo.toml`, `pyproject.toml`, a tool's configuration.

```js
import { parse, stringify } from 'smol-toml'
const cargo = parse('[package]\nname = "runner"\nversion = "1.4.0"\n\n[dependencies]\nserde = { version = "1", features = ["derive"] }\n')
cargo.package.version = '1.5.0'
console.log(JSON.stringify(cargo.dependencies))
console.log(stringify(cargo))
```
```
{"serde":{"version":"1","features":["derive"]}}
[package]
name = "runner"
version = "1.5.0"

[dependencies.serde]
version = "1"
features = [ "derive" ]
```

`stringify` writes the values and nothing else: comments are gone and the layout is its own, as
the `serde` line shows. To change one value in a file a person maintains, use `edit` on that line
and `parse` the result to check it.

`jsonc-parser` reads JSON that has comments or trailing commas, such as `tsconfig.json` or an
editor's settings, and changes a value in place with everything else kept as written.

```js
import { applyEdits, modify, parse } from 'jsonc-parser'
const text = '{\n  // what the compiler is told\n  "compilerOptions": { "strict": false, },\n}\n'
const errors = []
console.log(JSON.stringify(parse(text, errors, { allowTrailingComma: true })), errors.length)
console.log(applyEdits(text, modify(text, ['compilerOptions', 'strict'], true, {})))
```
```
{"compilerOptions":{"strict":false}} 0
{
  // what the compiler is told
  "compilerOptions": { "strict": true, },
}
```

`parse` never throws: it returns what it could read and fills `errors`, so check that list is
empty. `modify` takes the path to a value and its new value, `undefined` to remove it.

A cell is not given the libraries: plugins are the root spore's alone. The five commands are the
machine's, so a cell can run them too.
