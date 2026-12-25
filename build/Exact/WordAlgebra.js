import { evaluateWord, show } from "./Expression.js";
import { parseInteger } from "./Numeric.js";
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
export function normalizeWord(root, width, caseBudget) {
    const full = (1n << BigInt(width)) - 1n;
    const atoms = new Map();
    const cache = new Map();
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
        if (a.type !== "binary" || !logic(a.op))
            return atom(a);
        const x = bits(a.left), y = bits(a.right), both = product(x, y, true);
        if (a.op === "&")
            return both;
        return add(add(x, y), both, a.op === "|" ? -1n : -2n);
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
            if (mask !== full)
                factors.push(literal(mask));
            const term = factors.reduce((x, y) => binary("&", x, y));
            const name = show(term);
            atoms.set(name, term);
            put(p, name, coefficient);
        }
        return p;
    }
    function compact(p, original) {
        // Recover joint terms from their integer expansion, including inside
        // sums with other terms. Only combine single atoms, never products.
        for (const [key, c] of p) {
            const both = atoms.get(key);
            if (both?.type !== "binary" || both.op !== "&")
                continue;
            const x = show(both.left), y = show(both.right);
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
            put(p, show(merged), k);
        }
        if (p.size > 16 || !p.size)
            return p.size ? original : literal(0n);
        const terms = [];
        let remaining = cost(original);
        for (const [key, coefficient] of p) {
            const factors = key ? key.split(":").map(k => atoms.get(k)) : [];
            if (!key || coefficient !== 1n)
                factors.unshift(literal(coefficient));
            remaining -= factors.reduce((n, f) => n + cost(f) + 1, 0);
            if (remaining < 0)
                return original;
            terms.push(factors.reduce((x, y) => binary("*", x, y)));
        }
        return terms.reduce((x, y) => binary("+", x, y));
    }
    // Low k bits of +, -, *, bitwise operations and left shifts depend
    // only on low k input bits. A right shift would invalidate this bound.
    function zeroResidue(a, mask) {
        if (!mask || mask > 255n)
            return false;
        const names = new Set();
        function lowOnly(n) {
            if (n.type === "variable")
                names.add(n.text);
            if (n.type === "unary")
                return lowOnly(n.child);
            if (n.type === "binary")
                return n.op !== ">>" && n.op !== ">>>" && lowOnly(n.left) && lowOnly(n.right);
            return n.type !== "call";
        }
        if (!lowOnly(a) || names.size !== 1)
            return false;
        const cases = 1 << mask.toString(2).length;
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
            best = unrotate(rebuilt) ?? rebuilt;
            const count = numberOf(right);
            if (op === "&" && count !== undefined && zeroResidue(left, count))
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
            if (op === "^" && count !== undefined && left.type === "binary" && left.op === "^" && left.right.type === "literal") {
                const combined = count ^ parseInteger(left.right.text);
                best = combined ? binary("^", left.left, literal(combined)) : left.left;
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
