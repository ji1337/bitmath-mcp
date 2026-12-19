import type { McpServer, ToolCallback } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z, type ZodRawShape } from "zod";
import { NumericError } from "./Numeric.js";

// Every tool is a pure calculation over its arguments.
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

export const TOOLSETS = ["integer", "address", "expression", "scalar", "approximate", "legacy"] as const;
export type Toolset = (typeof TOOLSETS)[number];
// The legacy binary64 tools duplicate evaluate and statistics_calculate, so they cost context without adding capability.
export const DEFAULT_TOOLSETS: readonly Toolset[] = TOOLSETS.filter((toolset) => toolset !== "legacy");

// Accepts a comma-separated list such as "integer,address", plus "default" and "all".
export function parseToolsets(text: string | undefined): Set<Toolset> {
    const names = (text ?? "").split(",").map((name) => name.trim().toLowerCase()).filter(Boolean);
    if (names.length === 0) return new Set(DEFAULT_TOOLSETS);
    const unknown = names.filter((name) => name !== "all" && name !== "default" && !TOOLSETS.includes(name as Toolset));
    if (unknown.length > 0) {
        throw new Error(`Unknown toolset ${unknown.join(", ")}; choose from ${TOOLSETS.join(", ")}, default, or all`);
    }
    return new Set(names.flatMap((name) => name === "all" ? [...TOOLSETS] : name === "default" ? [...DEFAULT_TOOLSETS] : [name as Toolset]));
}

export function errorDetail(cause: unknown) {
    return cause instanceof NumericError
        ? { code: cause.code, message: cause.message, ...cause.details }
        : { code: "INTERNAL_ERROR", message: cause instanceof Error ? cause.message : String(cause) };
}

export function run<T extends object>(calculate: () => T, text: (result: T) => string = (result) => JSON.stringify({ ok: true, ...result })): CallToolResult {
    try {
        const value = calculate();
        const result = { ok: true as const, ...value };
        return {
            content: [{ type: "text" as const, text: text(value) }],
            structuredContent: result as Record<string, unknown>
        };
    } catch (cause) {
        const result = { ok: false, error: errorDetail(cause) };
        return {
            isError: true,
            content: [{ type: "text" as const, text: JSON.stringify(result) }],
            structuredContent: result
        };
    }
}

export type ToolAdder = <Shape extends ZodRawShape, T extends object>(
    name: string, description: string, inputSchema: Shape,
    calculate: (args: z.objectOutputType<Shape, z.ZodTypeAny>) => T,
    text?: (result: T) => string
) => void;

// Case and separators are ignored when matching names, so image_base finds imageBase and shift-left finds shift_left.
const fold = (name: string) => name.toLowerCase().replace(/[\s_-]/g, "");

// x86 mnemonics and short forms agents tend to guess. An alias applies only when its target is a valid option.
const ALIASES: Record<string, string> = {
    shl: "shift_left", sal: "shift_left", shr: "shift_right", sar: "arithmetic_shift_right",
    rol: "rotate_left", ror: "rotate_right", bswap: "byte_swap", popcnt: "popcount",
    lzcnt: "leading_zeros", clz: "leading_zeros", tzcnt: "trailing_zeros", ctz: "trailing_zeros",
    bt: "test", bts: "set", btr: "clear", btc: "toggle",
    sub: "subtract", mul: "multiply", div: "divide", mod: "modulo", pow: "power", inv: "inverse",
    le: "little", be: "big", fixedwidth: "fixed_width_integer"
};

function resolveOption(received: unknown, options: readonly (string | number)[]): string | undefined {
    if (typeof received !== "string") return undefined;
    const names = options.filter((option): option is string => typeof option === "string");
    const matches = names.filter((option) => fold(option) === fold(received));
    if (matches.length === 1) return matches[0];
    const alias = ALIASES[fold(received)];
    return alias !== undefined && names.includes(alias) ? alias : undefined;
}

function editDistance(a: string, b: string): number {
    let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
    for (let i = 1; i <= a.length; i++) {
        const current = [i];
        for (let j = 1; j <= b.length; j++) {
            current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        }
        previous = current;
    }
    return previous[b.length];
}

// Up to three candidates that share a prefix with the received name or are a few edits away from it.
export function suggest(received: string, candidates: readonly string[]): string[] {
    const folded = fold(received);
    if (folded.length === 0) return [];
    const prefixed = candidates.filter((candidate) => fold(candidate).startsWith(folded) || folded.startsWith(fold(candidate)));
    if (prefixed.length > 0) return prefixed.slice(0, 3);
    // One- and two-letter names are a single edit from too many candidates to suggest anything useful.
    const limit = folded.length < 3 ? 0 : Math.max(1, Math.floor(folded.length / 3));
    return candidates
        .map((candidate) => ({ candidate, distance: editDistance(folded, fold(candidate)) }))
        .filter(({ distance }) => distance <= limit)
        .sort((a, b) => a.distance - b.distance)
        .slice(0, 3).map(({ candidate }) => candidate);
}

function didYouMean(received: string, candidates: readonly string[]) {
    const matches = suggest(received, candidates);
    return matches.length > 0 ? ` (did you mean ${matches.map((match) => `'${match}'`).join(" or ")}?)` : "";
}

// One line per issue instead of the SDK's pretty-printed issue JSON; unions report their most specific branch.
export function describeIssues(issues: z.ZodIssue[], keys: readonly string[] = []): string {
    return issues.map((issue) => {
        const path = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
        if (issue.code === "unrecognized_keys") {
            const unknown = issue.keys.map((key) => `'${key}'${didYouMean(key, keys)}`).join(", ");
            const valid = issue.path.length === 0 && keys.length > 0 ? `; valid arguments: ${keys.join(", ")}` : "";
            return `${path}Unknown argument${issue.keys.length === 1 ? "" : "s"} ${unknown}${valid}`;
        }
        if (issue.code === "invalid_enum_value") {
            const options = issue.options.map(String), received = String(issue.received);
            return `${path}'${received}' is not valid${didYouMean(received, options)}; expected one of ${options.join(", ")}`;
        }
        if (issue.code !== "invalid_union") return path + issue.message;
        const branches = issue.unionErrors.map((error) => error.issues[0]).filter((branch) => branch !== undefined);
        const custom = branches.find((branch) => branch.code === "custom");
        if (custom) return path + custom.message;
        const types = branches.filter((branch) => branch.code === "invalid_type");
        if (types.length === branches.length && types.length > 0 && types.every((branch) => branch.path.length === issue.path.length)) {
            const received = types[0].code === "invalid_type" ? types[0].received : "unknown";
            if (received === "undefined") return `${path}Required`;
            const expected = [...new Set(types.map((branch) => branch.code === "invalid_type" ? branch.expected : ""))].join(" or ");
            return `${path}expected ${expected}, received ${received}`;
        }
        // A branch with a deeper path got further, so its message is the most useful one.
        const deepest = branches.reduce((best, branch) => branch.path.length > best.path.length ? branch : best, branches[0]);
        return deepest ? `${deepest.path.join(".")}: ${deepest.message}` : path + issue.message;
    }).join("; ");
}

// Renames keys that differ from a parameter only in case or separators (image_base -> imageBase).
// A key is left alone when the parameter is also given under its own name, so strict() still reports it.
function canonicalKeys(args: unknown, keys: readonly string[]): unknown {
    if (typeof args !== "object" || args === null || Array.isArray(args)) return args;
    const byFold = new Map<string, string | undefined>();
    for (const key of keys) byFold.set(fold(key), byFold.has(fold(key)) ? undefined : key);
    const output: Record<string, unknown> = Object.create(null);
    for (const [key, value] of Object.entries(args)) {
        const canonical = keys.includes(key) ? key : byFold.get(fold(key)) ?? key;
        const taken = canonical !== key && (Object.hasOwn(args, canonical) || Object.hasOwn(output, canonical));
        output[taken ? key : canonical] = value;
    }
    return output;
}

// Copies containers along the path so the caller's arguments are never mutated.
function replaceAt(target: unknown, path: readonly (string | number)[], value: unknown): unknown {
    if (path.length === 0) return value;
    const [head, ...rest] = path;
    const copy = (Array.isArray(target) ? [...target] : { ...(target as object) }) as Record<string | number, unknown>;
    copy[head] = replaceAt(copy[head], rest, value);
    return copy;
}

// Validate canonical keys before schemas supply defaults, so strict calls can distinguish omitted inputs.
export function parseArguments<Output>(schema: z.ZodType<Output, z.ZodTypeDef, unknown>, keys: readonly string[], args: unknown): Output {
    return parseCanonical(schema, keys, canonicalKeys(args, keys));
}

function parseCanonical<Output>(schema: z.ZodType<Output, z.ZodTypeDef, unknown>, keys: readonly string[], input: unknown): Output {
    let parsed = schema.safeParse(input);
    if (!parsed.success) {
        const repairs = parsed.error.issues.flatMap((issue) => {
            const option = issue.code === "invalid_enum_value" ? resolveOption(issue.received, issue.options) : undefined;
            return option === undefined ? [] : [{ path: issue.path, option }];
        });
        if (repairs.length > 0) {
            for (const { path, option } of repairs) input = replaceAt(input, path, option);
            parsed = schema.safeParse(input);
        }
    }
    if (!parsed.success) throw new NumericError("INVALID_ARGUMENTS", describeIssues(parsed.error.issues, keys));
    return parsed.data;
}

const strictFields: Record<string, readonly string[]> = {
    rva_va: ["addressWidth", "valueKind"], file_rva: ["valueKind"],
    relative_target: ["addressWidth", "displacementWidth", "displacementKind"],
    indexed_address: ["addressWidth"], align_address: ["addressWidth"],
    bytes_to_int: ["endianness"], bytes_to_int_array: ["endianness"], int_to_bytes: ["endianness"],
    evaluate: ["domain"], calculate: ["domain"]
};

function evidenceSchema(name: string, toolset: Toolset) {
    const source = () => z.string().trim().min(1).max(256);
    const fields: ZodRawShape = {};
    if (toolset === "address" || (toolset === "integer" && name !== "int_convert") || name === "evaluate" || name === "calculate") {
        fields.source = z.union([source(), z.record(source())]).optional().describe("Caller-declared source or per-input labels, unverified");
    }
    if (strictFields[name]) {
        fields.strict = z.boolean().optional().describe(`Require explicit ${strictFields[name].join(", ")}`);
    }
    return fields;
}

function evaluateWithEvidence(name: string, input: Record<string, unknown>, args: Record<string, unknown>, calculate: (args: Record<string, unknown>) => object) {
    const { source, strict, ...operands } = args;
    const missing = (strictFields[name] ?? []).filter(field => input[field] === undefined);
    if (strict && missing.length) {
        throw new NumericError("MISSING_FACTS", `Strict mode requires ${missing.join(", ")}`, { missing });
    }
    if (strict && operands.domain === "number") {
        if (operands.precisionLoss !== undefined && operands.precisionLoss !== "error") {
            throw new NumericError("INVALID_ARGUMENTS", "Strict number evaluation requires precisionLoss=error");
        }
        operands.precisionLoss = "error";
    }
    if (source && typeof source === "object") {
        const labels = Object.keys(source);
        if (!labels.length || labels.some(key => !Object.hasOwn(operands, key) || input[key] === undefined)) {
            throw new NumericError("INVALID_ARGUMENTS", "Source labels must refer to supplied input names");
        }
    }
    const result = calculate(operands);
    const derived: Record<string, unknown> = {};
    const defaults: Record<string, unknown> = {};
    for (const field of missing) {
        if (field === "valueKind" && "inputKind" in result) derived.valueKind = result.inputKind;
        else if (field === "displacementKind") defaults.displacementKind = "signed_displacement";
        else if (field !== "displacementWidth") defaults[field] = operands[field];
    }
    if (name === "bytes_to_int" && input.width === undefined && "width" in result) derived.width = result.width;
    if (operands.domain === "decimal" && operands.precision !== undefined && input.rounding === undefined) defaults.rounding = "half_even";
    const addressResult = "kind" in result && (result.kind === "address" || result.kind === "offset");
    if (!addressResult && name !== "integer_view" && !strict && source === undefined && !missing.length && !Object.keys(derived).length && !Object.keys(defaults).length) return result;
    return {
        ...result,
        ...(addressResult ? { exact: true } : {}),
        inputValidation: {
            typesChecked: true, sourceVerified: false,
            ...(addressResult ? { rangesChecked: !missing.includes("displacementWidth") && (name !== "field_extent" || operands.structureSize !== undefined) } : {}),
            ...(source !== undefined ? { declaredSource: source } : {}),
            ...(strict ? { strict: true } : {}),
            ...(Object.keys(defaults).length ? { defaults } : {}),
            ...(Object.keys(derived).length ? { derived } : {}),
            ...(missing.includes("displacementWidth") ? { unchecked: ["displacementWidth"] } : {})
        }
    };
}

// Returns a registration function per toolset; tools in disabled toolsets are skipped.
export function toolsetRegistrar(server: McpServer, enabled: ReadonlySet<Toolset>) {
    return (toolset: Toolset): ToolAdder => (name, description, inputSchema, calculate, text) => {
        if (!enabled.has(toolset)) return;
        // strict() turns misspelled parameter names into errors instead of silently applying defaults.
        const extra = evidenceSchema(name, toolset);
        const schema = z.object({ ...inputSchema, ...extra }).strict(), keys = Object.keys(schema.shape);
        // The SDK validates with safeParseAsync and reports failures as unstructured text. Make that pass through,
        // then validate here with safeParse so argument errors share the {ok: false, error} shape of other errors.
        Object.assign(schema, { safeParseAsync: async (data: unknown) => ({ success: true, data }) });
        // The SDK's conditional callback type cannot be resolved for a generic Shape, so the callback is cast once here.
        const callback = (async (args: unknown) => run(() => {
            const input = canonicalKeys(args ?? {}, keys) as Record<string, unknown>;
            const parsed = parseCanonical(schema, keys, input);
            if (!extra.source) return calculate(parsed as Parameters<typeof calculate>[0]);
            return evaluateWithEvidence(name, input, parsed, operands =>
                calculate(operands as Parameters<typeof calculate>[0])) as ReturnType<typeof calculate>;
        }, text)) as unknown as ToolCallback<typeof schema>;
        server.registerTool(name, { description, inputSchema: schema, annotations }, callback);
    };
}
