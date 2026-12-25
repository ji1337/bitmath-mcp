import { z } from "zod";
import type { ToolAdder } from "./Tool.js";

const targets = [
    "integer_view", "bytes_to_int", "int_to_bytes", "byte_checksum", "constant_division",
    "float_decode", "float_encode", "float_scan", "float_ulp", "simd_lanes", "struct_layout", "abi_layout", "field_extent",
    "relative_target", "rva_va", "file_rva", "align_address", "indexed_address", "pointer_convert"
];

type Invoke = (name: string, args: Record<string, unknown>) => Record<string, unknown> | undefined;

function readScalar(result: unknown, path: string) {
    if (path === "ok" || path.split(".")[0] === "inputValidation") return undefined;
    for (const part of path.split(".")) {
        if (!result || typeof result !== "object" || !Object.hasOwn(result, part)) return undefined;
        result = (result as Record<string, unknown>)[part];
    }
    return result === null || ["string", "number", "boolean"].includes(typeof result) ? result : undefined;
}

export function registerValidationBatch(add: ToolAdder, invoke: Invoke) {
    const path = () => z.string().min(1).max(128);
    const reference = z.object({ item: z.int().min(0).max(31), path: path() }).strict();
    const item = z.object({
        tool: z.string().min(1).max(64).describe(`Enabled tools only: ${targets.join(", ")}`),
        args: z.record(z.string(), z.unknown()).describe("Same arguments as a single call. Strict checks are always on where supported."),
        expected: z.record(path(), z.union([z.string().max(4096), z.int(), z.boolean(), z.null(), reference]))
            .optional().describe("Compare up to 16 scalar paths with literals or {item,path} from a prior passing item (zero-based). Required unless the tool returns valid.")
    }).strict();
    add("validate_batch", "Check binary data across tools. Overall valid requires all items to pass. Numeric strings and numbers compare distinctly. No nested batches.", {
        items: z.array(item).min(1).max(32),
        output: z.enum(["standard", "compact"]).optional().describe("Compact lists failures and diagnostics only, retaining the original item indices")
    }, ({ items, output }) => {
        const passedValues = new Map<number, Record<string, unknown>>();
        const results = items.map(({ tool, args, expected }, index) => {
            const error = (code: string, message: string) => ({ index, tool, ok: false, valid: false, error: { code, message } });
            const paths = Object.entries(expected ?? {});
            if (paths.length > 16) return error("INVALID_ARGUMENTS", "At most 16 expected values per item");
            const result = targets.includes(tool) ? invoke(tool, args) : undefined;
            if (!result) return error("UNKNOWN_TOOL", "Tool unavailable in this batch or disabled by toolset");
            if (!result.ok) return { index, tool, ok: false, valid: false, error: result.error };
            if (!paths.length && typeof result.valid !== "boolean") {
                return error("MISSING_FACTS", "Provide expected result paths or a tool-specific validation constraint");
            }
            const checks = paths.map(([path, comparison]) => {
                const ref = comparison !== null && typeof comparison === "object" ? comparison : undefined;
                const expected = ref ? readScalar(passedValues.get(ref.item), ref.path) : comparison;
                const actual = readScalar(result, path);
                if (expected === undefined) return { path, ref, actual, passed: false, invalidReference: true };
                if (actual === undefined) return { path, ref, expected, passed: false, missingOrNonScalar: true };
                return { path, ref, expected, actual, passed: actual === expected };
            });
            const valid = result.valid !== false && checks.every(check => check.passed);
            if (valid) passedValues.set(index, result);
            const { warnings, informationLoss, overflowed, rounded, inputValidation, exact } = result;
            if (output === "compact") {
                const validation = inputValidation as Record<string, unknown> | undefined;
                const evidence = validation && (validation.declaredSource || validation.defaults || validation.derived ||
                    validation.unchecked || validation.rangesChecked === false);
                const diagnostics = warnings || informationLoss || overflowed || rounded || evidence || exact === false;
                if (valid && !diagnostics) return { index, ok: true, valid, omit: true };
                const failedFields = Array.isArray(result.fields)
                    ? result.fields.filter(f => f.valid === false).map(f => f.name) : undefined;
                return { index, tool, ok: true, valid, checks: checks.filter(check => !check.passed),
                    toolValid: result.valid, toolChecks: Array.isArray(result.checks) ? result.checks.filter(check => !check.passed) : undefined,
                    warnings, informationLoss, overflowed, rounded, exact, ...(evidence ? { inputValidation } : {}),
                    ...(result.valid === false ? { failedFields, sizeAligned: result.sizeAligned, reason: result.reason,
                        counterexample: result.counterexample, expected: result.expected, value: result.value,
                        distance: result.distance, maxUlps: result.maxUlps } : {}) };
            }
            return { index, tool, ok: true, valid, checks, toolValid: result.valid, toolChecks: result.checks,
                warnings, informationLoss, overflowed, rounded, inputValidation, exact,
                ...(result.valid === false ? { failure: result } : {}) };
        });
        const passed = results.filter(r => r.valid).length;
        const errors = results.filter(r => !r.ok).length;
        return { kind: "validation_batch", valid: passed === results.length, passed, errors,
            mismatches: results.length - passed - errors,
            ...(output === "compact" ? { output, count: items.length } : {}),
            results: results.filter(result => !("omit" in result)) };
    });
}
