import { generateText } from "ai";
import { z } from "zod";
import type { LlmTurnInput, LlmTurnResult } from "../domain/types";
import { getModel } from "../llm/provider";
import {
    conversationToPrompt,
    extractLastConversationItem,
    extractLastUserMessage,
    listAllowedToolNames,
    listSubagentNames,
} from "../utils/conversation";

type AgentOutputKind = "root" | "subagent";

function fallbackJsonFor(kind: AgentOutputKind): string {
    if (kind === "root") {
        return JSON.stringify({
            type: "assistant_message",
            content: "I could not produce a valid structured response. Please try again.",
        });
    }

    return JSON.stringify({
        type: "assistant_message",
        content: "I could not produce a valid structured response.",
    });
}

function extractJsonObject(text: string): string | null {
    const fencedMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fencedMatch?.[1]) {
        return fencedMatch[1].trim();
    }

    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start !== -1 && end > start) {
        return text.slice(start, end + 1);
    }

    return null;
}

function buildSystemPrompt(input: LlmTurnInput): string {
    const toolNames = listAllowedToolNames(input.agent);
    const subagentNames = listSubagentNames(input.agent);

    return [
        input.agent.systemPrompt,
        "",
        "Return only structured JSON that matches the requested schema.",
        `Agent name: ${input.agent.name}`,
        `Allowed tools: ${toolNames.length > 0 ? toolNames.join(", ") : "none"}`,
        `Available subagents: ${subagentNames.length > 0 ? subagentNames.join(", ") : "none"}`,
        "When a tool result is present, use it to finish with assistant_message.",
        "Do not invent tool names or subagent names.",
        "If subagents are available and the user asks for arithmetic, you must delegate instead of answering directly.",
        "If tools are available and the task matches a tool, you must call the tool instead of calculating directly.",
        "Return raw JSON only. Do not wrap it in markdown. Do not output prose before or after the JSON.",
        'Root JSON examples: {"type":"delegate_to_subagent","subagentName":"addition-agent","task":"2 + 3"}, {"type":"delegate_to_subagent","subagentName":"subtraction-agent","task":"8 - 3"}, {"type":"delegate_to_subagent","subagentName":"multiply-agent","task":"2 * 3"}, {"type":"delegate_to_subagent","subagentName":"division-agent","task":"8 / 2"}.',
        'Subagent JSON examples: {"type":"tool_call","toolName":"math.add","args":{"a":2,"b":3}}, {"type":"tool_call","toolName":"math.subtract","args":{"a":8,"b":3}}, {"type":"tool_call","toolName":"math.multiply","args":{"a":2,"b":3}}, {"type":"tool_call","toolName":"math.divide","args":{"a":8,"b":2}}.',
    ].join("\n");
}

const rootAgentSchema = z.discriminatedUnion("type", [
    z.object({
        type: z.literal("assistant_message"),
        content: z.string(),
    }),
    z.object({
        type: z.literal("delegate_to_subagent"),
        subagentName: z.string(),
        task: z.string(),
    }),
    z.object({
        type: z.literal("tool_call"),
        toolName: z.string(),
        args: z.record(z.string(), z.unknown()),
    }),
]);

const subagentSchema = z.discriminatedUnion("type", [
    z.object({
        type: z.literal("assistant_message"),
        content: z.string(),
    }),
    z.object({
        type: z.literal("tool_call"),
        toolName: z.string(),
        args: z.object({
            a: z.number(),
            b: z.number(),
        }),
    }),
]);

function parseModelJsonResponse(kind: AgentOutputKind, text: string): unknown {
    const trimmed = text.trim();
    const jsonText = !trimmed || trimmed === "." ? fallbackJsonFor(kind) : extractJsonObject(trimmed) ?? trimmed;
    return JSON.parse(jsonText);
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

    if (input.agent.subagents.length > 0) {
        const result = await generateText({
            model,
            system: buildSystemPrompt(input),
            prompt,
            temperature: 0,
        });

        return rootAgentSchema.parse(parseModelJsonResponse("root", result.text)) as LlmTurnResult;
    }

    const result = await generateText({
        model,
        system: buildSystemPrompt(input),
        prompt,
        temperature: 0,
    });

    return subagentSchema.parse(parseModelJsonResponse("subagent", result.text)) as LlmTurnResult;
}
