# Harness Leaderboard adapter

The [Harness Leaderboard](https://huggingface.co/spaces/harness-hub/harness-leaderboard) adapter runs the published Spore version pinned in [package.json](package.json). Each task gets a fresh workspace from the [default sporangium](../../packages/spore/sporangia/default/spore.cmk) (`name: spore`). The adapter reads the instruction from a file and calls `runBatch` once. It disables `ask` and `quiet` for unattended execution and keeps the shipped prompt and memory settings.

For standalone runs, see the [Harbor pilot with rootless Podman](pilot/README.md).

## Container requirements

**Run live tasks in a disposable, isolated container without host credentials or host mounts.** The adapter sets `unconfined: true` for the task workspace. The container provides isolation. Treat logs and tool output as public.

- Use Linux x86-64 with glibc. The lockfile pins the Node runtime used by Spore.
- Run as a [non-root user](../../rust/runner/src/main.rs#L281) with write access to the checkout and log directory.
- Start in the checkout, outside `/tmp`, Spore's installation and its [protected paths](../../rust/workspace/src/lib.rs#L1094). The workspace links the checkout as `project/`.
- Set `MOHDEL_LOCAL_API_SK` to the local meter's dummy key. The adapter sends Chat Completions to the meter over loopback.

## Build

Run the commands below from the Spore repository root in the same shell.

```sh
out=$(mktemp -d)
node benchmarks/harness-leaderboard/build.mjs "$out"
```

The builder creates `$out/community/spore/` with a manifest, logo, npm package descriptor and lockfile. It refuses to overwrite an existing directory. The manifest embeds [run.mjs](run.mjs) for [HFCommunity](https://huggingface.co/spaces/harness-hub/harness-leaderboard/blob/main/hlb/community.py) to install inside the container.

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
cp "$out/community/spore/package.json" "$out/community/spore/package-lock.json" benchmarks/harness-leaderboard/run.mjs "$stage/"
npm ci --prefix "$stage" --omit=dev --no-audit --no-fund
node benchmarks/harness-leaderboard/smoke.mjs "$stage" "$PWD/.."
```

To test every rendered route, install Harbor and the [leaderboard source tree](https://huggingface.co/spaces/harness-hub/harness-leaderboard/tree/main)'s Python dependencies. Set the path below to that checkout. The checks validate the manifest, route settings and recorded trajectories without contacting a model.

```sh
export PYTHONPATH="/path/to/harness-leaderboard${PYTHONPATH:+:$PYTHONPATH}"
python3 benchmarks/harness-leaderboard/check.py "$out/community/spore" --routes "$out/routes.json"
node benchmarks/harness-leaderboard/smoke.mjs "$stage" "$PWD/.." "$out/traces" "$out/routes.json"
python3 benchmarks/harness-leaderboard/check.py "$out/community/spore" --traces "$out/traces"
```
