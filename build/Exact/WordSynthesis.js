import { evaluateWord, show } from "./Expression.js";
// Separate a word sum into coefficients of conjunctions. The coefficient of
// input bit i is only observable modulo 2^(width-i), including at the sign bit.
// Build one small truth table at a time rather than retaining width tables.
export function synthesize(ast, names, { width, signed }, available) {
    if (!names.length || names.length > 12)
        return undefined;
    const size = 1 << names.length;
    const cases = 1 + (size - 1) * width;
    if (cases > available)
        return undefined;
    const input = Object.create(null);
    for (const name of names)
        input[name] = "0";
    const evaluate = () => evaluateWord(ast, width, signed, input).value;
    let offset = evaluate();
    const groups = new Map();
    const table = new Array(size);
    table[0] = 0n;
    const full = (1n << BigInt(width)) - 1n;
    let terms = 0;
    for (let i = 0; i < width; i++) {
        const bit = 1n << BigInt(i);
        const on = String(signed ? BigInt.asIntN(width, bit) : bit);
        const mask = full >> BigInt(i);
        for (let subset = 1; subset < size; subset++) {
            for (let k = 0; k < names.length; k++)
                input[names[k]] = subset & (1 << k) ? on : "0";
            table[subset] = ((evaluate() - offset) & full) >> BigInt(i);
        }
        // Invert the subset sums over the word ring. No division by a pivot.
        for (let step = 1; step < size; step *= 2) {
            for (let j = 0; j < size; j++) {
                if (j & step)
                    table[j] = (table[j] - table[j ^ step]) & mask;
            }
        }
        for (let j = 1; j < size; j++) {
            const coefficient = table[j];
            const byCoefficient = groups.get(j) ?? new Map();
            // A coefficient visible at a lower bit can also cover higher bits
            // that agree modulo the smaller modulus, even if they read as 0.
            let key = BigInt.asIntN(width - i, coefficient);
            for (const previous of byCoefficient.keys()) {
                if ((previous & mask) === coefficient) {
                    key = previous;
                    break;
                }
            }
            if (key === 0n)
                continue;
            if (!byCoefficient.has(key) && ++terms > 128)
                return { cases, forms: [] };
            byCoefficient.set(key, (byCoefficient.get(key) ?? 0n) | bit);
            groups.set(j, byCoefficient);
        }
    }
    const forms = [];
    const pattern = (bits) => "0x" + (bits & full).toString(16);
    if (names.length === 1) {
        const x = names[0];
        if (offset !== 0n)
            forms.push(`${x} ^ ${pattern(offset)}`, `${x} | ${pattern(offset)}`, `~${x}`);
    }
    // Recover a pairwise XOR or OR inside a longer sum, even when there are
    // unrelated terms. The caller still checks every proposed expression.
    const parts = [];
    // Two complementary masks can share an unmasked base coefficient.
    // This saves one AND and keeps the original bit-position checks.
    for (const [subset, weights] of groups) {
        if (weights.size !== 2)
            continue;
        const [[a, x], [b, y]] = [...weights];
        if ((x ^ y) !== full)
            continue;
        // The first group contains bit zero. The other coefficient need
        // only equal -a modulo the bits visible at its lowest set bit.
        if (!signed && (((a + b) * (y & -y)) & full) === 0n) {
            const k = a < 0n ? -a : a;
            const basis = names.filter((_, i) => subset & (1 << i)).join(" & ");
            // At bits where 2*k vanishes, toggling the mask changes only
            // the constant. Prefer a mask that absorbs the entire offset.
            const ambiguous = (1n << BigInt(width - 1)) / (k & -k);
            let mask = (a < 0n ? x : y) & (ambiguous - 1n);
            if (((k * (mask | ambiguous)) & full) === offset)
                mask |= ambiguous;
            offset = (offset - k * mask) & full;
            parts.push((parts.length ? " + " : "") + (k === 1n ? "" : pattern(k) + " * ") +
                "(" + basis + " ^ " + pattern(mask) + ")");
            weights.clear();
            continue;
        }
        const base = a < 0n && b >= 0n ? b : a;
        const diff = BigInt.asIntN(width, (base === a ? b : a) - base);
        weights.clear();
        weights.set(base, full);
        if (diff) {
            let significant = full;
            for (let c = diff; !(c & 1n); c >>= 1n)
                significant >>= 1n;
            const mask = significant & (base === a ? y : x);
            if (mask)
                weights.set(diff, mask);
        }
    }
    for (const [subset, weights] of groups) {
        const first = subset & -subset, second = subset ^ first;
        if (!second || (second & (second - 1)) !== 0)
            continue;
        const a = groups.get(first), b = groups.get(second);
        if (!a || !b)
            continue;
        for (const [c, mask] of a) {
            if (mask !== full || b.get(c) !== full || c !== 1n)
                continue;
            const op = weights.get(-2n) === full ? "^" : weights.get(-1n) === full ? "|" : undefined;
            if (!op)
                continue;
            parts.push((parts.length ? " + " : "") + "(" + names[Math.log2(first)] + " " + op + " " + names[Math.log2(second)] + ")");
            weights.delete(op === "^" ? -2n : -1n);
            a.delete(c);
            b.delete(c);
        }
    }
    for (const [subset, byCoefficient] of groups) {
        const basis = names.filter((_, i) => subset & (1 << i)).join(" & ");
        for (const [coefficient, mask] of byCoefficient) {
            const value = (subset & (subset - 1)) || mask !== full
                ? "(" + basis + (mask !== full ? " & " + pattern(mask) : "") + ")" : basis;
            const magnitude = coefficient < 0n ? -coefficient : coefficient;
            // A signed minimum has no positive counterpart in this word.
            const min = signed && coefficient === -(1n << BigInt(width - 1));
            const term = min ? `(${coefficient}) * ${value}` : magnitude === 1n ? value : `${magnitude} * ${value}`;
            if (coefficient < 0n && !min)
                parts.push(parts.length ? " - " + term : `-(${term})`);
            else
                parts.push((parts.length ? " + " : "") + term);
        }
    }
    if (offset !== 0n || !parts.length)
        parts.push((parts.length ? " + " : "") + String(offset));
    forms.push(parts.join(""));
    return { cases, forms };
}
// A proof with an arbitrary word in place of a subtree stays valid when the
// original subtree is put back. Never identify two distinct subtrees by value.
export function abstractWords(ast, names) {
    const originals = new Map(), aliases = new Map();
    const reserved = new Set(names);
    let next = 0;
    function atom(node) {
        const key = show(node);
        let name = aliases.get(key);
        if (!name) {
            do {
                name = "_word" + next++;
            } while (reserved.has(name));
            aliases.set(key, name);
            originals.set(name, node);
        }
        return { type: "variable", text: name };
    }
    function visit(node, bitwise) {
        if (node.type === "unary") {
            if (bitwise && node.op === "-" && node.child.type !== "literal")
                return atom(node);
            return { ...node, child: visit(node.child, bitwise) };
        }
        if (node.type !== "binary")
            return node;
        const logic = ["&", "|", "^"].includes(node.op);
        if (node.op === "*" && node.left.type !== "literal" && node.right.type !== "literal") {
            // Multiplication commutes on words. Share x*y and y*x as one atom.
            return atom(show(node.left) <= show(node.right) ? node : { ...node, left: node.right, right: node.left });
        }
        if (bitwise && !logic)
            return atom(node);
        if (node.op === ">>" || node.op === ">>>")
            return atom(node);
        return { ...node, left: visit(node.left, logic), right: visit(node.right, logic) };
    }
    function restore(node) {
        if (node.type === "variable")
            return originals.get(node.text) ?? node;
        if (node.type === "unary")
            return { ...node, child: restore(node.child) };
        if (node.type === "binary")
            return { ...node, left: restore(node.left), right: restore(node.right) };
        return node;
    }
    const outer = visit(ast, false);
    return { outer, restore, count: originals.size };
}
