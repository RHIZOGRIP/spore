"""Offline cross-check against the leaderboard's hlb package and optionally Harbor."""
import argparse
import json
from pathlib import Path

from hlb import community, config


def setups():
    for model, spec in config.models().items():
        if config.released(model):
            for effort in config.reasoning_efforts(model):
                yield model, spec["default_provider"], effort

    # Community trials can use a separate route entry or a non-reference provider.
    light = json.loads((config.DATA / "community_light.json").read_text())
    for setup in light["setups"]:
        model, effort = setup["model"], setup["effort"]
        providers = config.serving_providers(model, effort)
        if not providers:
            raise SystemExit(f"No serving provider for {model} at {effort}")
        for provider in providers:
            yield model, provider, effort


def check(folder):
    bundle = community.bundle(folder)
    manifest = bundle["manifest"]
    problems = community.check_schema(manifest, folder)
    for item in problems:
        print(item.level, item.message)
    if any(item.level == "error" for item in problems):
        raise SystemExit("Invalid manifest")
    errors = community.conformity_problems(bundle)
    if errors:
        raise SystemExit("\n".join(errors))

    install = community.install_dir(manifest)
    sources = {name: Path(__file__).with_name(name).read_text() for name in ("run.mjs", "launch.mjs")}
    routes = []
    for model, provider, effort in dict.fromkeys(setups()):
        wire = config.route_model(model, provider)
        limits = config.model_limits(model, provider)
        plan = community.render(manifest, wire, effort, limits, bundle["locks"])
        files = plan["files"]
        for name, source in sources.items():
            if files[f"{install}/{name}"]["content"] != source:
                raise SystemExit(f"Rendered adapter differs from {name}")
        if f"{install}/launch.mjs --isolated-container" not in plan["run"]:
            raise SystemExit("Rendered command does not use the launcher")
        route = files[f"{install}/route.json"]["content"]
        expected = dict(model=wire, effort=effort, baseURL=community.WIRES["openai-chat"],
                        context=limits["context_window"], output=limits["max_output_tokens"],
                        modalities=list(limits["input_modalities"]))
        if route != expected:
            raise SystemExit(f"Unexpected rendered settings for {wire} {effort}")
        routes.append(route)
    if not routes:
        raise SystemExit("No released routes")
    print(f"Schema and conformity passed. Verified {len(routes)} rendered routes.")
    return routes


def check_traces(directory, routes, version):
    from harbor.models.trajectories.trajectory import Trajectory

    for i, route in enumerate(routes):
        trace = directory / str(i) / "trajectory.json"
        result = Trajectory.model_validate_json(trace.read_text())
        if result.agent.version != version or result.agent.model_name != route["model"] or result.steps[-1].message != "Done.":
            raise SystemExit(f"Unexpected agent or result in {trace}")
        if any(s.reasoning_effort != route["effort"] for s in result.steps if s.source == "agent"):
            raise SystemExit(f"Wrong effort in {trace}")
    print(f"Harbor validated {len(routes)} smoke trajectories.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path, help="Generated community/spore folder")
    parser.add_argument("--routes", type=Path, help="Write route settings for smoke.mjs")
    parser.add_argument("--traces", type=Path, help="Validate smoke.mjs output with Harbor")
    args = parser.parse_args()
    routes = check(args.folder)
    if args.routes:
        args.routes.write_text(json.dumps(routes, indent=2) + "\n")
    if args.traces:
        check_traces(args.traces, routes, community.load(args.folder)["version"])
