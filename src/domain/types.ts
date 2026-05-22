export type AllowedToolRule = {
    name: string;
    approvalRequired: boolean;
};

export type McpServerConfig = {
    type: "stdio" | "http";
    name: string;
    command?: string;
    url?: string;
};

export type AgentConfigFile = {
    name: string;
    systemPrompt: string;
    model?: string;
    allowedTools: AllowedToolRule[];
    mcp: McpServerConfig[];
    subagentRefs: string[];
};

export type AgentDefinition = {
    name: string;
    systemPrompt: string;
    model: string;
    allowedTools: AllowedToolRule[];
    mcp: McpServerConfig[];
    subagents: AgentDefinition[];
    sourcePath: string;
};

export type ChatSource = "cli";

export type ConversationItem =
    | {
          role: "system" | "user" | "assistant";
          content: string;
          timestamp: string;
          source?: ChatSource;
      }
    | {
          role: "tool";
          content: string;
          timestamp: string;
          toolName: string;
      };

export type PendingApproval = {
    requestId: string;
    toolName: string;
    args: Record<string, unknown>;
    fingerprint: string;
    requestedAt: string;
};

export type ApprovalRequest = {
    type: "approval_request";
    requestId: string;
    toolName: string;
    args: Record<string, unknown>;
};

export type SessionStatus = "idle" | "running" | "waiting_approval" | "closed";

export type SessionWorkflowInput = {
    sessionId: string;
    agent: AgentDefinition;
};

export type SessionSummary = {
    sessionId: string;
    agentName: string;
    status: SessionStatus;
    pendingApproval?: PendingApproval;
    transcriptLength: number;
    queuedEvents: number;
    pendingAgentTaskId?: string;
};

export type UserMessageSignal = {
    messageId: string;
    text: string;
    source: ChatSource;
    receivedAt: string;
};

export type ApprovalDecisionSignal = {
    requestId: string;
    approved: boolean;
    receivedAt: string;
};

export type InboundEvent =
    | { type: "user_message"; payload: UserMessageSignal }
    | { type: "approval_decision"; payload: ApprovalDecisionSignal }
    | { type: "close_session"; receivedAt: string };

export type LlmTurnInput = {
    agent: AgentDefinition;
    conversation: ConversationItem[];
    task?: string;
};

export type LlmTurnResult =
    | { type: "assistant_message"; content: string }
    | { type: "tool_call"; toolName: string; args: Record<string, unknown> }
    | { type: "delegate_to_subagent"; subagentName: string; task: string }
    | { type: "done" };

export type ToolCallRequest = {
    toolName: string;
    args: Record<string, unknown>;
};

export type ToolCallResult = {
    toolName: string;
    ok: boolean;
    output: Record<string, unknown>;
};

export type ArithmeticToolInput = {
    a: number;
    b: number;
};

export type AgentWorkflowInput = {
    agent: AgentDefinition;
};

export type AgentTask = {
    taskId: string;
    sessionId: string;
    replyToWorkflowId: string;
    conversation: ConversationItem[];
    task?: string;
    receivedAt: string;
};

export type AgentTaskResult = {
    taskId: string;
    sessionId: string;
    agentName: string;
    content: string;
    producedAt: string;
};

export type AgentSummary = {
    agentName: string;
    queuedTasks: number;
    processedTasks: number;
    waitingForTaskId?: string;
};
