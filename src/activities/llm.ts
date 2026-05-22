import { generateObject, NoObjectGeneratedError } from "ai";
import { z } from "zod";
import type { AgentDefinition, LlmTurnInput, LlmTurnResult } from "../domain/types";
import { getModel } from "../llm/provider";
import {
    conversationToPrompt,
    extractLastConversationItem,
    extractLastUserMessage,
    listAllowedToolNames,
    listSubagentNames,
} from "../utils/conversation";

function buildSystemPrompt(input: LlmTurnInput): string {
    const toolNames = listAllowedToolNames(input.agent);
    const subagentNames = listSubagentNames(input.agent);
    const isRootAgent = input.agent.subagents.length > 0;

    const lines = [
        input.agent.systemPrompt,
        "",
        "Return only structured JSON that matches the requested schema.",
        `Agent name: ${input.agent.name}`,
        `Allowed tools: ${toolNames.length > 0 ? toolNames.join(", ") : "none"}`,
        `Available subagents: ${subagentNames.length > 0 ? subagentNames.join(", ") : "none"}`,
        "When a tool result is present, use it to finish with assistant_message.",
        "Do not invent tool names or subagent names.",
    ];

    if (isRootAgent) {
        lines.push(
            "Never solve arithmetic yourself. Always delegate to the correct subagent.",
            "For compound expressions with multiple operations, solve ONE operation at a time.",
            "Pick the first operation that can be resolved with known numbers, delegate it, then use the numeric result to form the next delegation.",
            "Once all operations are complete and you have the final numeric result from a subagent, return EXACTLY this JSON: {\"type\":\"assistant_message\",\"content\":\"<number>\"}.",
            "Do NOT return plain text. Do NOT add explanation. The content field must contain only the numeric answer.",
            'Valid response types: "assistant_message" or "delegate_to_subagent".',
            'Final answer example: {"type":"assistant_message","content":"67"}.',
            'Delegation examples: {"type":"delegate_to_subagent","subagentName":"multiply-agent","task":"5 * 9"}, {"type":"delegate_to_subagent","subagentName":"subtraction-agent","task":"45 - 34"}, {"type":"delegate_to_subagent","subagentName":"addition-agent","task":"11 + 56"}.',
        );
    } else {
        lines.push(
            "If tools are available and the task matches a tool, you must call the tool instead of calculating directly.",
            'Valid response types: "assistant_message" or "tool_call".',
            'Examples: {"type":"tool_call","toolName":"math.add","args":{"a":2,"b":3}}, {"type":"tool_call","toolName":"math.subtract","args":{"a":8,"b":3}}, {"type":"assistant_message","content":"The result is 5"}.',
        );
    }

    return lines.join("\n");
}

const assistantMessageSchema = z.object({
    type: z.literal("assistant_message"),
    content: z.string(),
});

function buildOutputSchema(agent: AgentDefinition) {
    const hasSubagents = agent.subagents.length > 0;
    const hasTools = agent.allowedTools.length > 0;

    const delegateSchema = hasSubagents
        ? z.object({
              type: z.literal("delegate_to_subagent"),
              subagentName: z.enum(agent.subagents.map((s) => s.name) as [string, ...string[]]),
              task: z.string(),
          })
        : null;

    const toolSchema = hasTools
        ? z.object({
              type: z.literal("tool_call"),
              toolName: z.enum(agent.allowedTools.map((t) => t.name) as [string, ...string[]]),
              args: z.record(z.string(), z.unknown()),
          })
        : null;

    if (delegateSchema && toolSchema) {
        return z.discriminatedUnion("type", [assistantMessageSchema, delegateSchema, toolSchema]);
    }
    if (delegateSchema) {
        return z.discriminatedUnion("type", [assistantMessageSchema, delegateSchema]);
    }
    if (toolSchema) {
        return z.discriminatedUnion("type", [assistantMessageSchema, toolSchema]);
    }
    return z.discriminatedUnion("type", [assistantMessageSchema]);
}

export async function invokeLlmTurn(input: LlmTurnInput): Promise<LlmTurnResult> {
    const lastItem = extractLastConversationItem(input.conversation);

    if (lastItem?.role === "system" && lastItem.content.startsWith("User rejected tool")) {
        return {
            type: "assistant_message",
            content: "The requested tool call was rejected, so I stopped that action.",
        };
    }

    const model = getModel(input.agent.model);
    const prompt = [
        `Task override: ${input.task ?? "none"}`,
        "Conversation:",
        conversationToPrompt(input.conversation),
        `Last user message: ${extractLastUserMessage(input.conversation)}`,
    ].join("\n");

    try {
        const { object } = await generateObject({
            model,
            system: buildSystemPrompt(input),
            prompt,
            schema: buildOutputSchema(input.agent),
            temperature: 0,
        });

        return object as LlmTurnResult;
    } catch (err) {
        if (NoObjectGeneratedError.isInstance(err)) {
            // Model answered in plain text instead of JSON (common on the final step).
            // Use the raw text as the assistant message content.
            const raw = err.text?.trim();
            if (raw) {
                return { type: "assistant_message", content: raw };
            }
        }
        throw err;
    }
}
