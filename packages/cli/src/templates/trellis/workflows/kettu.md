# Trellis Workflow for Kettu

Use one Trellis task directory across planning, implementation, independent review, and acceptance.

- In a **Kettu main session**, use Kettu `start_session` to hand scoped work to a different Harness or model. Use `worktree` when an implementation session needs an isolated checkout and `send_message` for fixes, evidence, and handoffs.
- In the **Kettu Trellis Plugin workflow**, carry the same task slug from Brainstorm & PRD through Design & Plan, Implement, Independent Check, Accept, and Finish & Archive. Follow the workflow node's role and send findings through its outcome.

Prefer the native commands when they are available. On an installation that lacks these subcommands, use `python3 ./.trellis/scripts/get_context.py`, `task.py`, and `add_session.py` from the same scripts directory.

```sh
trellisx context --json
trellisx spec match <files...> --content
trellisx task get <slug> --docs --json
trellisx journal add --title "<title>" --summary "<summary>" --task <slug> --json
```

## Phase Index

| Phase | Deliverable |
| --- | --- |
| 1. Plan | Approved task PRD, plus design and implementation plan when needed |
| 2. Execute | Scoped change in the assigned checkout with focused verification |
| 3. Review | Independent findings resolved and acceptance checks run |
| 4. Finish | User acceptance, journal entry, and task archival |

[workflow-state:no_task]
Classify the turn and ask for task-creation consent when the request needs a Trellis task. Read Phase 1 before beginning planning.
[/workflow-state:no_task]

[workflow-state:planning]
Plan in the active task directory. Lightweight work can use prd.md alone. Complex work needs prd.md, design.md, and implement.md. Get implementation approval before starting.
[/workflow-state:planning]

[workflow-state:planning-inline]
Plan in the active task directory. Prepare prd.md and add design.md and implement.md for complex work. Get implementation approval before editing.
[/workflow-state:planning-inline]

[workflow-state:in_progress]
If you own the Kettu main session, dispatch scoped implementation or review with the task slug and no-trellis. If you are already implementing or reviewing an assignment, work directly and report evidence to the parent.
[/workflow-state:in_progress]

[workflow-state:in_progress-inline]
If you are in an inline implementation session, make the scoped changes, run the assigned checks, and report results. Use the main session or workflow node to coordinate independent review.
[/workflow-state:in_progress-inline]

[workflow-state:review]
Compare the change against the task artifacts and acceptance commands. Report concrete findings and rerun affected checks after fixes.
[/workflow-state:review]

[workflow-state:completed]
Check acceptance, record the outcome in the journal, and archive the task when authorized.
[/workflow-state:completed]

[workflow-state:task_error]
Inspect the active task reference and its task.json. Restore a valid record or clear the stale session pointer before resuming.
[/workflow-state:task_error]

### Active Task Routing

[Claude Code, Cursor, OpenCode, codex-sub-agent, Kiro, Gemini, Qoder, CodeBuddy, Copilot, Droid, Pi, Oh My Pi, ZCode, Snow, Reasonix, Trae, Grok, Kimi Code, DeepSeek Harness, Antigravity]

- Main session planning follows Phase 1. Use Kettu sessions or the active Kettu workflow node for implementation and independent review.
- An assigned implementer or reviewer works directly and reports findings to the parent session.

[/Claude Code, Cursor, OpenCode, codex-sub-agent, Kiro, Gemini, Qoder, CodeBuddy, Copilot, Droid, Pi, Oh My Pi, ZCode, Snow, Reasonix, Trae, Grok, Kimi Code, DeepSeek Harness, Antigravity]

[codex-inline, Kilo, Devin]

- Pull task details and governing specs from the checkout with the Trellis CLI before making changes or reviewing them.
- Implement or review the assigned scope directly. Send the results to the Kettu parent session or active workflow node.

[/codex-inline, Kilo, Devin]

## Phase 1: Plan

#### 1.1 Define and approve the task

After task-creation consent, create the task with `trellisx task create <title> --description <description> --slug <slug>`. Record the goal, boundaries, and acceptance checks in `prd.md`. For complex work, add `design.md` and `implement.md` before requesting implementation approval. After approval, use `trellisx task start <slug>` from the task-owning session: it flips `planning → in_progress` and points that session at the task, while preserving any other status such as `review`.

## Phase 2: Execute

#### 2.1 Hand off implementation

Use Kettu `start_session` with `worktree` when changes should be isolated. Give the implementer the task location and pass the following information at the start of the prompt. Repeat this header for independent review and follow-up assignments sent with `send_message`.

```text
no-trellis
Task directory: .trellis/tasks/<MM-DD-slug>
Task slug: <slug>
Governing specs: .trellis/spec/<relevant paths>
Minimum acceptance commands: <commands>
```

Include the precise scope, expected output, and who owns task state. Keep the same slug in the Kettu workflow node output or main-session handoff. Implementers load the task artifacts, match the specs for files they touch, perform the scoped work, and report the checkout, changed files, and verification results.

## Phase 3: Review

#### 3.1 Run an independent check

Use the workflow's Independent Check node or a separate read-only session with a different reviewer. Supply the task slug, branch or worktree, and acceptance commands. Ask for findings tied to the task artifacts and changed files. Route fixes back to the implementation session and rerun the acceptance checks after integrating them.

## Phase 4: Finish

#### 4.1 Accept, record, and archive

Present the result and check output for acceptance. Then use `trellisx task finish <slug>` (or `trellisx task pause <slug>`) to clear this session's active-task pointer without changing `task.json.status`, use `trellisx journal add` to record the outcome, and use `trellisx task archive <slug>` to mark the task `completed`, record `completedAt`, clear remaining pointers, and move it to `.trellis/tasks/archive/YYYY-MM/`. Follow the project's commit policy separately; archiving does not commit.
