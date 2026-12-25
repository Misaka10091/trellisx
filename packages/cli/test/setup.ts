// Strip host-shell session env vars so the OpenCode / Trellis context
// resolvers under test fall through to platform-input-derived keys
// instead of picking up whatever the dev's terminal happens to export.
delete process.env.TRELLIS_CONTEXT_ID;
// Strip TRELLIS_PYTHON_CMD so resolver tests fall through to default probing
// instead of inheriting a developer's shell override.
delete process.env.TRELLIS_PYTHON_CMD;
// Strip PYTHONOPTIMIZE so Python version-check tests assert default OPT=0
// behavior regardless of the caller's shell environment.
delete process.env.PYTHONOPTIMIZE;

// Strip CLAUDE_ENV_FILE: session-start.py appends `export TRELLIS_CONTEXT_ID=…`
// to it, so a dev running the suite inside a Claude Code session would write
// test fixture keys into their own real shell setup file.
delete process.env.CLAUDE_ENV_FILE;

// Strip *_PROJECT_DIR vars: shared-hooks/session-start.py prefers them over
// JSON cwd / process cwd, so a dev running tests inside a Claude Code /
// Copilot / etc. session would otherwise have the hook read the *real*
// repo's .trellis/ instead of the test tmpDir.
delete process.env.CLAUDE_PROJECT_DIR;
delete process.env.QODER_PROJECT_DIR;
delete process.env.CODEBUDDY_PROJECT_DIR;
delete process.env.FACTORY_PROJECT_DIR;
delete process.env.CURSOR_PROJECT_DIR;
delete process.env.GEMINI_PROJECT_DIR;
delete process.env.KIRO_PROJECT_DIR;
delete process.env.COPILOT_PROJECT_DIR;

// Strip Antigravity and other competing native host session vars so tests
// run inside any AI CLI terminal never inherit the caller's conversation identity.
delete process.env.ANTIGRAVITY_CONVERSATION_ID;
delete process.env.ANTIGRAVITY_ROOT_CONVERSATION_ID;
delete process.env.CODEX_THREAD_ID;
delete process.env.CLAUDE_CODE_SESSION_ID;
delete process.env.DSH_SESSION_ID;
delete process.env.DSH_SHELL;
delete process.env.DSH_TRELLIS_CONTEXT_ID;
delete process.env.SNOW_SESSION_ID;
delete process.env.CURSOR_CONVERSATION_ID;
delete process.env.CURSOR_CONVERSATIONID;
delete process.env.KIRO_SESSION_ID;
delete process.env.COPILOT_SESSION_ID;
delete process.env.COPILOT_SESSIONID;
delete process.env.GEMINI_SESSION_ID;
delete process.env.QODER_SESSION_ID;
