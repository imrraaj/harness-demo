# Harness

Temporal-backed CLI-first agent harness scaffold using Bun, YAML agent definitions, and durable agent workflows.

## Current Scope

- Long-lived root and subagent workflows with Temporal signals and queries
- Agent definitions loaded from `src/agents/**/root.yml`
- Subagents loaded recursively from YAML references
- CLI commands for session creation, messaging, approval, status, transcript, and close
- Activity boundaries for LLM turns, tool calls, and outbound events

## Commands

Start Temporal locally first:

```bash
temporal server start-dev
```

Run the worker:

```bash
bun run worker
```

Starting the worker also starts one waiting workflow per agent in the configured YAML tree. By default it loads `./src/agents/math-bot`; override that with:

```bash
HARNESS_AGENT_PATH=./src/agents/math-bot bun run worker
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
- User sessions signal the root agent workflow. The root agent signals subagent workflows when delegation is needed.
