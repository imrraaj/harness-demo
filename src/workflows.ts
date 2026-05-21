import { condition, defineQuery, defineSignal, proxyActivities, setHandler } from '@temporalio/workflow';
import type * as activities from './activities';
import type {
  AgentDefinition,
  ApprovalRequest,
  ConversationItem,
  PendingApproval,
  SessionSummary,
  SessionWorkflowInput,
  ToolCallRequest,
} from './domain/types';

const { emitOutput, executeToolCall, invokeLlmTurn } = proxyActivities<typeof activities>({
  startToCloseTimeout: '1 minute',
});

export const userMessageSignal = defineSignal<
  [
    {
      messageId: string;
      text: string;
      source: 'cli';
      receivedAt: string;
    },
  ]
>('userMessage');

export const approvalDecisionSignal = defineSignal<
  [
    {
      requestId: string;
      approved: boolean;
      receivedAt: string;
    },
  ]
>('approvalDecision');

export const closeSessionSignal = defineSignal<[]>('closeSession');

export const getSessionSummaryQuery = defineQuery<SessionSummary>('getSessionSummary');
export const getTranscriptQuery = defineQuery<ConversationItem[]>('getTranscript');

type InboundEvent =
  | {
      type: 'user_message';
      payload: {
        messageId: string;
        text: string;
        source: 'cli';
        receivedAt: string;
      };
    }
  | {
      type: 'approval_decision';
      payload: {
        requestId: string;
        approved: boolean;
        receivedAt: string;
      };
    }
  | {
      type: 'close_session';
      receivedAt: string;
    };

type WorkflowState = {
  sessionId: string;
  rootAgent: AgentDefinition;
  transcript: ConversationItem[];
  inboundQueue: InboundEvent[];
  pendingApproval?: PendingApproval;
  approvedFingerprints: Record<string, boolean>;
  needsTurn: boolean;
  status: SessionSummary['status'];
  closed: boolean;
};

function now(): string {
  return new Date(Date.now()).toISOString();
}

function appendConversationItem(state: WorkflowState, item: ConversationItem): void {
  state.transcript.push(item);
}

function fingerprintToolCall(request: ToolCallRequest): string {
  return JSON.stringify({
    toolName: request.toolName,
    args: request.args,
  });
}

function findSubagent(agent: AgentDefinition, name: string): AgentDefinition | undefined {
  return agent.subagents.find((candidate) => candidate.name === name);
}

function findToolPolicy(agent: AgentDefinition, toolName: string) {
  return agent.allowedTools.find((rule) => {
    if (rule.name === toolName) {
      return true;
    }

    if (rule.name.endsWith('*')) {
      return toolName.startsWith(rule.name.slice(0, -1));
    }

    return false;
  });
}

function drainInboundEvents(state: WorkflowState): void {
  while (state.inboundQueue.length > 0) {
    const event = state.inboundQueue.shift();
    if (!event) {
      continue;
    }

    if (event.type === 'user_message') {
      appendConversationItem(state, {
        role: 'user',
        content: event.payload.text,
        timestamp: event.payload.receivedAt,
        source: event.payload.source,
      });
      state.pendingApproval = undefined;
      state.needsTurn = true;
      state.status = 'running';
      continue;
    }

    if (event.type === 'approval_decision') {
      if (state.pendingApproval && state.pendingApproval.requestId === event.payload.requestId) {
        if (event.payload.approved) {
          state.approvedFingerprints[state.pendingApproval.fingerprint] = true;
          appendConversationItem(state, {
            role: 'system',
            content: `User approved tool ${state.pendingApproval.toolName}.`,
            timestamp: event.payload.receivedAt,
          });
        } else {
          appendConversationItem(state, {
            role: 'system',
            content: `User rejected tool ${state.pendingApproval.toolName}.`,
            timestamp: event.payload.receivedAt,
          });
        }

        state.pendingApproval = undefined;
        state.needsTurn = true;
        state.status = 'running';
      }
      continue;
    }

    state.closed = true;
    state.status = 'closed';
  }
}

async function executeAgentLoop(
  state: WorkflowState,
  agent: AgentDefinition,
  conversation: ConversationItem[],
): Promise<{ type: 'assistant_message'; content: string } | { type: 'approval_requested' }> {
  let localConversation = conversation.slice();

  while (true) {
    const llmResult = await invokeLlmTurn({
      agent,
      conversation: localConversation,
    });

    if (llmResult.type === 'assistant_message') {
      return {
        type: 'assistant_message',
        content: llmResult.content,
      };
    }

    if (llmResult.type === 'delegate_to_subagent') {
      const subagent = findSubagent(agent, llmResult.subagentName);
      if (!subagent) {
        return {
          type: 'assistant_message',
          content: `Subagent not found: ${llmResult.subagentName}`,
        };
      }

      const subagentResult = await executeAgentLoop(state, subagent, [
        ...localConversation,
        {
          role: 'user',
          content: llmResult.task,
          timestamp: now(),
          source: 'cli',
        },
      ]);

      if (subagentResult.type === 'approval_requested') {
        return subagentResult;
      }

      const subagentMessage: ConversationItem = {
        role: 'tool',
        toolName: subagent.name,
        content: subagentResult.content,
        timestamp: now(),
      };
      localConversation = localConversation.concat(subagentMessage);
      appendConversationItem(state, subagentMessage);
      continue;
    }

    if (llmResult.type === 'done') {
      return {
        type: 'assistant_message',
        content: '',
      };
    }

    const request: ToolCallRequest = {
      toolName: llmResult.toolName,
      args: llmResult.args,
    };
    const policy = findToolPolicy(agent, request.toolName);

    if (!policy) {
      return {
        type: 'assistant_message',
        content: `Tool is not allowed: ${request.toolName}`,
      };
    }

    const fingerprint = fingerprintToolCall(request);
    if (policy.approvalRequired && !state.approvedFingerprints[fingerprint]) {
      state.pendingApproval = {
        requestId: `${state.sessionId}:${state.transcript.length}:${agent.name}`,
        toolName: request.toolName,
        args: request.args,
        fingerprint,
        requestedAt: now(),
      };
      const approvalRequest: ApprovalRequest = {
        type: 'approval_request',
        requestId: state.pendingApproval.requestId,
        toolName: request.toolName,
        args: request.args,
      };
      await emitOutput(approvalRequest);
      state.needsTurn = false;
      state.status = 'waiting_approval';
      return { type: 'approval_requested' };
    }

    const toolResult = await executeToolCall(request);
    const toolMessage: ConversationItem = {
      role: 'tool',
      toolName: toolResult.toolName,
      content: JSON.stringify(toolResult.output),
      timestamp: now(),
    };
    localConversation = localConversation.concat(toolMessage);
    appendConversationItem(state, toolMessage);
  }
}

export async function sessionWorkflow(input: SessionWorkflowInput): Promise<void> {
  const state: WorkflowState = {
    sessionId: input.sessionId,
    rootAgent: input.agent,
    transcript: [
      {
        role: 'system',
        content: input.agent.systemPrompt,
        timestamp: now(),
      },
    ],
    inboundQueue: [],
    approvedFingerprints: {},
    needsTurn: false,
    status: 'idle',
    closed: false,
  };

  setHandler(userMessageSignal, (payload) => {
    state.inboundQueue.push({ type: 'user_message', payload });
  });

  setHandler(approvalDecisionSignal, (payload) => {
    state.inboundQueue.push({ type: 'approval_decision', payload });
  });

  setHandler(closeSessionSignal, () => {
    state.inboundQueue.push({ type: 'close_session', receivedAt: now() });
  });

  setHandler(getSessionSummaryQuery, () => ({
    sessionId: state.sessionId,
    agentName: state.rootAgent.name,
    status: state.status,
    pendingApproval: state.pendingApproval,
    transcriptLength: state.transcript.length,
    queuedEvents: state.inboundQueue.length,
  }));

  setHandler(getTranscriptQuery, () => state.transcript.slice());

  while (!state.closed) {
    await condition(() => state.inboundQueue.length > 0 || state.needsTurn || state.closed);
    drainInboundEvents(state);

    if (state.closed || !state.needsTurn) {
      continue;
    }

    const result = await executeAgentLoop(state, state.rootAgent, state.transcript);
    if (result.type === 'approval_requested') {
      continue;
    }

    const message: ConversationItem = {
      role: 'assistant',
      content: result.content,
      timestamp: now(),
    };
    appendConversationItem(state, message);
    await emitOutput(message);
    state.needsTurn = false;
    state.status = 'idle';
  }
}
