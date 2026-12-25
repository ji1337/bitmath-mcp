import { evaluateWord, show } from "./Expression.js";
import { parseInteger } from "./Numeric.js";
import { simpleWord } from "./WordDecision.js";
const literal = (n) => ({ type: "literal", text: n > 255n ? "0x" + n.toString(16) : String(n) });
const binary = (op, left, right) => ({ type: "binary", op, left, right });
const numberOf = (a) => a.type === "literal" ? parseInteger(a.text) : undefined;
const logic = (op) => op === "&" || op === "|" || op === "^";
function cost(a) {
    if (a.type === "binary")
        return 1 + cost(a.left) + cost(a.right);
    if (a.type === "unary")
        return 1 + cost(a.child);
    return 1;
}
const limit = Symbol("expansion limit");
// A proved replacement of a word is valid in every parent operation. Give
// large siblings separate expansion budgets and reuse identical subtrees.
export function normalizeWord(root, width, caseBudget, native = false) {
    const cache = new Map();
    const sizes = new WeakMap();
    function size(n) {
        const hit = sizes.get(n);
        if (hit)
            return hit;
        const count = n.type === "binary" ? 1 + size(n.left) + size(n.right) : n.type === "unary" ? 1 + size(n.child) : 1;
        sizes.set(n, count);
        return count;
    }
    let checked = 0, blocks = 0, limited = false, projections = 0, attempts = 0;
    const maxBlocks = Math.min(48, 2 * Math.ceil(size(root) / 64) + (native ? 5 : 1));
    function project(n, available) {
        if (!native || width > 128 || attempts >= 10 || size(n) < 5 || size(n) > 128)
            return n;
        const names = new Set();
        function collect(a) {
            if (a.type === "variable")
                names.add(a.text);
            if (a.type === "unary")
                collect(a.child);
            if (a.type === "binary") {
                collect(a.left);
                collect(a.right);
            }
        }
        collect(n);
        if (names.size > 6)
            return n;
        // Quickly reject blocks that cannot be a variable or a constant.
        // These probes never establish equality. Only the diagram can do so.
        if (available >= 2 && names.size) {
            const input = Object.fromEntries([...names].map(name => [name, "0"]));
            const zero = evaluateWord(n, width, false, input).value;
            let probe = 2n;
            for (const name of names)
                input[name] = String(BigInt.asUintN(width, probe++));
            const sample = evaluateWord(n, width, false, input).value;
            checked += 2;
            if (zero !== sample && (zero !== 0n || !Object.values(input).includes(String(sample))))
                return n;
        }
        attempts++;
        const simpler = simpleWord(n, width, [...names]);
        if (simpler)
            projections++;
        return simpler ?? n;
    }
    function visit(node, allowance, slots) {
        if (size(node) <= 1)
            return node;
        const key = show(node);
        const hit = cache.get(key);
        if (hit)
            return hit;
        const start = checked;
        let input = node;
        // Reserve a slot for every parent. Pass unused assignments from
        // the left child to the right, then to the recombined expression.
        if (node.type === "binary" && slots >= 3 && (size(node) > 256 ||
            (native && node === root && node.op === "-") ||
            (native && node.op === "*" && node.left.type !== "literal" && node.right.type !== "literal"))) {
            const share = size(node.left) / (size(node) - 1);
            const leftSlots = 1 + Math.round((slots - 3) * share);
            const left = visit(node.left, Math.floor(allowance * share), leftSlots);
            const right = visit(node.right, allowance - (checked - start), slots - 1 - leftSlots);
            input = { ...node, left, right };
        }
        blocks++;
        const result = normalizeBlock(input, width, allowance - (checked - start), cache);
        checked += result.checked;
        limited ||= result.limited;
        const best = project(result.ast, allowance - (checked - start));
        cache.set(key, best);
        return best;
    }
    const ast = visit(root, caseBudget, maxBlocks);
    return { ast, checked, limited, blocks, projections };
}
function normalizeBlock(root, width, caseBudget, cache) {
    const full = (1n << BigInt(width)) - 1n;
    const atoms = new Map();
    let fuel = 100_000, checked = 0, limited = false;
    const atom = (a) => {
        const key = show(a);
        atoms.set(key, a);
        return new Map([[key, 1n]]);
    };
    const constant = (n) => new Map(n & full ? [["", n & full]] : []);
    function put(p, key, c) {
        if (--fuel < 0 || key.length > 4096)
            throw limit;
        const value = ((p.get(key) ?? 0n) + c) & full;
        if (value)
            p.set(key, value);
        else
            p.delete(key);
        if (p.size > 128)
            throw limit;
    }
    function add(a, b, scale = 1n) {
        const p = new Map(a);
        for (const [key, c] of b)
            put(p, key, c * scale);
        return p;
    }
    // The separators cannot occur in any token in the expression grammar.
    function product(a, b, boolean = false) {
        const p = new Map();
        for (const [x, c] of a)
            for (const [y, d] of b) {
                const factors = [x, y].filter(Boolean).join(":").split(":").sort();
                const key = boolean ? [...new Set(factors)].join(":") : factors.join(":");
                put(p, key, c * d);
            }
        return p;
    }
    function bits(a) {
        if (a.type === "unary" && a.op === "~")
            return add(constant(1n), bits(a.child), -1n);
        if (a.type !== "binary" || !logic(a.op) || rotation(a))
            return atom(a);
        // Eight distinct XOR operands expand to 255 intersections. Preserve
        // long chains as a word so the enclosing XOR can still cancel them.
        if (a.op === "^" && xorTerms(a) > 7)
            return atom(a);
        const x = bits(a.left), y = bits(a.right), both = product(x, y, true);
        if (a.op === "&")
            return both;
        return add(add(x, y), both, a.op === "|" ? -1n : -2n);
    }
    function xorTerms(a) {
        if (a.type !== "binary" || a.op !== "^" || rotation(a))
            return 1;
        return xorTerms(a.left) + xorTerms(a.right);
    }
    function arithmetic(a) {
        if (a.type === "literal")
            return constant(parseInteger(a.text));
        if (a.type === "unary") {
            const child = arithmetic(a.child);
            return a.op === "+" ? child : add(constant(a.op === "~" ? full : 0n), child, -1n);
        }
        if (a.type !== "binary")
            return atom(a);
        if (a.op === "+" || a.op === "-")
            return add(arithmetic(a.left), arithmetic(a.right), a.op === "+" ? 1n : -1n);
        if (a.op === "*")
            return product(arithmetic(a.left), arithmetic(a.right));
        if (a.op === "<<") {
            const n = numberOf(a.right);
            return n >= BigInt(width) ? constant(0n) : product(arithmetic(a.left), constant(1n << n));
        }
        if (!logic(a.op))
            return atom(a);
        const p = new Map();
        for (const [key, coefficient] of bits(a)) {
            if (!key) {
                put(p, "", -coefficient);
                continue;
            }
            const factors = [];
            let mask = full;
            for (const part of key.split(":")) {
                const f = atoms.get(part);
                if (f.type === "literal")
                    mask &= parseInteger(f.text);
                else
                    factors.push(f);
            }
            if (!mask)
                continue;
            if (!factors.length) {
                put(p, "", coefficient * mask);
                continue;
            }
            const word = factors.reduce((x, y) => binary("&", x, y));
            // Use the same basis for complementary masks even in products:
            // (t & ~m) = t - (t & m). Keep the mask with its high bit clear.
            const complement = mask > (full ^ mask) && mask !== full;
            if (complement) {
                atoms.set(show(word), word);
                put(p, show(word), coefficient);
                mask ^= full;
            }
            const term = mask === full ? word : binary("&", word, literal(mask));
            const name = show(term);
            atoms.set(name, term);
            put(p, name, complement ? -coefficient : coefficient);
        }
        return p;
    }
    function compact(p, original) {
        // A scale divisible by 2^k moves a logical right shift into the
        // coefficient. Clear the discarded bits before combining like terms.
        for (const key of [...p.keys()]) {
            const c = p.get(key);
            if (!c)
                continue;
            const shift = atoms.get(key);
            if (shift?.type !== "binary" || ![">>", ">>>"].includes(shift.op))
                continue;
            const k = numberOf(shift.right);
            if (!k || k >= BigInt(width) || (c & ((1n << k) - 1n)))
                continue;
            const m = masked(shift.left);
            const keep = (m?.mask ?? full) & (full << k);
            const factor = BigInt.asIntN(width, c) >> k;
            p.delete(key);
            if (keep) {
                const value = binary("&", m?.value ?? shift.left, literal(keep));
                for (const [name, weight] of arithmetic(value))
                    put(p, name, weight * factor);
            }
        }
        // A signed field contributes its magnitude bits minus its sign bit.
        // (x & m) - 2*(x & sign) = (x & (m ^ sign)) - (x & sign).
        for (const [key, c] of p) {
            if (c !== full - 1n || !c)
                continue;
            const term = atoms.get(key);
            const bit = term && masked(term);
            if (!bit || !bit.mask || (bit.mask & (bit.mask - 1n)))
                continue;
            const field = binary("&", bit.value, literal(2n * bit.mask - 1n));
            const name = show(field);
            if (p.get(name) !== 1n)
                continue;
            p.delete(name);
            p.delete(key);
            const magnitude = binary("&", bit.value, literal(bit.mask - 1n));
            atoms.set(show(magnitude), magnitude);
            put(p, show(magnitude), 1n);
            put(p, key, -1n);
        }
        // Recover joint terms even with a shared product of other factors:
        // t*x + t*y - 2*t*(x & y) = t*(x ^ y).
        for (const [key, c] of p) {
            const factors = key.split(":");
            for (const [i, factor] of factors.entries()) {
                const both = atoms.get(factor);
                if (both?.type !== "binary" || both.op !== "&")
                    continue;
                const replace = (word) => {
                    const next = factors.slice();
                    next[i] = show(word);
                    return next.sort().join(":");
                };
                const x = replace(both.left), y = replace(both.right);
                const k = p.get(x);
                if (!k || x === y || k !== p.get(y))
                    continue;
                const op = c === ((-2n * k) & full) ? "^" : c === (-k & full) ? "|" : undefined;
                if (!op)
                    continue;
                p.delete(x);
                p.delete(y);
                p.delete(key);
                const merged = binary(op, both.left, both.right);
                atoms.set(show(merged), merged);
                put(p, replace(merged), k);
                break;
            }
        }
        if (p.size > 16 || !p.size)
            return p.size ? original : literal(0n);
        let result;
        let remaining = cost(original);
        // Put a positive term first so a leading -x can be printed as
        // subtraction instead of multiplying x by the full word mask.
        const entries = [...p];
        if (entries[0][1] === full && full !== 1n) {
            const positive = entries.findIndex(([, c]) => c !== full);
            if (positive > 0)
                entries.unshift(...entries.splice(positive, 1));
        }
        for (const [key, coefficient] of entries) {
            const factors = key ? key.split(":").map(k => atoms.get(k)) : [];
            const subtract = !!result && !!key && coefficient === full && full !== 1n;
            if (!subtract && (!key || coefficient !== 1n))
                factors.unshift(literal(coefficient));
            remaining -= factors.reduce((n, f) => n + cost(f) + 1, 0);
            if (remaining < 0)
                return original;
            const term = factors.reduce((x, y) => binary("*", x, y));
            result = result ? binary(subtract ? "-" : "+", result, term) : term;
        }
        return result;
    }
    // A mask can bound the source even when the entire product is needed.
    // A right shift expands that bound again. Every input path must fit.
    function zeroResidue(a, mask) {
        if (!mask || checked >= caseBudget)
            return false;
        const names = new Set();
        let bits = 0;
        function lowOnly(n, needed) {
            if (n.type === "variable") {
                if (needed > 8)
                    return false;
                names.add(n.text);
                bits = Math.max(bits, needed);
            }
            if (n.type === "unary")
                return lowOnly(n.child, needed);
            if (n.type === "binary") {
                const m = masked(n);
                if (m)
                    return lowOnly(m.value, Math.min(needed, m.mask.toString(2).length));
                if (n.op === ">>" || n.op === ">>>") {
                    const shift = numberOf(n.right);
                    if (shift === undefined)
                        return false;
                    return shift < BigInt(width) && lowOnly(n.left, Math.min(width, needed + Number(shift)));
                }
                return lowOnly(n.left, needed) && lowOnly(n.right, needed);
            }
            return n.type !== "call";
        }
        if (!lowOnly(a, mask.toString(2).length) || names.size !== 1)
            return false;
        const cases = 1 << bits;
        if (checked + cases > caseBudget)
            return false;
        const [name] = names;
        for (let i = 0; i < cases; i++) {
            checked++;
            if (evaluateWord(a, width, false, { [name]: String(i) }).value & mask)
                return false;
        }
        return true;
    }
    // Two complementary logical shifts of the same word implement a rotation.
    // A rotation permutes bit positions, so it distributes over a bitwise mask.
    function rotation(a) {
        if (a.type !== "binary" || !["|", "^", "+"].includes(a.op))
            return;
        const [l, r] = a.left.type === "binary" && a.left.op === "<<" ? [a.left, a.right] : [a.right, a.left];
        if (l.type !== "binary" || r.type !== "binary" || l.op !== "<<" || ![">>", ">>>"].includes(r.op))
            return;
        const left = numberOf(l.right), right = numberOf(r.right);
        if (left === undefined || right === undefined || left + right !== BigInt(width) || show(l.left) !== show(r.left))
            return;
        return { value: l.left, left, right };
    }
    function unrotate(a) {
        const outer = rotation(a);
        if (!outer)
            return;
        const v = outer.value;
        const inverse = (n) => {
            const inner = rotation(n);
            return inner && inner.left === outer.right ? inner.value : undefined;
        };
        const direct = inverse(v);
        if (direct)
            return direct;
        if (v.type !== "binary" || !logic(v.op))
            return;
        const [word, mask] = v.left.type === "literal" ? [v.right, v.left] : [v.left, v.right];
        const original = inverse(word), bits = numberOf(mask);
        if (original && bits !== undefined) {
            return binary(v.op, original, literal(((bits << outer.left) | (bits >> outer.right)) & full));
        }
    }
    // Carry masks in output coordinates. Logical shifts are rotations with
    // the wrapped bits cleared. Equal rotated words cancel only where their
    // masks overlap, including when a later shift reverses an earlier one.
    function xorRotations(a) {
        const terms = new Map();
        const size = BigInt(width);
        let offset = 0n;
        const rotate = (value, shift) => ((value << shift) | (value >> (size - shift))) & full;
        function collect(n, shift, mask) {
            if (!mask)
                return;
            const r = rotation(n);
            if (r)
                return collect(r.value, (shift + r.left) % size, mask);
            if (n.type === "binary" && n.op === "^") {
                collect(n.left, shift, mask);
                return collect(n.right, shift, mask);
            }
            if (n.type === "unary" && n.op === "~") {
                offset ^= mask;
                return collect(n.child, shift, mask);
            }
            if (n.type === "binary" && n.op === "|") {
                const [word, bits] = n.left.type === "literal" ? [n.right, n.left] : [n.left, n.right];
                if (bits.type === "literal") {
                    const forced = rotate(parseInteger(bits.text), shift) & mask;
                    offset ^= forced;
                    return collect(word, shift, mask ^ forced);
                }
            }
            const m = masked(n);
            if (m)
                return collect(m.value, shift, mask & rotate(m.mask, shift));
            if (n.type === "binary" && ["<<", ">>", ">>>"].includes(n.op)) {
                const k = numberOf(n.right);
                if (k >= size)
                    return;
                const left = n.op === "<<";
                const valid = left ? (full << k) & full : full >> k;
                return collect(n.left, (shift + (left ? k : size - k)) % size, mask & rotate(valid, shift));
            }
            if (n.type === "literal") {
                offset ^= rotate(parseInteger(n.text), shift) & mask;
                return;
            }
            const key = shift + ":" + show(n);
            const prior = terms.get(key);
            if (prior)
                prior.mask ^= mask;
            else
                terms.set(key, { word: n, shift, mask });
        }
        collect(a, 0n, full);
        const words = [];
        for (const { word, shift, mask } of terms.values()) {
            if (!mask)
                continue;
            const low = (1n << shift) - 1n, high = full ^ low;
            let value = word, valid = full;
            if (shift) {
                const left = binary("<<", word, literal(shift)), right = binary(">>", word, literal(size - shift));
                if (!(mask & low)) {
                    value = left;
                    valid = high;
                }
                else if (!(mask & high)) {
                    value = right;
                    valid = low;
                }
                else
                    value = binary("|", left, right);
            }
            words.push(mask === valid ? value : binary("&", value, literal(mask)));
        }
        if (offset || !words.length)
            words.push(literal(offset));
        if (words.length > 32)
            return a;
        const result = words.reduce((x, y) => binary("^", x, y));
        return cost(result) < cost(a) ? result : a;
    }
    function visit(a) {
        if (a.type === "literal" || a.type === "variable" || a.type === "call")
            return a;
        const key = show(a);
        const hit = cache.get(key);
        if (hit)
            return hit;
        const rebuilt = a.type === "unary" ? { ...a, child: visit(a.child) } : { ...a, left: visit(a.left), right: visit(a.right) };
        let best = rebuilt;
        if (rebuilt.type === "binary") {
            const { op, left, right } = rebuilt;
            best = unrotate(rebuilt) ?? (op === "^" || rotation(rebuilt) ? xorRotations(rebuilt) : rebuilt);
            if (op === "-" && left.type === "binary" && left.op === "|" && right.type === "binary" && right.op === "&") {
                const u = show(left.left), v = show(left.right);
                const x = show(right.left), y = show(right.right);
                if ((u === x && v === y) || (u === y && v === x))
                    best = binary("^", left.left, left.right);
            }
            const count = numberOf(right);
            const m = masked(rebuilt);
            if (m && m.mask <= 255n && zeroResidue(m.value, m.mask))
                best = literal(0n);
            if (op === "*" && left.type === "binary" && right.type === "binary" &&
                zeroResidue(rebuilt, full))
                best = literal(0n);
            if (op === "<<" && left.type === "binary" && [">>", ">>>"].includes(left.op) && numberOf(left.right) === count) {
                best = binary("&", left.left, literal((full << count) & full));
            }
            if (op === "+" || op === "|" || op === "^") {
                const u = masked(left), v = masked(right);
                if (u && v && show(u.value) === show(v.value) && !(u.mask & v.mask)) {
                    best = (u.mask | v.mask) === full ? u.value : binary("&", u.value, literal(u.mask | v.mask));
                }
            }
        }
        if (fuel > 0) {
            try {
                best = compact(arithmetic(best), best);
            }
            catch (error) {
                if (error !== limit)
                    throw error;
                limited = true;
            }
        }
        cache.set(key, best);
        return best;
    }
    return { ast: visit(root), checked, limited };
}
function masked(node) {
    if (node.type !== "binary" || node.op !== "&")
        return undefined;
    if (node.right.type === "literal")
        return { value: node.left, mask: parseInteger(node.right.text) };
    if (node.left.type === "literal")
        return { value: node.right, mask: parseInteger(node.left.text) };
    return undefined;
}
