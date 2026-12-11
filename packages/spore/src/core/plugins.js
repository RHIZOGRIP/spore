/**
 * Plugins: packages named `spore-plugin-<name>`, installed beside spore, that give the spores
 * using them programs, documentation and precursors. Contract: ARCHITECTURE.md, "Plugins".
 *
 * The core reads a plugin's manifest and runs none of its code. What a manifest names is run
 * by the agent, as any program is, inside its sandbox, which reads each plugin a spore uses and
 * the packages it depends on — never the `node_modules` they share. A plugin's services are the
 * one thing run on the host, by systemd, once the operator defines one with `spore service`.
 */

import { accessSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, statSync, symlinkSync, unlinkSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, normalize, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import semver from 'semver'

import { readConfig, setPlugin, unsetPlugin, CONFIG_FILE } from '../library/config.js'
import { parsedDefinition, parseDefinition, PRECURSOR_DIR, PRECURSOR_EXT } from '../delegation/definition.js'
import { PROVISIONED_MODULES } from '../delegation/agent-env.js'
import { copyAbsent } from '../delegation/precursor-catalog.js'
import { errorText, SporeError } from '../observability/errors.js'
import { native } from '../native.js'
import { systemReadPaths } from '../isolation/sandbox.js'
import { sporangiumOf, sporangiumTree } from './sporangia.js'
import { DATA_DIR, definitionPath, PASSED_THROUGH, PLUGIN_CALLS, PLUGINS_DIR, ROOT_DOCS, RUNTIME_ENV } from './spore-dir.js'
import { TOOL_NAMES } from './tool-names.js'
import { NAMES } from './names.js'
import { variablesIn } from './variables.js'
import { pluginCallRows } from './call-table.js'

const SPORE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const SPORE_PACKAGE = JSON.parse(readFileSync(join(SPORE_ROOT, 'package.json'), 'utf8'))

const PREFIX = 'spore-plugin-'
export const PLUGIN_READS = 'SPORE_PLUGIN_READS'
const MANIFEST_FIELDS = ['works', 'settings', 'options', 'programs', 'describe', 'env', 'contain', 'modules', 'needs', 'sources', 'reference', 'precursors', 'services']
const CONTAIN_FIELDS = ['hide', 'keep', 'missing']
const SERVICE_FIELDS = ['what', 'program', 'instances', 'check']
const SERVICE_NAME = /^[a-z][a-z0-9-]*$/
const SETTING_KINDS = ['port', 'text']
const PLACEHOLDERS = ['name', 'ws', 'data', 'sockets']
const PLACEHOLDER = /\{([^{}]*)\}/g
const OPTION_NAME = /^[A-Za-z][A-Za-z0-9_-]*$/
const OPTION_VALUE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const NEED_NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/

const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)

const ancestors = (path) => {
  const found = []
  for (let dir = dirname(path); dir !== dirname(dir); dir = dirname(dir)) found.push(dir)
  return found
}

const within = (path, dir) => path === dir || path.startsWith(dir + sep)

/**
 * Where plugins are looked for: spore's own `node_modules`, every `node_modules` it is installed
 * under — inside the CLI's, and the global one `npm i -g` puts a plugin in — and, in a checkout,
 * `rust/workspace`'s `node_modules_root`.
 */
export function pluginRoots (root = SPORE_ROOT) {
  const installed = ancestors(root).filter(dir => basename(dir) === 'node_modules')
  const hoisted = native.nodeModulesRoot(root)
  return [...new Set([join(root, 'node_modules'), ...installed, ...(hoisted ? [hoisted] : [])])].filter(dir => existsSync(dir))
}

export function installedPlugins (roots = pluginRoots()) {
  const found = []
  for (const root of roots) {
    const add = (packageName) => found.push({ name: basename(packageName).slice(PREFIX.length), package: packageName, dir: join(root, packageName), root })
    for (const entry of readdirSync(root).sort()) {
      if (entry.startsWith(PREFIX)) add(entry)
      if (!entry.startsWith('@')) continue
      for (const inner of readdirSync(join(root, entry)).sort()) {
        if (inner.startsWith(PREFIX)) add(`${entry}/${inner}`)
      }
    }
  }
  return found
}

function findPlugin (name, roots) {
  const found = installedPlugins(roots).filter(p => p.name === name)
  if (!found.length) {
    throw new SporeError(`no plugin "${name}" is installed beside spore`, {
      type: 'PLUGIN_NOT_INSTALLED',
      detail: `a plugin is a package named ${PREFIX}${name}, installed where spore is — ${roots.join(', ') || 'no node_modules found'}`
    })
  }
  if (found.length > 1) {
    throw new SporeError(`two packages are plugin "${name}" — ${found.map(p => p.package).join(' and ')}`, {
      type: 'PLUGIN_AMBIGUOUS',
      detail: 'uninstall one of them'
    })
  }
  return found[0]
}

function readManifest (found) {
  const refuse = (problem, detail) => new SporeError(`plugin ${found.name} (${found.package}) ${problem}`, { type: 'PLUGIN_INVALID', detail })
  let pkg
  try {
    pkg = JSON.parse(readFileSync(join(found.dir, 'package.json'), 'utf8'))
  } catch (err) {
    throw refuse('has no readable package.json', err.message)
  }
  if (!isRecord(pkg.spore)) {
    throw refuse('has no "spore" manifest in its package.json', `the manifest says what the plugin gives: ${MANIFEST_FIELDS.join(', ')}`)
  }
  return { pkg, manifest: pkg.spore, refuse }
}

const installedFrom = (dir, pkg) => [dir, ...ancestors(dir)].map(at => join(at, 'node_modules', pkg)).find(at => existsSync(at))

/**
 * The plugin and every package it depends on, as Node resolves them from it, each its real
 * directory: what the sandbox grants an agent using it.
 */
function closure (found, refuse) {
  const dirs = new Set()
  const visit = (dir) => {
    const real = realpathSync(dir)
    if (dirs.has(real)) return
    dirs.add(real)
    const pkg = JSON.parse(readFileSync(join(real, 'package.json'), 'utf8'))
    for (const [names, required] of [[pkg.dependencies, true], [pkg.optionalDependencies, false]]) {
      for (const name of Object.keys(names ?? {})) {
        const at = installedFrom(real, name)
        if (at) visit(at)
        else if (required) throw refuse(`depends on ${name}, which is not installed`, `installing the plugin installs what it depends on — reinstall ${found.package}`)
      }
    }
  }
  visit(found.dir)
  return [...dirs]
}

/** `./bin/x` in the plugin, or `<package>/<path>` in a package it depends on. */
function locate (found, spec, refuse) {
  if (typeof spec !== 'string' || !spec || isAbsolute(spec)) {
    throw refuse(`names a program as "${spec}"`, 'a program is ./<path> in the plugin, or <package>/<path> in one it depends on')
  }
  if (spec.startsWith('./')) return inside(found, spec, refuse)
  const parts = spec.split('/')
  const depth = spec.startsWith('@') ? 2 : 1
  const pkg = parts.slice(0, depth).join('/')
  const home = installedFrom(found.dir, pkg)
  if (!home) throw refuse(`names a program in ${pkg}, which is not installed`, `installing the plugin installs what it depends on — reinstall ${found.package}`)
  return join(home, ...parts.slice(depth))
}

function inside (found, path, refuse) {
  const at = typeof path === 'string' ? resolve(found.dir, path) : null
  if (!at || isAbsolute(path) || !within(at, found.dir)) {
    throw refuse(`names ${path}, outside itself`, 'paths in a manifest are relative to the plugin')
  }
  if (!existsSync(at)) throw refuse(`names ${path}, which it does not contain`, 'a published plugin carries every file its manifest names — check its package.json "files"')
  return at
}

const upper = (name) => name.toUpperCase().replace(/[^A-Z0-9]/g, '_')

/**
 * A plugin may not set what the runtime sets, or it would quietly win over it or lose to it.
 * `SPORE_*` is the runtime's except the plugin's own prefix: `SPORE_BROWSER` for `browser`.
 */
function checkEnvName (found, name, refuse) {
  const own = `SPORE_${upper(found.name)}`
  const reserved = RUNTIME_ENV.includes(name) || PASSED_THROUGH.includes(name) ||
    (name.startsWith('SPORE_') && name !== own && !name.startsWith(`${own}_`))
  if (!NAMES.variable.pattern.test(name) || reserved) {
    throw refuse(`sets ${name}, which it may not`, `a plugin's variables are its own: ${own} or ${own}_*, or a name the runtime does not set`)
  }
}

const fits = (kind, value) => kind === 'port'
  ? Number.isInteger(value) && value >= 1 && value <= 65535
  : typeof value === 'string' && value.length > 0

/**
 * A plugin, installed and checked: its manifest read, what it names found, its precursors
 * parsed. `settings` are the host's for it, checked against what it declares; null checks the
 * plugin alone, which is what listing one needs.
 */
export function checkPlugin (found, settings = null) {
  const { pkg, manifest, refuse } = readManifest(found)
  if (manifest.routes !== undefined) throw refuse('has routes, which spore no longer reads', 'a program it offers is one of its programs, as "programs": { "SPORE_PDF_PAGES": "./bin/pages.js" }, and a spore binds one with prepare: in its spore.cmk')
  const unknown = Object.keys(manifest).filter(key => !MANIFEST_FIELDS.includes(key))
  if (unknown.length) throw refuse(`has a manifest field spore does not know — ${unknown.join(', ')}`, `a manifest takes ${MANIFEST_FIELDS.join(', ')}`)

  const range = manifest.works
  if (typeof range !== 'string' || !semver.validRange(range)) {
    throw refuse('does not say which spore it works with', `works names the ${SPORE_PACKAGE.name} versions it works with, as "works": ">=0.3 <1"`)
  }
  if (!semver.satisfies(SPORE_PACKAGE.version, range, { includePrerelease: true })) {
    throw new SporeError(`plugin ${found.name} (${found.package} ${pkg.version}) does not work with this spore`, {
      type: 'PLUGIN_INCOMPATIBLE',
      detail: `it works with ${SPORE_PACKAGE.name} ${range}, and this is ${SPORE_PACKAGE.version}`
    })
  }

  const kinds = manifest.settings ?? {}
  if (!isRecord(kinds) || Object.values(kinds).some(kind => !SETTING_KINDS.includes(kind))) {
    throw refuse('declares settings spore cannot read', `settings maps each to its kind — ${SETTING_KINDS.join(' or ')}`)
  }
  if (settings) {
    for (const key of Object.keys(settings)) {
      if (!(key in kinds)) {
        throw new SporeError(`plugin ${found.name} has no setting "${key}"`, {
          type: 'PLUGIN_SETTING_UNKNOWN',
          detail: Object.keys(kinds).length ? `it takes ${Object.keys(kinds).join(', ')}` : 'it takes none'
        })
      }
    }
    for (const [key, kind] of Object.entries(kinds)) {
      if (settings[key] === undefined) {
        throw new SporeError(`plugin ${found.name} needs ${key}`, { type: 'PLUGIN_SETTING_MISSING', detail: `spore plugin allow ${found.name} ${key}=<${kind}>` })
      }
      if (!fits(kind, settings[key])) {
        throw new SporeError(`plugin ${found.name} has a ${key} that is not a ${kind} — ${settings[key]}`, {
          type: 'PLUGIN_SETTING_INVALID',
          detail: kind === 'port' ? 'a port is a whole number from 1 to 65535' : 'text is a non-empty string'
        })
      }
    }
  }

  const options = checkOptions(manifest.options ?? {}, refuse)
  const known = [...PLACEHOLDERS, ...Object.keys(kinds).map(key => `settings.${key}`), ...Object.keys(options).map(name => `options.${name}`)]

  const reads = closure(found, refuse)
  const programs = {}
  if (!isRecord(manifest.programs ?? {})) throw refuse('has programs that are not a map', 'programs maps a variable to the program it names, as { "SPORE_X": "./bin/x" }')
  for (const [name, spec] of Object.entries(manifest.programs ?? {})) {
    checkEnvName(found, name, refuse)
    programs[name] = runnable(found, `a program ${name}`, forThisMachine(name, spec, refuse), reads, refuse)
  }

  const env = {}
  if (!isRecord(manifest.env ?? {})) throw refuse('has an env that is not a map', 'env maps a variable to its value, as { "X_PORT": "{settings.port}" }')
  for (const [name, template] of Object.entries(manifest.env ?? {})) {
    checkEnvName(found, name, refuse)
    if (name in programs) throw refuse(`sets ${name} as a program and in env`, 'one or the other')
    if (typeof template !== 'string') throw refuse(`sets ${name} to something other than text`, 'env values are strings, with {placeholders}')
    checkPlaceholders(`sets ${name}`, template, known, refuse)
    env[name] = template
  }

  const contain = checkContain(manifest.contain, known, refuse)

  const modules = checkModules(pkg, manifest.modules ?? [], found, refuse)
  const needs = checkNeeds(manifest.needs ?? [], found, refuse)
  const sources = checkSources(manifest.sources ?? {}, refuse)

  const reference = manifest.reference === undefined ? null : inside(found, manifest.reference, refuse)
  if (reference && !statSync(reference).isFile()) throw refuse(`names a reference that is not a file — ${manifest.reference}`, 'the reference is one markdown file')

  const precursors = []
  if (manifest.precursors !== undefined) {
    const dir = inside(found, manifest.precursors, refuse)
    for (const file of readdirSync(dir).filter(f => f.endsWith(PRECURSOR_EXT)).sort()) {
      const parsed = parseDefinition(readFileSync(join(dir, file), 'utf8'), { knownTools: TOOL_NAMES, cell: true })
      if (parsed.error) throw refuse(`has a precursor ${file} that does not parse — ${parsed.error}`, 'a precursor is checked as a cell\'s definition')
      if (`${parsed.name}${PRECURSOR_EXT}` !== file) throw refuse(`has a precursor ${file} named ${parsed.name}`, 'a precursor is spawned by its file name, so the two agree')
      precursors.push({ name: parsed.name, path: join(dir, file) })
    }
  }

  const services = checkServices(found, manifest.services ?? {}, refuse)
  const describe = checkDescribe(found, manifest.describe ?? [], Object.keys(programs), refuse)

  return { name: found.name, package: found.package, version: pkg.version, dir: found.dir, range, kinds, settings, options, programs, describe, env, contain, modules, needs, sources, reference, precursors, reads, services }
}

/** A program's path with `{arch}` filled as Node names this machine's, x64 or arm64: the one placeholder a program takes. */
function forThisMachine (name, spec, refuse) {
  if (typeof spec !== 'string') return spec
  for (const [, key] of spec.matchAll(PLACEHOLDER)) {
    if (key !== 'arch') throw refuse(`names a program ${name} with {${key}}, which spore does not fill in a program`, 'a program takes {arch}, this machine\'s as Node names it — x64 or arm64')
  }
  return spec.replaceAll('{arch}', process.arch)
}

/** `spec` located and checked as something run: there, executable, inside the plugin's reads. */
function runnable (found, what, spec, reads, refuse) {
  const path = locate(found, spec, refuse)
  if (!existsSync(path) || !statSync(path).isFile()) throw refuse(`names ${what} that is not there — ${path}`, 'reinstall it')
  try {
    accessSync(path, constants.X_OK)
  } catch {
    throw refuse(`names ${what} that is not executable — ${path}`, 'a program is run, so it needs its executable bit')
  }
  if (!reads.some(dir => within(realpathSync(path), dir))) {
    throw refuse(`names ${what} outside itself and what it depends on — ${realpathSync(path)}`, 'only what the sandbox reads can run: the plugin and its dependencies')
  }
  return path
}

function checkDescribe (found, describe, programs, refuse) {
  if (!Array.isArray(describe) || !describe.every(isRecord)) {
    throw refuse('has a describe that is not a list', 'describe lists how a call of each of its programs is shown, as [{ "program": "^\\"?\\\\$SPORE_X", "title": "using x", "category": "execute" }]')
  }
  try {
    return pluginCallRows(found.name, describe, programs)
  } catch (err) {
    throw refuse(`has a describe spore cannot use — ${err.message}`, 'each row matches a command running one of its programs, with a title and a category')
  }
}

function checkPlaceholders (what, template, known, refuse) {
  for (const [, key] of template.matchAll(PLACEHOLDER)) {
    if (!known.includes(key)) throw refuse(`${what} with {${key}}, which spore does not fill`, `placeholders are ${PLACEHOLDERS.map(p => `{${p}}`).join(', ')}, {settings.<key>} for a declared setting and {options.<name>} for a declared option`)
  }
}

/**
 * How a spore may have the plugin serve it, each option chosen in its spore.cmk as
 * `<plugin>.<option>: <value>` — one of `values`, and `default` where it says none.
 */
function checkOptions (declared, refuse) {
  const shape = 'options maps each to the values a spore may choose and the one it gets otherwise, as { "profile": { "values": ["ephemeral", "persistent"], "default": "ephemeral" } }'
  if (!isRecord(declared)) throw refuse('has options that are not a map', shape)
  for (const [name, spec] of Object.entries(declared)) {
    if (!OPTION_NAME.test(name)) throw refuse(`has an option named "${name}"`, 'an option is named in letters, digits, - and _, starting with a letter')
    if (!isRecord(spec) || Object.keys(spec).sort().join() !== 'default,values') throw refuse(`has an option ${name} spore cannot read`, shape)
    const { values } = spec
    if (!Array.isArray(values) || !values.length || !values.every(value => typeof value === 'string' && OPTION_VALUE.test(value)) || new Set(values).size !== values.length) {
      throw refuse(`has an option ${name} whose values spore cannot read`, 'values lists each value once, in letters, digits, ., - and _, starting with a letter or a digit')
    }
    if (!values.includes(spec.default)) throw refuse(`has an option ${name} whose default is not one of its values`, `default is ${values.join(' or ')}`)
  }
  return declared
}

/**
 * A directory of the host a plugin hides from a contained spore, and the one inside it the spore
 * keeps in view, if any — its own socket among the sockets of every spore, say — with what it
 * means when that directory is not there. `confine --contain` lays it out; a spore not contained
 * is refused.
 */
function checkContain (declared, known, refuse) {
  if (declared === undefined) return null
  const shape = 'contain is { "hide": "<a directory>" }, or with "keep": "<a directory inside it>" and "missing": "<what it means when keep is not there>"'
  if (!isRecord(declared) || !('hide' in declared) || Object.keys(declared).some(key => !CONTAIN_FIELDS.includes(key)) || ('keep' in declared) !== ('missing' in declared)) {
    throw refuse('has a contain spore cannot read', shape)
  }
  for (const field of CONTAIN_FIELDS.filter(field => field in declared)) {
    if (typeof declared[field] !== 'string' || !declared[field]) throw refuse(`has a contain whose ${field} is not text`, shape)
    checkPlaceholders(`sets contain.${field}`, declared[field], known, refuse)
  }
  return declared
}

/**
 * Endpoints the plugin describes as the host's `sources.json` does: the runner holds them and
 * fills their `${SECRET}`s from its own environment, so neither the address nor the key reaches
 * an agent. A spore using the plugin is granted them; the runner checks each fully when it starts.
 */
function checkSources (declared, refuse) {
  if (!isRecord(declared)) throw refuse('has sources that are not a map', 'sources maps a name to an endpoint, as { "web": { "url": "https://…" } }')
  for (const [name, spec] of Object.entries(declared)) {
    if (!SERVICE_NAME.test(name)) throw refuse(`has a source named "${name}"`, 'a source is named in lower-case letters, digits and -, starting with a letter')
    if (!isRecord(spec) || typeof spec.url !== 'string' || !/^https?:\/\//.test(spec.url)) {
      throw refuse(`has a source ${name} with no http:// or https:// url`, 'a source is described as the host\'s sources.json describes one: url, and headers, query, requires, methods or paths')
    }
    const wrong = misplaced(spec)
    if (wrong) throw refuse(`has a source ${name} with ${wrong.found} in ${wrong.where}`, wrong.why)
  }
  return declared
}

/** Libraries an agent's own programs may import, each one of the plugin's own dependencies, by where it is installed. */
function checkModules (pkg, declared, found, refuse) {
  if (!Array.isArray(declared)) throw refuse('has modules that are not a list', 'modules names the dependencies an agent\'s programs may import, as ["sharp"]')
  const modules = {}
  for (const name of declared) {
    if (typeof name !== 'string' || !(name in (pkg.dependencies ?? {}))) {
      throw refuse(`offers a module ${name} it does not depend on`, 'a module is one of the plugin\'s own dependencies, so the sandbox already reads it')
    }
    if (PROVISIONED_MODULES.includes(name)) throw refuse(`offers ${name}, which every spore is already given`, 'drop it from modules')
    modules[name] = realpathSync(installedFrom(found.dir, name))
  }
  return modules
}

const executable = (path) => {
  if (!statSync(path, { throwIfNoEntry: false })?.isFile()) return false
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * Programs of the machine the plugin's reference tells an agent to run, each by where the agent's
 * `PATH` finds it: one the machine lacks, or keeps where no sandbox reads, refuses the plugin.
 */
function checkNeeds (declared, found, refuse) {
  if (!Array.isArray(declared) || !declared.every(name => typeof name === 'string' && NEED_NAME.test(name)) || new Set(declared).size !== declared.length) {
    throw refuse('has needs that are not a list of program names', 'needs names each program of the machine an agent runs for it, once, by the name it is run under, as ["qpdf"]')
  }
  const path = native.agentPath(process.env.SPORE_PATH, process.execPath).split(':')
  const granted = systemReadPaths().filter(dir => existsSync(dir)).map(dir => realpathSync(dir))
  const needs = {}
  for (const name of declared) {
    const at = path.map(dir => join(dir, name)).find(executable)
    if (!at) {
      throw new SporeError(`plugin ${found.name} needs ${name}, which this machine does not have`, {
        type: 'PLUGIN_NEED_MISSING',
        detail: `install it where an agent finds its programs — ${path.join(', ')} — then spore plugin allow ${found.name}`
      })
    }
    if (!granted.some(dir => within(realpathSync(at), dir))) {
      throw new SporeError(`plugin ${found.name} needs ${name}, which is at ${realpathSync(at)}, where no sandbox reads`, {
        type: 'PLUGIN_NEED_MISSING',
        detail: `an agent runs what its sandbox reads — ${granted.join(', ')}`
      })
    }
    needs[name] = at
  }
  return needs
}

/**
 * A service is a Node program the host runs under systemd, outside every sandbox, and spore
 * writes its unit: the manifest says what it is and which file starts it, never a unit line.
 */
function checkServices (found, declared, refuse) {
  if (!isRecord(declared)) throw refuse('has services that are not a map', 'services maps a name to what the host runs, as { "relay": { "what": "…", "program": "./bin/relay.js" } }')
  const services = {}
  for (const [name, spec] of Object.entries(declared)) {
    if (!SERVICE_NAME.test(name)) throw refuse(`has a service named "${name}"`, 'a service is named in lower-case letters, digits and -, starting with a letter')
    if (!isRecord(spec)) throw refuse(`has a service ${name} that is not a map`, `a service takes ${SERVICE_FIELDS.join(', ')}`)
    const unknown = Object.keys(spec).filter(key => !SERVICE_FIELDS.includes(key))
    if (unknown.length) throw refuse(`has a service ${name} with a field spore does not know — ${unknown.join(', ')}`, `a service takes ${SERVICE_FIELDS.join(', ')}`)
    if (typeof spec.what !== 'string' || !spec.what) throw refuse(`has a service ${name} that does not say what it is`, 'what is the line spore service ls shows for it')
    const program = inside(found, spec.program, refuse)
    if (!statSync(program).isFile()) throw refuse(`has a service ${name} whose program is not a file — ${spec.program}`, 'the program is the script Node starts')
    const instances = spec.instances ?? null
    if (instances !== null && !(isRecord(instances) && Object.keys(instances).join() === 'called' && SERVICE_NAME.test(instances.called))) {
      throw refuse(`has a service ${name} with instances spore cannot read`, `instances takes what one is called and nothing else, as { "called": "bot" }: each one is ${name}/<instance>.json beside config.json`)
    }
    const check = spec.check ?? null
    if (check !== null && !(Array.isArray(check) && check.every(arg => typeof arg === 'string' && arg))) {
      throw refuse(`has a service ${name} whose check is not a list of arguments`, 'check is what the program is given to test that it can start, as ["--check"]')
    }
    services[name] = { what: spec.what, program, instances, check }
  }
  return services
}

function filled (plugin, ws) {
  const values = {
    name: basename(ws),
    ws,
    data: join(ws, DATA_DIR),
    sockets: native.sporeSocketDir(ws),
    ...Object.fromEntries(Object.entries(plugin.settings).map(([key, value]) => [`settings.${key}`, String(value)])),
    ...Object.fromEntries(Object.entries(plugin.chosen).map(([name, value]) => [`options.${name}`, value]))
  }
  return (template) => template.replace(PLACEHOLDER, (_, key) => values[key])
}

function fill (plugin, ws) {
  const value = filled(plugin, ws)
  return {
    ...plugin.programs,
    ...Object.fromEntries(Object.entries(plugin.env).map(([name, template]) => [name, value(template)]))
  }
}

/** The plugin's `contain` for this spore, `{ plugin, hide, keep, missing }`, or null. */
function keptOf (plugin, ws) {
  if (!plugin.contain) return null
  const value = filled(plugin, ws)
  const plain = (path) => isAbsolute(path) && normalize(path) === path && !path.endsWith(sep)
  const hide = value(plugin.contain.hide)
  if (plugin.contain.keep === undefined) {
    if (plain(hide)) return { plugin: plugin.name, hide }
    throw new SporeError(`plugin ${plugin.name} hides ${hide}, which is not a directory`, {
      type: 'PLUGIN_CONTAIN_INVALID',
      detail: `it is an absolute path, written plainly — check spore plugin show ${plugin.name}`
    })
  }
  const [keep, missing] = [value(plugin.contain.keep), value(plugin.contain.missing)]
  if (!plain(hide) || !plain(keep) || !keep.startsWith(`${hide}${sep}`)) {
    throw new SporeError(`plugin ${plugin.name} keeps ${keep}, which is not a directory inside the ${hide} it hides`, {
      type: 'PLUGIN_CONTAIN_INVALID',
      detail: `both are absolute paths, written plainly, and one lies inside the other — check spore plugin show ${plugin.name}`
    })
  }
  return { plugin: plugin.name, hide, keep, missing }
}

const overlapping = (a, b) => a === b || a.startsWith(`${b}${sep}`) || b.startsWith(`${a}${sep}`)

/**
 * What a contained process of this spore keeps in view of what its plugins hide — the agent's,
 * a job's, a router's, a prepare step's, a cell's outside any turn — with nothing copied or linked.
 */
export function containOf (ws, { config = readConfig(), roots = pluginRoots() } = {}) {
  const used = usedPlugins(ws, config, roots)
  return used ? [...used.agent, ...used.prepare].map(plugin => keptOf(plugin, ws)).filter(Boolean) : []
}

/**
 * The plugins the spore's definition uses, each allowed and checked: `agent`, those `plugins:`
 * gives its turns, and `prepare`, those only `prepare:` names; null with no readable definition.
 */
function usedPlugins (ws, config, roots) {
  if (!existsSync(definitionPath(ws))) return null
  const definition = parsedDefinition(ws)
  if (definition.error) return null
  const checked = (name, how, field) => {
    const allowed = config.plugins?.[name]
    if (!allowed) {
      throw new SporeError(`${ws} ${how} plugin "${name}", which is not allowed`, {
        type: 'PLUGIN_NOT_ALLOWED',
        detail: `spore plugin allow ${name}, or drop it from ${field}: in its spore.cmk`
      })
    }
    return allowedPlugin(name, allowed, roots)
  }
  const preparing = [...new Set((definition.prepare?.steps ?? []).map(step => step.plugin))].filter(name => !definition.plugins.includes(name))
  return {
    agent: definition.plugins.map(name => chosenFor(ws, checked(name, 'uses', 'plugins'), definition.pluginOptions[name] ?? {})),
    prepare: preparing.map(name => chosenFor(ws, checked(name, 'prepares deliveries with', 'prepare'), {}))
  }
}

/** The plugin with `chosen`, the value of each of its options for this spore: the one its spore.cmk sets, or the default. */
function chosenFor (ws, plugin, set) {
  const names = Object.keys(plugin.options)
  for (const [name, value] of Object.entries(set)) {
    const declared = plugin.options[name]
    if (!declared) {
      throw new SporeError(`${ws} sets ${plugin.name}.${name}, which plugin ${plugin.name} does not take`, {
        type: 'PLUGIN_OPTION_UNKNOWN',
        detail: names.length ? `it takes ${names.map(n => `${plugin.name}.${n}`).join(', ')}` : 'it takes no options — drop the line from its spore.cmk'
      })
    }
    if (!declared.values.includes(value)) {
      throw new SporeError(`${ws} sets ${plugin.name}.${name} to ${value}, which it cannot be`, {
        type: 'PLUGIN_OPTION_INVALID',
        detail: `${plugin.name}.${name} is ${declared.values.join(' or ')}`
      })
    }
  }
  const defaults = Object.fromEntries(Object.entries(plugin.options).map(([name, spec]) => [name, spec.default]))
  return { ...plugin, chosen: { ...defaults, ...set } }
}

/** What `allow` records of a plugin: the settings it was given, and which installed copy it was. */
const recordOf = (plugin) => ({ settings: plugin.settings, version: plugin.version, dir: realpathSync(plugin.dir) })

/** The plugin as allowed, refused when the installed copy is not the one that was. */
function allowedPlugin (name, allowed, roots) {
  const plugin = checkPlugin(findPlugin(name, roots), allowed.settings)
  const now = recordOf(plugin)
  if (now.version !== allowed.version || now.dir !== allowed.dir) {
    throw new SporeError(`plugin ${name} changed since it was allowed — ${allowed.version} at ${allowed.dir}, now ${now.version} at ${now.dir}`, {
      type: 'PLUGIN_CHANGED',
      detail: `spore plugin allow ${name} accepts the installed one`
    })
  }
  return plugin
}

/**
 * A path inside one the sandbox grants already, or inside another plugin's, would add nothing
 * but a rule toward the most `confine` takes: a plugin installed beside spore adds none.
 */
function readsOf (plugins) {
  const reads = [...new Set(plugins.flatMap(plugin => plugin.reads))]
  const granted = systemReadPaths().filter(path => existsSync(path)).map(path => realpathSync(path))
  return reads.filter(path => !granted.some(dir => within(path, dir)) && !reads.some(other => other !== path && within(path, other)))
}

/**
 * A definition that does not parse gets nothing here: the agent refuses it, and the turn it
 * records says why.
 *
 * @returns {{ env: Record<string, string>, plugins: object[], sources: object, contain: object[] }}
 * `env` is for the agent, through the runner; it carries `SPORE_PLUGIN_READS`, what the agent's
 * sandbox grants it of the plugins, when there are any. `sources` are the plugins' endpoints, for
 * the runner alone. Everything but `contain` comes of the plugins `plugins:` names; `contain`, the
 * spore's one view, of those `prepare:` names too.
 */
export function preparePlugins (ws, { config = readConfig(), roots = pluginRoots() } = {}) {
  const used = usedPlugins(ws, config, roots)
  if (!used) return { env: {}, plugins: [], sources: {}, contain: [] }
  const contain = []
  for (const plugin of [...used.agent, ...used.prepare]) {
    const kept = keptOf(plugin, ws)
    if (!kept) continue
    const other = contain.find(k => overlapping(k.hide, kept.hide))
    if (other) throw new SporeError(`plugins ${other.plugin} and ${plugin.name} both hide ${kept.hide}`, { type: 'PLUGIN_CONFLICT', detail: 'a spore can use one of them, not both' })
    contain.push(kept)
  }
  const env = {}
  const from = {}
  const modules = {}
  const sources = {}
  const describedBy = {}
  const calls = []
  const plugins = []
  for (const plugin of used.agent) {
    const { name } = plugin
    for (const [key, value] of Object.entries(fill(plugin, ws))) {
      if (from[key]) {
        throw new SporeError(`plugins ${from[key]} and ${name} both set ${key}`, { type: 'PLUGIN_CONFLICT', detail: 'a spore can use one of them, not both' })
      }
      from[key] = name
      env[key] = value
    }
    for (const [module, dir] of Object.entries(plugin.modules)) {
      if (modules[module]) {
        throw new SporeError(`plugins ${modules[module].from} and ${name} both offer ${module}`, { type: 'PLUGIN_CONFLICT', detail: 'a spore can use one of them, not both' })
      }
      modules[module] = { dir, from: name }
    }
    for (const [source, spec] of Object.entries(plugin.sources)) {
      if (describedBy[source]) {
        throw new SporeError(`plugins ${describedBy[source]} and ${name} both describe the source ${source}`, { type: 'PLUGIN_CONFLICT', detail: 'a spore can use one of them, not both' })
      }
      describedBy[source] = name
      sources[source] = spec
    }
    if (plugin.reference) copyAbsent(plugin.reference, join(ws, PLUGINS_DIR, `${name}.md`))
    for (const precursor of plugin.precursors) copyAbsent(precursor.path, join(ws, PRECURSOR_DIR, basename(precursor.path)))
    calls.push(...plugin.describe)
    plugins.push(plugin)
  }
  linkModules(ws, Object.fromEntries(Object.entries(modules).map(([module, { dir }]) => [module, dir])))
  if (plugins.length) env[PLUGIN_READS] = JSON.stringify(readsOf(plugins))
  if (calls.length) env[PLUGIN_CALLS] = JSON.stringify(calls)
  return { env, plugins, sources, contain }
}

/**
 * `<ws>/node_modules` holds one link per library a spore is offered: the provisioned ones,
 * `provisionModules`'s to keep, and those of the plugins it uses. A link no longer offered
 * goes, so dropping a plugin takes its libraries with it; what is not a link was not put
 * there by spore and is left alone.
 */
function linkModules (ws, modules) {
  const dir = join(ws, 'node_modules')
  const present = !existsSync(dir)
    ? []
    : readdirSync(dir).flatMap(entry => entry.startsWith('@') ? readdirSync(join(dir, entry)).map(inner => `${entry}/${inner}`) : [entry])
  for (const name of present) {
    const at = join(dir, name)
    if (!lstatSync(at).isSymbolicLink() || PROVISIONED_MODULES.includes(name)) continue
    if (modules[name] !== readlinkSync(at)) unlinkSync(at)
  }
  for (const [name, target] of Object.entries(modules)) {
    const at = join(dir, name)
    if (lstatSync(at, { throwIfNoEntry: false })) continue
    mkdirSync(dirname(at), { recursive: true })
    symlinkSync(target, at)
  }
}

/**
 * The documentation at a workspace's root that is not what is installed: its sporangium's
 * `reference.md` and `libraries.md`, and the reference of each plugin it uses. Copied when absent and replaced only by `upgrade`,
 * so a newer package does not change what a spore was told without its operator knowing.
 * Whether a file differs because the package moved or because someone edited it, nothing
 * here can tell, and nothing claims to.
 *
 * A plugin that is not allowed, not installed or not valid is left out: `send` refuses it, and
 * says why.
 */
export function differingDocs (ws, { config = readConfig(), roots = pluginRoots() } = {}) {
  const tree = sporangiumTree(sporangiumOf(ws), { configFile: config.file })
  const docs = ROOT_DOCS.map(file => ({ file, installed: tree.get(file) }))
  const definition = existsSync(definitionPath(ws))
    ? parsedDefinition(ws)
    : { error: 'absent' }
  const installed = installedPlugins(roots)
  for (const name of definition.error ? [] : definition.plugins) {
    const found = installed.filter(p => p.name === name)
    if (!config.plugins?.[name] || found.length !== 1) continue
    let plugin
    try {
      plugin = checkPlugin(found[0])
    } catch {
      continue
    }
    if (plugin.reference) docs.push({ file: join(PLUGINS_DIR, `${name}.md`), installed: plugin.reference })
  }
  return docs.filter(({ file, installed }) => {
    const at = join(ws, file)
    return existsSync(at) && !readFileSync(at).equals(readFileSync(installed))
  })
}

export function upgradeDocs (ws, options = {}) {
  const replaced = differingDocs(ws, options)
  for (const { file, installed } of replaced) {
    const at = join(ws, file)
    const staged = join(dirname(at), `.${basename(at)}.${process.pid}`)
    copyFileSync(installed, staged)
    renameSync(staged, at)
  }
  return { ws, replaced: replaced.map(d => d.file) }
}

export const secretsIn = (described) => variablesIn(JSON.stringify(described))

/**
 * A placeholder in a source's spec the runner would refuse, as `{ found, where, why }`, or null:
 * a header may hold `{name}` and no other, and nothing else may hold it.
 */
export function misplaced (spec) {
  if (!isRecord(spec)) return null
  const found = native.misplaced(JSON.stringify(spec))
  return found === null ? null : JSON.parse(found)
}

const describe = (plugin) => ({
  name: plugin.name,
  package: plugin.package,
  version: plugin.version,
  dir: plugin.dir,
  works: plugin.range,
  settings: plugin.kinds,
  options: plugin.options,
  programs: plugin.programs,
  env: plugin.env,
  contain: plugin.contain,
  reference: plugin.reference,
  modules: Object.keys(plugin.modules),
  needs: plugin.needs,
  sources: Object.keys(plugin.sources),
  secrets: secretsIn(plugin.sources),
  precursors: plugin.precursors.map(p => p.name),
  reads: plugin.reads,
  services: Object.keys(plugin.services)
})

/**
 * The program `variable` names among the `programs` of the allowed plugin `plugin`, for the runtime
 * to run: `{ program, reads }`, the program and what it may read of the plugin and its dependencies.
 */
export function pluginProgram (plugin, variable, { config = readConfig(), roots = pluginRoots() } = {}) {
  const allowed = config.plugins?.[plugin]
  if (!allowed) throw new SporeError(`plugin ${plugin} is not allowed`, { type: 'PLUGIN_NOT_ALLOWED', detail: `spore plugin allow ${plugin}` })
  const checked = allowedPlugin(plugin, allowed, roots)
  const program = checked.programs[variable]
  if (!program) {
    throw new SporeError(`plugin ${plugin} has no program ${variable}`, {
      type: 'PROGRAM_UNKNOWN',
      detail: Object.keys(checked.programs).length ? `it has ${Object.keys(checked.programs).join(', ')}` : 'it has none'
    })
  }
  return { program, reads: checked.reads }
}

const declaresServices = (found) => {
  try {
    return isRecord(readManifest(found).manifest.services)
  } catch {
    return false
  }
}

/**
 * Every service an installed plugin offers, allowed or not: defining one is the operator's
 * consent to run it, and `allow` is what spores may use. A plugin that declares services and
 * does not check is a problem to show, not a reason to list nothing.
 */
export function pluginServices (roots = pluginRoots()) {
  const services = []
  const problems = []
  for (const found of installedPlugins(roots)) {
    let plugin
    try {
      plugin = checkPlugin(found)
    } catch (err) {
      if (declaresServices(found)) problems.push({ plugin: found.name, package: found.package, problem: errorText(err) })
      continue
    }
    for (const [name, service] of Object.entries(plugin.services)) {
      services.push({ name, ...service, plugin: plugin.name, package: plugin.package, version: plugin.version, dir: plugin.dir })
    }
  }
  return { services, problems }
}

export function listPlugins ({ configFile = CONFIG_FILE, roots = pluginRoots() } = {}) {
  const allowed = readConfig(configFile).plugins ?? {}
  const installed = installedPlugins(roots)
  const plugins = installed.map(found => {
    const record = allowed[found.name] ?? null
    let problem = null
    let version = null
    try {
      version = (record ? allowedPlugin(found.name, record, roots) : checkPlugin(found)).version
    } catch (err) {
      problem = errorText(err)
    }
    return { name: found.name, package: found.package, version, dir: found.dir, allowed: Boolean(record), settings: record?.settings ?? null, problem }
  })
  const missing = Object.keys(allowed).filter(name => !installed.some(p => p.name === name))
  return { roots, plugins, missing }
}

export function showPlugin (name, { configFile = CONFIG_FILE, roots = pluginRoots() } = {}) {
  const record = readConfig(configFile).plugins?.[name] ?? null
  const plugin = record ? allowedPlugin(name, record, roots) : checkPlugin(findPlugin(name, roots))
  return { ...describe(plugin), allowed: Boolean(record), configured: record?.settings ?? null }
}

/**
 * Checked first and recorded only when it passes, with the version and the directory of the copy
 * checked, which `send` holds it to. Settings given here are merged over the ones already
 * recorded, so allowing again after an update needs none repeated.
 *
 * @param {string[]} pairs `key=value`, as typed
 */
export function allowPlugin (name, pairs = [], { configFile = CONFIG_FILE, roots = pluginRoots() } = {}) {
  const found = findPlugin(name, roots)
  const { manifest } = readManifest(found)
  const kinds = isRecord(manifest.settings) ? manifest.settings : {}
  const given = {}
  for (const pair of pairs) {
    const at = pair.indexOf('=')
    if (at < 1) throw new SporeError(`"${pair}" is not a setting`, { type: 'PLUGIN_SETTING_INVALID', detail: 'settings are key=value, as cdp=9222' })
    const key = pair.slice(0, at)
    const value = pair.slice(at + 1)
    given[key] = kinds[key] === 'port' && /^[0-9]+$/.test(value) ? Number(value) : value
  }
  const settings = { ...readConfig(configFile).plugins?.[name]?.settings, ...given }
  const plugin = checkPlugin(found, settings)
  setPlugin(name, recordOf(plugin), configFile)
  return { ...describe(plugin), allowed: true, configured: settings }
}

export function disallowPlugin (name, { configFile = CONFIG_FILE } = {}) {
  if (!readConfig(configFile).plugins?.[name]) {
    throw new SporeError(`plugin "${name}" is not allowed`, { type: 'PLUGIN_NOT_ALLOWED', detail: 'spore plugin ls shows which are' })
  }
  unsetPlugin(name, configFile)
  return { name, allowed: false }
}
