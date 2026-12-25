import { fitValue, formatBits, formatInteger, gcd, interpretBits, modulus, NumericError, parseInteger, power, rawBits, requireInRange, requireResultSize, requireWidth, shiftDiscards, MAX_WIDTH, type OverflowPolicy } from "./Numeric.js";

import { compareFractions, formatDecimal, fraction, fractionArithmetic, parseDecimal, parseRational, rationalResult, type Fraction, type RoundingMode } from "./Scalars.js";
import { fixedWidthConvert, type CastMode } from "./Operations.js";

export type ExpressionDomain = "bigint" | "fixed_width_integer" | "bitvector" | "number" | "rational" | "decimal";
export type ExpressionOptions = {
    domain: ExpressionDomain;
    variables?: Record<string, string | number | boolean>;
    width?: number;
    signed?: boolean;
    overflow?: OverflowPolicy;
    trace?: boolean;
    precision?: number;
    rounding?: RoundingMode;
    precisionLoss?: "warn" | "error" | "allow";
};
type Token = { type: "number" | "name" | "op" | "end"; text: string; offset: number };
export type Ast = { type: "literal"; text: string } | { type: "variable"; text: string } | { type: "unary"; op: string; child: Ast } | { type: "binary"; op: string; left: Ast; right: Ast } | { type: "call"; name: string; args: Ast[] };
type Value = { type: "integer"; value: bigint } | { type: "number"; value: number } | { type: "boolean"; value: boolean } | { type: "fraction"; value: Fraction };
type OperandContext = "value" | "parameter" | "mask";
// Python-style ranks: bitwise operators bind tighter than comparisons, so `x & 0xff == 0x41` means `(x & 0xff) == 0x41`.
const precedence: Record<string, number> = { "||": 1, "&&": 2, "==": 3, "!=": 3, "<": 3, "<=": 3, ">": 3, ">=": 3, "|": 4, "^": 5, "&": 6, "<<": 7, ">>": 7, ">>>": 7, "+": 8, "-": 8, "*": 9, "/": 9, "%": 9, "**": 10 };
const POWER_RANK = precedence["**"];
// In C, equality binds more tightly than &, ^ and |. Keep ranks integral
// because left-associative parsing recurses with rank + 1.
const cPrecedence: Record<string, number> = { ...precedence, "|": 3, "^": 4, "&": 5, "==": 6, "!=": 6 };
const NUMBER_TEXT = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const IDENTIFIER = /^[A-Za-z_][A-Za-z_0-9]*$/;
export const MAX_STEPS = 64;
export function isStepName(name: string): boolean {
    return IDENTIFIER.test(name) && name !== "true" && name !== "false" && name !== "__proto__";
}
// Built-in number-domain constants; a caller variable with the same name takes precedence.
const CONSTANTS: Record<string, number> = { pi: Math.PI, e: Math.E };
const NUMBER_FUNCTIONS: Record<string, (...args: number[]) => number> = {
    sqrt: Math.sqrt, cbrt: Math.cbrt, sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan,
    atan2: Math.atan2, hypot: Math.hypot, log: Math.log, log2: Math.log2, log10: Math.log10, exp: Math.exp,
    floor: Math.floor, ceil: Math.ceil, round: Math.round, trunc: Math.trunc,
    round_away: value => value < 0 ? -Math.round(-value) : Math.round(value)
};

export const SYMBOLIC_LIMITS = { characters: 16384, tokens: 8192 } as const;
const evaluationLimits = { characters: 4096, tokens: 256 };

function lex(expression: string, limits: typeof evaluationLimits): Token[] {
    const maxTokens = limits.tokens;
    if (expression.length > limits.characters) throw new NumericError("EXPRESSION_TOO_COMPLEX", "Expression is too long");
    const tokens: Token[] = [];
    for (let i = 0; i < expression.length;) {
        if (/\s/.test(expression[i])) { i++; continue; }
        const source = expression.slice(i);
        const number = source.match(/^(?:0[xX][\da-fA-F](?:_?[\da-fA-F])*|0[bB][01](?:_?[01])*|0[oO][0-7](?:_?[0-7])*|(?:\d(?:_?\d)*(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)/);
        const name = source.match(/^[A-Za-z_][A-Za-z_0-9]*/);
        const op = source.match(/^(?:>>>|<<|>>|\*\*|==|!=|<=|>=|&&|\|\||[+\-*/%&|^~!<>(),])/);
        const match = number ?? name ?? op;
        if (!match) throw new NumericError("INVALID_EXPRESSION", `Unexpected character at offset ${i}`, { position: i, token: expression[i] });
        tokens.push({ type: number ? "number" : name ? "name" : "op", text: match[0], offset: i });
        if (tokens.length > maxTokens) throw new NumericError("EXPRESSION_TOO_COMPLEX", `Expression exceeds ${maxTokens} tokens`);
        i += match[0].length;
    }
    tokens.push({ type: "end", text: "", offset: expression.length });
    return tokens;
}

// Locates a token so the caller can fix the expression without guessing where parsing stopped.
function expected(what: string, token: Token) {
    const where = token.type === "end" ? "at end of expression" : `'${token.text}' at offset ${token.offset}`;
    return new NumericError("INVALID_EXPRESSION", `Expected ${what}, found ${where}`, { position: token.offset, token: token.text });
}

class Parser {
    private index = 0;
    constructor(private readonly tokens: Token[], private readonly cWords = false, private readonly parseDepth = 64) {}
    private peek() { return this.tokens[this.index]; }
    private take(text?: string) {
        const token = this.tokens[this.index];
        if (token.type === "end" || (text !== undefined && token.text !== text)) {
            throw expected(text === undefined ? "a value" : `'${text}'`, token);
        }
        this.index++; return token;
    }
    parse(): Ast {
        const result = this.expression(0, 0);
        if (this.peek().type !== "end") throw expected("an operator", this.peek());
        return result;
    }
    private expression(minPrecedence: number, depth: number): Ast {
        if (depth > this.parseDepth) throw new NumericError("EXPRESSION_TOO_COMPLEX", "Expression nesting is too deep");
        let left = this.primary(depth + 1);
        while (this.peek().type === "op") {
            const op = this.peek().text;
            const rank = (this.cWords ? cPrecedence : precedence)[op];
            if (rank === undefined || rank < minPrecedence) break;
            this.take(); left = { type: "binary", op, left, right: this.expression(rank + (op === "**" ? 0 : 1), depth + 1) };
        }
        return left;
    }
    private primary(depth: number): Ast {
        if (depth > this.parseDepth) throw new NumericError("EXPRESSION_TOO_COMPLEX", "Expression nesting is too deep");
        const token = this.take();
        if (this.cWords && token.text === "(" && /^(?:u?int(?:8|16|32|64)_t)$/.test(this.peek().text)
            && this.tokens[this.index + 1]?.text === ")") {
            const op = this.take().text;
            this.take(")");
            return { type: "unary", op, child: this.primary(depth + 1) };
        }
        if (token.text === "(") { const inner = this.expression(0, depth + 1); this.take(")"); return inner; }
        if (token.type === "op" && ["+", "-", "~", "!"].includes(token.text)) return { type: "unary", op: token.text, child: this.expression(POWER_RANK, depth + 1) };
        if (token.type === "number") {
            let text = token.text;
            if (this.cWords && this.peek().type === "name" && this.peek().offset === token.offset + text.length) {
                text += this.take().text;
            }
            return { type: "literal", text };
        }
        if (token.type === "name") {
            if (this.peek().text !== "(") return { type: "variable", text: token.text };
            this.take("("); const args: Ast[] = [];
            if (this.peek().text !== ")") {
                while (true) { args.push(this.expression(0, depth + 1)); if (this.peek().text !== ",") break; this.take(","); }
            }
            this.take(")"); return { type: "call", name: token.text, args };
        }
        throw expected("a value", token);
    }
}

function integer(value: Value): bigint { if (value.type !== "integer") throw new NumericError("TYPE_MISMATCH", "Operation requires integer operands"); return value.value; }
function number(value: Value): number { if (value.type !== "number") throw new NumericError("TYPE_MISMATCH", "Operation requires number operands"); return value.value; }
function boolean(value: Value): boolean { if (value.type !== "boolean") throw new NumericError("TYPE_MISMATCH", "Boolean operation requires boolean operands"); return value.value; }
function finite(value: number): Value {
    if (!Number.isFinite(value)) throw new NumericError("NON_FINITE", "Result is not finite");
    return { type: "number", value };
}
function count(value: Value): number {
    const n = integer(value);
    if (n < 0n || n > 8192n) throw new NumericError("INVALID_SHIFT", "Count must be from 0 to 8192");
    return Number(n);
}

// Compare significant decimal digits without expanding exponents or treating "0.10" and "0.1" as different.
function decimalKey(text: string): string {
    const [mantissa, exponent = "0"] = text.toLowerCase().split("e");
    const [whole, decimals = ""] = mantissa.replace(/^[+-]/, "").split(".");
    const digits = (whole + decimals).replace(/^0+/, "");
    if (!digits) return "0";
    const significant = digits.replace(/0+$/, "");
    const scale = Number(exponent) - decimals.length + digits.length - significant.length;
    return (text.startsWith("-") ? "-" : "") + significant + "e" + scale;
}

function scalar(value: Fraction): Value {
    return { type: "fraction", value };
}

function scalarOperation(op: string, a: Fraction, b: Fraction): Value {
    switch (op) {
        case "+": return scalar(fractionArithmetic("add", a, b));
        case "-": return scalar(fractionArithmetic("subtract", a, b));
        case "*": return scalar(fractionArithmetic("multiply", a, b));
        case "/": return scalar(fractionArithmetic("divide", a, b));
        case "**": {
            if (b.denominator !== 1n) throw new NumericError("INVALID_EXPONENT", "Exact powers require an integer exponent");
            const n = b.numerator;
            return n < 0n ? scalar(fraction(power(a.denominator, -n), power(a.numerator, -n)))
                : scalar(fraction(power(a.numerator, n), power(a.denominator, n)));
        }
        default: throw new NumericError("TYPE_MISMATCH", `Operator '${op}' requires integer operands`, { operator: op });
    }
}

class Evaluator {
    readonly intermediates: Array<{ operation: string; value: string | number | boolean }> = [];
    readonly warnings = new Set<string>();
    overflowed = false;
    bitsDiscarded = false;
    informationLoss = false;
    underflowResult?: Value;
    constructor(private readonly options: ExpressionOptions, private readonly bindings?: ReadonlyMap<string, Value>) {}

    private underflow(result: Value): Value {
        this.underflowResult = result;
        this.informationLoss = true;
        this.warnings.add("A nonzero binary64 input or result underflowed to zero");
        return result;
    }

    private numberInput(input: string | number, variable?: string): Value {
        const value = Number(input);
        const result = finite(value);
        if (value === 0 && typeof input === "string" && decimalKey(input) !== "0") {
            if (this.options.precisionLoss === "error") throw new NumericError("INPUT_PRECISION_LOSS", "Number input underflowed to zero", { variable });
            return this.underflow(result);
        }
        if (this.options.precisionLoss === "allow") return result;
        // Text can be compared with the actual integer stored in the double. JSON numbers have already been parsed.
        const converted = Number.isInteger(value) ? BigInt(value).toString() : String(value);
        const lost = typeof input === "string" ? decimalKey(input) !== decimalKey(converted)
            : Number.isInteger(input) && !Number.isSafeInteger(input);
        if (lost) {
            this.informationLoss = true;
            const source = variable === undefined ? "Literal" : `Variable '${variable}'`;
            const message = typeof input === "string" ? `${source}: binary64 converted ${input} to ${converted}`
                : `${source}: unsafe JSON integer, original digits unavailable. Use integer text for exact input`;
            if (this.options.precisionLoss === "error") throw new NumericError("INPUT_PRECISION_LOSS", message, { variable });
            this.warnings.add(message);
        }
        return result;
    }

    private scalarInput(input: string | number): Value {
        if (typeof input === "number" && Number.isInteger(input) && !Number.isSafeInteger(input)) {
            throw new NumericError("PRECISION_LOSS", "Supply large exact values as text");
        }
        return scalar(this.options.domain === "decimal" ? parseDecimal(String(input)) : parseRational(String(input)));
    }
    private record(operation: string, result: Value): Value {
        if (this.options.trace && this.intermediates.length < 32) {
            const value = result.type === "fraction" ? `${result.value.numerator}/${result.value.denominator}`
                : result.type === "integer" ? result.value.toString() : result.value;
            this.intermediates.push({ operation, value });
        }
        return result;
    }
    private fit(value: bigint, context: OperandContext = "value"): Value {
        const { domain, width, signed, overflow = "error" } = this.options;
        if (domain === "bigint" || context === "parameter") return { type: "integer", value: requireResultSize(value) };
        if (width === undefined) throw new NumericError("INVALID_WIDTH", "Width is required");
        if (domain === "bitvector") return { type: "integer", value: rawBits(value, width) };
        const fitted = fitValue(value, width, signed ?? false, overflow);
        this.overflowed ||= fitted.overflowed;
        return { type: "integer", value: fitted.value };
    }
    private bits(value: Value, context: OperandContext = "value"): bigint {
        const n = integer(value), { domain, width, signed } = this.options;
        if (domain === "bigint" || context === "parameter") return n;
        if (width === undefined) throw new NumericError("INVALID_WIDTH", "Width is required");
        requireInRange(n, width, domain === "fixed_width_integer" && (signed ?? false));
        return rawBits(n, width);
    }
    private fromBits(bits: bigint, context: OperandContext = "value"): Value {
        const { domain, width, signed } = this.options;
        if (domain === "bigint" || context === "parameter") return this.fit(bits, context);
        if (width === undefined) throw new NumericError("INVALID_WIDTH", "Width is required");
        const raw = rawBits(bits, width);
        return { type: "integer", value: domain === "fixed_width_integer" ? interpretBits(raw, width, signed ?? false) : raw };
    }
    private integerInput(value: bigint, context: OperandContext, source?: string): Value {
        const { domain, width, signed } = this.options;
        if (context === "mask" && domain === "fixed_width_integer" && signed && source && /^0[xXbBoO]/.test(source.trim())) {
            const interpreted = interpretBits(value, width!, true);
            if (interpreted !== value) {
                this.warnings.add(`Interpreted ${source.trim()} as the signed ${width}-bit pattern ${interpreted}`);
            }
            return { type: "integer", value: interpreted };
        }
        if (context !== "parameter" && (domain === "fixed_width_integer" || domain === "bitvector")) {
            requireInRange(value, width!, domain === "fixed_width_integer" && !!signed);
        }
        return { type: "integer", value };
    }

    private warnLeadingZero(text: string) {
        if (/^[+-]?0_?\d[\d_]*$/.test(text)) {
            this.warnings.add("Leading-zero integers are decimal. Use 0o for octal.");
        }
    }

    private discard(operation: string) {
        this.bitsDiscarded = true;
        this.informationLoss = true;
        this.warnings.add(`${operation} discarded nonzero bits`);
    }

    evaluate(node: Ast, depth = 0, context: OperandContext = "value"): Value {
        if (depth > 64) throw new NumericError("EXPRESSION_TOO_COMPLEX", "Expression nesting is too deep");
        if (node.type === "literal") {
            this.warnLeadingZero(node.text);
            if (this.options.domain === "decimal" || this.options.domain === "rational") {
                return this.scalarInput(node.text.replaceAll("_", ""));
            }
            if (this.options.domain === "number") {
                if (/^0[xXbBoO]/.test(node.text)) throw new NumericError("TYPE_MISMATCH", "Prefixed literals require an exact integer domain");
                return this.numberInput(node.text.replaceAll("_", ""));
            }
            if (node.text.includes(".") || (!/^0[xXbBoO]/.test(node.text) && /[eE]/.test(node.text))) throw new NumericError("TYPE_MISMATCH", "Decimal literals require number domain");
            return this.integerInput(parseInteger(node.text), context, node.text);
        }
        if (node.type === "variable") {
            const binding = this.bindings?.get(node.text);
            if (binding) return binding;
            if (node.text === "true" || node.text === "false") return { type: "boolean", value: node.text === "true" };
            if (!Object.prototype.hasOwnProperty.call(this.options.variables ?? {}, node.text)) {
                if (this.options.domain === "number" && Object.prototype.hasOwnProperty.call(CONSTANTS, node.text)) return { type: "number", value: CONSTANTS[node.text] };
                throw new NumericError("UNKNOWN_VARIABLE", `Variable '${node.text}' is not defined`, { variable: node.text });
            }
            const input = this.options.variables![node.text];
            if (typeof input === "boolean") return { type: "boolean", value: input };
            if (typeof input === "string" && input.length <= 4096) this.warnLeadingZero(input.trim());
            if (this.options.domain === "decimal" || this.options.domain === "rational") return this.scalarInput(input);
            if (this.options.domain === "number") {
                if (typeof input === "string" && !NUMBER_TEXT.test(input.trim())) throw new NumericError("INVALID_NUMBER", `Variable '${node.text}' is not decimal number text`);
                return this.numberInput(typeof input === "string" ? input.trim() : input, node.text);
            }
            if (typeof input === "number" && !Number.isSafeInteger(input)) {
                throw new NumericError("PRECISION_LOSS", `Variable '${node.text}' must be a safe JSON integer or exact integer text`);
            }
            const value = typeof input === "number" ? BigInt(input) : parseInteger(input);
            return this.integerInput(value, context, typeof input === "string" ? input : undefined);
        }
        if (node.type === "unary") {
            // Validate the signed literal as a whole so the minimum signed value remains representable.
            if (node.op === "-" && node.child.type === "literal" && this.options.domain === "fixed_width_integer") {
                this.warnLeadingZero(node.child.text);
                return this.record("-", this.integerInput(-parseInteger(node.child.text), context));
            }
            const operand = context === "parameter" ? context : node.op === "~" ? "mask" : "value";
            const child = this.evaluate(node.child, depth + 1, operand);
            if (node.op === "!") return this.record("!", { type: "boolean", value: !boolean(child) });
            if (child.type === "fraction" && (node.op === "+" || node.op === "-")) {
                const { numerator, denominator } = child.value;
                return this.record(node.op, scalar({ numerator: node.op === "-" ? -numerator : numerator, denominator }));
            }
            if (this.options.domain === "number") {
                if (node.op === "~") throw new NumericError("TYPE_MISMATCH", "Bitwise operators require an exact integer domain");
                return this.record(node.op, finite(node.op === "-" ? -number(child) : number(child)));
            }
            if (node.op === "~") return this.record("~", this.fromBits(~this.bits(child, context), context));
            if (node.op === "+") return child;
            if (this.options.domain === "bitvector" && context !== "parameter") throw new NumericError("TYPE_MISMATCH", "Bitvector negation requires an explicit integer interpretation");
            return this.record("-", this.fit(-integer(child), context));
        }
        if (node.type === "call") {
            // Counts and explicit cast sources have their own bounds, independent of the destination width.
            const args = node.args.map((arg, index) => {
                const parameter = context === "parameter" || ["mask", "sext", "zext"].includes(node.name)
                    || (index === 1 && ["rol", "ror", "lshr", "ashr"].includes(node.name));
                return this.evaluate(arg, depth + 1, parameter ? "parameter" : "value");
            });
            return this.call(node.name, args, context);
        }
        const op = node.op;
        const operand = ["&", "|", "^"].includes(op) ? "mask" : "value";
        const inputs = context === "parameter" ? context : operand;
        const left = this.evaluate(node.left, depth + 1, inputs);
        if (op === "&&" && !boolean(left)) return this.record(op, { type: "boolean", value: false });
        if (op === "||" && boolean(left)) return this.record(op, { type: "boolean", value: true });
        const wrappingPower = op === "**" && context !== "parameter"
            && this.options.domain === "fixed_width_integer" && this.options.overflow === "wrap";
        const parameter = wrappingPower || ["<<", ">>", ">>>"].includes(op);
        const right = this.evaluate(node.right, depth + 1, parameter ? "parameter" : inputs);
        if (op === "&&" || op === "||") return this.record(op, { type: "boolean", value: op === "&&" ? boolean(left) && boolean(right) : boolean(left) || boolean(right) });
        if (["==", "!=", "<", "<=", ">", ">="].includes(op)) {
            if (left.type !== right.type || left.type === "boolean") throw new NumericError("TYPE_MISMATCH", "Comparison requires matching numeric types");
            if (this.options.domain === "fixed_width_integer" || this.options.domain === "bitvector") {
                this.bits(left, context); this.bits(right, context);
            }
            const fractions = left.type === "fraction" && right.type === "fraction";
            const a = fractions ? compareFractions(left.value, right.value) : left.value;
            const b = fractions ? 0 : right.value;
            return this.record(op, { type: "boolean", value: op === "==" ? a === b : op === "!=" ? a !== b : op === "<" ? a < b : op === "<=" ? a <= b : op === ">" ? a > b : a >= b });
        }
        if (left.type === "fraction" && right.type === "fraction") {
            return this.record(op, scalarOperation(op, left.value, right.value));
        }
        if (this.options.domain === "number") {
            const a = number(left), b = number(right);
            if (!["+", "-", "*", "/", "%", "**"].includes(op)) throw new NumericError("TYPE_MISMATCH", "Bitwise operators require an exact integer domain");
            if ((op === "/" || op === "%") && b === 0) throw new NumericError("DIVIDE_BY_ZERO", "Divisor must not be zero");
            const value = op === "+" ? a + b : op === "-" ? a - b : op === "*" ? a * b : op === "/" ? a / b : op === "%" ? a % b : a ** b;
            const lost = value === 0 && a !== 0 && (op === "**" || op === "/" || (op === "*" && b !== 0));
            return this.record(op, lost ? this.underflow(finite(value)) : finite(value));
        }
        if (["+", "-", "*", "/", "%", "**"].includes(op)) {
            if (this.options.domain === "bitvector" && context !== "parameter") throw new NumericError("TYPE_MISMATCH", "Bitvector arithmetic requires an explicit integer interpretation");
            const a = integer(left), b = integer(right);
            if (wrappingPower) {
                const result = power(a, b, value => integer(this.fit(value)));
                return this.record(op, this.fit(result));
            }
            if (this.options.domain === "fixed_width_integer") { this.bits(left, context); this.bits(right, context); }
            if ((op === "/" || op === "%") && b === 0n) throw new NumericError("DIVIDE_BY_ZERO", "Divisor must not be zero");
            if (op === "/" && a % b !== 0n) throw new NumericError("NON_INTEGRAL_QUOTIENT", "'/' requires an exact quotient; div(a, b) truncates toward zero", { operator: op });
            if (op === "**") return this.record(op, this.fit(power(a, b), context));
            return this.record(op, this.fit(op === "+" ? a + b : op === "-" ? a - b : op === "*" ? a * b : op === "/" ? a / b : a % b, context));
        }
        if (operand === "mask") {
            const a = this.bits(left, context), b = this.bits(right, context);
            return this.record(op, this.fromBits(op === "&" ? a & b : op === "|" ? a | b : a ^ b, context));
        }
        if (["<<", ">>", ">>>"].includes(op)) {
            const shiftContext = op === ">>>" ? "value" : context;
            const a = this.bits(left, shiftContext), shift = BigInt(count(right));
            const width = this.options.domain === "bigint" || shiftContext === "parameter" ? undefined : this.options.width;
            if (shiftDiscards(a, shift, op === "<<" ? "left" : "right", width)) this.discard(op);
            if (op === "<<") return this.record(op, this.fromBits(a << shift, shiftContext));
            if (op === ">>>") {
                if (this.options.domain === "bigint") throw new NumericError("TYPE_MISMATCH", "Logical shift requires an explicit width");
                return this.record(op, this.fromBits(a >> shift));
            }
            const interpreted = width !== undefined && this.options.domain === "fixed_width_integer" && this.options.signed
                ? interpretBits(a, width, true) : a;
            return this.record(op, this.fromBits(interpreted >> shift, shiftContext));
        }
        throw new NumericError("INVALID_EXPRESSION", `Unsupported operator '${op}'`);
    }
    private call(name: string, args: Value[], context: OperandContext): Value {
        const arity: Record<string, number> = { abs: 1, min: 2, max: 2, gcd: 2, div: 2, mask: 2, rol: 2, ror: 2, ashr: 2, lshr: 2, popcount: 1, bit_length: 1, sext: 2, zext: 2, atan2: 2, hypot: 2 };
        const expected = Object.hasOwn(arity, name) ? arity[name] : Object.hasOwn(NUMBER_FUNCTIONS, name) ? 1 : undefined;
        if (expected === undefined) throw new NumericError("UNKNOWN_FUNCTION", `Function '${name}' is not allowed`);
        if (args.length !== expected) throw new NumericError("INVALID_ARGUMENT", `${name} expects ${expected} argument${expected === 1 ? "" : "s"}`);
        if (Object.prototype.hasOwnProperty.call(NUMBER_FUNCTIONS, name)) {
            if (this.options.domain !== "number") throw new NumericError("TYPE_MISMATCH", `${name} requires domain "number"`);
            const operands = args.map(number);
            if (name === "round" && operands[0] % 1 === -0.5) {
                this.warnings.add("round follows JavaScript ties toward positive infinity. Use round_away for C-style ties.");
            }
            const value = NUMBER_FUNCTIONS[name](...operands);
            return this.record(name, name === "exp" && value === 0 ? this.underflow(finite(value)) : finite(value));
        }
        if (name === "min" || name === "max") {
            if (args[0].type === "fraction" && args[1].type === "fraction") {
                const order = compareFractions(args[0].value, args[1].value);
                return this.record(name, (name === "min" ? order <= 0 : order >= 0) ? args[0] : args[1]);
            }
            if (args[0].type !== args[1].type || args[0].type === "boolean") throw new NumericError("TYPE_MISMATCH", "Operands must have matching numeric types");
            if (args[0].type === "number") {
                const operation = name === "min" ? Math.min : Math.max;
                const result = operation(args[0].value, number(args[1]));
                return this.record(name, Object.is(result, args[0].value) ? args[0] : args[1]);
            }
            if (this.options.domain === "fixed_width_integer" || this.options.domain === "bitvector") { this.bits(args[0], context); this.bits(args[1], context); }
            const a = integer(args[0]), b = integer(args[1]);
            return this.record(name, name === "min" ? (a <= b ? args[0] : args[1]) : (a >= b ? args[0] : args[1]));
        }
        if (name === "abs" && args[0].type === "fraction") {
            const { numerator, denominator } = args[0].value;
            return this.record(name, scalar({ numerator: numerator < 0n ? -numerator : numerator, denominator }));
        }
        if (name === "abs") return this.record(name, this.options.domain === "number" ? finite(Math.abs(number(args[0]))) : this.fit(integer(args[0]) < 0n ? -integer(args[0]) : integer(args[0]), context));
        if (this.options.domain === "number") throw new NumericError("TYPE_MISMATCH", `${name} requires an exact integer domain`);
        if (name === "gcd") return this.record(name, this.fit(gcd(integer(args[0]), integer(args[1])), context));
        if (name === "div") {
            // C and x86 div/idiv semantics: the quotient truncates toward zero, matching the sign rule of '%'.
            if (this.options.domain === "bitvector" && context !== "parameter") throw new NumericError("TYPE_MISMATCH", "Bitvector arithmetic requires an explicit integer interpretation");
            if (this.options.domain === "fixed_width_integer") { this.bits(args[0], context); this.bits(args[1], context); }
            const a = integer(args[0]), b = integer(args[1]);
            if (b === 0n) throw new NumericError("DIVIDE_BY_ZERO", "Divisor must not be zero");
            return this.record(name, this.fit(a / b, context));
        }
        if (name === "sext" || name === "zext") {
            // C-style casts on the low `bits` bits: sext(x, 8) is (int8_t)x, zext(x, 16) is (uint16_t)x.
            const bits = count(args[1]);
            if (bits < 1 || bits > MAX_WIDTH) throw new NumericError("INVALID_WIDTH", `Cast width must be from 1 to ${MAX_WIDTH} bits`);
            const input = integer(args[0]);
            const low = rawBits(input, bits);
            if (input !== low && input !== interpretBits(low, bits, true)) this.discard(name);
            if (this.options.domain === "bitvector" && context !== "parameter" && bits > this.options.width! && rawBits(low, this.options.width!) !== low) {
                this.discard(name);
            }
            return this.record(name, this.fit(name === "sext" ? interpretBits(low, bits, true) : low, context));
        }
        if (name === "mask") {
            const start = count(args[0]), length = count(args[1]);
            if (length < 1 || (this.options.width !== undefined && start + length > this.options.width)) throw new NumericError("INVALID_SLICE", "Mask slice is outside width");
            return this.record(name, this.fromBits((modulus(length) - 1n) << BigInt(start), context));
        }
        if (name === "popcount" || name === "bit_length") {
            const bits = this.bits(args[0]);
            if (bits < 0n) throw new NumericError("INVALID_DOMAIN", `${name} requires a nonnegative value or explicit width`);
            const binary = bits.toString(2);
            const result = name === "popcount" ? [...binary].filter((x) => x === "1").length : bits === 0n ? 0 : binary.length;
            return this.record(name, this.fit(BigInt(result), context));
        }
        const bitWidth = this.options.width;
        if (bitWidth === undefined) throw new NumericError("INVALID_WIDTH", `${name} requires an explicit width`);
        const bits = this.options.domain === "bigint" ? requireInRange(integer(args[0]), bitWidth, false) : this.bits(args[0]);
        const shiftCount = count(args[1]);
        if (name === "ashr" || name === "lshr") {
            if (shiftDiscards(bits, BigInt(shiftCount), "right")) this.discard(name);
            const operand = name === "ashr" ? interpretBits(bits, bitWidth, true) : bits;
            return this.record(name, this.fromBits(operand >> BigInt(shiftCount)));
        }
        const shift = BigInt(shiftCount % bitWidth), width = BigInt(bitWidth);
        const rotated = name === "rol" ? (bits << shift) | (bits >> (width - shift)) : (bits >> shift) | (bits << (width - shift));
        return this.record(name, this.fromBits(rawBits(rotated, bitWidth)));
    }
}

// Fully parenthesized source, so a caller can confirm how precedence was applied.
export function show(node: Ast): string {
    if (node.type === "literal" || node.type === "variable") return node.text;
    if (node.type === "unary") return `(${node.op}${show(node.child)})`;
    if (node.type === "call") return `${node.name}(${node.args.map(show).join(", ")})`;
    return `(${show(node.left)} ${node.op} ${show(node.right)})`;
}

function validateOptions(options: ExpressionOptions) {
    if (options.domain !== "fixed_width_integer" && (options.signed !== undefined || (options.overflow && options.overflow !== "error"))) {
        throw new NumericError("INVALID_ARGUMENTS", "signed, wrap and saturate require domain fixed_width_integer");
    }
    if (options.width !== undefined && !["fixed_width_integer", "bitvector", "bigint"].includes(options.domain)) {
        throw new NumericError("INVALID_ARGUMENTS", "width requires an integer or bitvector domain");
    }
    if (options.domain !== "decimal" && (options.precision !== undefined || options.rounding !== undefined)) {
        throw new NumericError("INVALID_ARGUMENTS", "precision and rounding require the decimal domain");
    }
    if (options.domain !== "number" && options.precisionLoss !== undefined) {
        throw new NumericError("INVALID_ARGUMENTS", "precisionLoss applies only to the number domain");
    }
    if (options.width !== undefined) requireWidth(options.width);
    if (options.domain === "fixed_width_integer" || options.domain === "bitvector") {
        if (options.width === undefined) throw new NumericError("INVALID_WIDTH", `Domain ${options.domain} requires width`);
    }
    if (options.domain === "fixed_width_integer" && options.signed === undefined) throw new NumericError("INVALID_SIGNEDNESS", "Domain fixed_width_integer requires signed");
}

function render(result: Value, evaluator: Evaluator, ast: Ast, options: ExpressionOptions) {
    const { domain, width, signed, trace = false } = options;
    const details = {
        ...(trace ? { parsed: show(ast), intermediates: evaluator.intermediates } : {}),
        ...(evaluator.overflowed ? { overflowed: true } : {}),
        ...(evaluator.bitsDiscarded ? { bitsDiscarded: true } : {}),
        ...(evaluator.informationLoss || evaluator.overflowed ? { informationLoss: true } : {}),
        ...(evaluator.warnings.size ? { warnings: [...evaluator.warnings] } : {})
    };
    if (result.type === "boolean") return { kind: "boolean", exact: domain !== "number", value: result.value, ...details };
    if (result.type === "number") {
        // Only a directly rounded zero retains a reliable sign for bisection.
        const underflow = evaluator.underflowResult === result ? "result" : "intermediate";
        return { kind: "number", exact: false, precision: "binary64", value: result.value, ...details,
            ...(evaluator.underflowResult ? { underflow } : {}) };
    }
    if (result.type === "fraction") {
        if (domain === "decimal") {
            const decimal = formatDecimal(result.value, options.precision, options.rounding);
            const warnings = [...evaluator.warnings, ...(decimal.warnings ?? [])];
            return { ...decimal, ...details, ...(warnings.length ? { warnings } : {}) };
        }
        const rational = rationalResult(result.value);
        return { ...rational, value: rational.text, ...details };
    }
    return {
        kind: domain, exact: true,
        ...(domain === "bigint" ? {} : { width, ...(domain === "fixed_width_integer" ? { signed, overflowed: evaluator.overflowed } : {}) }),
        value: formatInteger(result.value),
        ...(width === undefined || domain === "bigint" ? {} : { bits: formatBits(rawBits(result.value, width), width) }),
        ...details
    };
}

// Steps bind the original value. Only returned decimal values are rounded.
function evaluateAst(ast: Ast, options: ExpressionOptions, bindings?: ReadonlyMap<string, Value>) {
    const evaluator = new Evaluator(options, bindings);
    const value = evaluator.evaluate(ast);
    if (value.type === "integer") {
        if (options.domain === "bigint") requireResultSize(value.value);
        else requireInRange(value.value, options.width!, options.domain === "fixed_width_integer" && !!options.signed);
    }
    if (evaluator.overflowed) evaluator.warnings.add(`Intermediate overflow handled with ${options.overflow ?? "error"}`);
    return { value, evaluator };
}

export function parseExpression(expression: string) {
    return new Parser(lex(expression, evaluationLimits)).parse();
}

export function parseWordExpression(expression: string, cWords = false) {
    // Rendered binary nodes can use three parser frames per tree level.
    const ast = new Parser(lex(expression, SYMBOLIC_LIMITS), cWords, 3 * 64 + 1).parse();
    // A flat left-associative chain can exceed the tree depth limit without
    // deep parser recursion. Check before any recursive rendering or C checks.
    // Intern exact syntax within this parse only. Cast and literal suffixes
    // remain part of the key until C type conversions have been resolved.
    const ids = new Map<string, number>(), nodes: Ast[] = [];
    function intern(node: Ast, depth: number): number {
        if (depth > 64) throw new NumericError("EXPRESSION_TOO_COMPLEX", "Expression nesting is too deep");
        let key: string;
        if (node.type === "unary") {
            const child = intern(node.child, depth + 1);
            node.child = nodes[child];
            key = `u:${node.op}:${child}`;
        } else if (node.type === "binary") {
            const left = intern(node.left, depth + 1), right = intern(node.right, depth + 1);
            node.left = nodes[left];
            node.right = nodes[right];
            key = `b:${node.op}:${left}:${right}`;
        } else if (node.type === "call" && cWords) {
            const args = node.args.map(arg => intern(arg, depth + 1));
            node.args = args.map(id => nodes[id]);
            key = `call:${node.name}:${args.join(",")}`;
        } else if (node.type === "call") {
            throw new NumericError("UNSUPPORTED", `Unsupported function: ${node.name}`);
        } else key = node.type + ":" + node.text;
        const existing = ids.get(key);
        if (existing !== undefined) return existing;
        const id = nodes.push(node) - 1;
        ids.set(key, id);
        return id;
    }
    return nodes[intern(ast, 0)];
}

// The symbolic tools use the same literal, signed mask and wrap semantics as evaluate.
export function evaluateWord(node: Ast, width: number, signed: boolean, variables: Record<string, string>, mask = false) {
    const evaluator = new Evaluator({ domain: "fixed_width_integer", width, signed, overflow: "wrap", variables });
    const value = integer(evaluator.evaluate(node, 0, mask ? "mask" : "value"));
    return { value, warnings: evaluator.warnings };
}

export function compileExpression(expression: string, options: ExpressionOptions) {
    validateOptions(options);
    const ast = parseExpression(expression);
    return (variables = options.variables) => {
        const { value, evaluator } = evaluateAst(ast, { ...options, variables });
        return render(value, evaluator, ast, options);
    };
}

export type ExpressionResult = ReturnType<typeof render>;
type WordType = { width: number; signed: boolean };
const binaryOps = { add: "+", subtract: "-", multiply: "*", and: "&", or: "|", xor: "^" } as const;
const shifts = { shift_left: "<<", shift_right: ">>", logical_shift_right: ">>>" } as const;
type WordStep = { name: string } & (
    | (WordType & { op: "input"; value: string })
    | (WordType & { op: "cast"; from: string; mode: CastMode | "truncate" })
    | { op: keyof typeof binaryOps; left: string; right: string }
    | { op: keyof typeof shifts; left: string; count: number }
    | { op: "not"; left: string }
);
export type Step = { name: string; expression: string } | WordStep;

function evaluateWordStep(step: WordStep, options: ExpressionOptions, bindings: Map<string, Value>, types: Map<string, WordType>) {
    function typeOf(name: string) {
        const type = types.get(name);
        if (!type) throw new NumericError("UNKNOWN_VARIABLE", "Expected a previous typed step", { variable: name });
        return type;
    }
    const { width, signed } = "left" in step ? typeOf(step.left) : step;
    const local = { ...options, width, signed };
    validateOptions(local);
    const variable = (text: string): Ast => ({ type: "variable", text });
    const literal = (text: string): Ast => ({
        type: "literal", text: /^[+-]0[xXbBoO]/.test(text) ? parseInteger(text).toString() : text
    });
    if (step.op === "cast") {
        const source = typeOf(step.from);
        const input = integer(bindings.get(step.from)!);
        const evaluator = new Evaluator(local);
        let result: bigint;
        if (step.mode === "truncate") {
            if (width >= source.width) throw new NumericError("INVALID_CAST", "Truncation requires a smaller target width");
            const sourceBits = rawBits(input, source.width);
            result = interpretBits(rawBits(sourceBits, width), width, signed);
            if ((sourceBits >> BigInt(width)) !== 0n) {
                evaluator.bitsDiscarded = evaluator.informationLoss = true;
                evaluator.warnings.add("Truncation discarded nonzero high bits");
            }
        } else {
            const policy = step.mode === "value" ? options.overflow ?? "error" : "error";
            const cast = fixedWidthConvert(input.toString(), source.width, source.signed, width, signed, step.mode, policy);
            result = BigInt(cast.value.decimal);
            evaluator.overflowed = cast.overflowed;
            if (cast.overflowed) evaluator.warnings.add("Cast overflow handled with " + policy);
        }
        const value: Value = { type: "integer", value: result };
        if (local.trace) evaluator.intermediates.push({ operation: step.mode, value: result.toString() });
        const ast: Ast = { type: "call", name: step.mode, args: [variable(step.from)] };
        return { ast, value, evaluator, local };
    }
    let ast: Ast;
    if (step.op === "input") {
        if (types.has(step.value)) throw new NumericError("INVALID_CAST", "Use cast to convert a previous step");
        ast = isStepName(step.value) ? variable(step.value) : literal(step.value.trim());
    } else if (step.op === "not") {
        ast = { type: "unary", op: "~", child: variable(step.left) };
    } else if ("count" in step) {
        ast = { type: "binary", op: shifts[step.op], left: variable(step.left), right: literal(String(step.count)) };
    } else {
        const ref = isStepName(step.right);
        if (ref) {
            const right = typeOf(step.right);
            if (right.width !== width || right.signed !== signed)
                throw new NumericError("TYPE_MISMATCH", "Operands must have the same width and signedness. Use cast first");
        }
        ast = { type: "binary", op: binaryOps[step.op], left: variable(step.left),
            right: ref ? variable(step.right) : literal(step.right.trim()) };
    }
    const result = evaluateAst(ast, local, bindings);
    integer(result.value);
    return { ast, ...result, local };
}

export function evaluateExpression(expression: string | Record<string, string> | Step[], options: ExpressionOptions, selected?: string[]) {
    if (typeof expression === "string") {
        if (selected) throw new NumericError("INVALID_ARGUMENTS", "return requires named steps");
        return compileExpression(expression, options)();
    }
    const steps: Step[] = Array.isArray(expression) ? expression : Object.entries(expression).map(([name, expression]) => ({ name, expression }));
    const typed = steps.some(step => "op" in step);
    if (typed) {
        if (options.domain !== "fixed_width_integer" || options.width !== undefined || options.signed !== undefined || steps.some(step => "expression" in step))
            throw new NumericError("INVALID_ARGUMENTS", "Typed steps require fixed_width_integer, no formula steps, and width/signed only on inputs and casts");
    } else validateOptions(options);
    if (!steps.length) throw new NumericError("INVALID_EXPRESSION", "Supply at least one named expression");
    if (steps.length > MAX_STEPS) throw new NumericError("EXPRESSION_TOO_COMPLEX", `At most ${MAX_STEPS} named expressions`);
    const bindings = new Map<string, Value>();
    const types = new Map<string, WordType>();
    const results: Record<string, ExpressionResult> = {};
    const warnings: string[] = [];
    let hiddenLoss = false;
    for (const step of steps) {
        const { name } = step;
        if (!isStepName(name)) throw new NumericError("INVALID_EXPRESSION", `Step name '${name}' must be an identifier and cannot be reserved`);
        if (bindings.has(name)) throw new NumericError("INVALID_ARGUMENTS", `Duplicate step '${name}'`, { step: name });
        try {
            if (typed && Object.hasOwn(options.variables ?? {}, name))
                throw new NumericError("INVALID_ARGUMENTS", "Typed step names must not shadow variables");
            let ast: Ast, value: Value, evaluator: Evaluator, local = options;
            if ("op" in step) {
                const word = evaluateWordStep(step, options, bindings, types);
                ({ ast, value, evaluator, local } = word);
                types.set(name, { width: word.local.width, signed: word.local.signed });
            } else {
                ast = parseExpression(step.expression);
                ({ value, evaluator } = evaluateAst(ast, options, bindings));
            }
            bindings.set(name, value);
            if (!selected || selected.includes(name)) results[name] = render(value, evaluator, ast, local);
            else {
                hiddenLoss ||= evaluator.informationLoss || evaluator.overflowed;
                for (const warning of evaluator.warnings) warnings.push(`${name}: ${warning}`);
            }
        } catch (cause) {
            if (cause instanceof NumericError) throw new NumericError(cause.code, `Step '${name}': ${cause.message}`, { ...cause.details, step: name });
            throw cause;
        }
    }
    for (const name of selected ?? []) {
        if (!bindings.has(name)) throw new NumericError("INVALID_ARGUMENTS", `Unknown return step '${name}'`, { step: name });
    }
    return { kind: "steps", results, ...(warnings.length ? { warnings } : {}), ...(hiddenLoss ? { informationLoss: true } : {}) };
}
