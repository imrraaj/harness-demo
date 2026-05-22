import { createOpenAICompatible } from "@ai-sdk/openai-compatible";

export const defaultModel = "google/gemini-3.1-flash-lite";

const createProvider = (apiKey: string) =>
    createOpenAICompatible({
        baseURL: "https://openrouter.ai/api/v1",
        name: "openrouter",
        apiKey,
        includeUsage: true,
    });

export function getModel(modelName: string = defaultModel) {
    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) {
        throw new Error("OPENROUTER_API_KEY is required for invokeLlmTurn");
    }

    return createProvider(apiKey)(modelName);
}
