import { evaluateWord, isStepName, parseExpression, show } from "./Expression.js";
import { formatBits, NumericError, rawBits } from "./Numeric.js";
// Bitwise nodes act independently at each position. An additive node is a sum
// of such contributions modulo 2^width. Arithmetic inside a bitwise operation
// can mix positions, so it must not inherit this property.
function inspect(text, options) {
    const ast = parseExpression(text);
    const names = new Set(), seen = new Set();
    let nodes = 0, repeated = 0;
    function visit(node) {
        nodes++;
        if (node.type === "literal")
            return "constant";
        if (node.type === "variable") {
            if (!isStepName(node.text))
                throw new NumericError("UNSUPPORTED", "Only integer variables are supported");
            names.add(node.text);
            return "bitwise";
        }
        if (node.type === "call")
            throw new NumericError("UNSUPPORTED", `Unsupported function: ${node.name}`);
        const key = show(node);
        if (seen.has(key))
            repeated++;
        seen.add(key);
        if (node.type === "unary") {
            if (node.op === "!")
                throw new NumericError("UNSUPPORTED", "Boolean negation is not a word operation");
            const shape = visit(node.child);
            return node.op === "-" && shape === "bitwise" ? "additive" : shape;
        }
        if (!["+", "-", "*", "&", "|", "^"].includes(node.op))
            throw new NumericError("UNSUPPORTED", `Unsupported operator: ${node.op}`);
        const a = visit(node.left), b = visit(node.right);
        if (a === "constant" && b === "constant")
            return "constant";
        if (a === "general" || b === "general")
            return "general";
        if (node.op === "*" && a !== "constant" && b !== "constant")
            return "general";
        if (["&", "|", "^"].includes(node.op))
            return a === "additive" || b === "additive" ? "general" : "bitwise";
        return "additive";
    }
    const shape = visit(ast);
    // Validate even operands later removed by identities. These operators are
    // total under wrap, so range and literal checks do not depend on inputs.
    const zeros = Object.fromEntries([...names].map(name => [name, "0"]));
    const { warnings } = evaluateWord(ast, options.width, options.signed, zeros);
    return { ast, shape, nodes, repeated, names: [...names].sort(), warnings: [...warnings] };
}
function summary(info) {
    return { shape: info.shape, nodes: info.nodes, repeatedSubexpressions: info.repeated };
}
function unsupported(error) {
    if (!(error instanceof NumericError) || error.code !== "UNSUPPORTED")
        throw error;
    return { status: "unsupported", equivalent: null, verified: false, reason: error.message };
}
export function expressionEquivalence(left, right, options, maxCases) {
    const { width, signed } = options;
    const base = { kind: "expression_equivalence", ...options };
    let a, b;
    try {
        a = inspect(left, options);
        b = inspect(right, options);
    }
    catch (error) {
        return { ...base, ...unsupported(error) };
    }
    const names = [...new Set([...a.names, ...b.names])].sort();
    const warnings = [...new Set([...a.warnings, ...b.warnings])];
    const facts = { ...base, variables: names, left: summary(a), right: summary(b), ...(warnings.length ? { warnings } : {}) };
    if (show(a.ast) === show(b.ast)) {
        return { ...facts, status: "verified", equivalent: true, verified: true, method: "identical_ast", checked: 0 };
    }
    const additive = a.shape !== "general" && b.shape !== "general";
    const method = additive ? "bit_positions" : "exhaustive";
    // For additive F, F(x) = F(0) + sum_i (F(x masked to bit i) - F(0)).
    // This holds even with position-dependent masks. Check zero once and
    // every nonempty subset of variables at each position. Other expressions
    // require the entire Cartesian product, including cross-bit combinations.
    const subsets = (1n << BigInt(names.length)) - 1n;
    const required = additive ? 1n + BigInt(width) * subsets : 1n << BigInt(width * names.length);
    const limit = Math.min(maxCases, Math.floor(1_000_000 / (a.nodes + b.nodes)));
    const input = Object.create(null);
    const word = (n) => ({ decimal: String(n), ...formatBits(rawBits(n, width), width) });
    const cases = { ...facts, method, caseLimit: limit,
        ...(required <= BigInt(Number.MAX_SAFE_INTEGER) ? { requiredCases: Number(required) } : { requiredCases: "above_safe_integer" }) };
    let checked = 0;
    while (checked < limit && BigInt(checked) < required) {
        const index = BigInt(checked);
        let assignment = index, bit = 0n;
        if (additive && index > 0n) {
            assignment = (index - 1n) % subsets + 1n;
            bit = (index - 1n) / subsets;
        }
        // Interleave the input bits for exhaustive enumeration so that a
        // bounded prefix also exercises combinations of different variables.
        for (const [i, name] of names.entries()) {
            let raw = 0n;
            if (additive)
                raw = ((assignment >> BigInt(i)) & 1n) << bit;
            else {
                let value = assignment >> BigInt(i);
                for (let k = 0n; value; k++, value >>= BigInt(names.length))
                    raw |= (value & 1n) << k;
            }
            input[name] = String(signed ? BigInt.asIntN(width, raw) : raw);
        }
        const x = evaluateWord(a.ast, width, signed, input).value;
        const y = evaluateWord(b.ast, width, signed, input).value;
        checked++;
        if (x !== y) {
            return { ...cases, status: "counterexample", equivalent: false, verified: false, checked,
                counterexample: { variables: { ...input }, left: word(x), right: word(y) } };
        }
    }
    if (BigInt(checked) === required)
        return { ...cases, status: "verified", equivalent: true, verified: true, checked };
    return { ...cases, status: "unknown", equivalent: null, verified: false, checked, reason: "Verification budget exhausted" };
}
// Only identities for total wrapping operations. A removed subtree has already
// been checked by inspect, so a bad literal cannot disappear behind x * 0.
function reduce(info, { width, signed }) {
    const zeros = Object.fromEntries(info.names.map(name => [name, "0"]));
    const constant = (value) => ({ node: { type: "literal", text: String(value) }, value });
    const all = signed ? -1n : (1n << BigInt(width)) - 1n;
    function visit(node, mask = false) {
        if (node.type === "variable")
            return { node };
        if (node.type === "call")
            throw new NumericError("UNSUPPORTED", "Function calls are not supported");
        const folded = () => constant(evaluateWord(node, width, signed, zeros, mask).value);
        if (node.type === "literal")
            return folded();
        if (node.type === "unary") {
            if (node.op === "-" && node.child.type === "literal")
                return folded();
            const a = visit(node.child, node.op === "~");
            if (a.value !== undefined)
                return folded();
            if (node.op === "+")
                return a;
            if (a.node.type === "unary" && node.op === a.node.op)
                return { node: a.node.child };
            return { node: { ...node, child: a.node } };
        }
        const op = node.op, bitwise = ["&", "|", "^"].includes(op);
        const a = visit(node.left, bitwise), b = visit(node.right, bitwise);
        if (a.value !== undefined && b.value !== undefined)
            return folded();
        if (show(a.node) === show(b.node)) {
            if (op === "^" || op === "-")
                return constant(0n);
            if (op === "&" || op === "|")
                return a;
        }
        if (op === "-" && b.value === 0n)
            return a;
        if (op !== "-") {
            const [literal, other] = a.value !== undefined ? [a.value, b] : [b.value, a];
            if (literal === 0n)
                return op === "*" || op === "&" ? constant(0n) : other;
            if (literal === 1n && op === "*")
                return other;
            if (literal === all && op === "&")
                return other;
            if (literal === all && op === "|")
                return constant(all);
        }
        return { node: { ...node, left: a.node, right: b.node } };
    }
    return visit(info.ast).node;
}
export function expressionSimplify(expression, options, maxCases) {
    const base = { kind: "expression_simplify", ...options };
    let info;
    try {
        info = inspect(expression, options);
    }
    catch (error) {
        return { ...base, ...unsupported(error) };
    }
    const facts = { ...base, before: summary(info), variables: info.names,
        ...(info.warnings.length ? { warnings: info.warnings } : {}) };
    let best = expression, after = info, method = "unchanged";
    const reduced = show(reduce(info, options));
    try {
        const simplified = inspect(reduced, options);
        if (simplified.nodes < info.nodes) {
            best = reduced;
            after = simplified;
            method = "identities";
        }
    }
    catch (error) {
        // Parenthesizing the result may exceed the original parser limits.
        if (!(error instanceof NumericError) || error.code !== "EXPRESSION_TOO_COMPLEX")
            throw error;
    }
    // Try short expressions, but accept one only after a full proof against
    // the original. Share the evaluation budget across unsuccessful attempts.
    const [x, y] = info.names;
    const zeros = Object.fromEntries(info.names.map(name => [name, "0"]));
    const offset = evaluateWord(info.ast, options.width, options.signed, zeros).value;
    const forms = [String(offset), ...info.names];
    if (info.names.length === 2 && after.nodes > 3) {
        forms.push(...["+", "-", "^", "&", "|"].map(op => `${x} ${op} ${y}`), `${y} - ${x}`);
    }
    const budget = Math.min(maxCases, Math.floor(1_000_000 / (info.nodes + 3)));
    let checked = 0, exhausted = false;
    for (const form of forms) {
        if (after.nodes <= 1 || (after.nodes <= 3 && form.includes(" ")))
            break;
        if (form.startsWith("-") && after.nodes <= 2)
            continue;
        if (checked >= budget) {
            exhausted = true;
            break;
        }
        const proof = expressionEquivalence(expression, form, options, budget - checked);
        if (!("checked" in proof))
            continue;
        checked += proof.checked;
        if (proof.status === "unknown")
            exhausted = true;
        if (proof.verified) {
            best = form;
            after = inspect(best, options);
            method = proof.method;
            break;
        }
    }
    const changed = best !== expression;
    return { ...facts, status: changed ? "verified" : "unchanged", expression: best, changed,
        verified: changed, method, checked, after: summary(after), budgetExhausted: exhausted };
}
