import { compileExpression, evaluateExpression, isStepName, type ExpressionOptions, type ExpressionResult, type Step } from "./Expression.js";
import { NumericError } from "./Numeric.js";

export const MAX_BATCH = 256;
type Range = { start: number; stop: number; step?: number };
type Inputs = Array<string | number | boolean> | Range;
type Radix = "decimal" | "hex" | "binary";
type Request = ExpressionOptions & {
    expression?: string | Record<string, string>;
    steps?: Step[];
    return?: string[];
    forEach?: Record<string, Inputs>;
    format?: "standard" | "compact";
    radix?: Radix;
};

function expand(inputs: Inputs) {
    if (Array.isArray(inputs)) return inputs;
    const { start, stop, step = 1 } = inputs;
    if (!step) throw new NumericError("INVALID_ARGUMENTS", "Range step cannot be zero");
    const values: number[] = [];
    for (let i = start; step > 0 ? i < stop : i > stop; i += step) {
        if (values.length === MAX_BATCH) throw new NumericError("INVALID_ARGUMENTS", `Range exceeds ${MAX_BATCH} values`);
        values.push(i);
    }
    if (!values.length) throw new NumericError("INVALID_ARGUMENTS", "Empty range. Check start, stop and step direction");
    return values;
}

function compactValue({ value }: ExpressionResult, radix: Radix) {
    if (typeof value !== "object") return value;
    if (radix === "decimal") return value.decimal;
    if (radix === "hex") return value.hexadecimal;
    const integer = BigInt(value.decimal);
    return integer < 0n ? "-0b" + (-integer).toString(2) : "0b" + integer.toString(2);
}

// Share the numeric domain once. Keep diagnostics attached to the step or batch index that produced them.
function compact(results: Record<string, ExpressionResult>, options: ExpressionOptions, radix: Radix) {
    const { domain, width, signed, precision, rounding } = options;
    const values: Record<string, ReturnType<typeof compactValue>> = {};
    const details: Record<string, object> = {};
    let exact = true;
    for (const [name, result] of Object.entries(results)) {
        values[name] = compactValue(result, radix);
        exact &&= result.exact;
        const typed = domain === "fixed_width_integer" && width === undefined && "width" in result;
        if (typed || result.warnings || result.parsed || result.informationLoss) {
            details[name] = {
                ...(typed ? { width: result.width, signed: result.signed } : {}),
                ...(result.warnings ? { warnings: result.warnings } : {}),
                ...(result.overflowed ? { overflowed: true } : {}),
                ...(result.bitsDiscarded ? { bitsDiscarded: true } : {}),
                ...("underflow" in result && result.underflow ? { underflow: result.underflow } : {}),
                ...(result.informationLoss ? { informationLoss: true } : {}),
                ...("rounded" in result && result.rounded ? { rounded: true } : {}),
                ...(result.parsed ? { parsed: result.parsed, intermediates: result.intermediates } : {})
            };
        }
    }
    return {
        domain, exact, values,
        ...(width !== undefined ? { width } : {}),
        ...(domain === "fixed_width_integer" ? { ...(signed !== undefined ? { signed } : {}), overflow: options.overflow ?? "error" } : {}),
        ...(domain === "number" ? { precision: "binary64" } : {}),
        ...(domain === "decimal" && precision !== undefined ? { precision, rounding: rounding ?? "half_even" } : {}),
        ...(Object.keys(details).length ? { details } : {})
    };
}

function batch(expression: string, forEach: Record<string, Inputs>, options: ExpressionOptions) {
    const entries = Object.entries(forEach);
    if (entries.length !== 1) throw new NumericError("INVALID_ARGUMENTS", "forEach requires exactly one variable");
    const [[key, inputs]] = entries;
    if (!isStepName(key) || Object.hasOwn(options.variables ?? {}, key)) {
        throw new NumericError("INVALID_ARGUMENTS", "forEach requires a new variable name", { variable: key });
    }
    const evaluate = compileExpression(expression, options);
    const variables = { ...options.variables };
    return expand(inputs).map((input, index) => {
        variables[key] = input;
        try {
            return evaluate(variables);
        } catch (cause) {
            if (cause instanceof NumericError) throw new NumericError(cause.code, `Item ${index}: ${cause.message}`, { ...cause.details, index });
            throw cause;
        }
    });
}

export function evaluateRequest(request: Request) {
    const { expression, steps, return: selected, forEach, format = "standard", radix = "decimal", ...options } = request;
    if (expression === undefined && !steps) throw new NumericError("INVALID_ARGUMENTS", "expression: Required");
    if (expression !== undefined && steps) throw new NumericError("INVALID_ARGUMENTS", "Supply either expression or steps");
    if (request.radix && (format !== "compact" || !["bigint", "bitvector", "fixed_width_integer"].includes(options.domain))) {
        throw new NumericError("INVALID_ARGUMENTS", "radix requires compact integer output");
    }
    if (forEach) {
        if (typeof expression !== "string" || selected) throw new NumericError("INVALID_ARGUMENTS", "forEach takes a single expression without return");
        const results = batch(expression, forEach, options);
        if (format === "standard") return { kind: "batch", results };
        const { values, ...meta } = compact(Object.fromEntries(results.entries()), options, radix);
        return { kind: "batch", ...meta, values: Object.values(values) };
    }
    const result = evaluateExpression(steps ?? expression!, options, selected);
    if (format === "standard") return result;
    if ("results" in result) {
        const { values, ...meta } = compact(result.results, options, radix);
        return { ...result, ...meta, results: values };
    }
    const { values, details, ...meta } = compact({ value: result }, options, radix);
    return { kind: result.kind, ...meta, value: values.value, ...details?.value };
}
