"""Read one local artifact as inert data and emit bounded aggregate measurements."""
import argparse
import csv
import io
import json
import math
import os
from pathlib import Path
import re
import stat
import struct
import sys
import wave
import xml.etree.ElementTree as ET


MAX_INPUT = 4 * 1024 * 1024
MAX_OUTPUT = 16384
MAX_ROWS = 50000
MAX_METRICS = 64


def require(condition):
    if not condition:
        raise ValueError("invalid or unsupported artifact")


def count(value):
    require(type(value) is int and 0 <= value <= 2**63 - 1)
    return value


def number(value):
    require(type(value) in (int, float) and math.isfinite(value))
    return value


def label(value):
    require(isinstance(value, str) and re.fullmatch(r"[\w.,@+:/() %=-]{1,64}", value, re.ASCII))
    return value


def array(value):
    require(isinstance(value, list) and len(value) <= MAX_ROWS)
    return value


def unique(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result)
        result[key] = value
    return result


def decode(data):
    require(sum(data.count(token) for token in ("{", "[", ",", ":")) <= 300000)
    return json.loads(data, object_pairs_hook=unique, parse_constant=lambda _: require(False))


def series(values):
    require(values)
    return dict(observations=len(values), first=values[0], last=values[-1],
                minimum=min(values), maximum=max(values))


def table(text):
    rows = csv.reader(io.StringIO(text, newline=""), strict=True)
    header = next(rows)
    require(0 < len(header) <= MAX_METRICS and len(set(header)) == len(header))
    columns = {key: [] for key in header}
    n = 0
    for row in rows:
        n += 1
        require(n <= MAX_ROWS and len(row) == len(header))
        for key, value in zip(header, row):
            if not value.strip() or key not in columns:
                continue
            try:
                parsed = float(value)
            except ValueError:
                del columns[key]
                continue
            columns[key].append(number(parsed))
    metrics = {label(key): series(values) for key, values in columns.items() if values}
    require(metrics)
    return dict(rows=n, numeric_columns=metrics, omitted_columns=len(header) - len(metrics))


def traces(text):
    durations = []
    errors = batches = 0
    for line in text.splitlines():
        if not line.strip():
            continue
        batches += 1
        for resource in array(decode(line)["resourceSpans"]):
            for scope in array(resource["scopeSpans"]):
                for span in array(scope["spans"]):
                    start, end = span["startTimeUnixNano"], span["endTimeUnixNano"]
                    require(all(isinstance(t, str) and re.fullmatch("[0-9]{1,19}", t) for t in (start, end)))
                    require(int(start) <= int(end) and len(durations) < MAX_ROWS)
                    durations.append((int(end) - int(start)) / 1000000)
                    code = span.get("status", {}).get("code", 0)
                    require(type(code) is int and code in (0, 1, 2))
                    errors += code == 2
    return dict(batches=batches, span_ms=series(durations), error_spans=errors)


def scores(obj, kind):
    values = []
    if kind == "inspect":
        result = obj["results"]
        for score in array(result["scores"]):
            for key, metric in score["metrics"].items():
                require(len(values) < MAX_METRICS)
                values.append([label(score["name"]), label(key), number(metric["value"])])
        extra = dict(total=count(result["total_samples"]), completed=count(result["completed_samples"]))
        require(extra["completed"] <= extra["total"])
    else:
        require(len(obj["results"]) <= MAX_METRICS)
        for task, result in obj["results"].items():
            for key, value in result.items():
                if type(value) in (float, int):
                    require(len(values) < MAX_METRICS)
                    values.append([label(task), label(key), number(value)])
        extra = {}
        if "n-samples" in obj:
            require(len(obj["n-samples"]) <= MAX_METRICS)
            extra["samples"] = {label(task): count(item["effective"]) for task, item in obj["n-samples"].items()}
    require(0 < len(values) <= MAX_METRICS)
    return dict(metrics=values, **extra)


def haystack(obj):
    """Inspect a serialized pipeline graph without constructing any components."""
    components = obj["components"]
    require(isinstance(components, dict) and 0 < len(components) <= MAX_ROWS)
    require(all(name and isinstance(spec["type"], str) and spec["type"] for name, spec in components.items()))
    targets = {name: [] for name in components}
    incoming = dict.fromkeys(components, 0)
    links = array(obj["connections"])
    for link in links:
        sender, _, output = link["sender"].rpartition(".")
        receiver, _, socket = link["receiver"].rpartition(".")
        require(output and socket and sender in targets and receiver in targets)
        targets[sender].append(receiver)
        incoming[receiver] += 1
    ready = [name for name, degree in incoming.items() if not degree]
    sources = len(ready)
    seen = 0
    while ready:
        seen += 1
        for target in targets[ready.pop()]:
            incoming[target] -= 1
            if not incoming[target]:
                ready.append(target)
    return dict(components=len(components), connections=len(links), sources=sources,
                sinks=sum(not edges for edges in targets.values()), has_cycle=seen < len(components))


def dspy(obj):
    """Count predictor state in a JSON-only Module.save export, excluding prompts and LM settings."""
    require(isinstance(obj["metadata"]["dependency_versions"], dict))
    predictors = demos = fields = configured = 0
    require(len(obj) <= MAX_ROWS)
    for key, state in obj.items():
        if key == "metadata" or not isinstance(state, dict) or "signature" not in state:
            continue
        signature = state["signature"]
        require(isinstance(signature["instructions"], str))
        fields += len(array(signature["fields"]))
        demos += len(array(state["demos"]))
        require(demos <= MAX_ROWS and fields <= MAX_ROWS)
        require(state["lm"] is None or isinstance(state["lm"], dict))
        configured += state["lm"] is not None
        predictors += 1
    require(predictors)
    return dict(predictors=predictors, demonstrations=demos, signature_fields=fields, with_lm_state=configured)


def smolagents(obj):
    """Read a finished RunResult.dict() without the output, observations or model messages."""
    require(obj["state"] in ("success", "max_steps_error"))
    steps = array(obj["steps"])
    require(all(isinstance(step, dict) for step in steps))
    timing = obj["timing"]
    duration = number(timing["duration"])
    require(duration >= 0 and math.isclose(number(timing["end_time"]) - number(timing["start_time"]), duration))
    usage = obj["token_usage"]
    tokens = None
    if usage is not None:
        tokens = {key: count(usage[key]) for key in ("input_tokens", "output_tokens", "total_tokens")}
        require(tokens["input_tokens"] + tokens["output_tokens"] == tokens["total_tokens"])
    return dict(state=obj["state"], step_records=len(steps), duration_s=duration, tokens=tokens,
                step_errors=sum(step.get("error") is not None for step in steps))


def pytorch(obj):
    """Summarize complete Kineto spans. Merge overlaps within each activity category."""
    version = count(obj["schemaVersion"])
    devices = array(obj["deviceProperties"])
    events = array(obj["traceEvents"])
    groups = {}
    for event in events:
        kind = event.get("cat")
        if event["ph"] != "X" or kind not in ("cpu_op", "kernel", "gpu_memcpy", "gpu_memset", "cuda_runtime"):
            continue
        start, duration = number(event["ts"]), number(event["dur"])
        require(duration >= 0)
        groups.setdefault(kind, []).append((start, duration))
    require(groups)
    activities = {}
    for kind, spans in groups.items():
        end = None
        covered = 0
        for start, duration in sorted(spans):
            stop = number(start + duration)
            covered += duration if end is None or start >= end else max(0, stop - end)
            end = stop if end is None else max(end, stop)
        activities[kind] = dict(spans=len(spans), summed_us=math.fsum(d for _, d in spans), covered_us=covered)
    return dict(schema_version=version, devices=len(devices), activity=activities,
                ignored_events=len(events) - sum(map(len, groups.values())))


def positive(value):
    require(count(value) > 0)
    return value


def accelerate(obj):
    """Read a local ClusterConfig, including deferred process counts for launcher-managed jobs."""
    require(obj["compute_environment"] == "LOCAL_MACHINE" and type(obj["use_cpu"]) is bool)
    machines = positive(obj["num_machines"])
    rank = count(obj["machine_rank"])
    require(rank < machines)
    processes = obj["num_processes"]
    if type(processes) is int and processes == -1:
        processes = None
    else:
        positive(processes)
    return dict(strategy=label(obj["distributed_type"]), precision=label(obj["mixed_precision"]),
                machines=machines, rank=rank, processes=processes, cpu=obj["use_cpu"],
                equal_processes_per_machine=processes // machines if processes and processes % machines == 0 else None)


def deepspeed(obj):
    """Infer a data-parallel degree only when every batch factor is explicitly numeric."""
    stage = count(obj["zero_optimization"]["stage"])
    require(stage <= 3)
    batch = {}
    for key in ("train_batch_size", "train_micro_batch_size_per_gpu", "gradient_accumulation_steps"):
        batch[key] = None if key not in obj or obj[key] == "auto" else positive(obj[key])
    total, micro, steps = batch.values()
    degree = None
    if total and micro and steps:
        require(total % (micro * steps) == 0)
        degree = total // (micro * steps)
    return dict(zero_stage=stage, batch=batch, implied_data_parallel_degree=degree)


def isaaclab(obj):
    """Compute the manager-based RL environment's control interval and episode horizon."""
    dt = number(obj["sim"]["dt"])
    decimation = positive(obj["decimation"])
    seconds = number(obj["episode_length_s"])
    require(dt > 0 and seconds > 0)
    interval = number(dt * decimation)
    steps = positive(math.ceil(seconds / interval))
    return dict(environments=positive(obj["scene"]["num_envs"]), physics_dt_s=dt, control_dt_s=interval,
                max_policy_steps=steps, max_physics_steps=steps * decimation)


def opencompass(text):
    """Retain dataset, prompt version, evaluation mode and metric for each reported score."""
    rows = csv.reader(io.StringIO(text, newline=""), strict=True)
    header = next(rows, [])
    require(header[:4] == ["dataset", "version", "metric", "mode"])
    models = [label(name) for name in header[4:]]
    require(0 < len(models) <= MAX_METRICS and len(set(models)) == len(models))
    results = []
    missing = 0
    for row in rows:
        require(len(row) == len(header) and (len(results) + 1) * len(models) <= MAX_METRICS)
        values = [None if cell == "-" else number(float(cell)) for cell in row[4:]]
        missing += values.count(None)
        results.append(dict(dataset=label(row[0]), version=label(row[1]), metric=label(row[2]),
                            mode=label(row[3]), scores=values))
    require(results)
    return dict(model_columns=models, results=results, missing_scores=missing)


def evalscope(obj):
    """Keep metric denominators distinct from report execution coverage."""
    version = obj.get("schema_version", 1)
    require(type(version) is int and version in (1, 2))
    metrics = []
    for metric in array(obj["metrics"]):
        require(len(metrics) < MAX_METRICS)
        name = metric["identity"]["name"] if version == 2 else metric["name"]
        result = dict(metric=label(name), samples=count(metric["num"]), score=number(metric["score"]))
        if version == 2:
            identity = metric["identity"]
            result["aggregation"] = label(identity["aggregation"])
            dimensions = identity.get("dimensions", {})
            require(isinstance(dimensions, dict))
            result["dimension_count"] = len(dimensions)
        if metric.get("macro_score") is not None:
            result["macro_score"] = number(metric["macro_score"])
        if metric.get("num_correct") is not None:
            result["correct"] = count(metric["num_correct"])
            require(result["correct"] <= result["samples"])
        metrics.append(result)
    require(metrics)
    coverage = obj.get("execution_summary")
    execution = None
    if coverage is not None:
        requested, succeeded, errored = (count(coverage[k]) for k in ("requested", "succeeded", "errored"))
        require(succeeded + errored <= requested)
        execution = dict(requested=requested, succeeded=succeeded, errored=errored,
                         unaccounted=requested - succeeded - errored)
    return dict(schema_version=version, dataset=label(obj["dataset_name"]), metrics=metrics, execution=execution)


def livebench(text):
    """Summarize v1 judgments by task and model. Never count the -1 sentinel as a score."""
    groups = {}
    seen = set()
    for line in text.splitlines():
        if not line.strip():
            continue
        row = decode(line)
        group = tuple(label(row[key]) for key in ("model", "category", "task"))
        question = row["question_id"]
        require(type(question) in (str, int) and question != "")
        identity = (group, question, positive(row["turn"]))
        require(identity not in seen and len(seen) < MAX_ROWS)
        seen.add(identity)
        scores = groups.setdefault(group, [])
        require(len(groups) <= MAX_METRICS)
        score = number(row["score"])
        require(score == -1 or 0 <= score <= 1)
        scores.append(score)
    require(groups)
    results = []
    for (model, category, task), values in groups.items():
        judged = [value for value in values if value != -1]
        results.append(dict(model=model, category=category, task=task, judged=len(judged),
                            unscored=len(values) - len(judged),
                            mean_score=math.fsum(judged) / len(judged) if judged else None))
    return dict(rows=len(seen), groups=results)


FRAMEWORKS = {"haystack": haystack, "dspy": dspy, "smolagents": smolagents, "pytorch": pytorch,
              "accelerate": accelerate, "deepspeed": deepspeed, "isaaclab": isaaclab, "evalscope": evalscope}


def structured(kind, obj):
    if kind == "messages":
        messages = array(obj["messages"])
        roles = dict(user=0, assistant=0, system=0, tool=0, other=0)
        for message in messages:
            role = message.get("role", message.get("type", message.get("source")))
            require(isinstance(role, str))
            role = {"human": "user", "ai": "assistant"}.get(role, role)
            roles[role if role in roles else "other"] += 1
        return dict(messages=len(messages), roles=roles, has_stop_reason=bool(obj.get("stop_reason")))
    if kind == "pydantic-ai":
        entries = dict(request=0, response=0)
        parts = 0
        for message in array(obj):
            entries[message["kind"]] += 1
            parts += len(array(message["parts"]))
        return dict(messages=entries, parts=parts)
    if kind == "crew":
        tasks = array(obj["tasks_output"])
        require(all(isinstance(task, dict) and "raw" in task for task in tasks))
        return dict(task_outputs=len(tasks), nonempty_outputs=sum(bool(task["raw"]) for task in tasks))
    if kind in ("inspect", "lm-eval"):
        return scores(obj, kind)
    if kind == "swe-bench":
        total = count(obj["total_instances"])
        submitted = count(obj["submitted_instances"])
        resolved = count(obj["resolved_instances"])
        require(resolved <= submitted <= total)
        report = dict(total=total, submitted=submitted, resolved=resolved, unsubmitted=total-submitted)
        for key in ("completed_instances", "error_instances", "empty_patch_instances", "unresolved_instances"):
            if key in obj:
                report[key] = count(obj[key])
                require(report[key] <= total)
        return report
    if kind == "tensorboard":
        points = array(obj)
        for point in points:
            require(len(array(point)) == 3)
            number(point[0])
            count(point[1])
        result = series([number(p[2]) for p in points])
        return dict(first_step=points[0][1], last_step=points[-1][1], scalar=result)
    if kind == "whisper":
        segments = array(obj["segments"])
        ends = []
        for item in segments:
            require(0 <= number(item["start"]) <= number(item["end"]))
            ends.append(item["end"])
        return dict(segments=len(ends), last_end_seconds=max(ends, default=0))
    if kind == "diffusers":
        components = [label(key) for key, value in obj.items() if not key.startswith("_")
                      and isinstance(value, list) and len(value) == 2 and all(isinstance(v, str) for v in value)]
        require(0 < len(components) <= MAX_METRICS)
        return dict(pipeline=label(obj["_class_name"]), declared_components=sorted(components))
    if kind == "notebook":
        require(obj["nbformat"] == 4)
        cells = dict(code=0, markdown=0, raw=0)
        errors = executed = 0
        for cell in array(obj["cells"]):
            cells[cell["cell_type"]] += 1
            if cell["cell_type"] == "code":
                if cell["execution_count"] is not None:
                    count(cell["execution_count"])
                    executed += 1
                errors += sum(item["output_type"] == "error" for item in array(cell["outputs"]))
        return dict(cell_counts=cells, code_cells_with_execution_count=executed, error_outputs=errors)
    if kind == "lerobot":
        fps = number(obj["fps"])
        require(fps > 0 and isinstance(obj["features"], dict))
        return dict(episodes=count(obj["total_episodes"]), frames=count(obj["total_frames"]),
                    fps=fps, features=len(obj["features"]))
    raise ValueError("unknown format")


def rosbag(text):
    # Only read the canonical rosbag2 scalar layout, never interpret arbitrary YAML tags or aliases.
    lines = text.splitlines()
    require(lines[0] == "rosbag2_bagfile_information:")
    result = {}
    for i, line in enumerate(lines):
        match = re.fullmatch(r"  (message_count|version): ([0-9]{1,19})", line)
        if line == "  duration:":
            match = re.fullmatch(r"    (nanoseconds): ([0-9]{1,19})", lines[i + 1])
            require(match)
        if match:
            key, value = match.groups()
            require(key not in result)
            result[key] = count(int(value))
        if i and line.strip() and not line.startswith("  "):
            raise ValueError("unexpected additional YAML document")
    require(len(result) == 3)
    return dict(version=result["version"], messages=result["message_count"], duration_ns=result["nanoseconds"])


def tensor_header(stream, size):
    n = struct.unpack("<Q", stream.read(8))[0]
    require(0 < n <= MAX_INPUT and n + 8 <= size)
    tensors = decode(stream.read(n).decode("utf-8"))
    tensors.pop("__metadata__", None)
    require(0 < len(tensors) <= MAX_ROWS)
    dtypes = {}
    ranges = []
    for tensor in tensors.values():
        dtype = label(tensor["dtype"])
        require(re.fullmatch("[A-Z0-9_]{1,20}", dtype))
        dtypes[dtype] = dtypes.get(dtype, 0) + 1
        require(len(dtypes) <= MAX_METRICS)
        start, end = tensor["data_offsets"]
        require(count(start) <= count(end))
        ranges.append((start, end))
    cursor = 0
    for start, end in sorted(ranges):
        require(start == cursor)
        cursor = end
    require(cursor == size - n - 8)
    return dict(declared_tensors=len(tensors), dtype_counts=dtypes, payload_bytes=cursor)


def recording(stream, size):
    """Read first-stream RRF2 protobuf frame headers without decoding or loading any payload."""
    magic, version, compression, serializer, reserved = struct.unpack("<4s4sBBH", stream.read(12))
    require(magic == b"RRF2" and compression in (0, 1) and serializer == 2 and reserved == 0)
    kinds = {1: "store_info", 2: "arrow", 3: "blueprint"}
    frames = dict.fromkeys(kinds.values(), 0)
    for _ in range(MAX_ROWS + 1):
        tag, length = struct.unpack("<QQ", stream.read(16))
        require(length <= size - stream.tell())
        if tag == 0:
            return dict(first_stream_frames=frames, version_bytes=list(version),
                        compression_hint="lz4" if compression else "off",
                        uninspected_bytes_after_end_header=size - stream.tell())
        require(tag in kinds)
        frames[kinds[tag]] += 1
        stream.seek(length, os.SEEK_CUR)
    raise ValueError("too many frames")


def read_artifact(kind, stream, size):
    if kind == "rrd":
        return recording(stream, size)
    if kind == "safetensors":
        return tensor_header(stream, size)
    if kind == "ply":
        raw = stream.read(65536)
        header, separator, remainder = raw.partition(b"\nend_header")
        require(separator and remainder.startswith((b"\r\n", b"\n")))
        lines = header.decode("ascii").splitlines()
        require(lines[0] == "ply" and re.fullmatch(r"format (ascii|binary_little_endian|binary_big_endian) 1\.0", lines[1]))
        counts = unique((parts[1], count(int(parts[2]))) for parts in map(str.split, lines)
                        if len(parts) == 3 and parts[0] == "element" and parts[1] in ("vertex", "face"))
        require("vertex" in counts)
        return dict(declared_elements=counts)
    require(0 < size <= MAX_INPUT)
    data = stream.read(MAX_INPUT + 1)
    require(len(data) == size)
    if kind == "wav":
        with wave.open(io.BytesIO(data), "rb") as audio:
            require(audio.getframerate() > 0)
            frames = audio.getnframes()
            require(len(audio.readframes(frames)) == frames * audio.getsampwidth() * audio.getnchannels())
            return dict(channels=audio.getnchannels(), sample_rate=audio.getframerate(), frames=frames)
    text = data.decode("utf-8-sig")
    if kind in FRAMEWORKS:
        return FRAMEWORKS[kind](decode(text))
    if kind == "opencompass":
        return opencompass(text)
    if kind == "livebench":
        return livebench(text)
    if kind == "csv":
        return table(text)
    if kind == "otlp":
        return traces(text)
    if kind == "rosbag2":
        return rosbag(text)
    if kind == "mjcf":
        require(text.count("<") <= MAX_ROWS and text.count("=") <= MAX_ROWS)
        require("<!" not in text.replace("<!--", "") and "\0" not in text)
        root = ET.fromstring(text)
        require(root.tag == "mujoco" and root.find("worldbody") is not None)
        tags = ("body", "joint", "freejoint", "geom", "camera", "site")
        return dict(declared_worldbody={key: sum(1 for _ in root.find("worldbody").iter(key)) for key in tags},
                    includes_not_loaded=sum(1 for _ in root.iter("include")))
    return structured(kind, decode(text))


FORMATS = ("messages", "pydantic-ai", "crew", "csv", "otlp", "inspect", "lm-eval", "swe-bench", "tensorboard", "notebook",
           "whisper", "diffusers", "wav", "safetensors", "mjcf", "lerobot", "ply", "rosbag2", "rrd", "livebench", "opencompass", *FRAMEWORKS)


def summarize(kind, path):
    """Reject non-files before reading and restrict output to a single bounded JSON record."""
    require(kind in FORMATS and stat.S_ISREG(Path(path).lstat().st_mode))
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_BINARY", 0)
    with os.fdopen(os.open(path, flags), "rb", buffering=0) as stream:
        info = os.fstat(stream.fileno())
        require(stat.S_ISREG(info.st_mode))
        result = read_artifact(kind, stream, info.st_size)
    output = json.dumps(dict(format=kind, bytes=info.st_size, summary=result), allow_nan=False, sort_keys=True)
    require(len(output) <= MAX_OUTPUT)
    return output


if __name__ == "__main__":
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("format", choices=FORMATS)
    parser.add_argument("path")
    args = parser.parse_args()
    try:
        print(summarize(args.format, args.path))
    except (OSError, ZeroDivisionError, ValueError, TypeError, KeyError, IndexError, AttributeError, RecursionError, OverflowError,
            EOFError, struct.error, csv.Error, ET.ParseError, wave.Error):
        sys.exit("Cannot summarize this file. Check its format, required fields, dimensions and size limits.")
