import assert from "assert";
import { after, before, describe, it } from "mocha";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import type { AgentDefinition } from "../domain/types";
import {
    agentWorkflow,
    getAgentSummaryQuery,
    getTranscriptQuery,
    sessionWorkflow,
    userMessageSignal,
} from "../workflows";
import { agentWorkflowId } from "../utils/agent-ids";

const rootAgent: AgentDefinition = {
    name: "math-bot",
    systemPrompt: "Route messages",
    model: "test-model",
    allowedTools: [],
    mcp: [],
    subagents: [
        {
            name: "addition-agent",
            systemPrompt: "Add numbers",
            model: "test-model",
            allowedTools: [{ name: "math.add", approvalRequired: false }],
            mcp: [],
            subagents: [],
            sourcePath: "/tmp/addition.yml",
        },
    ],
    sourcePath: "/tmp/root.yml",
};

describe("session workflow", function () {
    this.timeout(20_000);

    let testEnv: TestWorkflowEnvironment;

    before(async () => {
        testEnv = await TestWorkflowEnvironment.createLocal();
    });

    after(async () => {
        await testEnv?.teardown();
    });

    it("routes a math message through the subagent tool path", async () => {
        const { client, nativeConnection } = testEnv;
        const taskQueue = "test-session-workflow";
        let invokeCount = 0;

        const worker = await Worker.create({
            connection: nativeConnection,
            taskQueue,
            workflowsPath: require.resolve("../workflows"),
            activities: {
                invokeLlmTurn: async () => {
                    invokeCount += 1;

                    if (invokeCount === 1) {
                        return {
                            type: "delegate_to_subagent" as const,
                            subagentName: "addition-agent",
                            task: "2 + 3",
                        };
                    }

                    if (invokeCount === 2) {
                        return {
                            type: "tool_call" as const,
                            toolName: "math.add",
                            args: { a: 2, b: 3 },
                        };
                    }

                    if (invokeCount === 3) {
                        return {
                            type: "assistant_message" as const,
                            content: "5",
                        };
                    }

                    return {
                        type: "assistant_message" as const,
                        content: "Result: 5",
                    };
                },
                executeToolCall: async () => ({
                    toolName: "math.add",
                    ok: true,
                    output: { result: 5 },
                }),
                emitOutput: async () => undefined,
            },
        });

        await worker.runUntil(
            (async () => {
                await client.workflow.start(agentWorkflow, {
                    args: [{ agent: rootAgent }],
                    workflowId: agentWorkflowId(rootAgent.name),
                    taskQueue,
                });

                await client.workflow.start(agentWorkflow, {
                    args: [{ agent: rootAgent.subagents[0] }],
                    workflowId: agentWorkflowId(rootAgent.subagents[0].name),
                    taskQueue,
                });

                const handle = await client.workflow.start(sessionWorkflow, {
                    args: [{ sessionId: "session-real", agent: rootAgent }],
                    workflowId: "session-real",
                    taskQueue,
                });

                await handle.signal(userMessageSignal, {
                    messageId: "msg-1",
                    text: "2 + 3",
                    source: "cli",
                    receivedAt: new Date().toISOString(),
                });

                await testEnv.sleep("1 second");

                const transcript = await handle.query(getTranscriptQuery);
                const rootAgentSummary = await client.workflow
                    .getHandle(agentWorkflowId(rootAgent.name))
                    .query(getAgentSummaryQuery);
                const additionAgentSummary = await client.workflow
                    .getHandle(agentWorkflowId(rootAgent.subagents[0].name))
                    .query(getAgentSummaryQuery);

                assert.equal(rootAgentSummary.processedTasks, 1);
                assert.equal(additionAgentSummary.processedTasks, 1);
                assert.equal(transcript.at(-1)?.role, "assistant");
                assert.equal(transcript.at(-1)?.content, "Result: 5");
            })(),
        );
    });
});
