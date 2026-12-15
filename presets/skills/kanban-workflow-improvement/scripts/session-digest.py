#!/usr/bin/env python3
"""Bounded, read-only digest of raw DSH session files.

Reads a session JSON lines file one line at a time and prints a timeline,
counts, and bounded excerpts per conversation. It writes nothing to disk. The session file
format is internal and may change: this script stops with the file and line
number on an unexpected shape instead of guessing.
"""

from __future__ import annotations

import argparse
import io
import json
import os
import re
import shutil
import subprocess
import sys
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Iterator, Optional, TextIO

SESSION_FILE_PREFIX = "session.v4.jsonl"
SHELL_TOOL_NAMES = frozenset({"bash", "pwsh"})
LONG_MESSAGE_CHARS = 500
DEFAULT_MAX_CHARS = 500

# Event types present in the session format this script was adapted to. An
# unexpected type stops the run with its line number; extend this set only after
# inspecting the new shape in the format.
KNOWN_EVENT_TYPES = frozenset({
    "agent-preset/selected",
    "agent/inbox/spliced",
    "approval/policy",
    "approval/asked",
    "approval/decided",
    "assistant/attempt",
    "assistant/message",
    "command/done",
    "command/run",
    "compaction/end",
    "compaction/prune",
    "compaction/start",
    "compaction/summary",
    "deliverables/presented",
    "developer/message",
    "goal/change",
    "job/registered",
    "job/settled",
    "llm/retry",
    "llm/retry-started",
    "model/selection",
    "permission/preset",
    "request/context",
    "request/header",
    "sandbox/mode",
    "session",
    "session-log-deepseek/delivery-accepted",
    "session/end-seed",
    "session/title",
    "session/title-llm-request",
    "step/end",
    "step/start",
    "subagent/catalog",
    "subagent/descriptor",
    "system/message",
    "todo/write",
    "tool/call",
    "tool/ptc-dispatch",
    "tool/ptc-dispatch-start",
    "tool/result",
    "turn/end",
    "turn/start",
    "user/message",
    "working-directory/change",
    "workspace/changes",
})


class DigestError(Exception):
    """A usage, decoding, or session-shape error, reported with a line number."""


@dataclass
class Header:
    path: str
    id: str
    cwd: str
    created_at: int
    origin: Optional[str]
    parent_session: Optional[str]
    agent_preset: Optional[str]
    version: Optional[int]

    @property
    def is_subagent(self) -> bool:
        return self.origin == "subagent"


@dataclass
class TurnSpan:
    turn: int
    start_time: Optional[int] = None
    end_time: Optional[int] = None
    outcome: Optional[str] = None


@dataclass
class Digest:
    path: str
    header: Header
    models: list[str] = field(default_factory=list)
    subagent_model: Optional[str] = None
    first_event_time: Optional[int] = None
    last_event_time: Optional[int] = None
    turn_starts: int = 0
    turn_ends: int = 0
    end_kinds: Counter = field(default_factory=Counter)
    turns: dict[int, TurnSpan] = field(default_factory=dict)
    person_messages: int = 0
    person_ids: set[str] = field(default_factory=set)
    routes: list[tuple[int, Optional[str], Optional[str]]] = field(default_factory=list)
    task_messages: int = 0
    compactions_started: int = 0
    compactions_ended: int = 0
    command_counts: Counter = field(default_factory=Counter)
    shell_without_command: int = 0
    last_long_message: Optional[str] = None
    open_turns: set[int] = field(default_factory=set)


def fail(path: str, line_no: int, message: str) -> None:
    raise DigestError(f"{path}: line {line_no}: {message}")


def require_string(obj: dict, key: str, path: str, line_no: int, where: str) -> str:
    value = obj.get(key)
    if not isinstance(value, str):
        fail(path, line_no, f"{where} field {key!r} must be a string")
    return value


def require_int(obj: dict, key: str, path: str, line_no: int, where: str) -> int:
    value = obj.get(key)
    if not isinstance(value, int) or isinstance(value, bool):
        fail(path, line_no, f"{where} field {key!r} must be an integer")
    return value


def require_dict(obj: dict, key: str, path: str, line_no: int, where: str) -> dict:
    value = obj.get(key)
    if not isinstance(value, dict):
        fail(path, line_no, f"{where} field {key!r} must be an object")
    return value


def optional_string(obj: dict, key: str, path: str, line_no: int, where: str) -> Optional[str]:
    value = obj.get(key)
    if value is not None and not isinstance(value, str):
        fail(path, line_no, f"{where} field {key!r} must be a string when present")
    return value


def parse_instant(value: str, option: str) -> int:
    text = value.strip()
    if re.fullmatch(r"-?\d+", text):
        return int(text)
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError as exc:
        raise DigestError(f"{option}: expected an ISO-8601 instant or epoch milliseconds, got {value!r}") from exc
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    parsed = parsed.astimezone(timezone.utc)
    delta = parsed - datetime(1970, 1, 1, tzinfo=timezone.utc)
    return delta.days * 86_400_000 + delta.seconds * 1_000 + delta.microseconds // 1_000


def format_instant(ms: int) -> str:
    return datetime.fromtimestamp(ms / 1_000, tz=timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def stream_lines(path: str) -> Iterator[str]:
    """Yield lines from a plain or compressed session file without loading it whole."""
    if not path.endswith((".zstd", ".zst")):
        try:
            handle = open(path, "r", encoding="utf-8")
        except OSError as exc:
            raise DigestError(f"cannot read {path}: {exc}") from exc
        try:
            for line in handle:
                yield line
        finally:
            handle.close()
        return

    command = shutil.which("zstd")
    if command is not None:
        try:
            process = subprocess.Popen(
                [command, "-dc", path],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                encoding="utf-8",
            )
        except OSError as exc:
            raise DigestError(f"cannot start zstd for {path}: {exc}") from exc
        try:
            assert process.stdout is not None
            for line in process.stdout:
                yield line
            code = process.wait()
            stderr = process.stderr.read() if process.stderr is not None else ""
            if code != 0:
                raise DigestError(f"cannot decode {path} with zstd: {stderr.strip() or 'exit ' + str(code)}")
        finally:
            if process.stdout is not None:
                process.stdout.close()
            if process.poll() is None:
                process.kill()
                process.wait()
            if process.stderr is not None:
                process.stderr.close()
        return

    try:
        from compression import zstd as zstd_stdlib  # type: ignore
    except ImportError:
        zstd_stdlib = None
    if zstd_stdlib is not None:
        try:
            handle = zstd_stdlib.open(path, "rt", encoding="utf-8")
        except Exception as exc:
            raise DigestError(f"cannot decode {path} with compression.zstd: {exc}") from exc
        try:
            for line in handle:
                yield line
        except Exception as exc:
            raise DigestError(f"cannot decode {path} with compression.zstd: {exc}") from exc
        finally:
            handle.close()
        return

    try:
        import zstandard  # type: ignore
    except ImportError as exc:
        raise DigestError(
            f"cannot decode {path}: no zstd decoder is available; install the zstd command, "
            "use Python with compression.zstd, or install the zstandard module"
        ) from exc
    try:
        raw = open(path, "rb")
        reader = zstandard.ZstdDecompressor().stream_reader(raw)
        text = io.TextIOWrapper(reader, encoding="utf-8")
    except Exception as exc:
        raise DigestError(f"cannot decode {path} with zstandard: {exc}") from exc
    try:
        for line in text:
            yield line
    except Exception as exc:
        raise DigestError(f"cannot decode {path} with zstandard: {exc}") from exc
    finally:
        try:
            text.close()
        finally:
            raw.close()


def parse_json_line(raw: str, path: str, line_no: int) -> dict:
    try:
        value = json.loads(raw)
    except json.JSONDecodeError as exc:
        fail(path, line_no, f"not valid JSON ({exc.msg})")
    if not isinstance(value, dict):
        fail(path, line_no, "expected a JSON object")
    return value


def parse_header(value: dict, path: str) -> Header:
    if value.get("type") != "session":
        fail(path, 1, "expected a session header line")
    session_id = require_string(value, "id", path, 1, "session header")
    cwd = require_string(value, "cwd", path, 1, "session header")
    created_at = require_int(value, "createdAt", path, 1, "session header")
    origin = optional_string(value, "origin", path, 1, "session header")
    parent = optional_string(value, "parentSession", path, 1, "session header")
    preset = optional_string(value, "agentPreset", path, 1, "session header")
    version = value.get("version")
    if version is not None and (not isinstance(version, int) or isinstance(version, bool)):
        fail(path, 1, "session header field 'version' must be an integer when present")
    return Header(
        path=path,
        id=session_id,
        cwd=cwd,
        created_at=created_at,
        origin=origin,
        parent_session=parent,
        agent_preset=preset,
        version=version,
    )


def read_header(path: str) -> Header:
    lines = stream_lines(path)
    try:
        try:
            first = next(lines)
        except StopIteration:
            raise DigestError(f"{path}: line 1: empty session file") from None
        except DigestError:
            raise
        except OSError as exc:
            raise DigestError(f"cannot read {path}: {exc}") from exc
        value = parse_json_line(first, path, 1)
        return parse_header(value, path)
    finally:
        lines.close()


def is_session_file_name(name: str) -> bool:
    return name.startswith(SESSION_FILE_PREFIX)


def session_files_in(root: str) -> list[str]:
    found: list[str] = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames.sort()
        for name in sorted(filenames):
            if is_session_file_name(name):
                found.append(os.path.join(dirpath, name))
    return found


def session_file_in_directory(directory: str) -> Optional[str]:
    try:
        names = sorted(os.listdir(directory))
    except OSError as exc:
        raise DigestError(f"cannot list {directory}: {exc}") from exc
    for name in names:
        candidate = os.path.join(directory, name)
        if is_session_file_name(name) and os.path.isfile(candidate):
            return candidate
    return None


def select_lineage(seed_file: str, workspace: str) -> list[str]:
    seed_header = read_header(seed_file)
    candidates = session_files_in(workspace)
    if seed_file not in candidates:
        candidates.append(seed_file)
    headers: dict[str, Header] = {}
    by_id: dict[str, list[str]] = {}
    for file in candidates:
        header = seed_header if file == seed_file else read_header(file)
        headers[file] = header
        by_id.setdefault(header.id, []).append(file)
    children: dict[str, list[str]] = {}
    for file, header in headers.items():
        if header.parent_session:
            children.setdefault(header.parent_session, []).append(file)
    selected: list[str] = []
    queue = [seed_header.id]
    seen_ids: set[str] = set()
    while queue:
        current = queue.pop(0)
        if current in seen_ids:
            continue
        seen_ids.add(current)
        for file in by_id.get(current, []):
            if file not in selected:
                selected.append(file)
        for child_file in children.get(current, []):
            child_id = headers[child_file].id
            if child_id not in seen_ids:
                queue.append(child_id)
    if seed_file not in selected:
        selected.append(seed_file)
    return selected


def discover_inputs(raw_paths: list[str]) -> list[str]:
    selected: list[str] = []

    def add(path: str) -> None:
        if path not in selected:
            selected.append(path)

    for raw in raw_paths:
        path = os.path.abspath(os.path.expanduser(raw))
        if not os.path.exists(path):
            raise DigestError(f"path not found: {raw}")
        if os.path.isfile(path):
            add(path)
            continue
        direct = session_file_in_directory(path)
        if direct is not None:
            for file in select_lineage(direct, os.path.dirname(path)):
                add(file)
            continue
        files = session_files_in(path)
        if not files:
            raise DigestError(f"no session files found under {path}")
        for file in files:
            add(file)
    return selected


def parse_arguments(raw: object, path: str, line_no: int, tool_name: str) -> dict:
    if isinstance(raw, str):
        try:
            value = json.loads(raw)
        except json.JSONDecodeError as exc:
            fail(path, line_no, f"{tool_name} arguments are not valid JSON ({exc.msg})")
    else:
        value = raw
    if not isinstance(value, dict):
        fail(path, line_no, f"{tool_name} arguments must be an object")
    return value


def shell_command(raw: object, path: str, line_no: int, tool_name: str) -> Optional[str]:
    args = parse_arguments(raw, path, line_no, tool_name)
    command = args.get("command")
    if not isinstance(command, str):
        return None
    return command


def add_model(digest: Digest, provider: str, model: str) -> str:
    label = f"{provider}/{model}"
    if label not in digest.models:
        digest.models.append(label)
    return label


def handle_event(
    event_type: str,
    data: dict,
    digest: Digest,
    path: str,
    line_no: int,
    time_value: int,
    counts: list[tuple[str, re.Pattern[str]]],
) -> None:
    if event_type == "turn/start":
        turn = require_int(data, "turn", path, line_no, "turn/start data")
        digest.turn_starts += 1
        digest.open_turns.add(turn)
        span = digest.turns.get(turn)
        if span is None:
            span = TurnSpan(turn)
            digest.turns[turn] = span
        span.start_time = time_value
        return
    if event_type == "turn/end":
        turn = require_int(data, "turn", path, line_no, "turn/end data")
        reason = require_dict(data, "reason", path, line_no, "turn/end data")
        kind = require_string(reason, "kind", path, line_no, "turn/end reason")
        digest.turn_ends += 1
        digest.end_kinds[kind] += 1
        digest.open_turns.discard(turn)
        span = digest.turns.get(turn)
        if span is None:
            span = TurnSpan(turn)
            digest.turns[turn] = span
        span.end_time = time_value
        span.outcome = kind
        return
    if event_type == "agent/inbox/spliced":
        inserted = data.get("inserted")
        if not isinstance(inserted, list):
            fail(path, line_no, "agent/inbox/spliced data field 'inserted' must be a list")
        for item in inserted:
            if not isinstance(item, dict):
                fail(path, line_no, "agent/inbox/spliced inserted item must be an object")
            source = item.get("source")
            if not isinstance(source, dict):
                fail(path, line_no, "agent/inbox/spliced inserted item field 'source' must be an object")
            kind = require_string(source, "kind", path, line_no, "agent/inbox/spliced source")
            if kind != "user":
                continue
            message_id = item.get("id")
            if message_id is not None and not isinstance(message_id, str):
                fail(path, line_no, "agent/inbox/spliced inserted item field 'id' must be a string when present")
            if message_id is None:
                digest.person_messages += 1
            elif message_id not in digest.person_ids:
                digest.person_ids.add(message_id)
                digest.person_messages += 1
        return
    if event_type in ("model/selection", "request/context"):
        provider = require_string(data, "provider", path, line_no, f"{event_type} data")
        model = require_string(data, "model", path, line_no, f"{event_type} data")
        add_model(digest, provider, model)
        return
    if event_type == "subagent/descriptor":
        provider = require_string(data, "agentProvider", path, line_no, "subagent/descriptor data")
        model = require_string(data, "agentModel", path, line_no, "subagent/descriptor data")
        digest.subagent_model = add_model(digest, provider, model)
        return
    if event_type == "assistant/message":
        message = require_dict(data, "message", path, line_no, "assistant/message data")
        content = message.get("content")
        if not isinstance(content, list):
            fail(path, line_no, "assistant/message message field 'content' must be a list")
        texts: list[str] = []
        for block in content:
            if not isinstance(block, dict):
                fail(path, line_no, "assistant/message content block must be an object")
            block_type = require_string(block, "type", path, line_no, "assistant/message content block")
            if block_type == "text":
                texts.append(require_string(block, "text", path, line_no, "assistant/message text block"))
        if digest.header.is_subagent:
            text = "".join(texts)
            if len(text) >= LONG_MESSAGE_CHARS:
                digest.last_long_message = text
        return
    if event_type in ("tool/call", "tool/ptc-dispatch", "tool/ptc-dispatch-start"):
        name = require_string(data, "name", path, line_no, f"{event_type} data")
        arguments = data.get("arguments")
        if not isinstance(arguments, (str, dict)):
            fail(path, line_no, f"{event_type} data field 'arguments' must be a string or an object")
        if event_type == "tool/ptc-dispatch-start":
            return
        if name in SHELL_TOOL_NAMES:
            command = shell_command(arguments, path, line_no, name)
            if command is None:
                digest.shell_without_command += 1
                return
            for count_name, regex in counts:
                if regex.search(command):
                    digest.command_counts[count_name] += 1
            return
        if name == "set_next_transition":
            args = parse_arguments(arguments, path, line_no, name)
            column = args.get("column_id", args.get("columnId"))
            reason = args.get("reason")
            if column is None:
                if reason is not None:
                    fail(path, line_no, "set_next_transition has a reason without a column")
                digest.routes.append((time_value, None, None))
                return
            if not isinstance(column, str):
                fail(path, line_no, "set_next_transition column must be a string")
            if not isinstance(reason, str):
                fail(path, line_no, "set_next_transition has no string 'reason'")
            digest.routes.append((time_value, column, reason))
            return
        if name == "send_task_message":
            parse_arguments(arguments, path, line_no, name)
            digest.task_messages += 1
            return
        return
    if event_type == "compaction/start":
        digest.compactions_started += 1
        return
    if event_type == "compaction/end":
        digest.compactions_ended += 1
        return


def process_session(
    path: str,
    *,
    since: Optional[int],
    until: Optional[int],
    counts: list[tuple[str, re.Pattern[str]]],
) -> Digest:
    lines = stream_lines(path)
    header: Optional[Header] = None
    digest: Optional[Digest] = None
    line_no = 0
    try:
        for raw in lines:
            line_no += 1
            value = parse_json_line(raw, path, line_no)
            if line_no == 1:
                header = parse_header(value, path)
                digest = Digest(path=path, header=header)
                continue
            event_type = value.get("type")
            if not isinstance(event_type, str):
                fail(path, line_no, "missing string field 'type'")
            if event_type not in KNOWN_EVENT_TYPES:
                fail(path, line_no, f"unknown event type {event_type!r}")
            seq = value.get("seq")
            if not isinstance(seq, int) or isinstance(seq, bool):
                fail(path, line_no, "missing integer field 'seq'")
            time_value = value.get("time")
            if not isinstance(time_value, int) or isinstance(time_value, bool):
                fail(path, line_no, "missing integer field 'time'")
            if until is not None and time_value > until:
                break
            data = value.get("data")
            if not isinstance(data, dict):
                fail(path, line_no, "missing object field 'data'")
            if since is not None and time_value < since:
                continue
            assert digest is not None
            if digest.first_event_time is None:
                digest.first_event_time = time_value
            digest.last_event_time = time_value
            handle_event(event_type, data, digest, path, line_no, time_value, counts)
        if header is None or digest is None:
            raise DigestError(f"{path}: line 1: empty session file")
        return digest
    finally:
        lines.close()


def excerpt(text: str, max_chars: int, no_text: bool) -> Optional[str]:
    if no_text:
        return None
    collapsed = " ".join(text.split())
    if len(collapsed) <= max_chars:
        return collapsed
    return collapsed[:max_chars] + "..."


def render_digest(
    digest: Digest,
    children: list[Digest],
    count_names: list[str],
    *,
    no_text: bool,
    max_chars: int,
) -> str:
    header = digest.header
    lines = [f"Conversation {header.id} ({header.origin or 'main'})"]
    lines.append(f"  path: {digest.path}")
    lines.append(f"  cwd: {header.cwd}")
    if header.parent_session:
        lines.append(f"  parent: {header.parent_session}")
    if header.agent_preset:
        lines.append(f"  preset: {header.agent_preset}")
    lines.append(f"  models: {', '.join(digest.models) if digest.models else 'none'}")
    turns = f"  turns: {digest.turn_starts} started, {digest.turn_ends} ended"
    parts = [f"{kind}: {digest.end_kinds.get(kind, 0)}" for kind in ("completed", "error", "aborted", "interrupted")]
    for kind in sorted(kind for kind in digest.end_kinds if kind not in ("completed", "error", "aborted", "interrupted")):
        if digest.end_kinds[kind]:
            parts.append(f"{kind}: {digest.end_kinds[kind]}")
    lines.append(turns + " (" + ", ".join(parts) + ")")
    if digest.first_event_time is None:
        lines.append("  timeline: no events in window")
    else:
        last_time = digest.last_event_time if digest.last_event_time is not None else digest.first_event_time
        lines.append(f"  timeline: first {format_instant(digest.first_event_time)}, last {format_instant(last_time)}")
    if digest.turns:
        lines.append("  turn timeline:")
        for turn_id in sorted(digest.turns):
            span = digest.turns[turn_id]
            start = format_instant(span.start_time) if span.start_time is not None else "start not in window"
            end = format_instant(span.end_time) if span.end_time is not None else "end not in window"
            outcome = span.outcome if span.outcome is not None else "open"
            lines.append(f"    - turn {turn_id}: {start} -> {end} ({outcome})")
    else:
        lines.append("  turn timeline: none")
    lines.append(f"  person messages: {digest.person_messages}")
    declared = sum(1 for _, column, _ in digest.routes if column is not None)
    cleared = len(digest.routes) - declared
    lines.append(f"  routes: {declared} declared, {cleared} cleared")
    for route_time, column, reason in digest.routes:
        instant = format_instant(route_time)
        if column is None:
            lines.append(f"    - {instant} cleared")
        elif no_text:
            lines.append(f"    - {instant} -> {column} (reason omitted)")
        else:
            lines.append(f"    - {instant} -> {column}: {excerpt(reason, max_chars, False)}")
    lines.append(f"  task messages sent: {digest.task_messages}")
    lines.append(f"  compactions: {digest.compactions_started} started, {digest.compactions_ended} ended")
    lines.append(f"  shell calls without a command: {digest.shell_without_command}")
    if count_names:
        lines.append("  commands:")
        for name in count_names:
            lines.append(f"    {name}: {digest.command_counts.get(name, 0)}")
    lines.append(f"  subagents: {len(children)}")
    for child in children:
        child_models = child.subagent_model or (", ".join(child.models) if child.models else "none")
        lines.append(f"    - {child.header.id} ({child_models})")
    if header.is_subagent:
        if digest.last_long_message is None:
            lines.append("  last long message: none")
        elif no_text:
            lines.append("  last long message: (text omitted)")
        else:
            lines.append(f"  last long message: {excerpt(digest.last_long_message, max_chars, False)}")
    return "\n".join(lines)


def render_active(instant: int, active: list[Digest]) -> str:
    lines = [f"active at {format_instant(instant)}: {len(active)}"]
    for digest in active:
        header = digest.header
        detail = f"origin={header.origin or 'main'}"
        if header.parent_session:
            detail += f", parent={header.parent_session}"
        lines.append(f"  {header.id} {digest.path} ({detail})")
    return "\n".join(lines)


def parse_counts(specs: list[str]) -> list[tuple[str, re.Pattern[str]]]:
    counts: list[tuple[str, re.Pattern[str]]] = []
    names: set[str] = set()
    for spec in specs:
        if "=" not in spec:
            raise DigestError(f"--count expects NAME=REGEX, got {spec!r}")
        name, pattern = spec.split("=", 1)
        name = name.strip()
        if not name:
            raise DigestError(f"--count expects a nonempty name, got {spec!r}")
        if name in names:
            raise DigestError(f"--count name {name!r} is repeated")
        names.add(name)
        try:
            compiled = re.compile(pattern)
        except re.error as exc:
            raise DigestError(f"--count {name}: invalid regular expression: {exc}") from exc
        counts.append((name, compiled))
    return counts


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Print a bounded, read-only digest of raw DSH session files.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=(
            "PATH may be a session file, a conversation folder, or a sessions folder.\n"
            "A conversation folder also includes the subagent sessions found beside it.\n"
            "The session format is internal and may change; the script stops with the file\n"
            "and line number on an unexpected shape."
        ),
    )
    parser.add_argument("paths", nargs="+", metavar="PATH", help="session file, conversation folder, or sessions folder")
    parser.add_argument("--since", metavar="INSTANT", help="include only events at or after this ISO-8601 instant or epoch milliseconds")
    parser.add_argument("--until", metavar="INSTANT", help="include only events at or before this ISO-8601 instant or epoch milliseconds")
    parser.add_argument("--find-at", metavar="INSTANT", help="list conversations with a turn open at this instant")
    parser.add_argument("--no-text", action="store_true", help="omit message text, route reasons, and excerpts")
    parser.add_argument("--max-chars", type=int, default=DEFAULT_MAX_CHARS, metavar="N", help=f"truncate excerpts to N characters (default {DEFAULT_MAX_CHARS})")
    parser.add_argument("--count", action="append", default=[], metavar="NAME=REGEX", help="count shell calls whose command matches REGEX; repeat for each named type")
    return parser


def main(argv: Optional[list[str]] = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        since = parse_instant(args.since, "--since") if args.since is not None else None
        until = parse_instant(args.until, "--until") if args.until is not None else None
        find_at = parse_instant(args.find_at, "--find-at") if args.find_at is not None else None
        if find_at is not None and (since is not None or until is not None):
            raise DigestError("--find-at cannot be combined with --since or --until")
        if args.max_chars < 1:
            raise DigestError("--max-chars must be positive")
        counts = parse_counts(args.count)
        files = discover_inputs(args.paths)
        if find_at is not None:
            active: list[Digest] = []
            for file in files:
                digest = process_session(file, since=None, until=find_at, counts=[])
                if digest.open_turns:
                    active.append(digest)
            active.sort(key=lambda item: (item.header.created_at, item.header.id, item.path))
            print(render_active(find_at, active))
            return 0
        digests = [
            process_session(file, since=since, until=until, counts=counts)
            for file in files
        ]
        digests.sort(key=lambda item: (item.header.created_at, item.header.id, item.path))
        by_id: dict[str, Digest] = {}
        for digest in digests:
            by_id.setdefault(digest.header.id, digest)
        children: dict[str, list[Digest]] = {session_id: [] for session_id in by_id}
        for digest in digests:
            parent = digest.header.parent_session
            if parent and parent in children:
                children[parent].append(digest)
        count_names = [name for name, _ in counts]
        blocks = []
        for digest in digests:
            child_digests = sorted(
                children.get(digest.header.id, []),
                key=lambda item: (item.header.created_at, item.header.id, item.path),
            )
            blocks.append(render_digest(digest, child_digests, count_names, no_text=args.no_text, max_chars=args.max_chars))
        print("\n\n".join(blocks))
        return 0
    except DigestError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
