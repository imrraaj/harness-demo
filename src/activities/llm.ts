import { generateText, Output } from "ai";
import { z } from "zod";
import type { LlmTurnInput, LlmTurnResult } from "../domain/types";
import {
    conversationToPrompt,
    extractLastConversationItem,
    extractLastUserMessage,
    listAllowedToolNames,
    listSubagentNames,
} from "../utils/conversation";

async function createOpenRouterModel(modelName: string) {
    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) {
        throw new Error("OPENROUTER_API_KEY is required for invokeLlmTurn");
    }

    const providerModule = (await import("@openrouter/ai-sdk-provider")) as {
        createOpenRouter: (options: { apiKey: string }) => (model: string) => unknown;
    };

    const openrouter = providerModule.createOpenRouter({ apiKey });
    return openrouter(modelName) as any;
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

export async function invokeLlmTurn(input: LlmTurnInput): Promise<LlmTurnResult> {
    const lastItem = extractLastConversationItem(input.conversation);

    if (lastItem?.role === "system" && lastItem.content.startsWith("User rejected tool")) {
        return {
            type: "assistant_message",
            content: "The requested tool call was rejected, so I stopped that action.",
        };
    }

    const model = await createOpenRouterModel(input.agent.model);
    const prompt = [
        `Task override: ${input.task ?? "none"}`,
        "Conversation:",
        conversationToPrompt(input.conversation),
        `Last user message: ${extractLastUserMessage(input.conversation)}`,
    ].join("\n");

    if (input.agent.subagents.length > 0) {
        const result = await generateText({
            model,
            output: Output.object({
                schema: rootAgentSchema,
                name: "root_agent_action",
            }),
            system: buildSystemPrompt(input),
            prompt,
        });

        return result.output as LlmTurnResult;
    }

    const result = await generateText({
        model,
        output: Output.object({
            schema: subagentSchema,
            name: "subagent_action",
        }),
        system: buildSystemPrompt(input),
        prompt,
    });

    return result.output as LlmTurnResult;
}
