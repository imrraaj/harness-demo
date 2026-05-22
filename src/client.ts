import { Client, Connection } from "@temporalio/client";
import { loadClientConnectConfig } from "@temporalio/envconfig";
import { nanoid } from "nanoid";
import { loadAgentDefinition } from "./config/agent-loader";
import type { ApprovalDecisionSignal, ConversationItem, UserMessageSignal } from "./domain/types";
import {
    approvalDecisionSignal,
    closeSessionSignal,
    getSessionSummaryQuery,
    getTranscriptQuery,
    sessionWorkflow,
    userMessageSignal,
} from "./workflows";

const TASK_QUEUE = "harness-root-agent";
const DEFAULT_WAIT_TIMEOUT_MS = 30_000;
const DEFAULT_WAIT_POLL_MS = 500;

process.loadEnvFile();

function requireFlag(args: string[], flag: string): string {
    const index = args.indexOf(flag);
    if (index === -1 || !args[index + 1]) {
        throw new Error(`Missing required flag ${flag}`);
    }

    return args[index + 1];
}

function hasFlag(args: string[], flag: string): boolean {
    return args.includes(flag);
}

function optionalNumberFlag(args: string[], flag: string, fallback: number): number {
    const index = args.indexOf(flag);
    if (index === -1) {
        return fallback;
    }

    const value = Number(args[index + 1]);
    if (!Number.isFinite(value) || value <= 0) {
        throw new Error(`Invalid numeric value for ${flag}`);
    }

    return value;
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function findNewAssistantMessage(transcript: ConversationItem[], baselineLength: number): ConversationItem | undefined {
    return transcript.slice(baselineLength).find((item) => item.role === "assistant");
}

async function waitForAssistantReply(
    handle: ReturnType<Client["workflow"]["getHandle"]>,
    baselineLength: number,
    timeoutMs: number,
    pollMs: number,
): Promise<string> {
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
        const [status, transcript] = await Promise.all([
            handle.query(getSessionSummaryQuery),
            handle.query(getTranscriptQuery),
        ]);

        const assistantMessage = findNewAssistantMessage(transcript, baselineLength);
        if (assistantMessage?.role === "assistant") {
            return assistantMessage.content;
        }

        if (status.status === "waiting_approval" && status.pendingApproval) {
            return `Approval required for ${status.pendingApproval.toolName} (${status.pendingApproval.requestId})`;
        }

        await sleep(pollMs);
    }

    throw new Error(`Timed out waiting for assistant reply after ${timeoutMs}ms`);
}

async function createTemporalClient(): Promise<Client> {
    const config = loadClientConnectConfig();
    const connection = await Connection.connect(config.connectionOptions);
    return new Client({ connection });
}

async function createSession(args: string[]): Promise<void> {
    const agentPath = requireFlag(args, "--agent");
    const workflowId = `session-${nanoid()}`;
    const agent = await loadAgentDefinition(agentPath);
    const client = await createTemporalClient();

    await client.workflow.start(sessionWorkflow, {
        taskQueue: TASK_QUEUE,
        args: [
            {
                sessionId: workflowId,
                agent,
            },
        ],
        workflowId,
    });

    console.log(workflowId);
}

async function sendMessage(args: string[]): Promise<void> {
    const sessionId = requireFlag(args, "--session-id");
    const message = requireFlag(args, "--msg");
    const shouldWait = hasFlag(args, "--wait");
    const timeoutMs = optionalNumberFlag(args, "--timeout-ms", DEFAULT_WAIT_TIMEOUT_MS);
    const pollMs = optionalNumberFlag(args, "--poll-ms", DEFAULT_WAIT_POLL_MS);
    const client = await createTemporalClient();
    const handle = client.workflow.getHandle(sessionId);
    const baselineTranscript = shouldWait ? await handle.query(getTranscriptQuery) : undefined;

    const payload: UserMessageSignal = {
        messageId: nanoid(),
        text: message,
        source: "cli",
        receivedAt: new Date().toISOString(),
    };

    await handle.signal(userMessageSignal, payload);

    if (shouldWait && baselineTranscript) {
        const reply = await waitForAssistantReply(handle, baselineTranscript.length, timeoutMs, pollMs);
        console.log(reply);
        return;
    }

    console.log("ok");
}

async function decideApproval(args: string[], approved: boolean): Promise<void> {
    const sessionId = requireFlag(args, "--session-id");
    const requestId = requireFlag(args, "--request-id");
    const client = await createTemporalClient();
    const handle = client.workflow.getHandle(sessionId);

    const payload: ApprovalDecisionSignal = {
        requestId,
        approved,
        receivedAt: new Date().toISOString(),
    };

    await handle.signal(approvalDecisionSignal, payload);
    console.log("ok");
}

async function printStatus(args: string[]): Promise<void> {
    const sessionId = requireFlag(args, "--session-id");
    const client = await createTemporalClient();
    const handle = client.workflow.getHandle(sessionId);
    const status = await handle.query(getSessionSummaryQuery);
    console.log(JSON.stringify(status, null, 2));
}

async function printTranscript(args: string[]): Promise<void> {
    const sessionId = requireFlag(args, "--session-id");
    const client = await createTemporalClient();
    const handle = client.workflow.getHandle(sessionId);
    const transcript = await handle.query(getTranscriptQuery);
    console.log(JSON.stringify(transcript, null, 2));
}

async function closeSession(args: string[]): Promise<void> {
    const sessionId = requireFlag(args, "--session-id");
    const client = await createTemporalClient();
    const handle = client.workflow.getHandle(sessionId);
    await handle.signal(closeSessionSignal);
    console.log("ok");
}

async function run(): Promise<void> {
    const [, , command, subcommand, ...args] = process.argv;

    if (command === "create" && subcommand === "session") {
        await createSession(args);
        return;
    }

    if (command === "send-msg") {
        await sendMessage([subcommand, ...args].filter(Boolean));
        return;
    }

    if (command === "approve") {
        await decideApproval([subcommand, ...args].filter(Boolean), true);
        return;
    }

    if (command === "reject") {
        await decideApproval([subcommand, ...args].filter(Boolean), false);
        return;
    }

    if (command === "status") {
        await printStatus([subcommand, ...args].filter(Boolean));
        return;
    }

    if (command === "transcript") {
        await printTranscript([subcommand, ...args].filter(Boolean));
        return;
    }

    if (command === "close") {
        await closeSession([subcommand, ...args].filter(Boolean));
        return;
    }

    throw new Error("Unknown command. Supported: create session, send-msg, approve, reject, status, transcript, close");
}

run().catch((error) => {
    console.error(error);
    process.exit(1);
});
