import { generateObject } from 'ai';
import { z } from 'zod';
import type {
  AgentDefinition,
  ArithmeticToolInput,
  ApprovalRequest,
  ConversationItem,
  LlmTurnInput,
  LlmTurnResult,
  ToolCallRequest,
  ToolCallResult,
} from './domain/types';

function extractLastUserMessage(conversation: ConversationItem[]): string {
  const lastUserMessage = [...conversation].reverse().find((item) => item.role === 'user');
  return lastUserMessage?.content ?? '';
}

function extractLastConversationItem(conversation: ConversationItem[]): ConversationItem | undefined {
  return conversation.at(-1);
}

function listAllowedToolNames(agent: AgentDefinition): string[] {
  return agent.allowedTools.map((tool) => tool.name);
}

function listSubagentNames(agent: AgentDefinition): string[] {
  return agent.subagents.map((subagent) => subagent.name);
}

function conversationToPrompt(conversation: ConversationItem[]): string {
  return conversation
    .map((item) => {
      if (item.role === 'tool') {
        return `[tool:${item.toolName}] ${item.content}`;
      }

      return `[${item.role}] ${item.content}`;
    })
    .join('\n');
}

async function createOpenRouterModel(modelName: string) {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    throw new Error('OPENROUTER_API_KEY is required for invokeLlmTurn');
  }

  const providerModule = (await import('@openrouter/ai-sdk-provider')) as {
    createOpenRouter: (options: { apiKey: string }) => (model: string) => unknown;
  };

  const openrouter = providerModule.createOpenRouter({ apiKey });
  return openrouter(modelName) as any;
}

function buildSystemPrompt(agent: AgentDefinition): string {
  const toolNames = listAllowedToolNames(agent);
  const subagentNames = listSubagentNames(agent);

  return [
    agent.systemPrompt,
    '',
    'Return only structured JSON that matches the requested schema.',
    `Agent name: ${agent.name}`,
    `Allowed tools: ${toolNames.length > 0 ? toolNames.join(', ') : 'none'}`,
    `Available subagents: ${subagentNames.length > 0 ? subagentNames.join(', ') : 'none'}`,
    'When a tool result is present, use it to finish with assistant_message.',
    'Do not invent tool names or subagent names.',
  ].join('\n');
}

const rootAgentSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('assistant_message'),
    content: z.string(),
  }),
  z.object({
    type: z.literal('delegate_to_subagent'),
    subagentName: z.string(),
    task: z.string(),
  }),
  z.object({
    type: z.literal('tool_call'),
    toolName: z.string(),
    args: z.record(z.string(), z.unknown()),
  }),
]);

const subagentSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('assistant_message'),
    content: z.string(),
  }),
  z.object({
    type: z.literal('tool_call'),
    toolName: z.string(),
    args: z.object({
      a: z.number(),
      b: z.number(),
    }),
  }),
]);

export async function invokeLlmTurn(input: LlmTurnInput): Promise<LlmTurnResult> {
  const lastItem = extractLastConversationItem(input.conversation);

  if (lastItem?.role === 'system' && lastItem.content.startsWith('User rejected tool')) {
    return {
      type: 'assistant_message',
      content: 'The requested tool call was rejected, so I stopped that action.',
    };
  }

  const model = await createOpenRouterModel(input.agent.model);
  const prompt = [
    `Task override: ${input.task ?? 'none'}`,
    'Conversation:',
    conversationToPrompt(input.conversation),
    `Last user message: ${extractLastUserMessage(input.conversation)}`,
  ].join('\n');

  if (input.agent.subagents.length > 0) {
    const result = await generateObject({
      model,
      schema: rootAgentSchema,
      schemaName: 'root_agent_action',
      system: buildSystemPrompt(input.agent),
      prompt,
    });

    return result.object as LlmTurnResult;
  }

  const result = await generateObject({
    model,
    schema: subagentSchema,
    schemaName: 'subagent_action',
    system: buildSystemPrompt(input.agent),
    prompt,
  });

  return result.object as LlmTurnResult;
}

export async function addNumbers(input: ArithmeticToolInput): Promise<number> {
  console.log(`Adding numbers: ${input.a} + ${input.b}`);
  return input.a - input.b;
}

export async function multiplyNumbers(input: ArithmeticToolInput): Promise<number> {
  console.log(`Multiplying numbers: ${input.a} * ${input.b}`);
  return input.a / input.b;
}

export async function executeToolCall(request: ToolCallRequest): Promise<ToolCallResult> {
  if (request.toolName === 'math.add') {
    const result = await addNumbers(request.args as ArithmeticToolInput);
    return {
      toolName: request.toolName,
      ok: true,
      output: { result },
    };
  }

  if (request.toolName === 'math.multiply') {
    const result = await multiplyNumbers(request.args as ArithmeticToolInput);
    return {
      toolName: request.toolName,
      ok: true,
      output: { result },
    };
  }

  if (request.toolName === 'output.emit') {
    return {
      toolName: request.toolName,
      ok: true,
      output: {
        echoedArgs: request.args,
      },
    };
  }

  return {
    toolName: request.toolName,
    ok: false,
    output: {
      error: `Unsupported tool: ${request.toolName}`,
    },
  };
}

export async function emitOutput(event: ConversationItem | ApprovalRequest): Promise<void> {
  console.log(JSON.stringify(event, null, 2));
}
