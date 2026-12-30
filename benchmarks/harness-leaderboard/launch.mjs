/** HFCommunity entry point. Only built-ins run before the permanent UID drop. */
import { accessSync, closeSync, constants, fchmodSync, fchownSync, fstatSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { once } from 'node:events'
import { createConnection } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const uid = 1000
const gid = 1000
const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK, R_OK, W_OK, X_OK } = constants

export function checkPaths (cwd, logs, task, install, mounts) {
  if (!['/app', '/workspace', '/testbed', '/repo'].includes(cwd) ||
      logs !== '/logs/agent' || task !== '/tmp/hlb-spore-task.md' || install !== '/opt/hlb/community/spore') {
    throw Error('Unexpected task paths for root startup in HFCommunity')
  }
  if (!mounts.trim()) throw Error('Missing mount table')
  for (const row of mounts.trim().split('\n')) {
    const mount = row.split(' ')[4]
    if (!mount || mount === task || [cwd, logs].some(p => mount === p || mount.startsWith(p + '/') || p.startsWith(mount + '/'))) {
      throw Error('Task paths must be image-local, without mounts')
    }
  }
}

// Keep the checkout owned by its original user for the collector. Grant the
// task group access through open descriptors. Never follow links or modify
// shared inodes, special files, set-id programs or anything inside the logs.
export function grant (path, kind) {
  const stat = lstatSync(path)
  if (kind === 'entry') {
    if (!(stat.isDirectory() || stat.isFile())) return
  } else if (realpathSync(path) !== path || !(kind === 'task' ? stat.isFile() : stat.isDirectory())) {
    throw Error('Unexpected task file or directory')
  }
  if (stat.isFile() && (stat.nlink !== 1 || (stat.mode & 0o6000))) {
    if (kind === 'entry') return
    throw Error('Unsafe task file')
  }
  const fd = openSync(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
  try {
    const current = fstatSync(fd)
    if (stat.dev !== current.dev || stat.ino !== current.ino) throw Error('Task path changed during setup')
    if (stat.uid === 0) {
      // Sticky logs protect existing root-owned files such as the meter.
      const bits = kind === 'logs' ? 0o1070 : kind === 'task' ? 0o040 : stat.isDirectory() ? 0o070 : 0o060
      fchownSync(fd, -1, gid)
      fchmodSync(fd, (stat.mode & 0o7777) | bits | ((stat.mode & 0o100) >> 3))
    }
    if (stat.isDirectory() && kind !== 'logs') {
      const dir = `/proc/self/fd/${fd}`
      for (const name of readdirSync(dir)) grant(join(dir, name), 'entry')
    }
  } finally {
    closeSync(fd)
  }
}

export function dropPrivileges (proc) {
  proc.setgroups([])
  proc.setgid(gid)
  proc.setuid(uid)
  if (proc.getuid() !== uid || proc.geteuid() !== uid || proc.getgid() !== gid ||
      proc.getegid() !== gid || proc.getgroups().some(g => g !== gid)) {
    throw Error('Failed to drop task privileges')
  }
}

// A cross-UID network supervisor can deny even the authorized loopback
// endpoint. Detect this without sending credentials or an inference request.
export async function checkMeter (baseURL) {
  const url = new URL(baseURL)
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.pathname !== '/v1') {
    throw Error('Expected the local leaderboard meter')
  }
  const socket = createConnection({ host: '127.0.0.1', port: Number(url.port) })
  try {
    await once(socket, 'connect', { signal: AbortSignal.timeout(5000) })
  } catch (err) {
    throw Error(`Local meter unreachable as UID ${process.getuid()} (${err.code}). Check the offline supervisor and agent UIDs.`)
  } finally {
    socket.destroy()
  }
}

async function launch ([flag, config, task, logs, ...extra]) {
  if (flag !== '--isolated-container' || !logs || extra.length) {
    throw Error('Expected --isolated-container ROUTE TASK LOGS')
  }
  const key = process.env.MOHDEL_LOCAL_API_SK
  if (!key) throw Error('Missing MOHDEL_LOCAL_API_SK')
  if (process.getuid() === 0 || process.geteuid() === 0) {
    if (process.getuid() !== process.geteuid() || config !== join(here, 'route.json')) throw Error('Unexpected root startup')
    const cwd = process.cwd()
    checkPaths(cwd, logs, task, here, readFileSync('/proc/self/mountinfo', 'utf8'))
    grant(logs, 'logs')
    grant(task, 'task')
    grant(cwd, 'checkout')
    dropPrivileges(process)
  }
  accessSync('.', R_OK | W_OK | X_OK)
  accessSync(logs, W_OK | X_OK)
  accessSync(task, R_OK)
  await checkMeter(JSON.parse(readFileSync(config, 'utf8')).baseURL)
  // Re-exec after dropping privileges. No root parent remains. Bash opens
  // the output files as the agent and exec preserves Harbor's signal target.
  process.execve('/bin/bash', [
    'bash', '-c', 'set -C; exec "$@" </dev/null >"$0/spore.txt" 2>"$0/spore-stderr.txt"',
    logs, process.execPath, join(here, 'run.mjs'), flag, config, task, logs
  ], { HOME: '/tmp', PATH: '/usr/local/bin:/usr/bin:/bin', MOHDEL_LOCAL_API_SK: key })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  launch(process.argv.slice(2)).catch(err => {
    console.error(err.message)
    process.exitCode = 1
  })
}
