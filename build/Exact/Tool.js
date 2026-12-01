import { NumericError } from "./Numeric.js";
// Every tool is a pure calculation over its arguments.
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
export function run(calculate, text = (result) => JSON.stringify({ ok: true, ...result })) {
    try {
        const value = calculate();
        const result = { ok: true, ...value };
        return {
            content: [{ type: "text", text: text(value) }],
            structuredContent: result
        };
    }
    catch (cause) {
        const error = cause instanceof NumericError
            ? { code: cause.code, message: cause.message }
            : { code: "INTERNAL_ERROR", message: cause instanceof Error ? cause.message : String(cause) };
        const result = { ok: false, error };
        return {
            isError: true,
            content: [{ type: "text", text: JSON.stringify(result) }],
            structuredContent: result
        };
    }
}
export function addTool(server, name, description, inputSchema, calculate, text) {
    // The SDK's conditional callback type cannot be resolved for a generic Shape, so the callback is cast once here.
    const callback = (async (args) => run(() => calculate(args), text));
    server.registerTool(name, { description, inputSchema, annotations }, callback);
}
