import type { AgentDefinition } from "../domain/types";

export function flattenAgentDefinitions(root: AgentDefinition): AgentDefinition[] {
    const agents = new Map<string, AgentDefinition>();
    const visit = (agent: AgentDefinition) => {
        agents.set(agent.name, agent);
        for (const subagent of agent.subagents) {
            visit(subagent);
        }
    };

    visit(root);
    return [...agents.values()];
}
