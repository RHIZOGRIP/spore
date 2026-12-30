/** Build the one community/spore folder accepted by HFCommunity. No network. */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const { version } = JSON.parse(readFileSync(join(here, 'package.json')))
const node = '<install>/node_modules/node-linux-x64/bin/node'
const config = '<install>/route.json'
// The settings audit follows the rendered plan, after <install> is expanded.
const path = key => ['files', '/opt/hlb/community/spore/route.json', 'content', key]
const runner = readFileSync(join(here, 'run.mjs'), 'utf8')
const launcher = readFileSync(join(here, 'launch.mjs'), 'utf8')
const manifest = {
  schema: 1,
  id: 'spore',
  display: 'Spore',
  vendor: 'Rhizogrip',
  homepage: 'https://github.com/RHIZOGRIP/spore',
  license: 'Apache-2.0',
  logo: 'logo.svg',
  version,
  install: {
    npm: { package: '@rhizogrip/spore', lock: 'package-lock.json' },
    system_packages: ['curl', 'coreutils', 'tar', 'bash', 'git']
  },
  version_command: `${node} -p "require('<install>/node_modules/@rhizogrip/spore/package.json').version"`,
  wire_api: 'openai-chat',
  key_env: 'MOHDEL_LOCAL_API_SK',
  files: [
    {
      path: config,
      format: 'json',
      content: {
        model: '<model>',
        baseURL: '<base_url>',
        effort: '<effort>',
        context: '<context_window>',
        output: '<max_output_tokens>',
        modalities: '<input_modalities>'
      }
    },
    { path: '<install>/launch.mjs', format: 'text', content: launcher },
    { path: '<install>/run.mjs', format: 'text', content: runner }
  ],
  run: `unset NODE_OPTIONS NODE_PATH; exec ${node} <install>/launch.mjs --isolated-container ${config} <task_file> <logs> </dev/null`,
  trajectory: 'atif',
  board: {
    command: 'Spore runBatch with the default identity, <model> at <effort> and <task> as a single turn',
    wire_api: 'Chat Completions through the local provider in mohdel. A private catalog entry points at the meter.',
    deviations: 'Fresh workspace with the task directory linked as project/. The default prompt, tools and loop come from the npm release. Interactive ask and quiet are omitted. The adapter raises the round and time limits to leave room for the benchmark deadline. The disposable container provides isolation. The exec tool retains its write restrictions. No pre-existing plugins, memory or account.'
  },
  settings: {
    context_window: {
      given: true,
      path: path('context'),
      assumes: 'Uses contextTokenLimit on the local model entry.',
      source: 'run.mjs catalog, Spore src/resilience/transcript.js computeBudget'
    },
    output_limit: {
      given: true,
      path: path('output'),
      sends: 'The catalog carries outputTokenLimit. Spore requests no explicit outputBudget, so Chat Completions omits max_tokens and the meter supplies the reply limit.',
      source: 'Spore src/core/loop.js, mohdel js/session/adapters/_output_cap.js and the offline wire test'
    },
    input_modalities: {
      given: true,
      path: path('modalities'),
      behavior: 'Uses the route inputFormat to select which media the model can receive.',
      source: 'run.mjs catalog, Spore src/core/media.js'
    },
    compaction: {
      behavior: 'Inside a turn the context guard trims older tool results at 70% of the context limit. One fresh turn per task.',
      source: 'Spore src/core/loop.js and src/resilience/context-guard.js'
    },
    effort: {
      path: path('effort'),
      sends: 'Explicit efforts are mapped to reasoning_effort unchanged. The default setting leaves it out.',
      source: 'run.mjs catalog, mohdel js/session/adapters/_chat_completions.js and the offline wire test'
    },
    sampling: {
      sends: 'No temperature when reasoning_effort is set. Default route with no explicit effort uses temperature 0.',
      source: 'mohdel js/session/adapters/_chat_completions.js buildRequest'
    },
    disabled: [
      { feature: 'ask and quiet', why: 'An unattended run needs a final answer without a person in the loop.' },
      { feature: 'nested OS confinement', why: 'The dedicated task container supplies the boundary. The non-root check remains active.' }
    ],
    tools: {
      default: 'read, write, edit, exec, wsexec. No preinstalled third-party plugins.',
      source: 'sporangia/default/spore.cmk and run.mjs definition'
    },
    instructions: {
      files: 'Shipped default identity with the standard workspace rules and task checkout. No benchmark-specific instructions.',
      source: 'sporangia/default/spore.cmk and src/core/workspace.js'
    },
    permissions: {
      mode: 'One unattended non-root turn. On root startup the launcher grants group access to the image checkout and logs, clears supplementary groups and switches to UID/GID 1000 before running Spore. The checkout is linked as project/. The agent needs access to the local meter.',
      source: 'launch.mjs, run.mjs and rust/runner/src/main.rs'
    },
    loop: {
      limits: 'Adapter soft/hard limits of 100000/100005 rounds and 4/5 hours. The external task deadline and inference meter apply. Spore records zero cost for the unpriced local route. The progress guard remains active.',
      source: 'run.mjs definition and catalog, Spore src/core/loop.js'
    }
  }
}

if (!process.argv[2]) throw Error('Usage: node build.mjs OUTPUT_PARENT')
const out = resolve(process.argv[2], 'community', manifest.id)
mkdirSync(dirname(out), { recursive: true })
mkdirSync(out)
for (const file of ['package.json', 'package-lock.json', 'logo.svg']) copyFileSync(join(here, file), join(out, file))
writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
console.log(out)
