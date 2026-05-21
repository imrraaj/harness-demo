# Harness

Temporal-backed CLI-first agent harness scaffold using Bun, YAML agent definitions, and a root-agent workflow.

## Current Scope

- Root agent session workflow with Temporal signals and queries
- Agent definitions loaded from `src/agents/**/root.yml`
- Subagents loaded recursively from YAML references
- CLI commands for session creation, messaging, approval, status, transcript, and close
- Stubbed activity boundaries for LLM turns, tool calls, and outbound events

## Commands

Start Temporal locally first:

```bash
temporal server start-dev
```

Run the worker:

```bash
bun run worker
```

Create a session:

```bash
bun run ctl create session --agent ./src/agents/math-bot
```

Send a message:

```bash
bun run ctl send-msg --session-id <session-id> --msg "2 + 3"
```

Wait for the next assistant reply and print it directly:

```bash
bun run ctl send-msg --session-id <session-id> --msg "2 + 3" --wait
```

Inspect status or transcript:

```bash
bun run ctl status --session-id <session-id>
bun run ctl transcript --session-id <session-id>
```

Approve or reject a pending tool call:

```bash
bun run ctl approve --session-id <session-id> --request-id <request-id>
bun run ctl reject --session-id <session-id> --request-id <request-id>
```

## Notes

- YAML loading uses Bun’s `YAML.parse()` runtime API.
- LLM calls run in `invokeLlmTurn` via the AI SDK and OpenRouter.
- Worker and CLI are structured for a single public root-agent session. Subagents remain internal to the root workflow.
