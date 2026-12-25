import { parseWordExpression } from "./Expression.js";
import { NumericError, parseInteger } from "./Numeric.js";
// A deliberately narrow C input format. Parse text only: no compiler, file
// access, preprocessing, calls or statements other than one return.
export function unsignedReturn(source) {
    const fail = (message) => { throw new NumericError("UNSUPPORTED", message); };
    if (source.includes("\\"))
        fail("C line continuations and escapes are not supported");
    const clean = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, " ");
    const match = clean.match(/^\s*(?:#\s*include\s*<stdint\.h>[ \t]*[\r\n]+\s*)?(?:static\s+)?(?:inline\s+)?uint32_t\s+([a-zA-Z_]\w*)\s*\(([^()]*)\)\s*\{\s*return\b([^;{}]+);\s*\}\s*$/);
    if (!match)
        return fail("Expected one uint32_t function with a single return expression");
    const parameters = new Set();
    if (match[2].trim() !== "void")
        for (const decl of match[2].split(",")) {
            const name = decl.trim().match(/^uint32_t\s+([a-zA-Z_]\w*)$/)?.[1];
            if (!name || parameters.has(name))
                return fail("Expected distinct uint32_t parameters");
            parameters.add(name);
        }
    const text = match[3].trim();
    if (/\+\+|--|>>>|\*\*/.test(text))
        return fail("Only side-effect-free C word operators are supported");
    const expression = text.replace(/\b(0[xX][a-fA-F0-9]+|[0-9]+)[uU]\b/g, "$1");
    // A repeated literal can appear both with and without U. Track the suffix
    // by occurrence instead of assigning a type to all equal-valued operands.
    const tokens = [...text.matchAll(/\b(?:0[xX][a-fA-F0-9]+|[0-9]+)[uU]?\b/g)];
    let index = 0;
    function check(node) {
        if (node.type === "variable") {
            if (!parameters.has(node.text))
                fail(`Undeclared C parameter: ${node.text}`);
            return true;
        }
        if (node.type === "literal") {
            if (!/^(?:0|[1-9]\d*|0[xX][a-fA-F0-9]+)$/.test(node.text))
                return fail("Use decimal or hexadecimal 32-bit C literals");
            const token = tokens[index++]?.[0];
            if (!token || token.replace(/[uU]$/, "") !== node.text)
                return fail("Invalid C literal");
            const n = parseInteger(node.text);
            if (n > 0xffffffffn)
                return fail("Literal exceeds uint32_t");
            if (/[uU]$/.test(token))
                return true;
            if (n > 0x7fffffffn && !/^0[xX]/.test(token))
                return fail("Use a U suffix for large decimal literals");
            return n > 0x7fffffffn;
        }
        if (node.type === "call")
            return fail("Function calls and casts are not supported");
        if (node.type === "unary") {
            if (!check(node.child) || !["+", "-", "~"].includes(node.op))
                return fail("Expected unsigned unary arithmetic");
            return true;
        }
        const left = check(node.left), right = check(node.right);
        if (node.op === "<<" || node.op === ">>") {
            if (!left || node.right.type !== "literal" || parseInteger(node.right.text) >= 32n) {
                return fail("C shifts require unsigned input and a literal count from 0 to 31");
            }
        }
        else if (!left && !right)
            return fail("Signed constant arithmetic is outside the uint32_t subset");
        return true;
    }
    check(parseWordExpression(expression));
    return { expression, functionName: match[1], parameters: [...parameters] };
}
