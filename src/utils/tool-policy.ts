import type { AgentDefinition, ToolCallRequest } from "../domain/types";

export function fingerprintToolCall(request: ToolCallRequest): string {
    return JSON.stringify({
        toolName: request.toolName,
        args: request.args,
    });
}

export function findToolPolicy(agent: AgentDefinition, toolName: string) {
    return agent.allowedTools.find((rule) => {
        if (rule.name === toolName) {
            return true;
        }

        if (rule.name.endsWith("*")) {
            return toolName.startsWith(rule.name.slice(0, -1));
        }

        return false;
    });
}
