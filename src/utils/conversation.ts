import type { AgentDefinition, ConversationItem } from "../domain/types";

export function extractLastUserMessage(conversation: ConversationItem[]): string {
    const lastUserMessage = [...conversation].reverse().find((item) => item.role === "user");
    return lastUserMessage?.content ?? "";
}

export function extractLastConversationItem(conversation: ConversationItem[]): ConversationItem | undefined {
    return conversation.at(-1);
}

export function conversationToPrompt(conversation: ConversationItem[]): string {
    return conversation
        .map((item) => {
            if (item.role === "tool") {
                return `[tool:${item.toolName}] ${item.content}`;
            }

            return `[${item.role}] ${item.content}`;
        })
        .join("\n");
}

export function listAllowedToolNames(agent: AgentDefinition): string[] {
    return agent.allowedTools.map((tool) => tool.name);
}

export function listSubagentNames(agent: AgentDefinition): string[] {
    return agent.subagents.map((subagent) => subagent.name);
}
