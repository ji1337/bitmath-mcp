import { evaluateWord, isStepName, parseWordExpression, show } from "./Expression.js";
import { formatBits, NumericError, parseInteger, rawBits } from "./Numeric.js";
import { abstractWords, synthesize } from "./WordSynthesis.js";
import { proveWithZ3 } from "./WordSolver.js";
import { normalizeWord } from "./WordAlgebra.js";
import { unsignedReturn } from "./WordInput.js";
import { hexRaysReturn } from "./HexRaysInput.js";
import { simplifyStatements } from "./WordStatements.js";
import { proveWithDiagram } from "./WordDecision.js";
// Bitwise nodes act independently at each position. An additive node is a sum
// of such contributions modulo 2^width. Arithmetic inside a bitwise operation
// can mix positions, so it must not inherit this property.
function inspect(text, options) {
    const ast = parseWordExpression(text);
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
        if (seen.has(node))
            repeated++;
        seen.add(node);
        if (node.type === "unary") {
            if (node.op === "!")
                throw new NumericError("UNSUPPORTED", "Boolean negation is not a word operation");
            const shape = visit(node.child);
            return node.op === "-" && shape === "bitwise" ? "additive" : shape;
        }
        if (["<<", ">>", ">>>"].includes(node.op)) {
            if (node.right.type !== "literal")
                throw new NumericError("UNSUPPORTED", "Shifts require a literal count");
            const shape = visit(node.left);
            visit(node.right);
            if (shape === "constant")
                return shape;
            return node.op === "<<" && shape !== "general" ? "additive" : "general";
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
export function expressionEquivalence(left, right, options, maxCases, solver) {
    if (solver !== "native")
        return compareWords(left, right, options, maxCases, true, solver);
    const result = compareWords(left, right, options, maxCases, "native");
    if (result.status !== "unknown")
        return result;
    const fallback = compareWords(left, right, options, maxCases, true, "bdd");
    return { ...fallback, previousChecks: "checked" in result ? result.checked : 0 };
}
// Canonicalize commutative operands without moving a value across a shift,
// subtraction or cast. This avoids building a diagram for reordered products.
function commutativeKey(n) {
    if (n.type === "unary")
        return "(" + n.op + commutativeKey(n.child) + ")";
    if (n.type !== "binary")
        return n.type === "literal" ? parseInteger(n.text).toString() : show(n);
    let a = commutativeKey(n.left), b = commutativeKey(n.right);
    if (["+", "*", "&", "|", "^"].includes(n.op) && a > b)
        [a, b] = [b, a];
    return "(" + a + " " + n.op + " " + b + ")";
}
// Treat a product as an arbitrary word. Equality for all such words proves
// the original identity. A mismatch might be unreachable and is discarded.
function zeroForAllProducts(ast, names, options) {
    const symbols = new Map(), inputs = new Set(names);
    let serial = 0;
    function replace(n) {
        if (n.type === "unary")
            return { ...n, child: replace(n.child) };
        if (n.type !== "binary")
            return n;
        if (n.op === "*" && n.left.type !== "literal" && n.right.type !== "literal") {
            const key = commutativeKey(n);
            let variable = symbols.get(key);
            if (!variable) {
                let text;
                do {
                    text = "_product" + serial++;
                } while (inputs.has(text));
                inputs.add(text);
                variable = { type: "variable", text };
                symbols.set(key, variable);
            }
            return variable;
        }
        return { ...n, left: replace(n.left), right: replace(n.right) };
    }
    const reduced = replace(ast);
    return symbols.size > 0 && symbols.size <= 8 &&
        proveWithDiagram(reduced, { type: "literal", text: "0" }, [...inputs], options).verified;
}
function compareWords(left, right, options, maxCases, algebra, solver) {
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
    if (solver === "z3")
        return { ...facts, method: "z3", ...proveWithZ3(a.ast, b.ast, names, options) };
    if (solver === "bdd")
        return { ...facts, method: "bdd", ...proveWithDiagram(a.ast, b.ast, names, options) };
    if (show(a.ast) === show(b.ast)) {
        return { ...facts, status: "verified", equivalent: true, verified: true, method: "identical_ast", checked: 0 };
    }
    const additive = a.shape !== "general" && b.shape !== "general";
    if (algebra === "native" && !signed && !additive && commutativeKey(a.ast) === commutativeKey(b.ast)) {
        return { ...facts, status: "verified", equivalent: true, verified: true, method: "commutativity", checked: 0 };
    }
    const method = additive ? "bit_positions" : "exhaustive";
    // For additive F, F(x) = F(0) + sum_i (F(x masked to bit i) - F(0)).
    // This holds even with position-dependent masks. Check zero once and
    // every nonempty subset of variables at each position. Other expressions
    // require the entire Cartesian product, including cross-bit combinations.
    const subsets = (1n << BigInt(names.length)) - 1n;
    const required = additive ? 1n + BigInt(width) * subsets : 1n << BigInt(width * names.length);
    const limit = Math.min(maxCases, Math.floor(1_000_000 / (a.nodes + b.nodes)));
    let caseLimit = limit, residueCases = 0;
    if (algebra && !signed && !additive && required > BigInt(limit)) {
        const algebraBudget = Math.floor(limit / 2);
        caseLimit -= algebraBudget;
        try {
            const difference = normalizeWord({ type: "binary", op: "-", left: a.ast, right: b.ast }, width, algebraBudget, algebra === "native");
            residueCases = difference.checked;
            caseLimit += algebraBudget - residueCases;
            if (difference.ast.type === "literal" && difference.ast.text === "0") {
                return { ...facts, method: difference.projections ? "word_algebra_bdd" : "word_algebra",
                    checked: residueCases, status: "verified", verified: true, equivalent: true };
            }
            if (algebra === "native" && width <= 128 && zeroForAllProducts(difference.ast, names, options)) {
                return { ...facts, method: "product_substitution", checked: residueCases, status: "verified", verified: true, equivalent: true };
            }
        }
        catch (error) {
            // The generated difference can exceed the evaluator's depth limit.
            if (!(error instanceof NumericError) || error.code !== "EXPRESSION_TOO_COMPLEX")
                throw error;
        }
    }
    const input = Object.create(null);
    const word = (n) => ({ decimal: String(n), ...formatBits(rawBits(n, width), width) });
    const cases = { ...facts, method, caseLimit, ...(residueCases ? { residueCases } : {}),
        ...(required <= BigInt(Number.MAX_SAFE_INTEGER) ? { requiredCases: Number(required) } : { requiredCases: "above_safe_integer" }) };
    let checked = 0;
    while (checked < caseLimit && BigInt(checked) < required) {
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
        if (op === "<<" || op === ">>" || op === ">>>") {
            const a = visit(node.left);
            if (a.value !== undefined)
                return folded();
            // Shift counts have their own range, independent of the operand width.
            return { node: { ...node, left: a.node } };
        }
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
export function expressionSimplify(expression, options, maxCases, solver, syntax, endianness) {
    const base = { kind: "expression_simplify", ...options };
    let info;
    let input;
    let pseudo;
    if (endianness && syntax !== "hexrays")
        throw new NumericError("INVALID_ARGUMENTS", "endianness requires syntax hexrays");
    try {
        if (syntax === "hexrays") {
            if (options.signed || (options.width !== 32 && options.width !== 64))
                throw new NumericError("INVALID_ARGUMENTS", "hexrays requires a confirmed 32 or 64 bit word and signed false");
            input = pseudo = hexRaysReturn(expression, options.width, endianness);
            expression = input.expression;
            solver ??= "native";
        }
        else if (syntax) {
            const width = syntax === "c_uint32" ? 32 : 64;
            if (options.signed || options.width !== width)
                throw new NumericError("INVALID_ARGUMENTS", `${syntax} requires width ${width} and signed false`);
            // C joins continued lines before recognizing comments.
            if (expression.includes("\\") || expression.includes("??/"))
                throw new NumericError("UNSUPPORTED", "C line continuations and escapes are not supported");
            const clean = expression.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, " ");
            if (clean.indexOf(";") !== clean.lastIndexOf(";")) {
                if (solver && solver !== "native")
                    throw new NumericError("UNSUPPORTED", "Local C statements require native verification");
                return { ...base, syntax, ...simplifyStatements(clean, width, maxCases) };
            }
            input = unsignedReturn(expression, width);
            expression = input.expression;
        }
        info = inspect(expression, options);
    }
    catch (error) {
        return { ...base, ...unsupported(error) };
    }
    const warnings = [...info.warnings];
    if (pseudo?.excludedWrites.length)
        warnings.push("Global writes excluded. Verification covers only the return word.");
    if (pseudo?.opaqueWords)
        warnings.push("Byte inputs, rotations or remainders were modeled as arbitrary words. Only results independent of them are accepted.");
    if (pseudo && options.width !== pseudo.declaredReturnWidth) {
        warnings.push("The prototype declares a 64-bit return. Only the caller-selected low 32 bits are checked.");
    }
    const facts = { ...base, before: summary(info), variables: info.names,
        ...(pseudo ? { declaredReturnWidth: pseudo.declaredReturnWidth } : {}),
        ...(pseudo?.returnRegister ? { returnRegister: pseudo.returnRegister } : {}),
        ...(pseudo?.parameterRegisters ? { parameterRegisters: pseudo.parameterRegisters } : {}),
        ...(pseudo?.localWidths ? { localWidths: pseudo.localWidths } : {}),
        ...(pseudo?.endianness ? { endianness: pseudo.endianness } : {}),
        ...(pseudo ? { scope: pseudo.scope, assumptions: pseudo.assumptions, excludedWrites: pseudo.excludedWrites,
            opaqueWords: pseudo.opaqueWords, variables: pseudo.parameters } : {}),
        ...(input ? { syntax, functionName: input.functionName, parameters: input.parameters } : {}),
        ...(syntax === "c_uint64" ? { cAssumptions: ["32-bit int", "64-bit long long", "two's-complement signed casts truncate to low bits", "arithmetic signed right shift"] } : {}),
        ...(warnings.length ? { warnings } : {}) };
    let budget = Math.min(maxCases, Math.floor(1_000_000 / (2 * info.nodes)));
    let blocks = 0, projections = 0;
    let checked = 0, exhausted = false;
    let deferred;
    const cache = new Map();
    // Reject oversized or out-of-range generated expressions. Errors in the
    // original expression have already been reported above.
    function generated(text) {
        try {
            return inspect(text, options);
        }
        catch (e) {
            if (e instanceof NumericError)
                return undefined;
            throw e;
        }
    }
    function attempt(source, original) {
        let best = source, after = original, method = "unchanged";
        const reduced = show(reduce(original, options));
        const simplified = generated(reduced);
        if (simplified && simplified.nodes < after.nodes) {
            best = reduced;
            after = simplified;
            method = "identities";
        }
        if (after.nodes <= 1)
            return { best, after, method };
        const abstract = after.shape === "general" ? abstractWords(after.ast, after.names) : undefined;
        const outer = abstract?.count ? generated(show(abstract.outer)) : undefined;
        const target = outer && outer.nodes > 1 ? outer : after;
        const text = target === outer ? show(target.ast) : best;
        const [x, y] = target.names;
        const zeros = Object.fromEntries(target.names.map(name => [name, "0"]));
        const offset = evaluateWord(target.ast, options.width, options.signed, zeros).value;
        // Abstract words can be correlated in the original expression. For
        // example, distributivity can make a difference of products constant.
        if (solver && original === info && target === outer) {
            const origin = Object.fromEntries(info.names.map(name => [name, "0"]));
            const value = String(evaluateWord(info.ast, options.width, options.signed, origin).value);
            const result = generated(value);
            if (result && result.nodes < info.nodes)
                deferred = { text: value, result };
        }
        const forms = [String(offset), ...target.names];
        if (target.names.length === 2 && target.nodes > 3) {
            forms.push(...["+", "-", "^", "&", "|"].map(op => `${x} ${op} ${y}`), `${y} - ${x}`);
        }
        if (target.names.length > 2 && 2 * target.names.length - 1 < target.nodes) {
            for (const op of ["+", "^", "&", "|"])
                forms.push(target.names.join(` ${op} `));
        }
        function tryForm(form, synthesized) {
            const candidate = generated(form);
            if (!candidate || candidate.nodes >= target.nodes)
                return;
            const restored = target === outer && abstract ? show(abstract.restore(candidate.ast)) : form;
            const result = generated(restored);
            if (!result || result.nodes >= after.nodes)
                return;
            if (checked >= budget) {
                exhausted = true;
                return;
            }
            const proof = compareWords(text, form, options, budget - checked, false);
            if (!("checked" in proof))
                return;
            checked += proof.checked;
            if (proof.status === "unknown") {
                exhausted = true;
                // Save one unresolved whole-expression proposal. Do not launch
                // a separate solver process for every intermediate rewrite.
                if (solver && original === info && !deferred)
                    deferred = { text: restored, result };
            }
            if (!proof.verified)
                return;
            best = restored;
            after = result;
            method = target === outer ? "substitution" : synthesized ? "semilinear" : proof.method;
        }
        for (const form of forms) {
            tryForm(form, false);
            if (after.nodes === 1 || checked >= budget)
                break;
        }
        if (target.shape !== "general" && after.nodes > 3 && checked < budget) {
            // Reserve half the remaining assignments to verify the reconstruction.
            const synthesis = synthesize(target.ast, target.names, options, Math.floor((budget - checked) / 2));
            if (synthesis) {
                checked += synthesis.cases;
                for (const form of synthesis.forms)
                    tryForm(form, true);
            }
            else
                exhausted = true;
        }
        return { best, after, method };
    }
    // Try the whole expression first. When it mixes bit positions, simplify
    // maximal children independently, then revisit the parent. Memoize equal
    // subtrees and retain only replacements with fewer AST nodes.
    function local(node) {
        if (node.type === "literal" || node.type === "variable" || checked >= budget)
            return node;
        const key = show(node);
        const hit = cache.get(key);
        if (hit)
            return hit;
        const part = generated(key);
        if (!part || part.nodes <= 3)
            return node;
        const result = optimize(key, part).after.ast;
        cache.set(key, result);
        return result;
    }
    function optimize(text, input) {
        const first = attempt(text, input);
        const { ast, shape, nodes } = first.after;
        if (shape !== "general" || nodes <= 3 || checked >= budget)
            return first;
        let rebuilt;
        if (ast.type === "unary")
            rebuilt = { ...ast, child: local(ast.child) };
        else if (ast.type === "binary")
            rebuilt = { ...ast, left: local(ast.left), right: local(ast.right) };
        else
            return first;
        const next = show(rebuilt), parsed = generated(next);
        if (!parsed || parsed.nodes >= nodes)
            return first;
        return { ...attempt(next, parsed), method: "subexpressions" };
    }
    let start = info, source = expression;
    const reducedRoot = !options.signed && info.shape === "general" && info.nodes > 5 ? reduce(info, options) : undefined;
    if (reducedRoot && (reducedRoot.type === "binary" || reducedRoot.type === "unary")) {
        const algebra = normalizeWord(reducedRoot, options.width, budget, solver === "native");
        blocks = algebra.blocks;
        projections = algebra.projections;
        checked += algebra.checked;
        exhausted ||= algebra.limited;
        const reduced = show(algebra.ast);
        const parsed = generated(reduced);
        if (parsed && parsed.nodes < info.nodes) {
            start = parsed;
            source = reduced;
            // Charge work already done at the original size. Smaller trees
            // can use more of the remaining assignments within the same cap.
            budget = Math.min(maxCases, checked + Math.floor((500_000 - checked * info.nodes) / start.nodes));
        }
    }
    let { best, after, method } = optimize(source, start);
    if (start !== info && method === "unchanged")
        method = projections ? "word_algebra_bdd" : "word_algebra";
    let verificationMethod;
    const candidate = best === expression ? deferred?.text : best;
    if (solver && candidate !== undefined) {
        const proof = expressionEquivalence(expression, candidate, options, maxCases, solver);
        verificationMethod = "method" in proof ? proof.method : solver;
        if (proof.verified && best === expression && deferred) {
            best = deferred.text;
            after = deferred.result;
            method = verificationMethod;
        }
        else if (!proof.verified && (best !== expression || proof.status !== "counterexample")) {
            if (pseudo?.opaqueWords)
                return { ...facts, status: "unknown", verified: false, equivalent: null,
                    reason: "Could not prove independence from all abstracted operands" };
            return { ...facts, changed: false, expression, method: verificationMethod, checked, verified: false,
                rejectedExpression: candidate, status: proof.status, equivalent: proof.equivalent,
                ...("reason" in proof ? { reason: proof.reason } : {}),
                ...("counterexample" in proof ? { counterexample: proof.counterexample } : {}) };
        }
    }
    const changed = best !== expression;
    if (pseudo?.opaqueWords && after.names.some(name => name.startsWith("_opaque"))) {
        return { ...facts, status: "unsupported", verified: false, equivalent: null,
            reason: "The return word still depends on an abstracted byte, rotation or remainder" };
    }
    return { ...facts, status: changed ? "verified" : "unchanged", expression: best, changed,
        ...(blocks > 1 ? { blocks } : {}), ...(projections ? { projections } : {}),
        eliminatedVariables: (pseudo?.parameters ?? info.names).filter(name => !after.names.includes(name)),
        ...(solver && changed ? { verification: solver, verificationMethod } : {}),
        verified: changed, method, checked, after: summary(after), budgetExhausted: exhausted || checked >= budget && !changed };
}
