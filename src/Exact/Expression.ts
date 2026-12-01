import { fitValue, formatBits, formatInteger, gcd, interpretBits, modulus, NumericError, parseInteger, power, rawBits, requireInRange, requireResultSize, requireWidth, MAX_WIDTH, type OverflowPolicy } from "./Numeric.js";

export type ExpressionDomain = "bigint" | "fixed_width_integer" | "bitvector" | "number";
export type ExpressionOptions = {
    domain: ExpressionDomain;
    variables?: Record<string, string | number | boolean>;
    width?: number;
    signed?: boolean;
    overflow?: OverflowPolicy;
    trace?: boolean;
};
type Token = { type: "number" | "name" | "op" | "end"; text: string; offset: number };
type Ast = { type: "literal"; text: string } | { type: "variable"; text: string } | { type: "unary"; op: string; child: Ast } | { type: "binary"; op: string; left: Ast; right: Ast } | { type: "call"; name: string; args: Ast[] };
type Value = { type: "integer"; value: bigint } | { type: "number"; value: number } | { type: "boolean"; value: boolean };
// Python-style ranks: bitwise operators bind tighter than comparisons, so `x & 0xff == 0x41` means `(x & 0xff) == 0x41`.
const precedence: Record<string, number> = { "||": 1, "&&": 2, "==": 3, "!=": 3, "<": 3, "<=": 3, ">": 3, ">=": 3, "|": 4, "^": 5, "&": 6, "<<": 7, ">>": 7, ">>>": 7, "+": 8, "-": 8, "*": 9, "/": 9, "%": 9, "**": 10 };
const POWER_RANK = precedence["**"];
const NUMBER_TEXT = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const IDENTIFIER = /^[A-Za-z_][A-Za-z_0-9]*$/;
const MAX_STEPS = 64;
export function isStepName(name: string): boolean {
    return IDENTIFIER.test(name) && name !== "true" && name !== "false" && name !== "__proto__";
}
// Built-in number-domain constants; a caller variable with the same name takes precedence.
const CONSTANTS: Record<string, number> = { pi: Math.PI, e: Math.E };
const NUMBER_FUNCTIONS: Record<string, (...args: number[]) => number> = {
    sqrt: Math.sqrt, cbrt: Math.cbrt, sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan,
    atan2: Math.atan2, hypot: Math.hypot, log: Math.log, log2: Math.log2, log10: Math.log10, exp: Math.exp,
    floor: Math.floor, ceil: Math.ceil, round: Math.round, trunc: Math.trunc
};

function lex(expression: string): Token[] {
    if (expression.length > 4096) throw new NumericError("EXPRESSION_TOO_COMPLEX", "Expression is too long");
    const tokens: Token[] = [];
    for (let i = 0; i < expression.length;) {
        if (/\s/.test(expression[i])) { i++; continue; }
        const source = expression.slice(i);
        const number = source.match(/^(?:0[xX][\da-fA-F](?:_?[\da-fA-F])*|0[bB][01](?:_?[01])*|0[oO][0-7](?:_?[0-7])*|\d(?:_?\d)*(?:\.\d+)?(?:[eE][+-]?\d+)?)/);
        const name = source.match(/^[A-Za-z_][A-Za-z_0-9]*/);
        const op = source.match(/^(?:>>>|<<|>>|\*\*|==|!=|<=|>=|&&|\|\||[+\-*/%&|^~!<>(),])/);
        const match = number ?? name ?? op;
        if (!match) throw new NumericError("INVALID_EXPRESSION", `Unexpected character at offset ${i}`);
        tokens.push({ type: number ? "number" : name ? "name" : "op", text: match[0], offset: i });
        if (tokens.length > 256) throw new NumericError("EXPRESSION_TOO_COMPLEX", "Expression has too many tokens");
        i += match[0].length;
    }
    tokens.push({ type: "end", text: "", offset: expression.length });
    return tokens;
}

// Locates a token so the caller can fix the expression without guessing where parsing stopped.
function where(token: Token) {
    return token.type === "end" ? "at end of expression" : `'${token.text}' at offset ${token.offset}`;
}

class Parser {
    private index = 0;
    constructor(private readonly tokens: Token[]) {}
    private peek() { return this.tokens[this.index]; }
    private take(text?: string) {
        const token = this.tokens[this.index];
        if (token.type === "end" || (text !== undefined && token.text !== text)) {
            throw new NumericError("INVALID_EXPRESSION", `Expected ${text === undefined ? "a value" : `'${text}'`}, found ${where(token)}`);
        }
        this.index++; return token;
    }
    parse(): Ast {
        const result = this.expression(0, 0);
        if (this.peek().type !== "end") throw new NumericError("INVALID_EXPRESSION", `Expected an operator, found ${where(this.peek())}`);
        return result;
    }
    private expression(minPrecedence: number, depth: number): Ast {
        if (depth > 64) throw new NumericError("EXPRESSION_TOO_COMPLEX", "Expression nesting is too deep");
        let left = this.primary(depth + 1);
        while (this.peek().type === "op") {
            const op = this.peek().text, rank = precedence[op];
            if (rank === undefined || rank < minPrecedence) break;
            this.take(); left = { type: "binary", op, left, right: this.expression(rank + (op === "**" ? 0 : 1), depth + 1) };
        }
        return left;
    }
    private primary(depth: number): Ast {
        if (depth > 64) throw new NumericError("EXPRESSION_TOO_COMPLEX", "Expression nesting is too deep");
        const token = this.take();
        if (token.text === "(") { const inner = this.expression(0, depth + 1); this.take(")"); return inner; }
        if (token.type === "op" && ["+", "-", "~", "!"].includes(token.text)) return { type: "unary", op: token.text, child: this.expression(POWER_RANK, depth + 1) };
        if (token.type === "number") return { type: "literal", text: token.text };
        if (token.type === "name") {
            if (this.peek().text !== "(") return { type: "variable", text: token.text };
            this.take("("); const args: Ast[] = [];
            if (this.peek().text !== ")") {
                while (true) { args.push(this.expression(0, depth + 1)); if (this.peek().text !== ",") break; this.take(","); }
            }
            this.take(")"); return { type: "call", name: token.text, args };
        }
        throw new NumericError("INVALID_EXPRESSION", `Expected a value, found ${where(token)}`);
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

class Evaluator {
    readonly intermediates: Array<{ operation: string; value: string | number | boolean }> = [];
    overflowed = false;
    constructor(private readonly options: ExpressionOptions) {}
    private record(operation: string, result: Value): Value {
        if (this.options.trace && this.intermediates.length < 32) {
            this.intermediates.push({ operation, value: result.type === "integer" ? result.value.toString() : result.value });
        }
        return result;
    }
    private fit(value: bigint): Value {
        const { domain, width, signed, overflow = "error" } = this.options;
        if (domain === "bigint") return { type: "integer", value: requireResultSize(value) };
        if (width === undefined) throw new NumericError("INVALID_WIDTH", "Width is required");
        if (domain === "bitvector") return { type: "integer", value: rawBits(value, width) };
        const fitted = fitValue(value, width, signed ?? false, overflow);
        this.overflowed ||= fitted.overflowed;
        return { type: "integer", value: fitted.value };
    }
    private bits(value: Value): bigint {
        const n = integer(value), { domain, width, signed } = this.options;
        if (domain === "bigint") return n;
        if (width === undefined) throw new NumericError("INVALID_WIDTH", "Width is required");
        requireInRange(n, width, domain === "fixed_width_integer" && (signed ?? false));
        return rawBits(n, width);
    }
    private fromBits(bits: bigint): Value {
        const { domain, width, signed } = this.options;
        if (domain === "bigint") return this.fit(bits);
        if (width === undefined) throw new NumericError("INVALID_WIDTH", "Width is required");
        const raw = rawBits(bits, width);
        return { type: "integer", value: domain === "fixed_width_integer" ? interpretBits(raw, width, signed ?? false) : raw };
    }
    evaluate(node: Ast, depth = 0): Value {
        if (depth > 64) throw new NumericError("EXPRESSION_TOO_COMPLEX", "Expression nesting is too deep");
        if (node.type === "literal") {
            if (this.options.domain === "number") {
                if (/^0[xXbBoO]/.test(node.text)) throw new NumericError("TYPE_MISMATCH", "Prefixed literals require an exact integer domain");
                return finite(Number(node.text.replaceAll("_", "")));
            }
            if (node.text.includes(".") || (!/^0[xXbBoO]/.test(node.text) && /[eE]/.test(node.text))) throw new NumericError("TYPE_MISMATCH", "Decimal literals require number domain");
            return { type: "integer", value: parseInteger(node.text) };
        }
        if (node.type === "variable") {
            if (node.text === "true" || node.text === "false") return { type: "boolean", value: node.text === "true" };
            if (!Object.prototype.hasOwnProperty.call(this.options.variables ?? {}, node.text)) {
                if (this.options.domain === "number" && Object.prototype.hasOwnProperty.call(CONSTANTS, node.text)) return { type: "number", value: CONSTANTS[node.text] };
                throw new NumericError("UNKNOWN_VARIABLE", `Variable '${node.text}' is not defined`);
            }
            const input = this.options.variables![node.text];
            if (typeof input === "boolean") return { type: "boolean", value: input };
            if (this.options.domain === "number") {
                if (typeof input === "string" && !NUMBER_TEXT.test(input.trim())) throw new NumericError("INVALID_NUMBER", `Variable '${node.text}' is not decimal number text`);
                return finite(typeof input === "number" ? input : Number(input));
            }
            if (typeof input === "number" && !Number.isSafeInteger(input)) {
                throw new NumericError("PRECISION_LOSS", `Variable '${node.text}' must be a safe JSON integer or exact integer text`);
            }
            const value = typeof input === "number" ? BigInt(input) : parseInteger(input);
            if (this.options.domain !== "bigint") requireInRange(value, this.options.width!, this.options.domain === "fixed_width_integer" && (this.options.signed ?? false));
            return { type: "integer", value };
        }
        if (node.type === "unary") {
            const child = this.evaluate(node.child, depth + 1);
            if (node.op === "!") return this.record("!", { type: "boolean", value: !boolean(child) });
            if (this.options.domain === "number") {
                if (node.op === "~") throw new NumericError("TYPE_MISMATCH", "Bitwise operators require an exact integer domain");
                return this.record(node.op, finite(node.op === "-" ? -number(child) : number(child)));
            }
            if (node.op === "~") return this.record("~", this.fromBits(~this.bits(child)));
            if (node.op === "+") return child;
            if (this.options.domain === "bitvector") throw new NumericError("TYPE_MISMATCH", "Bitvector negation requires an explicit integer interpretation");
            return this.record("-", this.fit(-integer(child)));
        }
        if (node.type === "call") return this.call(node.name, node.args.map((arg) => this.evaluate(arg, depth + 1)));
        const left = this.evaluate(node.left, depth + 1), op = node.op;
        if (op === "&&" && !boolean(left)) return this.record(op, { type: "boolean", value: false });
        if (op === "||" && boolean(left)) return this.record(op, { type: "boolean", value: true });
        const right = this.evaluate(node.right, depth + 1);
        if (op === "&&" || op === "||") return this.record(op, { type: "boolean", value: op === "&&" ? boolean(left) && boolean(right) : boolean(left) || boolean(right) });
        if (["==", "!=", "<", "<=", ">", ">="].includes(op)) {
            if (left.type !== right.type || left.type === "boolean") throw new NumericError("TYPE_MISMATCH", "Comparison requires matching numeric types");
            if (this.options.domain === "fixed_width_integer" || this.options.domain === "bitvector") {
                this.bits(left); this.bits(right);
            }
            const a = left.value, b = (right as typeof left).value;
            return this.record(op, { type: "boolean", value: op === "==" ? a === b : op === "!=" ? a !== b : op === "<" ? a < b : op === "<=" ? a <= b : op === ">" ? a > b : a >= b });
        }
        if (this.options.domain === "number") {
            const a = number(left), b = number(right);
            if (!["+", "-", "*", "/", "%", "**"].includes(op)) throw new NumericError("TYPE_MISMATCH", "Bitwise operators require an exact integer domain");
            if ((op === "/" || op === "%") && b === 0) throw new NumericError("DIVIDE_BY_ZERO", "Divisor must not be zero");
            return this.record(op, finite(op === "+" ? a + b : op === "-" ? a - b : op === "*" ? a * b : op === "/" ? a / b : op === "%" ? a % b : a ** b));
        }
        if (["+", "-", "*", "/", "%", "**"].includes(op)) {
            if (this.options.domain === "bitvector") throw new NumericError("TYPE_MISMATCH", "Bitvector arithmetic requires an explicit integer interpretation");
            const a = integer(left), b = integer(right);
            if (this.options.domain === "fixed_width_integer") { this.bits(left); this.bits(right); }
            if ((op === "/" || op === "%") && b === 0n) throw new NumericError("DIVIDE_BY_ZERO", "Divisor must not be zero");
            if (op === "/" && a % b !== 0n) throw new NumericError("NON_INTEGRAL_QUOTIENT", "'/' requires an exact quotient; div(a, b) truncates toward zero");
            if (op === "**") return this.record(op, this.fit(power(a, b)));
            return this.record(op, this.fit(op === "+" ? a + b : op === "-" ? a - b : op === "*" ? a * b : op === "/" ? a / b : a % b));
        }
        if (["&", "|", "^"].includes(op)) {
            const a = this.bits(left), b = this.bits(right);
            return this.record(op, this.fromBits(op === "&" ? a & b : op === "|" ? a | b : a ^ b));
        }
        if (["<<", ">>", ">>>"].includes(op)) {
            const a = this.bits(left), shift = BigInt(count(right));
            if (op === "<<") return this.record(op, this.fromBits(a << shift));
            if (op === ">>>") {
                if (this.options.domain === "bigint") throw new NumericError("TYPE_MISMATCH", "Logical shift requires an explicit width");
                return this.record(op, this.fromBits(a >> shift));
            }
            const interpreted = this.options.domain === "fixed_width_integer" && this.options.signed ? interpretBits(a, this.options.width!, true) : this.options.domain === "bigint" ? integer(left) : a;
            return this.record(op, this.fromBits(interpreted >> shift));
        }
        throw new NumericError("INVALID_EXPRESSION", `Unsupported operator '${op}'`);
    }
    private call(name: string, args: Value[]): Value {
        const arity: Record<string, number> = { abs: 1, min: 2, max: 2, gcd: 2, div: 2, mask: 2, rol: 2, ror: 2, ashr: 2, lshr: 2, popcount: 1, bit_length: 1, sext: 2, zext: 2, atan2: 2, hypot: 2 };
        const expected = Object.hasOwn(arity, name) ? arity[name] : Object.hasOwn(NUMBER_FUNCTIONS, name) ? 1 : undefined;
        if (expected === undefined) throw new NumericError("UNKNOWN_FUNCTION", `Function '${name}' is not allowed`);
        if (args.length !== expected) throw new NumericError("INVALID_ARGUMENT", `${name} expects ${expected} argument${expected === 1 ? "" : "s"}`);
        if (Object.prototype.hasOwnProperty.call(NUMBER_FUNCTIONS, name)) {
            if (this.options.domain !== "number") throw new NumericError("TYPE_MISMATCH", `${name} requires domain "number"`);
            return this.record(name, finite(NUMBER_FUNCTIONS[name](...args.map(number))));
        }
        if (name === "min" || name === "max") {
            if (args[0].type !== args[1].type || args[0].type === "boolean") throw new NumericError("TYPE_MISMATCH", "Operands must have matching numeric types");
            if (this.options.domain === "fixed_width_integer" || this.options.domain === "bitvector") { this.bits(args[0]); this.bits(args[1]); }
            const a = args[0].type === "number" ? number(args[0]) : integer(args[0]);
            const b = args[0].type === "number" ? number(args[1]) : integer(args[1]);
            return this.record(name, name === "min" ? (a <= b ? args[0] : args[1]) : (a >= b ? args[0] : args[1]));
        }
        if (name === "abs") return this.record(name, this.options.domain === "number" ? finite(Math.abs(number(args[0]))) : this.fit(integer(args[0]) < 0n ? -integer(args[0]) : integer(args[0])));
        if (this.options.domain === "number") throw new NumericError("TYPE_MISMATCH", `${name} requires an exact integer domain`);
        if (name === "gcd") return this.record(name, this.fit(gcd(integer(args[0]), integer(args[1]))));
        if (name === "div") {
            // C and x86 div/idiv semantics: the quotient truncates toward zero, matching the sign rule of '%'.
            if (this.options.domain === "bitvector") throw new NumericError("TYPE_MISMATCH", "Bitvector arithmetic requires an explicit integer interpretation");
            if (this.options.domain === "fixed_width_integer") { this.bits(args[0]); this.bits(args[1]); }
            const a = integer(args[0]), b = integer(args[1]);
            if (b === 0n) throw new NumericError("DIVIDE_BY_ZERO", "Divisor must not be zero");
            return this.record(name, this.fit(a / b));
        }
        if (name === "sext" || name === "zext") {
            // C-style casts on the low `bits` bits: sext(x, 8) is (int8_t)x, zext(x, 16) is (uint16_t)x.
            const bits = count(args[1]);
            if (bits < 1 || bits > MAX_WIDTH) throw new NumericError("INVALID_WIDTH", `Cast width must be from 1 to ${MAX_WIDTH} bits`);
            const low = rawBits(integer(args[0]), bits);
            return this.record(name, this.fit(name === "sext" ? interpretBits(low, bits, true) : low));
        }
        if (name === "mask") {
            const start = count(args[0]), length = count(args[1]);
            if (length < 1 || (this.options.width !== undefined && start + length > this.options.width)) throw new NumericError("INVALID_SLICE", "Mask slice is outside width");
            return this.record(name, this.fromBits((modulus(length) - 1n) << BigInt(start)));
        }
        if (name === "popcount" || name === "bit_length") {
            const bits = this.bits(args[0]);
            if (bits < 0n) throw new NumericError("INVALID_DOMAIN", `${name} requires a nonnegative value or explicit width`);
            const binary = bits.toString(2);
            const result = name === "popcount" ? [...binary].filter((x) => x === "1").length : bits === 0n ? 0 : binary.length;
            return this.record(name, this.fit(BigInt(result)));
        }
        const bitWidth = this.options.width;
        if (bitWidth === undefined) throw new NumericError("INVALID_WIDTH", `${name} requires an explicit width`);
        const bits = this.options.domain === "bigint" ? requireInRange(integer(args[0]), bitWidth, false) : this.bits(args[0]);
        const shiftCount = count(args[1]);
        if (name === "ashr" || name === "lshr") {
            const operand = name === "ashr" ? interpretBits(bits, bitWidth, true) : bits;
            return this.record(name, this.fromBits(operand >> BigInt(shiftCount)));
        }
        const shift = BigInt(shiftCount % bitWidth), width = BigInt(bitWidth);
        const rotated = name === "rol" ? (bits << shift) | (bits >> (width - shift)) : (bits >> shift) | (bits << (width - shift));
        return this.record(name, this.fromBits(rawBits(rotated, bitWidth)));
    }
}

// Fully parenthesized source, so a caller can confirm how precedence was applied.
function show(node: Ast): string {
    if (node.type === "literal" || node.type === "variable") return node.text;
    if (node.type === "unary") return `${node.op}${node.child.type === "binary" ? `(${show(node.child)})` : show(node.child)}`;
    if (node.type === "call") return `${node.name}(${node.args.map(show).join(", ")})`;
    return `(${show(node.left)} ${node.op} ${show(node.right)})`;
}

function validateOptions(options: ExpressionOptions) {
    if (options.width !== undefined) requireWidth(options.width);
    if (options.domain === "fixed_width_integer" || options.domain === "bitvector") {
        if (options.width === undefined) throw new NumericError("INVALID_WIDTH", `Domain ${options.domain} requires width`);
    }
    if (options.domain === "fixed_width_integer" && options.signed === undefined) throw new NumericError("INVALID_SIGNEDNESS", "Domain fixed_width_integer requires signed");
}

// Validates options and parses once; the returned function re-evaluates the AST with optional replacement variables.
export function compileExpression(expression: string, options: ExpressionOptions) {
    validateOptions(options);
    const ast = new Parser(lex(expression)).parse();
    const { domain, width, signed, overflow = "error", trace = false } = options;
    return (variables = options.variables) => {
        const evaluator = new Evaluator({ ...options, variables }), result = evaluator.evaluate(ast);
        const details = trace ? { parsed: show(ast), intermediates: evaluator.intermediates } : {};
        const overflowDetails = evaluator.overflowed ? { overflowed: true, warnings: [`Intermediate overflow handled with ${overflow}`] } : {};
        if (result.type === "boolean") return { kind: "boolean", exact: domain !== "number", value: result.value, ...details, ...overflowDetails };
        if (result.type === "number") return { kind: "number", exact: false, precision: "binary64", value: result.value, ...details };
        const value = domain === "bigint" ? requireResultSize(result.value) : requireInRange(result.value, width!, domain === "fixed_width_integer" && signed!);
        return {
            kind: domain, exact: true,
            ...(domain === "bigint" ? {} : { width, ...(domain === "fixed_width_integer" ? { signed, overflowed: evaluator.overflowed } : {}) }),
            value: formatInteger(value),
            ...(width === undefined || domain === "bigint" ? {} : { bits: formatBits(rawBits(value, width), width) }),
            ...details,
            ...overflowDetails
        };
    };
}

type StepResult = ReturnType<ReturnType<typeof compileExpression>>;

// Evaluates named steps in order; each result is bound as a variable for the steps after it.
function evaluateSteps(steps: Record<string, string>, options: ExpressionOptions) {
    const names = Object.keys(steps);
    if (names.length === 0) throw new NumericError("INVALID_EXPRESSION", "Supply at least one named expression");
    if (names.length > MAX_STEPS) throw new NumericError("EXPRESSION_TOO_COMPLEX", `At most ${MAX_STEPS} named expressions`);
    const variables = { ...options.variables }, results: Record<string, StepResult> = {};
    for (const name of names) {
        if (!isStepName(name)) throw new NumericError("INVALID_EXPRESSION", `Step name '${name}' must be an identifier and cannot be reserved`);
        try {
            const result = compileExpression(steps[name], { ...options, variables })();
            results[name] = result;
            variables[name] = typeof result.value === "object" ? result.value.decimal : result.value;
        } catch (cause) {
            if (cause instanceof NumericError) throw new NumericError(cause.code, `Step '${name}': ${cause.message}`);
            throw cause;
        }
    }
    return { kind: "steps", results };
}

export function evaluateExpression(expression: string | Record<string, string>, options: ExpressionOptions) {
    return typeof expression === "string" ? compileExpression(expression, options)() : evaluateSteps(expression, options);
}
