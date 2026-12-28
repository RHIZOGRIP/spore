import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { makeTools } from '../src/tools/make-tools.js'
import { createCallTrail, readCall } from '../src/core/call-record.js'
import { hostState } from '../src/core/spore-dir.js'
import { shownToModel } from './fixtures/as-shown.js'
import { outsideRoot } from './fixtures/outside-ws.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const WS = resolve(__dirname, '.exec-ro-workspace')

let exec
let wsexec

beforeEach(() => {
  rmSync(WS, { recursive: true, force: true })
  mkdirSync(resolve(WS, 'sub'), { recursive: true })
  mkdirSync(resolve(WS, 'data'), { recursive: true })
  writeFileSync(resolve(WS, 'data/data.txt'), 'alpha\nbeta\n')
  writeFileSync(resolve(WS, 'sub/other.txt'), 'gamma\n')
  const tools = shownToModel(makeTools(WS, 50000, createCallTrail(WS, { runId: 'test', state: hostState(WS) })).fns)
  exec = tools.exec
  wsexec = tools.wsexec
})

afterEach(() => {
  rmSync(WS, { recursive: true, force: true })
})

describe('exec is read-only', () => {
  it('reads the workspace and answers inline without a named out', async () => {
    const meta = JSON.parse(await exec({ command: 'find . -name "*.txt" -type f | sort' }))
    expect(meta.exit).toBe(0)
    expect(meta.files.out.content).toBe('./data/data.txt\n./sub/other.txt\n')
    expect(meta.files.out.path).toBe('calls/test/0001/out')
  })

  it('runs real grep in place of the retired builtin', async () => {
    const meta = JSON.parse(await exec({ command: 'grep -rn beta .' }))
    expect(meta.files.out.content).toMatch(/data\.txt:2:beta/)
  })

  it('reads what a plugin the spore uses ships, wherever the plugin is installed', async () => {
    const plugin = outsideRoot('exec-plugin-reads')
    try {
      writeFileSync(resolve(plugin, 'program.txt'), 'from the plugin\n')
      expect(JSON.parse(await exec({ command: `cat ${plugin}/program.txt` })).exit).not.toBe(0)

      const granted = shownToModel(makeTools(WS, 50000, createCallTrail(WS, { runId: 'plugin', state: hostState(WS) }), { pluginReads: [plugin] }).fns)
      const meta = JSON.parse(await granted.exec({ command: `cat ${plugin}/program.txt` }))
      expect(meta.exit).toBe(0)
      expect(meta.files.out.content).toBe('from the plugin\n')
    } finally {
      rmSync(plugin, { recursive: true, force: true })
    }
  })

  it('cannot write to the workspace', async () => {
    const meta = JSON.parse(await exec({ command: 'echo nope > blocked.txt' }))
    expect(meta.exit).not.toBe(0)
    expect(existsSync(resolve(WS, 'blocked.txt'))).toBe(false)
    expect(meta.files.err.content).toMatch(/Permission denied/)
  })

  // Truncating a file that exists and creating one that does not are different
  // permissions, which is why this is not the test above with another name. It ran
  // `data.txt` — nothing is there, so it was a second creation test.
  it('cannot modify an existing file', async () => {
    const meta = JSON.parse(await exec({ command: 'echo overwritten > data/data.txt' }))
    expect(meta.exit).not.toBe(0)
    expect(meta.files.err.content).toMatch(/Permission denied/)
    expect(readFileSync(resolve(WS, 'data/data.txt'), 'utf8')).toBe('alpha\nbeta\n')
  })

  it('allows /dev/null, which is a sink rather than storage', async () => {
    const meta = JSON.parse(await exec({ command: 'ls missing 2>/dev/null; echo survived' }))
    expect(meta.exit).toBe(0)
    expect(meta.files.out.content).toBe('survived\n')
    expect(meta.files.err).toBe(null)
  })

  it('drops an auto-named out that stayed empty', async () => {
    const meta = JSON.parse(await exec({ command: 'true' }))
    expect(meta.files.out).toBe(null)
    expect(existsSync(resolve(WS, 'calls/test', meta.call, 'out'))).toBe(false)
    // The call's own directory stays: it still holds the record.
    expect(readCall(WS, 'test', meta.call)).not.toBe(null)
  })

  it('honours a caller-named out', async () => {
    const meta = JSON.parse(await exec({ command: 'wc -l < data/data.txt' }))
    expect(meta.files.out.content.trim()).toBe('2')
    const named = JSON.parse(await exec({ command: 'echo hi', out: 'data/kept.txt' }))
    expect(named.files.out.path).toBe('data/kept.txt')
    expect(readFileSync(resolve(WS, 'data/kept.txt'), 'utf8')).toBe('hi\n')
  })

  it('inlines text holding a form feed, the page break pdftotext writes, as ordinary text', async () => {
    const meta = JSON.parse(await exec({ command: "printf 'p1:end\\fp2:start\\n'" }))
    expect(meta.files.out.content).toBe('p1:end\fp2:start\n')
    expect(meta.files.out.controlCharacters).toBeUndefined()
  })

  it('inlines text holding other control characters whole, and names them', async () => {
    const meta = JSON.parse(await exec({ command: "printf '\\033[1;93mwarn\\033[0m \\001\\n'" }))
    expect(meta.files.out.content).toBe('\u001b[1;93mwarn\u001b[0m \u0001\n')
    expect(meta.files.out.controlCharacters).toEqual(['0x01', 'ESC'])
    expect(meta.files.out.withheld).toBeUndefined()
  })

  it('says why it left out a file\'s content', async () => {
    const long = JSON.parse(await exec({ command: 'head -c 5000 /dev/zero | tr "\\0" x' }))
    expect(long.files.out.bytes).toBe(5000)
    expect(long.files.out.content).toBeUndefined()
    expect(long.files.out.withheld).toBe('not shown, over 4096 bytes: nothing of this file is in the conversation. To see it, call read with this path alone, which returns the whole text when it fits. Without read, run a program over it that prints less.')
    const binary = JSON.parse(await exec({ command: "printf 'a\\000b'" }))
    expect(binary.files.out.bytes).toBe(3)
    expect(binary.files.out.content).toBeUndefined()
    expect(binary.files.out.withheld).toBe('not shown, not text: nothing of this file is in the conversation. Run a program that can read it.')
    const latin = JSON.parse(await exec({ command: "printf 'caf\\351'" }))
    expect(latin.files.out.withheld).toBe('not shown, not text: nothing of this file is in the conversation. Run a program that can read it.')
  })

  it('tells a command how many bytes come back inline, in SPORE_INLINE_BYTES', async () => {
    for (const run of [exec, wsexec]) {
      const fits = JSON.parse(await run({ command: 'head -c "$SPORE_INLINE_BYTES" /dev/zero | tr "\\0" x' }))
      expect(fits.files.out.bytes).toBe(4096)
      expect(fits.files.out.content).toHaveLength(4096)
      expect(fits.files.out.withheld).toBeUndefined()
      const over = JSON.parse(await run({ command: 'head -c "$((SPORE_INLINE_BYTES + 1))" /dev/zero | tr "\\0" x' }))
      expect(over.files.out.bytes).toBe(4097)
      expect(over.files.out.content).toBeUndefined()
      expect(over.files.out.withheld).toBe('not shown, over 4096 bytes: nothing of this file is in the conversation. To see it, call read with this path alone, which returns the whole text when it fits. Without read, run a program over it that prints less.')
    }
  })
})

describe('wsexec may write', () => {
  it('writes to the workspace where exec cannot', async () => {
    const meta = JSON.parse(await wsexec({ command: 'echo made > made.txt && echo done', out: 'data/log.txt' }))
    expect(meta.exit).toBe(0)
    expect(readFileSync(resolve(WS, 'made.txt'), 'utf8')).toBe('made\n')
    expect(meta.files.out.content).toBe('done\n')
  })

  it('names stdout itself when out is not given, as exec does', async () => {
    expect(JSON.parse(await wsexec({ command: 'echo x' })).files.out.path).toMatch(/^calls\//)
  })
})

describe('a write exec was refused', () => {
  it('says the refusal was exec\'s, when the error names a place that is writable', async () => {
    const meta = JSON.parse(await exec({ command: 'mkdir -p data/out && echo x > data/out/answers.json' }))
    expect(meta.exit).not.toBe(0)
    expect(meta.hint).toMatch(/exec is read-only/)
    expect(meta.hint).toMatch(/write, edit or wsexec/)
  })

  it('keeps the exit of the last command and explains a denied write earlier in the pipeline', async () => {
    mkdirSync(resolve(WS, 'home'))
    const meta = JSON.parse(await exec({ command: 'touch "$PWD/home/local file" 2>&1 | tail -1' }))
    expect(meta.exit).toBe(0)
    expect(meta.files.err).toBeNull()
    expect(meta.files.out.content).toMatch(/Permission denied/)
    expect(meta.hint).toMatch(/exec is read-only/)
    expect(meta.hint).toMatch(/wsexec/)
    expect(readCall(WS, 'test', meta.call).hint).toBe(meta.hint)
    expect(existsSync(resolve(WS, 'home/local file'))).toBe(false)
  })

  it('finds a refusal on stderr even when the shell continues', async () => {
    const meta = JSON.parse(await exec({ command: 'touch data/blocked || echo continued' }))
    expect(meta.exit).toBe(0)
    expect(meta.files.out.content).toBe('continued\n')
    expect(meta.hint).toMatch(/exec is read-only/)
  })

  it('recognises a write grant by its link and its real path, and names only available tools', async () => {
    const project = resolve(WS, 'sub')
    const grant = shownToModel(makeTools(WS, 50000, createCallTrail(WS, { runId: 'grant', state: hostState(WS) }), {
      writes: [{ name: 'repo', path: project }], tools: ['exec', 'wsexec']
    }).fns)
    for (const path of ['repo/file', project + '/file', resolve(WS, 'repo/file')]) {
      const meta = JSON.parse(await grant.exec({ command: `echo "mkdir ${path}: permission denied"` }))
      expect(meta.hint).toMatch(/wsexec/)
      expect(meta.hint).not.toMatch(/\bedit\b/)
    }
  })

  it('points a system temporary file at the scratch directory exec can already write', async () => {
    const meta = JSON.parse(await exec({ command: "echo 'sh: cannot create /tmp/result: Permission denied'" }))
    expect(meta.hint).toContain('$TMPDIR')
    expect(meta.hint).not.toContain('wsexec')
    expect(JSON.parse(await exec({ command: 'touch "$TMPDIR/result"' })).exit).toBe(0)
  })

  it('does not suggest file tools for a dot path or commands the definition did not grant', async () => {
    const command = 'echo "mkdir: $PWD/home/.cache: permission denied"'
    const meta = JSON.parse(await exec({ command }))
    expect(meta.hint).toContain('wsexec')
    expect(meta.hint).not.toContain('edit')
    const reader = shownToModel(makeTools(WS, 50000, createCallTrail(WS, { runId: 'reader', state: hostState(WS) }), {
      tools: ['exec', 'read']
    }).fns)
    const hint = JSON.parse(await reader.exec({ command: 'touch data/blocked' })).hint
    expect(hint).toContain('exec is read-only')
    expect(hint).not.toMatch(/\b(write|edit|wsexec)\b/)
  })

  it('checks the end of long output without putting the output in the hint', async () => {
    const meta = JSON.parse(await exec({ command: 'head -c 90000 /dev/zero | tr "\\0" x; echo; touch data/private 2>&1 || true' }))
    expect(meta.files.out.content).toBeUndefined()
    expect(meta.hint).toContain('wsexec')
    expect(meta.hint).not.toContain('private')
  })

  it('does not join unrelated lines, path fragments, or a path that leaves a writable directory', async () => {
    for (const path of ['/etc/data/file', 'metadata/file', 'data/../blocked', 'calls/test/0001/out']) {
      const meta = JSON.parse(await exec({ command: `echo data/other >&2; echo "${path}: Permission denied" >&2; exit 1` }))
      expect(meta.hint).toBeUndefined()
    }
  })

  it('says nothing when the failure is not a refused write', async () => {
    const meta = JSON.parse(await exec({ command: 'echo nope >&2; exit 3' }))
    expect(meta.exit).toBe(3)
    expect(meta.hint).toBeUndefined()
  })

  it('says nothing when what was refused is not somewhere the agent could write', async () => {
    const meta = JSON.parse(await exec({ command: 'touch /etc/spore-probe' }))
    expect(meta.exit).not.toBe(0)
    expect(meta.hint).toBeUndefined()
  })

  it('never hints on wsexec, which can write', async () => {
    const meta = JSON.parse(await wsexec({ command: 'touch /etc/spore-probe', out: 'data/w.txt' }))
    expect(meta.exit).not.toBe(0)
    expect(meta.hint).toBeUndefined()
    const message = JSON.parse(await wsexec({ command: 'echo "data/out: Permission denied" >&2; exit 1' }))
    expect(message.hint).toBeUndefined()
  })
})
