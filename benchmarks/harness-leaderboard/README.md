# Spore 1.87.0 for the Harness Leaderboard

[Four-file bundle](community/spore/) · [Manifest](community/spore/manifest.json) · [Adapter](run.mjs) · [Effective workspace definition](examples/spore.cmk) · [Scripted ATIF example](examples/scripted-trajectory.json)

Spore uses one general-purpose assistant. It writes and runs small programs for repeatable work and checks results against the task requirements. Each trial starts in a fresh workspace with the [default identity](../../packages/spore/sporangia/default/spore.cmk). The adapter passes the task to `runBatch` once, removes the interactive `ask` and `quiet` tools and retains `read`, `write`, `edit`, `exec` and `wsexec`. The optional request check stays off because the workspace has no `checks/request.cmk`. The example definition shows the configuration with the checkout at `/app`.

The [bundle](community/spore/) pins [@rhizogrip/spore 1.87.0](https://www.npmjs.com/package/@rhizogrip/spore/v/1.87.0) and Node 24.24.0. It requires no Spore account. During inference the only required service is the leaderboard’s local Chat Completions meter.

The [example trajectory](examples/scripted-trajectory.json) shows a file read, a write and a shell check. A loopback server supplied the responses and token counts. The model name identifies the route under test. Local checkout paths in the observations have been normalized to `project/`.

## Container requirements

**Run live tasks in a disposable, isolated container without host credentials or host mounts.** The adapter sets `unconfined: true` for the task workspace. The container provides isolation. Treat logs and tool output as public.

- Use Linux x86-64 with glibc. The lockfile pins the Node runtime used by Spore.
- Spore always [runs as a non-root user](../../rust/runner/src/main.rs#L281). For an existing non-root account, provide a writable checkout and log directory and a readable instruction file.
- Start in the checkout, outside `/tmp`, Spore's installation and its [protected paths](../../rust/workspace/src/lib.rs#L1094). The workspace links the checkout as `project/`.
- Set `MOHDEL_LOCAL_API_SK` to the local meter's dummy key. The adapter sends Chat Completions to the meter over loopback.

### Root startup on HFCommunity

The [launcher](launch.mjs) accepts UID 0 only at the HFCommunity installation and task paths, with an image-local checkout at `/app`, `/workspace`, `/repo` or `/testbed`. It refuses mounted checkouts and log directories. It gives group 1000 access to root-owned checkout files and read access to the instruction. It skips symlinks, special files, hard-linked files and set-ID programs. The collector retains ownership of the checkout. Git trusts just the checkout in the agent’s private configuration.

The launcher makes `/logs/agent` group-writable and sticky, leaving existing log files untouched. It clears supplementary groups, switches to GID and UID 1000 and verifies the resulting IDs before starting Spore. A failed switch stops the run. No agent code runs as root.

The network supervisor must be able to inspect the agent’s connections after the switch. The [offline guard](https://huggingface.co/spaces/harness-hub/harness-leaderboard/blob/fb89b1863c12c87f35aa0ec39380053fa7848b70/hlb/data/nonet.py#L392) can deny even loopback when the supervisor and agent have different UIDs. The launcher checks TCP connectivity to the configured local meter before starting a turn. The check sends no inference request. If the guard denies access, prepare the checkout and logs before starting the guard and run the guard and agent under the same non-root account.

## Build

Run the commands below from the Spore repository root in the same shell.

```sh
out=$(mktemp -d)
node benchmarks/harness-leaderboard/build.mjs "$out"
diff -ru benchmarks/harness-leaderboard/community/spore "$out/community/spore"
```

The builder creates `$out/community/spore/` with a manifest, logo, npm package descriptor and lockfile. It refuses to overwrite an existing directory. The manifest embeds [launch.mjs](launch.mjs) and [run.mjs](run.mjs) for [HFCommunity](https://huggingface.co/spaces/harness-hub/harness-leaderboard/blob/main/hlb/community.py) to install inside the container.

## Runtime

Harbor sets the task deadline. Spore requires finite soft and hard limits, so the [adapter](run.mjs) sets them to 100,000 and 100,005 rounds and to 4 and 5 hours for every task. The progress guard remains active. The local model entry has no prices, so Spore records zero internal cost. The external meter accounts for inference.

The adapter configures mohdel with the route's model, context window, output limit and input modalities. It sends explicit reasoning efforts unchanged and omits `reasoning_effort` for the default setting. The [meter](https://huggingface.co/spaces/harness-hub/harness-leaderboard/blob/main/hlb/data/meter.py#L372) applies the reply limit when Spore omits `max_tokens`.

| Log file | Contents |
| --- | --- |
| `spore.cmk` | Effective workspace definition with the task's model alias, tool list, checkout grant and isolation setting |
| `trajectory.json` | [ATIF](https://docs.harborframework.com/agents/atif) v1.7 transcript with `extra.sporangium`, tool calls, observations and final token totals. Type markers represent non-text content. |
| `spore.txt` | Final answer |
| `spore-stderr.txt` | Diagnostics |

## Tests

Use Node 24+ with the repository dependencies installed. The smoke test starts a loopback server with scripted responses. It exercises file reads, writes and shell commands in a temporary checkout under the supplied scratch directory. The directory must be writable and outside `/tmp` and the Spore installation.

```sh
node benchmarks/harness-leaderboard/adapter.test.mjs
stage="$out/install"
mkdir "$stage"
cp "$out/community/spore/package.json" "$out/community/spore/package-lock.json" benchmarks/harness-leaderboard/launch.mjs benchmarks/harness-leaderboard/run.mjs "$stage/"
npm ci --prefix "$stage" --omit=dev --no-audit --no-fund
node benchmarks/harness-leaderboard/smoke.mjs "$stage" "$PWD/.."
```

To test the released reference routes and all serving providers in the community light evaluation, install Harbor and the Python dependencies of the [leaderboard source tree](https://huggingface.co/spaces/harness-hub/harness-leaderboard/tree/main). Set the path below to that checkout. The checks validate the manifest, route settings and recorded trajectories without contacting a model.

```sh
export PYTHONPATH="/path/to/harness-leaderboard${PYTHONPATH:+:$PYTHONPATH}"
python3 benchmarks/harness-leaderboard/check.py "$out/community/spore" --routes "$out/routes.json"
node benchmarks/harness-leaderboard/smoke.mjs "$stage" "$PWD/.." "$out/traces" "$out/routes.json"
python3 benchmarks/harness-leaderboard/check.py "$out/community/spore" --traces "$out/traces"
```
