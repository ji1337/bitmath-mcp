import { type Ast, parseWordExpression, show } from "./Expression.js";
import { NumericError, parseInteger } from "./Numeric.js";

function fail(message: string): never { throw new NumericError("UNSUPPORTED", message); }

// Parse text only: no compiler, file access, preprocessing or additional statements.
export function unsignedReturn(source: string, width: 32 | 64 = 32) {
    if (source.includes("\\")) fail("C line continuations and escapes are not supported");
    const clean = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, " ");
    const match = clean.match(/^\s*(?:#\s*include\s*<stdint\.h>[ \t]*[\r\n]+\s*)?(?:static\s+)?(?:inline\s+)?(uint(?:32|64)_t)\s+([a-zA-Z_]\w*)\s*\(([^()]*)\)\s*\{\s*return\b([^;{}]+);\s*\}\s*$/);
    if (!match || match[1] !== `uint${width}_t`) return fail(`Expected one uint${width}_t function with a single return expression`);
    const [, type, functionName, args, body] = match;
    const parameters = new Set<string>();
    if (args.trim() !== "void") for (const decl of args.split(",")) {
        const param = decl.trim().match(/^(uint(?:32|64)_t)\s+([a-zA-Z_]\w*)$/);
        if (!param || param[1] !== type || parameters.has(param[2]) || /^u?int(?:32|64)_t$/.test(param[2]))
            return fail(`Expected distinct ${type} parameters`);
        const name = param[2];
        parameters.add(name);
    }
    const text = body.trim();
    if (/\+\+|--|>>>|\*\*/.test(text)) return fail("Only side-effect-free C word operators are supported");
    if (width === 64) return { expression: lower64(parseWordExpression(text, true), parameters), functionName, parameters: [...parameters] };
    const expression = text.replace(/\b(0[xX][a-fA-F0-9]+|[0-9]+)[uU]\b/g, "$1");
    // A repeated literal can appear both with and without U. Track the suffix
    // by occurrence instead of assigning a type to all equal-valued operands.
    const tokens = [...text.matchAll(/\b(?:0[xX][a-fA-F0-9]+|[0-9]+)[uU]?\b/g)];
    let index = 0, negatedLiteral = false;
    function check(node: Ast): boolean {
        if (node.type === "variable") {
            if (!parameters.has(node.text)) fail(`Undeclared C parameter: ${node.text}`);
            return true;
        }
        if (node.type === "literal") {
            if (!/^(?:0|[1-9]\d*|0[xX][a-fA-F0-9]+)$/.test(node.text)) return fail("Use decimal or hexadecimal 32-bit C literals");
            const token = tokens[index++]?.[0];
            if (!token || token.replace(/[uU]$/, "") !== node.text) return fail("Invalid C literal");
            const n = parseInteger(node.text);
            if (n > 0xffffffffn) return fail("Literal exceeds uint32_t");
            if (/[uU]$/.test(token)) return true;
            if (n > 0x7fffffffn && !/^0[xX]/.test(token)) return fail("Use a U suffix for large decimal literals");
            return n > 0x7fffffffn;
        }
        if (node.type === "call") return fail("Function calls and casts are not supported");
        if (node.type === "unary") {
            if (!check(node.child) || !["+", "-", "~"].includes(node.op)) return fail("Expected unsigned unary arithmetic");
            if (node.op === "-" && node.child.type === "literal") negatedLiteral = true;
            return true;
        }
        const left = check(node.left), right = check(node.right);
        if (node.op === "<<" || node.op === ">>") {
            if (!left || node.right.type !== "literal" || parseInteger(node.right.text) >= 32n) {
                return fail("C shifts require unsigned input and a literal count from 0 to 31");
            }
        } else if (!left && !right) return fail("Signed constant arithmetic is outside the uint32_t subset");
        return true;
    }
    const parsed = parseWordExpression(expression);
    check(parsed);
    // C negates an unsigned literal in its own width. The expression
    // evaluator instead treats a leading minus as part of a signed literal.
    function foldNegation(n: Ast): Ast {
        if (n.type === "unary") {
            const child = foldNegation(n.child);
            if (n.op === "-" && child.type === "literal") return literal(BigInt.asUintN(32, -parseInteger(child.text)));
            return { ...n, child };
        }
        if (n.type === "binary") return binary(n.op, foldNegation(n.left), foldNegation(n.right));
        return n;
    }
    const lowered = negatedLiteral ? show(foldNegation(parsed)) : expression;
    return { expression: lowered, functionName, parameters: [...parameters] };
}

// Narrow words carry their low 32 bits. Truncation can be delayed across
// +, -, *, bitwise operators and left shifts, but not a widening or >>.
export type Word = { node: Ast; width: 32 | 64; signed: boolean; extended?: boolean };
const literal = (n: bigint): Ast => ({ type: "literal", text: n < 256n ? String(n) : "0x" + n.toString(16) });
const binary = (op: string, left: Ast, right: Ast): Ast => ({ type: "binary", op, left, right });
const raw = (v: Word) => v.width === 64 ? v.node : binary("&", v.node, literal(0xffffffffn));
function extend(n: Ast, sign: bigint) {
    const bit = literal(sign);
    return binary("-", binary("^", n, bit), bit);
}
export function widen(v: Word): Ast {
    if (v.width === 64 || v.extended) return v.node;
    return v.signed ? extend(raw(v), 0x80000000n) : raw(v);
}

// The symbolic word is unsigned. Restore the sign above the shifted sign bit.
export function wordRightShift(value: Word, count: bigint, wordWidth: 32 | 64): Word {
    if (value.width > wordWidth || count < 0n || count >= BigInt(value.width))
        return fail("Right shift needs a known left operand width and an in-range count");
    if (count === 0n) return value;
    const shifted = binary(">>", value.width === wordWidth ? value.node : raw(value), literal(count));
    if (!value.signed) return { node: shifted, width: value.width, signed: false, extended: true };
    const sign = 1n << (BigInt(value.width - 1) - count);
    const node = sign === 1n ? binary("-", literal(0n), shifted) : extend(shifted, sign);
    return { node, width: value.width, signed: true, extended: true };
}

export function cLiteral(text: string): Word {
    const match = text.match(/^(0|[1-9]\d*|0[xX][a-fA-F\d]+)([uU]?(?:ll|LL)?|(?:ll|LL)[uU])$/);
    if (!match) return fail("Expected decimal or hexadecimal integers with optional U and LL suffixes");
    const n = parseInteger(match[1]), suffix = match[2].toLowerCase();
    const hex = /^0[xX]/.test(text), unsigned = suffix.includes("u");
    if (n > 0xffffffffffffffffn || (!hex && !unsigned && n > 0x7fffffffffffffffn)) return fail("C literal out of range");
    const width = suffix.includes("ll") || n > 0xffffffffn || (!hex && !unsigned && n > 0x7fffffffn) ? 64 : 32;
    return { node: literal(n), width, signed: !unsigned && n < (1n << BigInt(width - 1)) };
}

function lower64(root: Ast, parameters: Set<string>) {
    const words = new Map<Ast, Word>();
    function visit(n: Ast): Word {
        const previous = words.get(n);
        if (previous) return previous;
        const value = lower(n);
        words.set(n, value);
        return value;
    }
    function lower(n: Ast): Word {
        if (n.type === "literal") return cLiteral(n.text);
        if (n.type === "variable") {
            if (!parameters.has(n.text)) fail(`Undeclared C parameter: ${n.text}`);
            return { node: n, width: 64, signed: false };
        }
        if (n.type === "call") return fail("C function calls are unsupported");
        if (n.type === "unary") {
            const v = visit(n.child);
            if (/^u?int(32|64)_t$/.test(n.op)) {
                const width = n.op.includes("64") ? 64 : 32;
                return { node: width === 64 ? widen(v) : v.node, width, signed: !n.op.startsWith("u") };
            }
            if (n.op === "+") return v;
            if (n.op !== "~" && (n.op !== "-" || (v.signed && n.child.type !== "literal")))
                return fail("Unsupported or potentially overflowing signed unary operation");
            if (n.op === "-" && v.node.type === "literal") {
                return { node: literal(BigInt.asUintN(v.width, -parseInteger(v.node.text))), width: v.width, signed: v.signed };
            }
            return { node: { ...n, child: v.node }, width: v.width, signed: v.signed };
        }
        const x = visit(n.left), y = visit(n.right);
        if (n.op === "<<" || n.op === ">>") {
            if (n.right.type !== "literal" || y.node.type !== "literal" || parseInteger(y.node.text) >= BigInt(x.width))
                return fail("C shift count must be a literal smaller than the left operand width");
            if (n.op === "<<") {
                if (x.signed) return fail("Signed left shifts are unsupported");
                return { node: binary("<<", x.node, y.node), width: x.width, signed: false };
            }
            return wordRightShift(x, parseInteger(y.node.text), 64);
        }
        if (!["+", "-", "*", "&", "|", "^"].includes(n.op)) return fail("Unsupported C operator");
        const width = x.width === 64 || y.width === 64 ? 64 : 32;
        // Equal widths promote to unsigned if either operand is unsigned.
        // A signed 64-bit word can represent the entire uint32_t range.
        const signed = x.width === y.width ? x.signed && y.signed : (x.width === 64 ? x.signed : y.signed);
        if (signed && ["+", "-", "*"].includes(n.op)) return fail("Signed arithmetic may overflow. Cast to unsigned before the operation");
        return { node: binary(n.op, width === 64 ? widen(x) : x.node, width === 64 ? widen(y) : y.node), width, signed };
    }
    return show(widen(visit(root)));
}
