import { isStepName, parseWordExpression, show, SYMBOLIC_LIMITS } from "./Expression.js";
import { NumericError, parseInteger } from "./Numeric.js";
// Hex-Rays often prints __int64 for a write to EAX. The caller supplies
// the observed word width. Only the low return word is in scope.
function unsupported(message) { throw new NumericError("UNSUPPORTED", message); }
const wordType = /^(?:unsigned\s+)?(int|__int32|__int64|_DWORD|_QWORD|uint32_t|uint64_t)\s+([a-zA-Z_]\w*)$/;
const globalName = /^(?:byte|word|dword|qword)_[\da-f]+$/i;
const literal = (n) => ({ type: "literal", text: n < 256n ? String(n) : "0x" + n.toString(16) });
const binary = (op, left, right) => ({ type: "binary", op, left, right });
const mask = (bits) => (1n << BigInt(bits)) - 1n;
const partName = /^(?:(LO|HI)(BYTE|WORD|DWORD)|(BYTE|WORD|DWORD)(\d+))$/;
function part(name, bits, endian) {
    const match = partName.exec(name);
    if (!match)
        return unsupported("Unknown partial-word helper: " + name);
    const kind = match[2] ?? match[3];
    const size = kind === "BYTE" ? 8 : kind === "WORD" ? 16 : 32;
    if (size > bits)
        return unsupported("Part is wider than its storage");
    if (!match[1] && !endian)
        return unsupported(name + " requires explicit endianness (memory order)");
    const index = Number(match[4] ?? 0);
    if (!Number.isSafeInteger(index) || index >= bits / size)
        return unsupported("Part index outside the object");
    const high = match[1] ? match[1] === "HI" : endian === "big";
    return { size, shift: BigInt(high ? bits - size * (index + 1) : size * index) };
}
export function hexRaysReturn(source, width, endianness) {
    const clean = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, " ");
    if (/\\|\+\+|--|>>>|\*\*/.test(clean))
        unsupported("Expected a straight-line word function");
    const fn = clean.match(/^\s*(?:unsigned\s+)?(?:int|__int32|__int64|_DWORD|_QWORD|uint32_t|uint64_t)\s+(?:(?:__fastcall|__cdecl|__stdcall|__usercall|__userpurge)\s+)?([a-zA-Z_]\w*)(?:@<(\w+)>)?\s*\(([^()]*)\)\s*\{([^{}]*)\}\s*$/);
    if (!fn)
        return unsupported("Expected a Hex-Rays integer function with one return");
    const declaredReturnWidth = /^(?:unsigned\s+)?(?:__int64|_QWORD|uint64_t)\b/.test(clean.trim()) ? 64 : 32;
    if (width === 64 && declaredReturnWidth === 32)
        return unsupported("A 32-bit return cannot establish the high half of a 64-bit word");
    function register(name) {
        const r = name.toLowerCase();
        const size = /^(?:e[abcd]x|e[sd]i|e[bs]p|r(?:[89]|1[0-5])d|w(?:[12]?\d|30))$/.test(r) ? 32 :
            /^(?:r[abcd]x|r[sd]i|r[bs]p|r(?:[89]|1[0-5])|x(?:[12]?\d|30))$/.test(r) ? 64 : undefined;
        if (size !== width)
            unsupported("Register annotation " + name + " does not confirm the selected word width");
        return r;
    }
    const returnRegister = fn[2] && register(fn[2]);
    const parameterRegisters = Object.create(null);
    const locals = new Set(), values = new Map();
    const narrow = new Map();
    const ambiguousBytes = new Set();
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
        const bits = m[1] === "__int64" || m[1] === "_QWORD" || m[1] === "uint64_t" ? 64 : 32;
        if (bits !== width)
            unsupported("Confirm the width of every parameter and local before using hexrays");
        locals.add(m[2]);
        return m[2];
    }
    if (fn[3].trim() && fn[3].trim() !== "void")
        for (const param of fn[3].split(",")) {
            const location = param.trim().match(/@<(\w+)>$/);
            const text = declare(location ? param.trim().slice(0, location.index) : param);
            if (location) {
                const r = register(location[1]);
                if (Object.values(parameterRegisters).includes(r))
                    unsupported("Two parameters claim the same register");
                parameterRegisters[text] = r;
            }
            values.set(text, { type: "variable", text });
        }
    const parameters = [...values.keys()];
    const lines = fn[4].trim().split(";").map(s => s.trim());
    if (lines.pop() !== "" || lines.length > 128)
        unsupported("Expected at most 128 terminated statements");
    const ret = lines.pop()?.match(/^return\b(.+)$/s);
    if (!ret)
        return unsupported("Expected a final return value");
    const full = mask(width);
    function truncate(x, bits) {
        return bits === width ? x : binary("&", x, literal(mask(bits)));
    }
    function storage(arg) {
        if (arg.type !== "variable" || !locals.has(arg.text))
            return unsupported("Part access requires a declared scalar with a known width");
        return narrow.get(arg.text) ?? width;
    }
    function lower(n) {
        if (n.type === "variable")
            return values.get(n.text) ?? (narrow.has(n.text)
                ? arbitrary("byte:" + n.text) : unsupported("Uninitialized local or memory read: " + n.text));
        if (n.type === "literal") {
            const match = n.text.match(/^(0|[1-9]\d*|0x[\da-f]+)(?:u?(?:ll|i64)?|(?:ll|i64)u)?$/i);
            if (!match || parseInteger(match[1]) > full)
                return unsupported("Expected a word-sized integer literal");
            return literal(parseInteger(match[1]));
        }
        if (n.type === "call") {
            if (locals.has(n.name))
                return unsupported("Local name conflicts with a helper");
            if (partName.test(n.name) && n.args.length === 1) {
                const { size, shift } = part(n.name, storage(n.args[0]), endianness);
                const x = lower(n.args[0]);
                return truncate(shift ? binary(">>", x, literal(shift)) : x, size);
            }
            const pair = n.name.match(/^__PAIR(16|32|64)__$/);
            if (pair && n.args.length === 2 && Number(pair[1]) <= width) {
                const half = Number(pair[1]) / 2;
                const [hi, lo] = n.args.map(arg => truncate(lower(arg), half));
                return binary("|", binary("<<", hi, literal(BigInt(half))), lo);
            }
            const rotate = n.name.match(/^__RO([LR])([1248])__$/);
            if (!rotate || n.args.length !== 2 || Number(rotate[2]) * 8 > width)
                return unsupported("Unsupported call or rotation width");
            const args = n.args.map(lower);
            for (const arg of args)
                length(arg);
            if (args[1].type === "literal") {
                const bits = Number(rotate[2]) * 8;
                const count = parseInteger(args[1].text) % BigInt(bits);
                const x = truncate(args[0], bits);
                if (!count)
                    return x;
                const left = rotate[1] === "L" ? count : BigInt(bits) - count;
                const result = truncate(binary("|", binary("<<", x, literal(left)), binary(">>", x, literal(BigInt(bits) - left))), bits);
                length(result);
                return result;
            }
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
    let statement = 0;
    function read(text) {
        const word = text.replace(/\(\s*(_BYTE|_WORD|_DWORD|_QWORD|unsigned\s+(?:int|__int8|__int16|__int32|__int64))\s*\)/g, (_, type) => "(uint" + (type === "_BYTE" ? 8 : type === "_WORD" ? 16 : type === "_QWORD" ? 64 :
            Number(type.match(/\d+$/)?.[0] ?? 32)) + "_t)");
        try {
            const value = lower(parseWordExpression(word, true));
            length(value);
            return value;
        }
        catch (error) {
            if (error instanceof NumericError && error.code === "UNSUPPORTED")
                unsupported("Statement " + statement + ": " + error.message);
            throw error;
        }
    }
    for (const line of lines) {
        statement++;
        if (wordType.test(line)) {
            declare(line);
            continue;
        }
        const small = line.match(/^(unsigned\s+(?:char|short|__int8|__int16)|_BYTE|_WORD|uint8_t|uint16_t|char|__int8)\s+([a-zA-Z_]\w*)$/);
        if (small) {
            const [, type, name] = small;
            if (!isStepName(name) || locals.has(name) || globalName.test(name) || name.startsWith("_opaque"))
                unsupported("Expected a distinct local name");
            locals.add(name);
            narrow.set(name, /short|16|WORD/.test(type) ? 16 : 8);
            if (type === "char" || type === "__int8")
                ambiguousBytes.add(name);
            continue;
        }
        const partial = line.match(/^(\w+)\s*\(\s*(\w+)\s*\)\s*=(?!=)\s*(.+)$/s);
        if (partial) {
            const [, helper, name, rhs] = partial;
            const old = values.get(name);
            if (!old || locals.has(helper))
                return unsupported("Expected an initialized object for a partial write");
            if (ambiguousBytes.has(name))
                unsupported("Partial destination needs an unsigned storage type");
            const { size, shift } = part(helper, narrow.get(name) ?? width, endianness);
            const insert = truncate(read(rhs), size);
            const merged = binary("|", binary("&", old, literal(full ^ (mask(size) << shift))), shift ? binary("<<", insert, literal(shift)) : insert);
            length(merged);
            values.set(name, merged);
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
        const value = truncate(read(rhs), narrow.get(name) ?? width);
        // Do not silently zero-extend a plain char. Keep its low byte
        // exact, but require any dependence on its promoted high bits to vanish.
        if (ambiguousBytes.has(name)) {
            const high = binary("&", arbitrary("promotion:" + statement), literal(full ^ 255n));
            values.set(name, binary("|", value, high));
        }
        else
            values.set(name, value);
    }
    statement++;
    const expression = show(read(ret[1]));
    return { expression, functionName: fn[1], parameters, opaqueWords: opaque.size, declaredReturnWidth,
        ...(returnRegister ? { returnRegister } : {}),
        ...(Object.keys(parameterRegisters).length ? { parameterRegisters } : {}),
        ...(endianness ? { endianness } : {}),
        ...(narrow.size ? { localWidths: Object.fromEntries(narrow) } : {}),
        scope: "return_value", excludedWrites: writes,
        assumptions: ["Caller-supplied unsigned word width", "Wrapping operations and logical right shifts", "Unsigned casts mask low bits"] };
}
