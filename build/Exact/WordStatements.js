import { evaluateWord, isStepName, parseWordExpression, show, SYMBOLIC_LIMITS } from "./Expression.js";
import { NumericError, parseInteger } from "./Numeric.js";
import { normalizeWord } from "./WordAlgebra.js";
import { constantDivision } from "./ConstantDivision.js";
import { proveWithDiagram } from "./WordDecision.js";
import { cLiteral } from "./WordInput.js";
const lit = (value) => ({ type: "literal", text: value < 256n ? String(value) : "0x" + value.toString(16) });
const variable = (text) => ({ type: "variable", text });
const bin = (op, left, right) => ({ type: "binary", op, left, right });
const num = (a) => a.type === "literal" ? parseInteger(a.text) : undefined;
const is = (a, op) => a.type === "binary" && a.op === op;
const same = (x, y) => x === y || show(x) === show(y);
const full = (width) => (1n << BigInt(width)) - 1n;
const reject = (s) => { throw new NumericError("UNSUPPORTED", s); };
function size(a, limit = 2048) {
    if (limit <= 0)
        return 1;
    if (a.type === "binary") {
        const left = size(a.left, limit - 1);
        return left + 1 + size(a.right, limit - left - 1);
    }
    if (a.type === "unary")
        return size(a.child, limit - 1) + 1;
    return 1;
}
function names(a, out = new Set()) {
    if (a.type === "variable")
        out.add(a.text);
    if (a.type === "unary")
        names(a.child, out);
    if (a.type === "binary") {
        names(a.left, out);
        names(a.right, out);
    }
    return out;
}
// The three parallel reductions count pairs, nibbles and bytes respectively.
// Byte totals are <=8, so multiplying by the repeated byte 1 sums all four
// into the top byte without a carry. Match the entire helper, never its name.
function populationHelper(body, arg) {
    const lines = body.split(";").map(s => s.trim());
    const decl = lines[0].match(/^uint32_t\s+(\w+)\s*=\s*(.+)$/s);
    if (lines.length !== 4 || lines[3] || !decl || decl[1] === arg || !isStepName(decl[1]))
        return false;
    const second = lines[1].match(/^(\w+)\s*=\s*(.+)$/s);
    const last = lines[2].match(/^return\s+(.+)$/s);
    if (!second || second[1] !== decl[1] || !last)
        return false;
    const t = decl[1];
    const expected = [`${arg} - ((${arg} >> 1) & 0x55555555U)`,
        `(${t} & 0x33333333U) + ((${t} >> 2) & 0x33333333U)`,
        `(((${t} + (${t} >> 4)) & 0x0f0f0f0fU) * 0x01010101U) >> 24`];
    return [decl[2], second[2], last[1]].every((s, i) => same(parseWordExpression(s, true), parseWordExpression(expected[i], true)));
}
// All temporaries are immutable expressions after substitution. A reassignment
// reads the old binding and commits the new one only after type checking.
export function simplifyStatements(source, width, budget) {
    if (/\\|\+\+|--|>>>|\*\*/.test(source))
        reject("Expected side-effect-free unsigned C statements");
    let code = source.replace(/^\s*#\s*include\s*<stdint\.h>[ \t]*[\r\n]+/, "").trim();
    let helper;
    const header = /^(?:static\s+)?(?:inline\s+)?uint(32|64)_t\s+([A-Za-z_]\w*)\s*\(([^()]*)\)\s*\{([^{}]*)\}/;
    const first = code.match(header);
    if (first && first[0].length < code.length) {
        const param = first[3].trim().match(/^uint32_t\s+([A-Za-z_]\w*)$/);
        if (!param || first[1] !== "32" || !populationHelper(first[4], param[1]))
            reject("Only the supported 32-bit parallel population-count helper may precede the function");
        helper = first[2];
        code = code.slice(first[0].length).trim();
    }
    const fn = code.match(header);
    if (!fn || fn[0] !== code || Number(fn[1]) !== width || fn[2] === helper)
        return reject("Expected one unsigned function matching the return width");
    const parameters = new Map();
    const valid = (s) => isStepName(s) && !/^(?:u?int(?:32|64)_t|return|_bm\w*)$/.test(s) && s !== helper;
    for (const decl of fn[3].trim() === "void" ? [] : fn[3].split(",")) {
        const m = decl.trim().match(/^uint(32|64)_t\s+([A-Za-z_]\w*)$/);
        if (!m || !valid(m[2]) || parameters.has(m[2]) || Number(m[1]) > width)
            return reject("Expected distinct unsigned parameters no wider than the return type");
        parameters.set(m[2], Number(m[1]));
    }
    const lines = fn[4].trim().split(";").map(s => s.trim());
    if (lines.pop() !== "" || lines.length > 128)
        reject("Expected at most 128 terminated statements");
    const ret = lines.pop()?.match(/^return\s*\b(.+)$/s);
    if (!ret)
        return reject("Expected one final return");
    const assignments = [];
    for (const line of lines) {
        const declaration = line.match(/^uint(32|64)_t\s+(.+)$/s);
        const parts = declaration ? declaration[2].split(",") : [line];
        for (const part of parts) {
            const m = part.trim().match(/^([a-zA-Z_]\w*)\s*=\s*(.+)$/s);
            if (!m || !valid(m[1]) || assignments.length >= 128)
                return reject("Expected an initialized unsigned local or reassignment");
            assignments.push({ name: m[1], type: declaration ? Number(declaration[1]) : undefined, rhs: parseWordExpression(m[2], true) });
        }
    }
    const result = parseWordExpression(ret[1], true);
    const before = assignments.reduce((count, s) => count + size(s.rhs), size(result));
    let checked = 0, work = 0, diagrams = 0;
    const rules = new Set(["word_algebra"]);
    const scope = new Map();
    for (const [name, w] of parameters)
        scope.set(name, { node: variable(name), width: w });
    const opaque = new Map();
    function symbol(key) {
        if (!opaque.has(key))
            opaque.set(key, variable("_bm" + opaque.size));
        return opaque.get(key);
    }
    function normalize(n, w) {
        const count = size(n);
        if (count > 2048 || (work += count) > 32000)
            reject("Expanded C statement budget exceeded");
        if (count < 3)
            return n;
        const reduced = normalizeWord(n, w, Math.min(256, budget - checked), false);
        checked += reduced.checked;
        return reduced.ast;
    }
    function equal(x, y, w) {
        if (same(x, y))
            return true;
        if (++diagrams > 12 || size(x) + size(y) > 128)
            return false;
        const proof = proveWithDiagram(x, y, [...names(x, names(y))], { width: w, signed: false });
        if (proof.verified)
            rules.add("bdd");
        return proof.verified;
    }
    // Treat population counts as independent words except for exact
    // complement, permutation and inclusion-exclusion identities.
    function population(n) {
        rules.add("population_count");
        if (n.type === "unary" && n.op === "~")
            return bin("-", lit(32n), population(n.child));
        if (is(n, "|")) {
            const l = n.left, r = n.right;
            if (is(l, "<<") && is(r, ">>") && num(l.right) !== undefined && num(r.right) !== undefined && same(l.left, r.left) &&
                num(l.right) + num(r.right) === 32n)
                return population(l.left);
            return bin("-", bin("+", population(l), population(r)), population(bin("&", l, r)));
        }
        return symbol("pop:" + show(n));
    }
    // Exact high-multiply quotients already have a full-range proof in
    // constantDivision. A remainder is confined to [0,d) even after wrap.
    const quotients = new Map();
    const residues = new Map();
    function quotient(n) {
        if (!is(n, ">>") || !is(n.left, "*"))
            return;
        const shift = num(n.right), magic = num(n.left.right), x = n.left.left;
        if (shift === undefined || shift < 32n || magic === undefined || magic > full(32) ||
            x.type !== "unary" || x.op !== "uint64_t")
            return;
        const proof = constantDivision(String(magic), 32, Number(shift) - 32, "unsigned_mulhi");
        if (!proof.valid || !("divisor" in proof) || !proof.divisor)
            return;
        const divisor = BigInt(proof.divisor.decimal);
        const q = symbol("div:" + divisor + ":" + show(x.child));
        quotients.set(q, { value: x.child, divisor });
        rules.add("constant_division");
        return q;
    }
    function finite(n, mod) {
        const free = [...names(n)];
        if (free.length !== 1)
            return;
        const range = residues.get(free[0]);
        if (!range || range.divisor > BigInt(Math.min(256, budget - checked)))
            return;
        let first;
        for (let i = 0n; i < range.divisor; i++) {
            checked++;
            const v = evaluateWord(n, 32, false, { [free[0]]: String(i) }).value;
            const value = mod ? v % mod : v;
            if (first !== undefined && first !== value)
                return;
            first = value;
        }
        rules.add("finite_remainders");
        return lit(first);
    }
    function remainder(n) {
        if (!is(n, "-") || !is(n.right, "*"))
            return;
        const q = quotients.get(n.right.right);
        if (!q || num(n.right.left) !== q.divisor || !same(q.value, n.left))
            return;
        const exact = finite(n.left, q.divisor);
        if (exact)
            return exact;
        const r = symbol("rem:" + q.divisor + ":" + show(n.left));
        if (r.type === "variable")
            residues.set(r.text, q);
        return r;
    }
    // Only complementary counts masked to the word size are accepted.
    const rotations = new Map();
    function rotate(n, w) {
        if (!is(n, "|"))
            return;
        const a = n.left, b = n.right;
        if (a.type !== "binary" || b.type !== "binary" ||
            !((a.op === "<<" && b.op === ">>") || (a.op === ">>" && b.op === "<<")) ||
            !same(a.left, b.left) || num(a.right) !== undefined)
            return;
        const mask = BigInt(w - 1);
        const expected = bin("&", bin("-", lit(BigInt(w)), a.right), lit(mask));
        if (!equal(b.right, expected, w))
            return;
        const left = a.op === "<<";
        const inverse = (v) => {
            const prior = rotations.get(v);
            return prior && prior.left !== left && prior.width === w && equal(a.right, prior.count, w) ? prior.value : undefined;
        };
        const direct = inverse(a.left);
        if (direct)
            return direct;
        if (is(a.left, "^")) {
            const x = inverse(a.left.left), y = inverse(a.left.right);
            if (x && y)
                return bin("^", x, y);
        }
        const key = symbol("rotate:" + w + ":" + show(n));
        rotations.set(key, { value: a.left, count: a.right, left, width: w });
        rules.add("variable_rotation");
        return key;
    }
    // A whole-word selector is either all zeros or all ones. Prove both
    // possible outputs instead of constructing a diagram for the product.
    const flags = new Set();
    function convert(v, w) {
        if (w === v.width || v.node.type === "literal")
            return { node: litIfNeeded(v.node, w), width: w };
        if (w === 64)
            return { node: { type: "unary", op: "uint64_t", child: v.node }, width: 64 };
        const n = v.node;
        const q = quotient(n);
        if (q)
            return { node: q, width: 32 };
        if (is(n, ">>") && num(n.right) === 63n) {
            const flag = symbol("flag:" + show(n));
            if (flag.type === "variable")
                flags.add(flag.text);
            return { node: flag, width: 32 };
        }
        return reject("Unsupported narrowing of a wide intermediate");
    }
    function litIfNeeded(n, w) {
        return n.type === "literal" ? lit(parseInteger(n.text) & full(w)) : n;
    }
    function small(n) {
        if (n.type === "literal")
            return parseInteger(n.text);
        if (is(n, "&") && num(n.right) !== undefined)
            return num(n.right);
        if (is(n, ">>") && num(n.right) !== undefined)
            return full(32) >> num(n.right);
        return full(32);
    }
    // Widen an unsigned 32-bit sum only if its upper bound fits. Decompose
    // the low portion as x - ((x >> k) << k) so common products can cancel.
    const upper = new Map();
    function high(n) {
        const key = symbol("high:" + show(n));
        if (key.type === "variable")
            upper.set(key.text, n);
        return key;
    }
    function lift(n) {
        if (is(n, "+") && small(n.left) + small(n.right) <= full(32))
            return bin("+", lift(n.left), lift(n.right));
        if (is(n, "&") && n.left.type === "variable" && num(n.right) !== undefined) {
            const mask = num(n.right);
            if (mask > 0n && !(mask & (mask + 1n))) {
                rules.add("widened_parts");
                const bits = lit(BigInt(mask.toString(2).length));
                return bin("-", n.left, bin("<<", high(bin(">>", n.left, bits)), bits));
            }
        }
        if (is(n, ">>") && n.left.type === "variable" && num(n.right) !== undefined)
            return high(n);
        if (is(n, "&") && n.left.type === "variable" && num(n.right) !== undefined)
            return n;
        if (n.type === "variable" || n.type === "literal")
            return n;
        return reject("Cannot prove that widening this intermediate preserves its value");
    }
    function wide(n) {
        if (n.type === "unary" && n.op === "uint64_t")
            return lift(n.child);
        if (n.type === "binary")
            return bin(n.op, wide(n.left), wide(n.right));
        if (n.type === "unary")
            return { ...n, child: wide(n.child) };
        return n;
    }
    function simplify(n, w) {
        if (size(n) > 2048)
            return reject("Local expression too large");
        if (n.type === "unary" && n.op === "~" && num(n.child) !== undefined)
            return lit(full(w) ^ num(n.child));
        if (n.type !== "binary")
            return n;
        const { op, left: a, right: b } = n;
        const x = num(a), y = num(b);
        if (op === "^" || op === "-") {
            if (same(a, b))
                return lit(0n);
            if (a.type === "binary" && a.op === (op === "^" ? "^" : "+") && same(a.right, b))
                return a.left;
        }
        if (op === "+" && is(a, "-") && same(a.right, b))
            return a.left;
        if (op === "*" && (x === 0n || y === 0n))
            return lit(0n);
        if (op === "&" && y === full(w))
            return a;
        if (op === "&" && y !== undefined && a.type === "binary") {
            if (["+", "-", "^", "|"].includes(a.op) && is(a.right, "<<") && num(a.right.right) !== undefined &&
                y < (1n << num(a.right.right)))
                return simplify(bin("&", a.left, b), w);
            if (a.op === "&" && num(a.right) !== undefined && !(num(a.right) & ~y))
                return a;
        }
        if ((op === "+" || op === "|") && y !== undefined && is(a, "&") && num(a.right) !== undefined) {
            const mask = num(a.right);
            if (op === "|" || !(mask & y))
                return bin("|", simplify(bin("&", a.left, lit(mask | y)), w), b);
        }
        if (op === "-" && is(a, "|") && is(b, "&") && same(a.left, b.left) && same(a.right, b.right))
            return bin("^", a.left, a.right);
        if (op === "*" && x !== undefined) {
            const q = quotients.get(b);
            if (q && x === q.divisor && is(q.value, "-") && q.value.right.type === "variable") {
                const r = residues.get(q.value.right.text);
                if (r && r.divisor === x && same(q.value.left, r.value))
                    return q.value;
            }
        }
        if (op === "|" && w === 32) {
            const rotated = rotate(n, w);
            if (rotated)
                return rotated;
        }
        if (w === 32) {
            const rem = remainder(n);
            if (rem)
                return rem;
        }
        if (op === "^" && a.type === "binary" && a.op === "^" && num(a.right) !== undefined && y !== undefined)
            return bin("^", a.left, lit(num(a.right) ^ y));
        if (op === "+" && a.type === "binary" && b.type === "binary" && a.op === "^" && is(b, "<<") &&
            num(b.right) === 1n && is(b.left, "&") && same(a.left, b.left.left) && same(a.right, b.left.right))
            return bin("+", a.left, a.right);
        if ((op === "|" || op === "+") && is(a, ">>") && is(b, "<<"))
            return bin(op, b, a);
        if (op === "*" && is(a, "-") && num(a.left) === 0n && y !== undefined)
            return bin("*", a.right, lit(BigInt.asUintN(w, -y)));
        if (op === "+" && is(a, "*") && a.left.type === "unary" && a.left.op === "~" && num(a.right) !== undefined && y !== undefined) {
            const k = num(a.right);
            return bin("+", bin("*", a.left.child, lit(BigInt.asUintN(w, -k))), lit(BigInt.asUintN(w, y - k)));
        }
        return n;
    }
    function read(a) {
        if (a.type === "variable")
            return scope.get(a.text) ?? reject("Undeclared or uninitialized local");
        if (a.type === "literal")
            return cLiteral(a.text);
        if (a.type === "call") {
            if (!helper || a.name !== helper || a.args.length !== 1)
                return reject("Unsupported C call");
            const arg = convert(read(a.args[0]), 32);
            validate(arg.node);
            return { node: population(arg.node), width: 32 };
        }
        if (a.type === "unary") {
            const v = read(a.child);
            if (a.op === "uint32_t" || a.op === "uint64_t")
                return convert(v, a.op === "uint32_t" ? 32 : 64);
            if (a.op !== "~" || v.signed)
                return reject("Use unsigned casts and bitwise complement in local statements");
            return { node: simplify({ ...a, child: v.node }, v.width), width: v.width };
        }
        const l = read(a.left), r = read(a.right);
        const shift = a.op === "<<" || a.op === ">>";
        if (shift) {
            const k = num(r.node);
            if (l.signed || (k === undefined ? !(l.width === 32 && is(r.node, "&") && num(r.node.right) === 31n) : k >= BigInt(l.width)))
                return reject("Only in-range shifts and masked uint32_t rotations are supported");
            return { node: bin(a.op, l.node, r.node), width: l.width };
        }
        if (!["+", "-", "*", "&", "^", "|"].includes(a.op))
            return reject("Unsupported local operator");
        const w = l.width === 64 || r.width === 64 ? 64 : 32;
        if (l.width === r.width ? l.signed && r.signed : (l.width === 64 ? l.signed : r.signed))
            return reject("Signed local arithmetic is unsupported");
        const node = bin(a.op, convert(l, w).node, convert(r, w).node);
        return { node: simplify(node, w), width: w };
    }
    function validate(n) {
        if (n.type === "binary") {
            if (["<<", ">>"].includes(n.op) && num(n.right) === undefined)
                reject("Unpaired variable shift");
            validate(n.left);
            validate(n.right);
        }
        if (n.type === "unary") {
            if (n.op !== "~")
                reject("Unresolved local cast");
            validate(n.child);
        }
    }
    for (const { name, type, rhs } of assignments) {
        const old = scope.get(name);
        if (type ? old : !old)
            reject("Duplicate declaration or assignment to an undeclared name");
        const w = type ?? old.width;
        const value = convert(read(rhs), w);
        let n = value.node;
        if (size(n) > 2048)
            reject("Expanded local expression too large");
        if (w === 32 && n.type === "binary") {
            validate(n);
            const constant = finite(n);
            if (constant)
                n = constant;
            else if (size(n) <= 128) {
                const compact = normalize(n, w);
                if (size(compact) < size(n))
                    n = compact;
                if (size(n) >= 5 && names(n).size === 1) {
                    const [only] = names(n);
                    if (equal(n, variable(only), w))
                        n = variable(only);
                }
            }
        }
        scope.set(name, { node: n, width: w });
    }
    const output = convert(read(result), width);
    if (size(output.node) > 2048)
        reject("Expanded return expression too large");
    const raw = width === 64 ? wide(output.node) : output.node;
    validate(raw);
    const present = [...names(raw)].filter(key => flags.has(key));
    if (present.length > 3)
        reject("Too many independent selectors");
    function branch(a, bits) {
        if (a.type === "variable") {
            const i = present.indexOf(a.text);
            return i < 0 ? a : lit(BigInt((bits >> i) & 1));
        }
        if (a.type === "binary")
            return bin(a.op, branch(a.left, bits), branch(a.right, bits));
        if (a.type === "unary")
            return { ...a, child: branch(a.child, bits) };
        return a;
    }
    const normalized = (width === 32 ? finite(raw) : undefined) ?? normalize(branch(raw, 0), width);
    for (let i = 1; i < (1 << present.length); i++) {
        if (!equal(normalized, normalize(branch(raw, i), width), width))
            reject("Result still depends on a wide selector");
        rules.add("selector_cases");
    }
    function restore(a) {
        if (a.type === "variable")
            return upper.get(a.text) ?? a;
        if (a.type === "binary")
            return bin(a.op, restore(a.left), restore(a.right));
        if (a.type === "unary")
            return { ...a, child: restore(a.child) };
        return a;
    }
    const final = restore(normalized);
    const remaining = [...names(final)];
    if (remaining.some(name => !parameters.has(name)))
        reject("Could not eliminate an intermediate outside the word grammar");
    const expression = show(final);
    if (expression.length > SYMBOLIC_LIMITS.characters)
        reject("Expanded result too long");
    parseWordExpression(expression);
    const cExpression = expression.replace(/\b(?:0x[0-9a-f]+|[0-9]+|[a-zA-Z_]\w*)\b/gi, token => {
        const param = parameters.get(token);
        if (param)
            return param === width ? token : `((uint${width}_t)${token})`;
        return token + (width === 64 ? "ULL" : "U");
    });
    return { status: "verified", verified: true, changed: true, verification: "native", verificationMethod: "c_statements",
        cExpression,
        method: "c_statements", expression, functionName: fn[2], parameters: [...parameters.keys()],
        parameterWidths: Object.fromEntries(parameters), variables: [...parameters.keys()],
        eliminatedVariables: [...parameters.keys()].filter(name => !remaining.includes(name)),
        before: { nodes: before }, after: { nodes: size(final) }, statements: assignments.length,
        rules: [...rules], checked };
}
