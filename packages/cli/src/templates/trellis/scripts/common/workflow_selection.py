#!/usr/bin/env python3
"""
Per-task and host-aware workflow selection.

Resolves which workflow markdown file consumers should read. A task may pin
a workflow variant by storing `"workflow": "<id>"` in its task.json; the
variant body lives at `.trellis/workflows/<id>.md` (user-managed library).

Resolution precedence (single source of truth for all consumers), highest
to lowest — each layer resolves an id to `.trellis/workflows/<id>.md`
(checking the current checkout first, then the main git worktree) and falls
through when unset, invalid, or pointing at a missing file:
    1. Per-task pin  - active task's task.json `workflow` (session-bound,
       explicit; a bad id or missing non-native file warns once on stderr,
       then falls through rather than aborting).
    2. Environment   - `TRELLIS_WORKFLOW` env var. Silent on miss.
    3. Personal      - `.developer` `workflow=<id>` (gitignored, per-developer;
       outranks the team default). Silent on miss.
    4. Team default  - config.yaml `default_workflow` (git-tracked, shared).
       Silent on miss.
    5. Host default  - when host workflow routing is enabled (default True;
       controlled by `TRELLIS_HOST_WORKFLOW_ROUTING` then config.yaml
       `host_workflow_routing`), routes detected hosts with a default workflow
       (e.g. `KETTU_MCP_SESSION=1` -> `kettu`). Silent on miss.
    6. Global        - `.trellis/workflow.md`.

In explicit layers 1-4, selecting `"native"` when `.trellis/workflows/native.md`
is absent resolves directly to `.trellis/workflow.md` and stops falling through
so users can deterministically suppress host auto-routing. Never raises.

Provides:
    workflow_md_for_task - Full precedence for an already-resolved task dir
    resolve_workflow_md  - Session-aware wrapper via the active task resolver
"""

from __future__ import annotations

import json
import os
import re
import stat
import sys
from pathlib import Path

from .paths import DIR_WORKFLOW, FILE_TASK_JSON

# Workflow variant library directory under .trellis/ (plural on purpose:
# `.trellis/workflow/` is reserved by the YAML-manifest migration).
DIR_WORKFLOWS = "workflows"
NATIVE_WORKFLOW_ID = "native"
ENV_WORKFLOW = "TRELLIS_WORKFLOW"

# Workflow ids must be plain slugs; anything else (path separators, dots)
# is rejected so a task.json value can never escape .trellis/workflows/.
WORKFLOW_ID_RE = re.compile(r"^[A-Za-z0-9_-]+$")

_HOST_DEFAULT_WORKFLOWS: tuple[tuple[str, str, str], ...] = (
    ("KETTU_MCP_SESSION", "1", "kettu"),
)


def _global_workflow_md(repo_root: Path) -> Path:
    return repo_root / DIR_WORKFLOW / "workflow.md"


def _is_within(base: Path, target: Path) -> bool:
    try:
        target.relative_to(base)
        return True
    except ValueError:
        return False


def _is_link_or_reparse(st: os.stat_result) -> bool:
    if stat.S_ISLNK(st.st_mode):
        return True
    return bool(getattr(st, "st_reparse_tag", 0))


def _variant_in_checkout(checkout: Path, workflow_id: str) -> Path | None:
    """Return `.trellis/workflows/<id>.md` inside checkout if safe and contained.

    Allows top-level `.trellis` itself to be a symlink to a shared store,
    while rejecting symlinked `.trellis/workflows` directories, symlinked
    workflow files, broken symlinks, or any realpath escape outside the
    trusted `.trellis` / `workflows` roots.
    """
    trellis_dir = checkout / DIR_WORKFLOW
    try:
        trellis_real = trellis_dir.resolve(strict=True)
    except OSError:
        return None

    workflows_dir = trellis_dir / DIR_WORKFLOWS
    try:
        dir_stat = os.lstat(workflows_dir)
    except OSError:
        return None
    if _is_link_or_reparse(dir_stat) or not stat.S_ISDIR(dir_stat.st_mode):
        return None
    try:
        workflows_real = workflows_dir.resolve(strict=True)
    except OSError:
        return None
    if not _is_within(trellis_real, workflows_real):
        return None

    variant = workflows_dir / f"{workflow_id}.md"
    try:
        file_stat = os.lstat(variant)
    except OSError:
        return None
    if _is_link_or_reparse(file_stat) or not stat.S_ISREG(file_stat.st_mode):
        return None
    try:
        variant_real = variant.resolve(strict=True)
    except OSError:
        return None
    if not _is_within(workflows_real, variant_real):
        return None
    return variant


def _library_variant(repo_root: Path, workflow_id: str | None) -> Path | None:
    """Map a workflow id to its library file if valid and present, else None.

    Checks the current checkout first, then the main git worktree (when
    running in a linked worktree). An id with path separators/dots/blanks, or
    one whose `.trellis/workflows/<id>.md` file does not exist (or escapes the
    workflows directory via symlink), returns None so the caller falls through.
    Never raises.
    """
    if not isinstance(workflow_id, str):
        return None
    cleaned = workflow_id.strip()
    if not cleaned or not WORKFLOW_ID_RE.match(cleaned):
        return None
    local = _variant_in_checkout(repo_root, cleaned)
    if local is not None:
        return local
    try:
        from .git import main_worktree_root

        main_root = main_worktree_root(repo_root)
    except Exception:
        main_root = None
    if main_root is not None:
        return _variant_in_checkout(main_root, cleaned)
    return None


def _env_workflow_id(_repo_root: Path) -> str | None:
    """Explicit override id from `TRELLIS_WORKFLOW` env var (fail-open)."""
    value = os.environ.get(ENV_WORKFLOW, "").strip()
    return value or None


def _developer_workflow_id(repo_root: Path) -> str | None:
    """Personal override id from the gitignored .developer file (fail-open)."""
    try:
        from .paths import get_developer_workflow

        return get_developer_workflow(repo_root)
    except Exception:
        return None


def _config_default_id(repo_root: Path) -> str | None:
    """Team-shared default id from config.yaml `default_workflow` (fail-open)."""
    try:
        from .config import get_default_workflow

        return get_default_workflow(repo_root)
    except Exception:
        return None


def _is_host_routing_enabled(repo_root: Path) -> bool:
    """Whether host-based automatic workflow routing is enabled (fail-open)."""
    try:
        from .config import is_host_workflow_routing_enabled

        return is_host_workflow_routing_enabled(repo_root)
    except Exception:
        return True


def _detect_host_workflow_id() -> str | None:
    """Return the default workflow id for the detected runtime host, if any."""
    for env_key, expected_value, workflow_id in _HOST_DEFAULT_WORKFLOWS:
        if os.environ.get(env_key) == expected_value:
            return workflow_id
    return None


def _explicit_layer_variant(repo_root: Path, workflow_id: str | None) -> Path | None:
    """Resolve an explicit layer (env / developer / config) with native suppression."""
    if not isinstance(workflow_id, str):
        return None
    cleaned = workflow_id.strip()
    if not cleaned or not WORKFLOW_ID_RE.match(cleaned):
        return None
    variant = _library_variant(repo_root, cleaned)
    if variant is not None:
        return variant
    if cleaned == NATIVE_WORKFLOW_ID:
        return _global_workflow_md(repo_root)
    return None


def _default_workflow_md(repo_root: Path) -> Path:
    """Resolve non-per-task default: env -> developer -> config -> host -> global.

    Explicit `native` in env/developer/config resolves directly to
    `.trellis/workflow.md` even without `.trellis/workflows/native.md`,
    preventing host auto-routing from overriding an explicit choice.
    """
    for get_id in (_env_workflow_id, _developer_workflow_id, _config_default_id):
        resolved = _explicit_layer_variant(repo_root, get_id(repo_root))
        if resolved is not None:
            return resolved

    if _is_host_routing_enabled(repo_root):
        host_workflow_id = _detect_host_workflow_id()
        if host_workflow_id:
            variant = _library_variant(repo_root, host_workflow_id)
            if variant is not None:
                return variant

    return _global_workflow_md(repo_root)


def _task_pin_variant(repo_root: Path, task_dir: Path | None) -> Path | None:
    """Return the per-task pinned variant path, or None to fall through.

    Emits a stderr warning on an invalid id or a missing non-native variant
    file (an explicit per-task choice that cannot be honored), then returns
    None so resolution continues with the remaining layers. Selecting `native`
    without `.trellis/workflows/native.md` returns the global workflow directly
    with no warning to suppress host auto-routing. Never raises.
    """
    if task_dir is None:
        return None

    try:
        raw = json.loads((task_dir / FILE_TASK_JSON).read_text(encoding="utf-8"))
        if not isinstance(raw, dict):
            return None

        raw_workflow = raw.get("workflow")
        if not isinstance(raw_workflow, str):
            return None
        workflow_id = raw_workflow.strip()
        if not workflow_id:
            return None

        if not WORKFLOW_ID_RE.match(workflow_id):
            print(
                f"Warning: task '{task_dir.name}' has invalid workflow id "
                f"{workflow_id!r}; using default workflow resolution",
                file=sys.stderr,
            )
            return None

        variant = _library_variant(repo_root, workflow_id)
        if variant is not None:
            return variant

        if workflow_id == NATIVE_WORKFLOW_ID:
            return _global_workflow_md(repo_root)

        print(
            f"Warning: task '{task_dir.name}' selects workflow '{workflow_id}' but "
            f"{DIR_WORKFLOW}/{DIR_WORKFLOWS}/{workflow_id}.md is missing; "
            f"using default workflow resolution",
            file=sys.stderr,
        )
        return None
    except Exception:
        return None


def workflow_md_for_task(repo_root: Path, task_dir: Path | None) -> Path:
    """Return the workflow.md path for an already-resolved task dir (or None).

    Applies the full precedence documented in the module docstring:
    per-task pin -> env -> personal (.developer) -> team (config.yaml) ->
    host default -> global. Never raises; any failure falls through toward the
    global workflow path.
    """
    pin = _task_pin_variant(repo_root, task_dir)
    if pin is not None:
        return pin
    return _default_workflow_md(repo_root)


def resolve_workflow_md(
    repo_root: Path,
    input_data: dict | None = None,
    platform: str | None = None,
) -> Path:
    """Resolve the session-aware active task, then apply the resolution rule.

    ``input_data`` is the raw hook payload (session/conversation identity);
    CLI callers may omit it — the active-task resolver then falls back to
    environment context. Never raises; any failure resolves to the global
    `.trellis/workflow.md`.
    """
    try:
        from .active_task import resolve_active_task, resolve_task_ref

        active = resolve_active_task(repo_root, input_data, platform)
        task_dir: Path | None = None
        if active.task_path:
            task_dir = resolve_task_ref(active.task_path, repo_root)
        return workflow_md_for_task(repo_root, task_dir)
    except Exception:
        return _global_workflow_md(repo_root)
