import { isStepName, parseWordExpression, show, SYMBOLIC_LIMITS } from "./Expression.js";
import { NumericError, parseInteger } from "./Numeric.js";
// Hex-Rays often prints __int64 for a write to EAX. The caller supplies
// the observed word width. Only the low return word is in scope.
function unsupported(message) { throw new NumericError("UNSUPPORTED", message); }
const wordType = /^(?:unsigned\s+)?(int|__int32|__int64|_DWORD|_QWORD)\s+([a-zA-Z_]\w*)$/;
const globalName = /^(?:byte|word|dword|qword)_[\da-f]+$/i;
const literal = (n) => ({ type: "literal", text: n < 256n ? String(n) : "0x" + n.toString(16) });
const binary = (op, left, right) => ({ type: "binary", op, left, right });
const mask = (bits) => (1n << BigInt(bits)) - 1n;
export function hexRaysReturn(source, width) {
    const clean = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, " ");
    if (/\\|\+\+|--|>>>|\*\*/.test(clean))
        unsupported("Expected a straight-line word function");
    const fn = clean.match(/^\s*(?:unsigned\s+)?(?:int|__int32|__int64|_DWORD|_QWORD)\s+(?:(?:__fastcall|__cdecl|__stdcall)\s+)?([a-zA-Z_]\w*)\s*\(([^()]*)\)\s*\{([^{}]*)\}\s*$/);
    if (!fn)
        return unsupported("Expected a Hex-Rays integer function with one return");
    if (width === 64 && !/^(?:unsigned\s+)?(?:__int64|_QWORD)\b/.test(clean.trim()))
        return unsupported("A 32-bit return cannot establish the high half of a 64-bit word");
    const locals = new Set(), values = new Map();
    const bytes = new Set();
    // A decompiler may render a register byte as an unassigned temporary.
    // Model it universally, and only return a result if it disappears.
    const opaque = new Map();
    function arbitrary(key) {
        let symbol = opaque.get(key);
        if (!symbol) {
            symbol = { type: "variable", text: "_opaque" + opaque.size };
            opaque.set(key, symbol);
        }
        return symbol;
    }
    const writes = [];
    function declare(text) {
        const m = text.trim().match(wordType);
        if (!m || !isStepName(m[2]) || locals.has(m[2]) || globalName.test(m[2]) || m[2].startsWith("_opaque"))
            return unsupported("Expected distinct, named integer locals and parameters");
        const bits = m[1] === "__int64" || m[1] === "_QWORD" ? 64 : 32;
        if (bits !== width)
            unsupported("Confirm the width of every parameter and local before using hexrays");
        locals.add(m[2]);
        return m[2];
    }
    if (fn[2].trim() && fn[2].trim() !== "void")
        for (const param of fn[2].split(",")) {
            const text = declare(param.trim());
            values.set(text, { type: "variable", text });
        }
    const parameters = [...values.keys()];
    const lines = fn[3].trim().split(";").map(s => s.trim());
    if (lines.pop() !== "" || lines.length > 128)
        unsupported("Expected at most 128 terminated statements");
    const ret = lines.pop()?.match(/^return\b(.+)$/s);
    if (!ret)
        return unsupported("Expected a final return value");
    const full = mask(width);
    function lower(n) {
        if (n.type === "variable")
            return values.get(n.text) ?? (bytes.has(n.text)
                ? arbitrary("byte:" + n.text) : unsupported("Uninitialized local or memory read: " + n.text));
        if (n.type === "literal") {
            const match = n.text.match(/^(0|[1-9]\d*|0x[\da-f]+)(?:u?(?:ll|i64)?|(?:ll|i64)u)?$/i);
            if (!match || parseInteger(match[1]) > full)
                return unsupported("Expected a word-sized integer literal");
            return literal(parseInteger(match[1]));
        }
        if (n.type === "call") {
            if (!/^__RO[LR][48]__$/.test(n.name) || n.args.length !== 2 || !n.name.endsWith(width === 32 ? "4__" : "8__"))
                return unsupported("Unsupported call or rotation width");
            const args = n.args.map(lower);
            for (const arg of args)
                length(arg);
            return arbitrary(n.name + ":" + args.map(show).join(":"));
        }
        if (n.type === "unary") {
            const x = lower(n.child);
            const cast = n.op.match(/^uint(8|16|32|64)_t$/);
            if (cast) {
                const bits = Number(cast[1]);
                if (bits > width)
                    return unsupported("Widening casts require an explicit C type model");
                return bits === width ? x : binary("&", x, literal(mask(bits)));
            }
            if (n.op === "+")
                return x;
            if (n.op === "-")
                return binary("-", literal(0n), x);
            if (n.op === "~")
                return { ...n, child: x };
            return unsupported("Unsupported unary operation or signed cast");
        }
        const a = lower(n.left), b = lower(n.right);
        if (n.op === "%" && b.type === "literal" && b.text !== "0") {
            length(a);
            return arbitrary("remainder:" + show(a) + ":" + b.text);
        }
        if (n.op === "==" || n.op === "!=") {
            if (a.type !== "binary" || a.op !== "&" || a.right.type !== "literal" || a.right.text !== "1"
                || b.type !== "literal" || b.text !== "0")
                return unsupported("Only masked single-bit tests against zero are supported");
            return n.op === "==" ? binary("^", a, literal(1n)) : a;
        }
        if (!["+", "-", "*", "&", "|", "^", "<<", ">>"].includes(n.op))
            return unsupported("Unsupported word operation: " + n.op);
        if ((n.op === "<<" || n.op === ">>") && (b.type !== "literal" || parseInteger(b.text) >= BigInt(width)))
            return unsupported("Expected an in-range constant shift");
        return binary(n.op, a, b);
    }
    // Bound the expanded size before printing. Reusing a local can double
    // the represented tree even if the input contains only a few lines.
    const lengths = new Map();
    function length(n, depth = 0) {
        if (depth > 64)
            return unsupported("Local expression is too deep");
        const previous = lengths.get(n);
        if (previous !== undefined)
            return previous;
        const size = n.type === "binary" ? length(n.left, depth + 1) + length(n.right, depth + 1) + 4 + n.op.length :
            n.type === "unary" ? length(n.child, depth + 1) + 3 : n.type === "call" ? Infinity : n.text.length;
        if (size > SYMBOLIC_LIMITS.characters)
            return unsupported("Expanded return word is too long");
        lengths.set(n, size);
        return size;
    }
    function read(text) {
        const word = text.replace(/\(\s*(_BYTE|_WORD|_DWORD|_QWORD|unsigned\s+(?:int|__int8|__int16|__int32|__int64))\s*\)/g, (_, type) => "(uint" + (type === "_BYTE" ? 8 : type === "_WORD" ? 16 : type === "_QWORD" ? 64 :
            Number(type.match(/\d+$/)?.[0] ?? 32)) + "_t)");
        const value = lower(parseWordExpression(word, true));
        length(value);
        return value;
    }
    for (const line of lines) {
        if (wordType.test(line)) {
            declare(line);
            continue;
        }
        const byte = line.match(/^(?:unsigned\s+)?(?:char|__int8|_BYTE)\s+(v\d+)$/);
        if (byte) {
            if (locals.has(byte[1]))
                unsupported("Duplicate local");
            locals.add(byte[1]);
            bytes.add(byte[1]);
            continue;
        }
        const partial = line.match(/^LOBYTE\((\w+)\)\s*=(?!=)\s*(.+)$/s);
        if (partial) {
            const old = values.get(partial[1]);
            if (!old || bytes.has(partial[1]))
                return unsupported("Expected an initialized word for LOBYTE");
            const merged = binary("|", binary("&", old, literal(full ^ 255n)), binary("&", read(partial[2]), literal(255n)));
            length(merged);
            values.set(partial[1], merged);
            continue;
        }
        const assignment = line.match(/^([a-zA-Z_]\w*)\s*=(?!=)\s*(.+)$/s);
        if (!assignment)
            return unsupported("Expected a scalar declaration or assignment");
        const [, name, rhs] = assignment;
        if (globalName.test(name) && /^(0x[0-9a-f]+|[0-9]+)u?$/i.test(rhs)) {
            writes.push(line);
            continue;
        }
        if (!locals.has(name))
            return unsupported("Unknown assignment destination: " + name);
        const value = read(rhs);
        values.set(name, bytes.has(name) ? binary("&", value, literal(255n)) : value);
    }
    const expression = show(read(ret[1]));
    return { expression, functionName: fn[1], parameters, opaqueWords: opaque.size,
        scope: "return_value", excludedWrites: writes,
        assumptions: ["Caller-supplied unsigned word width", "Wrapping operations and logical right shifts", "Unsigned casts mask low bits"] };
}
