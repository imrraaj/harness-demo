import type { ArithmeticToolInput, ToolCallRequest, ToolCallResult } from "../domain/types";

export async function addNumbers(input: ArithmeticToolInput): Promise<number> {
    return input.a + input.b;
}

export async function multiplyNumbers(input: ArithmeticToolInput): Promise<number> {
    return input.a * input.b;
}

export async function subtractNumbers(input: ArithmeticToolInput): Promise<number> {
    return input.a - input.b;
}

export async function divideNumbers(input: ArithmeticToolInput): Promise<number> {
    if (input.b === 0) {
        throw new Error("Division by zero");
    }
    return input.a / input.b;
}

export async function executeToolCall(request: ToolCallRequest): Promise<ToolCallResult> {
    if (request.toolName === "math.add") {
        const result = await addNumbers(request.args as ArithmeticToolInput);
        return {
            toolName: request.toolName,
            ok: true,
            output: { result },
        };
    }

    if (request.toolName === "math.multiply") {
        const result = await multiplyNumbers(request.args as ArithmeticToolInput);
        return {
            toolName: request.toolName,
            ok: true,
            output: { result },
        };
    }

    if (request.toolName === "math.subtract") {
        const result = await subtractNumbers(request.args as ArithmeticToolInput);
        return {
            toolName: request.toolName,
            ok: true,
            output: { result },
        };
    }

    if (request.toolName === "math.divide") {
        const result = await divideNumbers(request.args as ArithmeticToolInput);
        return {
            toolName: request.toolName,
            ok: true,
            output: { result },
        };
    }

    if (request.toolName === "output.emit") {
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
