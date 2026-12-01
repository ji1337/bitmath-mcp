import type { McpServer, ToolCallback } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { z, ZodRawShape } from "zod";
import { NumericError } from "./Numeric.js";

// Every tool is a pure calculation over its arguments.
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

export function run<T extends object>(calculate: () => T, text: (result: T) => string = (result) => JSON.stringify({ ok: true, ...result })): CallToolResult {
    try {
        const value = calculate();
        const result = { ok: true as const, ...value };
        return {
            content: [{ type: "text" as const, text: text(value) }],
            structuredContent: result as Record<string, unknown>
        };
    } catch (cause) {
        const error = cause instanceof NumericError
            ? { code: cause.code, message: cause.message }
            : { code: "INTERNAL_ERROR", message: cause instanceof Error ? cause.message : String(cause) };
        const result = { ok: false, error };
        return {
            isError: true,
            content: [{ type: "text" as const, text: JSON.stringify(result) }],
            structuredContent: result
        };
    }
}

export function addTool<Shape extends ZodRawShape, T extends object>(
    server: McpServer, name: string, description: string, inputSchema: Shape,
    calculate: (args: z.objectOutputType<Shape, z.ZodTypeAny>) => T,
    text?: (result: T) => string
) {
    // The SDK's conditional callback type cannot be resolved for a generic Shape, so the callback is cast once here.
    const callback = (async (args: z.objectOutputType<Shape, z.ZodTypeAny>) => run(() => calculate(args), text)) as unknown as ToolCallback<Shape>;
    server.registerTool(name, { description, inputSchema, annotations }, callback);
}
