import { YAML } from "bun";
import fs from "node:fs/promises";
import path from "path";
import type { AgentConfigFile, AgentDefinition, AllowedToolRule, McpServerConfig } from "../domain/types";

function assertObject(value: unknown, message: string): asserts value is Record<string, unknown> {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new Error(message);
    }
}

function asString(value: unknown, message: string): string {
    if (typeof value !== "string" || !value.trim()) {
        throw new Error(message);
    }
    return value;
}

function asBoolean(value: unknown, message: string): boolean {
    if (typeof value !== "boolean") {
        throw new Error(message);
    }
    return value;
}

function parseAllowedTools(input: unknown, filePath: string): AllowedToolRule[] {
    if (!Array.isArray(input)) {
        throw new Error(`"allowed_tools" must be an array in ${filePath}`);
    }

    return input.map((item, index) => {
        assertObject(item, `"allowed_tools[${index}]" must be an object in ${filePath}`);
        return {
            name: asString(item.name, `"allowed_tools[${index}].name" must be a string in ${filePath}`),
            approvalRequired: asBoolean(
                item.approval_required,
                `"allowed_tools[${index}].approval_required" must be a boolean in ${filePath}`,
            ),
        };
    });
}

function parseMcpServers(input: unknown, filePath: string): McpServerConfig[] {
    if (input === undefined) {
        return [];
    }

    if (!Array.isArray(input)) {
        throw new Error(`"mcp" must be an array in ${filePath}`);
    }

    return input.map((item, index) => {
        assertObject(item, `"mcp[${index}]" must be an object in ${filePath}`);
        const type = asString(item.type, `"mcp[${index}].type" must be a string in ${filePath}`);

        if (type !== "stdio" && type !== "http") {
            throw new Error(`"mcp[${index}].type" must be "stdio" or "http" in ${filePath}`);
        }

        return {
            type,
            name: asString(item.name, `"mcp[${index}].name" must be a string in ${filePath}`),
            command: typeof item.command === "string" ? item.command : undefined,
            url: typeof item.url === "string" ? item.url : undefined,
        };
    });
}

function parseSubagentRefs(input: unknown, filePath: string): string[] {
    if (input === undefined) {
        return [];
    }

    if (!Array.isArray(input)) {
        throw new Error(`"subagents" must be an array in ${filePath}`);
    }

    return input.map((item, index) => {
        if (typeof item === "string") {
            return item;
        }

        assertObject(item, `"subagents[${index}]" must be a string or object in ${filePath}`);
        return asString(item.ref, `"subagents[${index}].ref" must be a string in ${filePath}`);
    });
}

async function readYamlFile(filePath: string): Promise<AgentConfigFile> {
    const file = Bun.file(filePath);
    if (!(await file.exists())) {
        throw new Error(`Agent config not found: ${filePath}`);
    }

    const text = await file.text();
    const parsed = YAML.parse(text);
    assertObject(parsed, `Parsed YAML must be an object in ${filePath}`);

    return {
        name: asString(parsed.name, `"name" must be a string in ${filePath}`),
        systemPrompt: asString(parsed.system_prompt, `"system_prompt" must be a string in ${filePath}`),
        model: typeof parsed.model === "string" ? parsed.model : undefined,
        allowedTools: parseAllowedTools(parsed.allowed_tools, filePath),
        mcp: parseMcpServers(parsed.mcp, filePath),
        subagentRefs: parseSubagentRefs(parsed.subagents, filePath),
    };
}

async function resolveAgentFilePath(agentPath: string): Promise<string> {
    const file = Bun.file(agentPath);
    if ((await file.exists()) && (agentPath.endsWith(".yaml") || agentPath.endsWith(".yml"))) {
        return path.resolve(agentPath);
    }

    const rootYmlPath = path.resolve(agentPath, "root.yml");
    if (await Bun.file(rootYmlPath).exists()) {
        return rootYmlPath;
    }

    return path.resolve(agentPath, "root.yaml");
}

async function loadAgentFromFile(filePath: string, visited: Set<string>): Promise<AgentDefinition> {
    const resolvedPath = path.resolve(filePath);
    if (visited.has(resolvedPath)) {
        throw new Error(`Circular subagent reference detected at ${resolvedPath}`);
    }

    visited.add(resolvedPath);
    const config = await readYamlFile(resolvedPath);
    const directory = path.dirname(resolvedPath);
    const subagents = await Promise.all(
        config.subagentRefs.map(async (subagentRef) => {
            const childPath = path.resolve(directory, subagentRef);
            return loadAgentFromFile(childPath, visited);
        }),
    );
    visited.delete(resolvedPath);

    return {
        name: config.name,
        systemPrompt: config.systemPrompt,
        model: config.model ?? "unset-model",
        allowedTools: config.allowedTools,
        mcp: config.mcp,
        subagents,
        sourcePath: resolvedPath,
    };
}

export async function loadAgentDefinition(agentPath: string): Promise<AgentDefinition> {
    const rootFilePath = await resolveAgentFilePath(agentPath);
    return loadAgentFromFile(rootFilePath, new Set<string>());
}

export async function loadAgentDefinitionsFromDirectory(agentsPath: string): Promise<AgentDefinition[]> {
    const resolvedAgentsPath = path.resolve(agentsPath);
    const entries = await fs.readdir(resolvedAgentsPath, { withFileTypes: true });
    const rootAgentPaths: string[] = [];

    for (const entry of entries) {
        if (!entry.isDirectory()) {
            continue;
        }

        const agentDirectory = path.join(resolvedAgentsPath, entry.name);
        const rootYmlPath = path.join(agentDirectory, "root.yml");
        const rootYamlPath = path.join(agentDirectory, "root.yaml");

        if ((await Bun.file(rootYmlPath).exists()) || (await Bun.file(rootYamlPath).exists())) {
            rootAgentPaths.push(agentDirectory);
        }
    }

    return Promise.all(rootAgentPaths.sort().map((agentPath) => loadAgentDefinition(agentPath)));
}
