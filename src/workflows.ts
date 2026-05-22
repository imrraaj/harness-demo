import {
    condition,
    defineQuery,
    defineSignal,
    getExternalWorkflowHandle,
    proxyActivities,
    setHandler,
    workflowInfo,
} from "@temporalio/workflow";
import type * as activities from "./activities";
import type {
    AgentDefinition,
    AgentSummary,
    AgentTask,
    AgentTaskResult,
    AgentWorkflowInput,
    ApprovalDecisionSignal,
    ConversationItem,
    InboundEvent,
    PendingApproval,
    SessionSummary,
    SessionWorkflowInput,
    ToolCallRequest,
    UserMessageSignal,
} from "./domain/types";
import { agentWorkflowId } from "./utils/agent-ids";
import { findToolPolicy } from "./utils/tool-policy";

const { emitOutput, executeToolCall, invokeLlmTurn } = proxyActivities<typeof activities>({
    startToCloseTimeout: "1 minute",
});

export const userMessageSignal = defineSignal<[UserMessageSignal]>("userMessage");
export const approvalDecisionSignal = defineSignal<[ApprovalDecisionSignal]>("approvalDecision");
export const closeSessionSignal = defineSignal<[]>("closeSession");

export const agentTaskSignal = defineSignal<[AgentTask]>("agentTask");
export const agentResultSignal = defineSignal<[AgentTaskResult]>("agentResult");

export const getSessionSummaryQuery = defineQuery<SessionSummary>("getSessionSummary");
export const getTranscriptQuery = defineQuery<ConversationItem[]>("getTranscript");
export const getAgentSummaryQuery = defineQuery<AgentSummary>("getAgentSummary");

type SessionState = {
    sessionId: string;
    rootAgent: AgentDefinition;
    transcript: ConversationItem[];
    inboundQueue: InboundEvent[];
    agentResults: Record<string, AgentTaskResult>;
    pendingApproval?: PendingApproval;
    pendingAgentTaskId?: string;
    nextTaskSeq: number;
    needsTurn: boolean;
    status: SessionSummary["status"];
    closed: boolean;
};

type AgentState = {
    agent: AgentDefinition;
    queue: AgentTask[];
    results: Record<string, AgentTaskResult>;
    processedTasks: number;
    waitingForTaskId?: string;
};

function now(): string {
    return new Date(Date.now()).toISOString();
}

function appendConversationItem(state: SessionState, item: ConversationItem): void {
    state.transcript.push(item);
}

function findSubagent(agent: AgentDefinition, name: string): AgentDefinition | undefined {
    return agent.subagents.find((candidate) => candidate.name === name);
}

async function signalAgentTask(agentName: string, task: AgentTask): Promise<void> {
    const handle = getExternalWorkflowHandle(agentWorkflowId(agentName));
    await handle.signal(agentTaskSignal, task);
}

async function signalAgentResult(workflowId: string, result: AgentTaskResult): Promise<void> {
    const handle = getExternalWorkflowHandle(workflowId);
    await handle.signal(agentResultSignal, result);
}

function drainSessionInboundEvents(state: SessionState): void {
    while (state.inboundQueue.length > 0) {
        const event = state.inboundQueue.shift();
        if (!event) {
            continue;
        }

        if (event.type === "user_message") {
            appendConversationItem(state, {
                role: "user",
                content: event.payload.text,
                timestamp: event.payload.receivedAt,
                source: event.payload.source,
            });
            state.needsTurn = true;
            state.status = "running";
            continue;
        }

        if (event.type === "approval_decision") {
            // Approval state is still session-owned. Tool approval is not wired into
            // agent workflows yet, so keep this as a transcript event for now.
            appendConversationItem(state, {
                role: "system",
                content: `Approval ${event.payload.approved ? "approved" : "rejected"}: ${event.payload.requestId}`,
                timestamp: event.payload.receivedAt,
            });
            state.needsTurn = true;
            state.status = "running";
            continue;
        }

        state.closed = true;
        state.status = "closed";
    }
}

async function dispatchRootAgentTask(state: SessionState): Promise<void> {
    const taskId = `${state.sessionId}:${state.nextTaskSeq++}`;
    const task: AgentTask = {
        taskId,
        sessionId: state.sessionId,
        replyToWorkflowId: workflowInfo().workflowId,
        conversation: state.transcript.slice(),
        receivedAt: now(),
    };

    await signalAgentTask(state.rootAgent.name, task);
    state.pendingAgentTaskId = taskId;
    state.needsTurn = false;
    state.status = "running";
}

function appendAgentResultIfReady(state: SessionState): boolean {
    if (!state.pendingAgentTaskId) {
        return false;
    }

    const result = state.agentResults[state.pendingAgentTaskId];
    if (!result) {
        return false;
    }

    delete state.agentResults[state.pendingAgentTaskId];
    state.pendingAgentTaskId = undefined;

    appendConversationItem(state, {
        role: "assistant",
        content: result.content,
        timestamp: result.producedAt,
    });
    state.status = "idle";
    return true;
}

async function processAgentTask(state: AgentState, task: AgentTask): Promise<string> {
    let localConversation = task.conversation.slice();

    for (let step = 0; step < 20; step += 1) {
        const llmResult = await invokeLlmTurn({
            agent: state.agent,
            conversation: localConversation,
            task: task.task,
        });

        if (llmResult.type === "assistant_message") {
            return llmResult.content;
        }

        if (llmResult.type === "done") {
            return "";
        }

        if (llmResult.type === "delegate_to_subagent") {
            const subagent = findSubagent(state.agent, llmResult.subagentName);
            if (!subagent) {
                return `Subagent not found: ${llmResult.subagentName}`;
            }

            const subTaskId = `${task.taskId}:${subagent.name}:${localConversation.length}`;
            const subTask: AgentTask = {
                taskId: subTaskId,
                sessionId: task.sessionId,
                replyToWorkflowId: workflowInfo().workflowId,
                conversation: localConversation.concat({
                    role: "user",
                    content: llmResult.task,
                    timestamp: now(),
                    source: "cli",
                }),
                task: llmResult.task,
                receivedAt: now(),
            };

            state.waitingForTaskId = subTaskId;
            await signalAgentTask(subagent.name, subTask);
            await condition(() => state.results[subTaskId] !== undefined);

            const subResult = state.results[subTaskId];
            delete state.results[subTaskId];
            state.waitingForTaskId = undefined;

            localConversation = localConversation.concat({
                role: "tool",
                toolName: subagent.name,
                content: subResult.content,
                timestamp: subResult.producedAt,
            });
            continue;
        }

        const request: ToolCallRequest = {
            toolName: llmResult.toolName,
            args: llmResult.args,
        };
        const policy = findToolPolicy(state.agent, request.toolName);

        if (!policy) {
            return `Tool is not allowed: ${request.toolName}`;
        }

        if (policy.approvalRequired) {
            return `Tool requires approval and agent-level approval is not wired yet: ${request.toolName}`;
        }

        const toolResult = await executeToolCall(request);
        localConversation = localConversation.concat({
            role: "tool",
            toolName: toolResult.toolName,
            content: JSON.stringify(toolResult.output),
            timestamp: now(),
        });
    }

    return "Agent stopped after reaching the maximum turn limit.";
}

export async function agentWorkflow(input: AgentWorkflowInput): Promise<void> {
    const state: AgentState = {
        agent: input.agent,
        queue: [],
        results: {},
        processedTasks: 0,
    };

    setHandler(agentTaskSignal, (task) => {
        state.queue.push(task);
    });

    setHandler(agentResultSignal, (result) => {
        state.results[result.taskId] = result;
    });

    setHandler(getAgentSummaryQuery, () => ({
        agentName: state.agent.name,
        queuedTasks: state.queue.length,
        processedTasks: state.processedTasks,
        waitingForTaskId: state.waitingForTaskId,
    }));

    while (!workflowInfo().continueAsNewSuggested) {
        await condition(() => state.queue.length > 0);
        const task = state.queue.shift();
        if (!task) {
            continue;
        }

        const content = await processAgentTask(state, task);
        state.processedTasks += 1;

        await signalAgentResult(task.replyToWorkflowId, {
            taskId: task.taskId,
            sessionId: task.sessionId,
            agentName: state.agent.name,
            content,
            producedAt: now(),
        });
    }
}

export async function sessionWorkflow(input: SessionWorkflowInput): Promise<void> {
    const state: SessionState = {
        sessionId: input.sessionId,
        rootAgent: input.agent,
        transcript: [
            {
                role: "system",
                content: input.agent.systemPrompt,
                timestamp: now(),
            },
        ],
        inboundQueue: [],
        agentResults: {},
        nextTaskSeq: 0,
        needsTurn: false,
        status: "idle",
        closed: false,
    };

    setHandler(userMessageSignal, (payload) => {
        state.inboundQueue.push({ type: "user_message", payload });
    });

    setHandler(approvalDecisionSignal, (payload) => {
        state.inboundQueue.push({ type: "approval_decision", payload });
    });

    setHandler(agentResultSignal, (result) => {
        state.agentResults[result.taskId] = result;
    });

    setHandler(closeSessionSignal, () => {
        state.inboundQueue.push({ type: "close_session", receivedAt: now() });
    });

    setHandler(getSessionSummaryQuery, () => ({
        sessionId: state.sessionId,
        agentName: state.rootAgent.name,
        status: state.status,
        pendingApproval: state.pendingApproval,
        pendingAgentTaskId: state.pendingAgentTaskId,
        transcriptLength: state.transcript.length,
        queuedEvents: state.inboundQueue.length,
    }));

    setHandler(getTranscriptQuery, () => state.transcript.slice());

    while (!state.closed) {
        await condition(
            () =>
                state.inboundQueue.length > 0 ||
                state.needsTurn ||
                (state.pendingAgentTaskId !== undefined &&
                    state.agentResults[state.pendingAgentTaskId] !== undefined) ||
                state.closed,
        );

        drainSessionInboundEvents(state);

        if (state.closed) {
            continue;
        }

        if (state.needsTurn && !state.pendingAgentTaskId) {
            await dispatchRootAgentTask(state);
            continue;
        }

        if (appendAgentResultIfReady(state)) {
            const last = state.transcript.at(-1);
            if (last) {
                await emitOutput(last);
            }
        }
    }
}
