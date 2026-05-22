import { Client, Connection, WorkflowExecutionAlreadyStartedError } from "@temporalio/client";
import { NativeConnection, Worker } from "@temporalio/worker";
import * as activities from "./activities";
import { loadAgentDefinitionsFromDirectory } from "./config/agent-loader";
import type { AgentDefinition } from "./domain/types";
import { flattenAgentDefinitions } from "./utils/agents";
import { agentWorkflowId } from "./utils/agent-ids";
import { agentWorkflow } from "./workflows";

const TASK_QUEUE = "harness-root-agent";


async function bootstrapAgentWorkflows(): Promise<void> {
    const agentsPath = process.env.HARNESS_AGENTS_PATH ?? "./src/agents";
    const namespace = process.env.TEMPORAL_NAMESPACE ?? "default";
    const address = process.env.TEMPORAL_ADDRESS ?? "localhost:7233";
    const rootAgents = await loadAgentDefinitionsFromDirectory(agentsPath);
    const connection = await Connection.connect({ address });
    const client = new Client({ connection, namespace });
    const agents = new Map<string, AgentDefinition>();

    for (const rootAgent of rootAgents) {
        for (const agent of flattenAgentDefinitions(rootAgent)) {
            agents.set(agent.name, agent);
        }
    }

    try {
        for (const agent of agents.values()) {
            const workflowId = agentWorkflowId(agent.name);
            try {
                await client.workflow.start(agentWorkflow, {
                    taskQueue: TASK_QUEUE,
                    workflowId,
                    args: [{ agent }],
                });
                console.log(`Started agent workflow ${workflowId}`);
            } catch (error) {
                if (error instanceof WorkflowExecutionAlreadyStartedError) {
                    console.log(`Agent workflow already running ${workflowId}`);
                    continue;
                }

                throw error;
            }
        }
    } finally {
        await connection.close();
    }
}

async function run() {
    const connection = await NativeConnection.connect({
        address: process.env.TEMPORAL_ADDRESS ?? "localhost:7233",
    });

    try {
        await bootstrapAgentWorkflows();

        const worker = await Worker.create({
            connection,
            namespace: process.env.TEMPORAL_NAMESPACE ?? "default",
            taskQueue: TASK_QUEUE,
            workflowsPath: require.resolve("./workflows"),
            activities,
        });

        await worker.run();
    } finally {
        await connection.close();
    }
}

run().catch((error) => {
    console.error(error);
    process.exit(1);
});
