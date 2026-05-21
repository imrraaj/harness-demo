import assert from 'assert';
import { after, before, describe, it } from 'mocha';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker } from '@temporalio/worker';
import type { AgentDefinition } from '../domain/types';
import { getTranscriptQuery, sessionWorkflow, userMessageSignal } from '../workflows';

const rootAgent: AgentDefinition = {
  name: 'math-bot',
  systemPrompt: 'Route messages',
  model: 'test-model',
  allowedTools: [{ name: 'output.emit', approvalRequired: false }],
  mcp: [],
  subagents: [],
  sourcePath: '/tmp/root.yml',
};

describe('session workflow with mocked activities', function () {
  this.timeout(60_000);

  let testEnv: TestWorkflowEnvironment;

  before(async () => {
    testEnv = await TestWorkflowEnvironment.createLocal();
  });

  after(async () => {
    await testEnv?.teardown();
  });

  it('appends assistant output after a user message', async () => {
    const { client, nativeConnection } = testEnv;
    const taskQueue = 'test-session-workflow-with-mocks';

    const worker = await Worker.create({
      connection: nativeConnection,
      taskQueue,
      workflowsPath: require.resolve('../workflows'),
      activities: {
        invokeLlmTurn: async () => ({
          type: 'assistant_message' as const,
          content: 'mocked response',
        }),
        executeToolCall: async () => ({
          toolName: 'output.emit',
          ok: true,
          output: {},
        }),
        emitOutput: async () => undefined,
      },
    });

    await worker.runUntil(
      (async () => {
        const handle = await client.workflow.start(sessionWorkflow, {
          args: [{ sessionId: 'session-mocks', agent: rootAgent }],
          workflowId: 'session-mocks',
          taskQueue,
        });

        await handle.signal(userMessageSignal, {
          messageId: 'msg-1',
          text: 'hello',
          source: 'cli',
          receivedAt: new Date().toISOString(),
        });

        await testEnv.sleep('1 second');

        const transcript = await handle.query(getTranscriptQuery);
        assert.equal(transcript.at(-1)?.role, 'assistant');
        assert.equal(transcript.at(-1)?.content, 'mocked response');
      })(),
    );
  });
});
