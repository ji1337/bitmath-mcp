import { describe, expect, it } from "vitest";
import { evaluateExpression, evaluateWord, parseExpression, parseWordExpression, show, type Step } from "./Expression.js";
import { unsignedReturn } from "./WordInput.js";
import { hexRaysReturn } from "./HexRaysInput.js";
import { expressionEquivalence, expressionSimplify } from "./Symbolic.js";
import { normalizeWord } from "./WordAlgebra.js";

describe("word expression proofs", () => {
    it("uses the promoted left type for Hex-Rays shifts, including after assignment and casts", () => {
        let seed = 0x80000000n;
        for (const width of [32, 64] as const) {
            const type = width === 32 ? "int" : "__int64";
            const sign = 1n << BigInt(width - 1);
            const values = [0n, 1n, sign - 1n, sign, sign + 1n, -1n, ...Array.from({ length: 12 }, () =>
                seed = BigInt.asUintN(64, seed * 6364136223846793005n + 1n))];
            for (const k of [0, 1, width - 1]) {
                const run = (body: string) => {
                    const input = hexRaysReturn(type + " f(" + type + " x) { " + body + " }", width);
                    const tree = parseWordExpression(input.expression);
                    return (x: bigint) => evaluateWord(tree, width, false, { x: String(x) }).value;
                };
                const arithmetic = run("return x >> " + k + "u;");
                const logical = run("return (unsigned " + type + ")x >> " + k + ";");
                const assigned = run("unsigned " + type + " u; u=x; u >>= " + k + "; return u;");
                const recast = run("unsigned " + type + " u; u=x; return (" + type + ")u >> " + k + ";");
                const compound = run("x += 1; x ^= 0x80; x >>= " + k + "; return x;");
                for (const v of values) {
                    const raw = BigInt.asUintN(width, v);
                    const ashr = (n: bigint) => BigInt.asUintN(width, BigInt.asIntN(width, n) >> BigInt(k));
                    expect(arithmetic(raw)).toBe(ashr(raw));
                    expect(logical(raw)).toBe(raw >> BigInt(k));
                    expect(assigned(raw)).toBe(raw >> BigInt(k));
                    expect(recast(raw)).toBe(ashr(raw));
                    expect(compound(raw)).toBe(ashr((raw + 1n) ^ 0x80n));
                }
            }
        }
    });

    it("honors integer promotion, assignment order and partial storage before a shift", () => {
        const run = (body: string, x: bigint, width: 32 | 64 = 32) => {
            const t = width === 32 ? "int" : "__int64";
            const input = hexRaysReturn(t + " f(" + t + " x) { " + body + " }", width);
            return evaluateWord(parseWordExpression(input.expression), width, false, { x: String(x) }).value;
        };
        expect(run("return x >> 1;", 0x80000000n)).toBe(0xc0000000n);
        expect(run("return (x + 0u) >> 1;", 0x80000000n)).toBe(0x40000000n);
        expect(run("return (x ^ 0x80000000) >> 1;", 0n)).toBe(0x40000000n);
        expect(run("return (x ^ 1) >> 31;", 0x80000000n)).toBe(0xffffffffn);
        expect(run("return (int32_t)x >> 1;", 0x80000000n, 64)).toBe(0xffffffffc0000000n);
        expect(run("return (unsigned int)x >> 1;", 0xffffffff80000000n, 64)).toBe(0x40000000n);
        expect(run("return (x + 0u) >> 1;", 0x8000000000000000n, 64)).toBe(0xc000000000000000n);
        expect(run("return (~(unsigned int)x) >> 1;", 0n, 64)).toBe(0x7fffffffn);
        expect(run("x *= x + 1; x -= 2; x <<= 1; x |= 1; x &= 15; return x;", 3n)).toBe(5n);
        expect(run("LOBYTE(x) += 1; HIBYTE(x) ^= 0x80; return x;", 0x123456ffn)).toBe(0x92345600n);
        expect(run("_BYTE b; b=x; b += 1; b >>= 1; return b;", 255n)).toBe(0n);
    });

    it("uses storage width for Hex-Rays fields, fixed rotations and concatenation", () => {
        const word = (body: string, width: 32 | 64) => {
            const type = width === 64 ? "__int64" : "int";
            const input = hexRaysReturn(`${type} f(${type} x) { ${body} }`, width);
            const ast = parseWordExpression(input.expression);
            return (x: bigint) => evaluateWord(ast, width, false, { x: String(x) }).value;
        };
        expect(word("_WORD v; v=x; return HIBYTE(v);", 32)(0x12345678n)).toBe(0x56n);
        expect(word("return HIBYTE(x);", 32)(0x12345678n)).toBe(0x12n);
        expect(word("HIWORD(x) = 0x123456; return x;", 32)(0xaabbccddn)).toBe(0x3456ccddn);
        expect(word("LODWORD(x) = 0x5678; return x;", 64)(0xaabbccddeeff1122n)).toBe(0xaabbccdd00005678n);
        expect(word("return __PAIR16__(0x123, x);", 32)(0xabcdefn)).toBe(0x23efn);
        for (const bytes of [1, 2, 4, 8]) {
            const bits = BigInt(bytes * 8);
            for (const count of [0n, 1n, bits - 1n, bits, bits + 3n]) {
                const left = word(`return __ROL${bytes}__(x,${count});`, 64);
                const right = word(`return __ROR${bytes}__(x,${count});`, 64);
                const n = count % bits, mask = (1n << bits) - 1n;
                for (const x of [0n, 1n, mask, 0xfedcba9876543210n]) {
                    const value = x & mask;
                    expect(left(x)).toBe(((value << n) | (value >> (bits - n))) & mask);
                    expect(right(x)).toBe(((value >> n) | (value << (bits - n))) & mask);
                }
            }
        }
    });

    it("proves reordered products inside larger expressions without accepting unrelated operands", () => {
        const word = { width: 32, signed: false, overflow: "wrap" } as const;
        const compare = (a: string, b: string) => expressionEquivalence(a, b, word, 512, "native");
        expect(compare("(a * b + c) ^ 0x42", "66 ^ (c + (b * a))")).toMatchObject({
            verified: true, method: "commutativity" });
        expect(compare("((x*y) >> 3) << 3", "(y*x) & 0xfffffff8")).toMatchObject({ verified: true });
        expect(compare("((x*y) >> 3) << 3", "_product0 & 0xfffffff8")).not.toMatchObject({ verified: true });
        expect(compare("a*b - c", "c - b*a")).toMatchObject({ status: "counterexample" });
        expect(compare("(x|y)-(y&x)", "x^y")).toMatchObject({ verified: true });
    });

    it("preserves a low-word cast under a 64-bit unsigned product", () => {
        const word = { width: 64, signed: false, overflow: "wrap" } as const;
        const code = "__int64 __fastcall sample(__int64 x) { return 2LL * ((unsigned int)x & 0xFFFFFFFD) - (x ^ 2); }";
        const r = expressionSimplify(code, word, 512, "native", "hexrays");
        if (!("expression" in r) || !r.expression) throw new Error("Expected a return word");
        const actual = evaluateWord(parseWordExpression(r.expression), 64, false, {x:"0x100000002"}).value;
        expect(actual).toBe(BigInt.asUintN(64, -(1n << 32n)));
    });

    it("shares identical syntax without conflating cast types or literal suffixes", () => {
        const tree = parseWordExpression("((int32_t)a + 1U) ^ ((int32_t)a + 1U)", true);
        if (tree.type !== "binary") throw new Error("Missing operands");
        expect(tree.left).toBe(tree.right);
        for (const text of ["(int32_t)a ^ (uint32_t)a", "1U + 1ULL", "(a-b) ^ (b-a)"]) {
            const other = parseWordExpression(text, true);
            if (other.type !== "binary") throw new Error("Missing operands");
            expect(other.left).not.toBe(other.right);
        }
    });

    it("preserves the C operand width for casts, shifts and multiplication", () => {
        const value = (expr: string, x: bigint) => {
            const formula = unsignedReturn(`uint64_t f(uint64_t x) { return ${expr}; }`, 64);
            return evaluateWord(parseWordExpression(formula.expression), 64, false, { x: String(x) }).value;
        };
        for (const x of [0n, 1n, 0x7fffffffn, 0x80000000n, 0xffffffffn, 0x1234567880000000n,
            0x7fffffffffffffffn, 0x8000000000000000n, 0xffffffffffffffffn]) {
            const u32 = BigInt.asUintN(32, x), i32 = BigInt.asIntN(32, x);
            const u64 = (v: bigint) => BigInt.asUintN(64, v);
            expect(value("(uint64_t)(int32_t)x", x)).toBe(u64(i32));
            expect(value("(uint64_t)(uint32_t)x", x)).toBe(u32);
            expect(value("(uint64_t)((int32_t)x >> 1)", x)).toBe(u64(i32 >> 1n));
            expect(value("(int64_t)(int32_t)x >> 63", x)).toBe(u64(i32 >> 31n));
            expect(value("(int64_t)x >> 63", x)).toBe(u64(BigInt.asIntN(64, x) >> 63n));
            expect(value("(uint32_t)x >> 31", x)).toBe(u32 >> 31n);
            expect(value("(uint32_t)x * (uint32_t)x", x)).toBe(BigInt.asUintN(32, x*x));
            expect(value("(uint64_t)(uint32_t)x * (uint32_t)x", x)).toBe(u32*u32);
            expect(value("((uint32_t)x + 1U) >> 1", x)).toBe(BigInt.asUintN(32, x+1n) >> 1n);
            expect(value("((uint32_t)x + 1ULL) >> 1", x)).toBe((u32+1n) >> 1n);
            expect(value("(int32_t)x + 0xffffffffffffffffULL", x)).toBe(u64(i32-1n));
        }
    });

    it("negates C literals before widening and keeps ordinary word inputs strict", () => {
        for (const [expr, expected] of [["-1ULL", 0xffffffffffffffffn], ["(uint64_t)-1", 0xffffffffffffffffn],
            ["(uint64_t)-1U", 0xffffffffn], ["(uint64_t)(int32_t)-1", 0xffffffffffffffffn],
            ["-(uint32_t)2", 0xfffffffen]] as const) {
            const code = unsignedReturn(`uint64_t f(void) { return ${expr}; }`, 64);
            expect(evaluateWord(parseWordExpression(code.expression), 64, false, {}).value).toBe(expected);
        }
        const mask = unsignedReturn("uint32_t f(uint32_t x) { return x & - ( 1U ); }");
        expect(evaluateWord(parseWordExpression(mask.expression), 32, false, {x:"42"}).value).toBe(42n);
        expect(() => evaluateWord(parseWordExpression("-1"), 32, false, {})).toThrow();
    });

    it("moves only exact multiples of a logical shift into a mask", () => {
        const options = { signed: false, width: 64, overflow: "wrap" } as const;
        const check = (a: string, b: string) => expressionEquivalence(a, b, options, 128, "native");
        expect(check("((x & 0xffffffff) >> 31) << 32", "2*(x & 0x80000000)")).toMatchObject({ verified: true });
        expect(check("((x & 0xffffffff) >> 31) << 30", "x & 0x80000000")).toMatchObject({ status: "counterexample" });
        expect(check("(x & 0xffff) - 2*(x & 0x8000)", "(x & 0x7fff) - (x & 0x8000)"))
            .toMatchObject({ verified: true });
    });

    it("proves general word identities with decision diagrams and replays differing bits", () => {
        const options = { width: 32, signed: true, overflow: "wrap" } as const;
        const prove = (left: string, right: string) => expressionEquivalence(left, right, options, 1, "bdd");
        expect(prove("(x ^ y) + 2 * (x & y)", "x+y")).toMatchObject({ method: "bdd", verified: true });
        expect(prove("x >> 32", "x >> 31")).toMatchObject({ verified: true });
        expect(prove("x >>> 32", "0")).toMatchObject({ verified: true });
        expect(prove("x >> 8", "x >>> 8")).toMatchObject({ status: "counterexample", equivalent: false,
            counterexample: { variables: { x: "-2147483648" } } });
        expect(prove("1", "0")).toMatchObject({ status: "counterexample" });
        expect(prove("x*y", "y*x")).toMatchObject({ status: "unknown", equivalent: null, verified: false });
        expect(expressionEquivalence("x*(y+z)", "x*y+x*z", { ...options, width: 5 }, 1, "native"))
            .toMatchObject({ method: "bdd", verified: true, previousChecks: 1 });
    });

    it("compares BDD decisions with exhaustive four-bit arithmetic and checks every witness", () => {
        const formulas = ["x", "0", "-x", "x-y", "x+(-y)", "x*y", "y*x", "x | y", "~(~x & ~y)",
            "(x ^ y) + 2*(x & y)", "x+y", "x>>2", "x>>>2", "x<<1", "x+x", "x&~x"];
        for (const signed of [true, false]) {
            const word = { width: 4, signed, overflow: "wrap" } as const;
            const trees = formulas.map(f => parseExpression(f));
            const tables = trees.map(tree => Array.from({length: 256}, (_, i) => {
                const input = (v: number) => String(signed && v >= 8 ? v - 16 : v);
                return evaluateWord(tree, 4, signed, { x: input(i >> 4), y: input(i & 15) }).value;
            }));
            for (const [i, left] of formulas.entries()) for (const [j, right] of formulas.entries()) {
                const r = expressionEquivalence(left, right, word, 1, "bdd");
                expect(r.equivalent, `${left} vs ${right}`).toBe(tables[i].every((v, k) => v === tables[j][k]));
                if ("counterexample" in r && r.counterexample) {
                    const vars = r.counterexample.variables;
                    expect(evaluateWord(trees[i], 4, signed, vars).value).not.toBe(evaluateWord(trees[j], 4, signed, vars).value);
                }
            }
        }
    });

    it("collects products in the word ring without treating arithmetic multiplication as AND", () => {
        const options = { signed: false, width: 32, overflow: "wrap" } as const;
        const check = (left: string, right: string) => expressionEquivalence(left, right, options, 512);
        expect(check("(x|y)*(x&y) + (x&~y)*(~x&y)", "x*y")).toMatchObject({ verified: true, method: "word_algebra" });
        expect(check("(x+65536*y)*(x-65536*y)", "x*x")).toMatchObject({ verified: true });
        expect(check("x*x", "x")).toMatchObject({ status: "counterexample" });
        expect(check("((x>>5)<<5) + (x&31)", "x")).toMatchObject({ verified: true });
        expect(check("(x*x)&2", "0")).toMatchObject({ verified: true });
        expect(check("(x*(x+1)*(x+2)*(x+3)) & 7", "0")).toMatchObject({ verified: true });
        expect(check("(x>>8)&1", "0")).toMatchObject({ status: "counterexample" });
        expect(check("((x>>12)&1)", "0")).toMatchObject({ status: "unknown" });
    });

    it("reverses complementary rotations only when the shifted inputs agree", () => {
        const options = { signed: false, width: 16, overflow: "wrap" } as const;
        const a = "(((x << 4) | (x >> 12)) ^ 0x1234)";
        const result = expressionSimplify(`((${a} >> 4) | (${a} << 12)) ^ 0x4123`, options, 256);
        expect(result).toMatchObject({ verified: true, expression: "x" });
        expect(expressionEquivalence("(((x << 4) | (y >> 12)) >> 4) | (((x << 4) | (y >> 12)) << 12)", "x",
            options, 256)).not.toMatchObject({ equivalent: true });
    });

    it("cancels rotated XOR terms and factors shared products across complementary masks", () => {
        const options = { signed: false, width: 16, overflow: "wrap" } as const;
        const rotate = (word: string, n: number) => `(((${word}) << ${n}) | ((${word}) >> ${16 - n}))`;
        const mixed = rotate(`x ^ ${rotate("y", 5)}`, 13);
        const check = (a: string, b: string) => expressionEquivalence(a, b, options, 512);
        expect(check(`${mixed} ^ ${rotate("x", 13)}`, rotate("y", 2)))
            .toMatchObject({ verified: true, method: "word_algebra" });
        expect(check(`${mixed} ^ ${rotate("x", 13)}`, rotate("y", 3)))
            .toMatchObject({ status: "counterexample" });
        const sum = "(t & 0xa55a)*x + (t & 0x5aa5)*x + t*y - 2*t*(y&x)";
        expect(expressionSimplify(sum, options, 512, "native"))
            .toMatchObject({ verified: true, after: { nodes: 5 } });
        expect(check(sum, "t * (x ^ y)")).toMatchObject({ verified: true });
    });

    it("includes every bit pulled in by nested logical right shifts in residue proofs", () => {
        const options = { signed: false, width: 32, overflow: "wrap" } as const;
        const check = (s: string) => expressionEquivalence(s, "0", options, 512);
        expect(check("((x*x) & ((x*x) >> 1)) & 4")).toMatchObject({ method: "word_algebra", verified: true });
        expect(check("(x & ((x >> 2) >>> 3)) & 1")).toMatchObject({ status: "counterexample" });
        expect(check("(x & ((x >> 4) >>> 7)) & 1")).toMatchObject({ status: "unknown" });
    });

    it("proves products of masked residues only when every input path is covered", () => {
        const options = { signed: false, width: 32, overflow: "wrap" } as const;
        const square = "(3 & ((x >> 3) * (x >> 3)))";
        const product = `${square} * (${square} - 1)`;
        expect(expressionEquivalence(product, "0", options, 128))
            .toMatchObject({ verified: true, method: "word_algebra" });
        expect(expressionEquivalence(product, "0", options, 8)).toMatchObject({ status: "unknown" });
        expect(expressionEquivalence(`${square} * (${square} - 1 + (x >> 16))`, "0", options, 128))
            .toMatchObject({ status: "unknown" });
        expect(expressionEquivalence(`${square} * (${square} - 1 + y)`, "0", options, 512))
            .toMatchObject({ status: "counterexample" });
    });

    it("tracks forced and complemented bits through masked XOR shifts", () => {
        const options = { signed: false, width: 32, overflow: "wrap" } as const;
        const word = "((x + y) >> 5)";
        for (const forced of [`(0xff | ${word})`, `(${word} | 0xff)`]) {
            const e = `(~${forced} << 3) ^ ((${word} & 0xffffff00) << 3)`;
            expect(expressionEquivalence(e, "0xfffff800", options, 64))
                .toMatchObject({ verified: true, method: "word_algebra" });
            expect(expressionEquivalence(e, "0xfffff801", options, 64))
                .toMatchObject({ status: "counterexample" });
        }
    });

    it("cancels masked XOR shifts while retaining bits lost on a change of direction", () => {
        const options = { signed: false, width: 32, overflow: "wrap" } as const;
        const word = "(x ^ ((x << 5) & 0xfff))";
        const chain = `${word} ^ ((${word} << 5) & 0xfff) ^ ((x << 10) & 0xfff)`;
        expect(expressionSimplify(chain, options, 256, "native"))
            .toMatchObject({ expression: "x", verificationMethod: "word_algebra" });
        const reverse = "((x << 5) >> 3) ^ (x << 2)";
        expect(expressionEquivalence(reverse, "(x << 2) & 0xe0000000", options, 128, "native"))
            .toMatchObject({ verified: true });
        expect(expressionEquivalence(reverse, "0", options, 128, "native"))
            .toMatchObject({ status: "counterexample" });
    });

    it("proves constant and variable subtrees before combining a larger product", () => {
        const options = { signed: false, width: 32, overflow: "wrap" } as const;
        const constant = "((x >> 8) + ((~x) >> 8))";
        expect(expressionSimplify(constant, options, 64, "native"))
            .toMatchObject({ verified: true, projections: 1, expression: "16777215" });
        const variable = `(${constant} ^ 0xffffff ^ y)`;
        expect(expressionSimplify(`${variable} * z`, options, 64, "native"))
            .toMatchObject({ verified: true, projections: 1, eliminatedVariables: ["x"], expression: "(y * z)" });
        expect(expressionEquivalence(`${variable} ^ (x >> 31)`, "y", options, 64, "native"))
            .toMatchObject({ status: "counterexample" });
    });

    it("lifts masked coefficients only at invisible bits and accounts for the XOR offset", () => {
        const options = { signed: false, width: 8, overflow: "wrap" } as const;
        const run = (s: string) => expressionSimplify(s, options, 512, "native");
        expect(run("3*x - 22*(x&15) + 29 + y")).toMatchObject({
            expression: "0x13 * (x ^ 0xf) + y", verified: true });
        expect(run("3*x - 22*(x&15) + 157 + y")).toMatchObject({
            expression: "0x13 * (x ^ 0x8f) + y", verified: true });
        expect(run("6*x - 12*(x&7) + 42 + y")).toMatchObject({
            expression: "0x6 * (x ^ 0x7) + y", verified: true });
        expect(expressionEquivalence("3*x - 21*(x&15) + 29", "19*(x ^ 15)", options, 512))
            .toMatchObject({ status: "counterexample" });
    });

    it("compares bounded algebraic rewrites against independent small-word evaluation", () => {
        let seed = 0x51da42;
        const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
        const build = (depth: number): string => {
            if (!depth) return ["x","y","1","2","3","5","6","7"][next() >>> 29];
            const op = ["&","|","^","+","-","*","<<",">>"][next() >>> 29];
            const child = build(depth - 1);
            return `(${next() >>> 31 ? "~" : ""}${child} ${op} ${op.length === 2 ? next() % 5 : build(depth - 1)})`;
        };
        for (let i = 0; i < 64; i++) {
            const tree = parseExpression(build(3));
            const reduced = normalizeWord(tree, 3, 128).ast;
            for (let x = 0; x < 8; x++) for (let y = 0; y < 8; y++) {
                const vars = { x: String(x), y: String(y) };
                expect(evaluateWord(reduced, 3, false, vars).value, show(tree)).toBe(evaluateWord(tree, 3, false, vars).value);
            }
        }
    });

    it("reconstructs masked coefficients, offsets and sums with several inputs", () => {
        const options = { signed: false, width: 32, overflow: "wrap" } as const;
        const examples = [
            ["3*(x^y) + 6*(x&y) + 5*z + 7", "3*x + 3*y + 5*z + 7"],
            ["(x & 0x0f) + (x & 0x30) + (x & 0xc0)", "x & 255"],
            ["((x|y) - (x&y)) + 2*(x&y) + z", "x+y+z"],
            ["x + 0x55 - 2*(x & 0x55)", "x ^ 0x55"],
            ["(x ^ y) + ((x & y) << 1)", "x + y"],
            ["(x&y) + (x|y) - 3*x - 3*y", "0 - 2*x - 2*y"]
        ];
        for (const [input, reference] of examples) {
            const result = expressionSimplify(input, options, 16384);
            expect(result, input).toMatchObject({ changed: true, verified: true });
            if (!("after" in result)) throw new Error("Missing expression");
            expect(result.after.nodes).toBeLessThan(result.before.nodes);
            expect(expressionEquivalence(result.expression, reference, options, 16384)).toMatchObject({ equivalent: true });
        }
    });

    it("uses the same substitution for repeated words without capturing caller names", () => {
        const options = { signed: false, width: 32, overflow: "wrap" } as const;
        expect(expressionSimplify("((x*y) ^ _word0) + 2*((y*x) & _word0)", options, 4096))
            .toMatchObject({ method: "substitution", verified: true, after: { nodes: 5 } });
        expect(expressionSimplify("((x ^ y) + 2 * (x & y)) * z", { ...options, signed: true }, 4096))
            .toMatchObject({ method: "subexpressions", verified: true, after: { nodes: 5 } });
        expect(expressionSimplify("(x * y) - (y * x)", options, 4096))
            .toMatchObject({ verified: true, expression: "0" });
        expect(expressionEquivalence("x << y", "x", options, 100)).toMatchObject({ status: "unsupported" });
        expect(expressionEquivalence("x >>> 32", "0", options, 4)).toMatchObject({ status: "unknown" });
        expect(expressionEquivalence("x << 32", "0", options, 64)).toMatchObject({ status: "verified" });
    });

    it("replays generated reductions independently for every byte and both signednesses", () => {
        for (const signed of [false, true]) {
            const options = { signed, width: 8, overflow: "wrap" } as const;
            for (const input of ["5*(x&0x55)+5*(x&0xaa)+3", "(x&0x01)+(x&0x80)+(x&0x20)", "x+85-2*(x&85)"]) {
                const reduced = expressionSimplify(input, options, 512);
                expect(reduced, input).toMatchObject({ verified: true });
                if (!("expression" in reduced)) throw new Error("Missing reduction");
                for (let i = 0; i < 256; i++) {
                    const x = signed && i >= 128 ? i - 256 : i;
                    const args = { ...options, domain: "fixed_width_integer", variables: { x } } as const;
                    const result = evaluateExpression(reduced.expression, args);
                    const expected = input.startsWith("5") ? 5*i+3 : input.startsWith("(") ? i & 0xa1 : i ^ 85;
                    expect(result).toMatchObject({ bits: { hexadecimal: "0x" + (expected & 255).toString(16).padStart(2, "0") } });
                }
            }
        }
    });

    it.runIf(process.env.BITMATH_Z3_PATH)("checks signed shifts and non-linear identities with the configured Z3 executable", () => {
        const options = { signed: true, width: 5, overflow: "wrap" } as const;
        const proof = (left: string, right: string) => expressionEquivalence(left, right, options, 1, "z3");
        expect(proof("x*(y+z)", "x*y + x*z")).toMatchObject({ verified: true, method: "z3" });
        expect(proof("x >> 32", "x >> 4")).toMatchObject({ verified: true });
        expect(proof("x >>> 32", "0")).toMatchObject({ verified: true });
        expect(proof("x >> 1", "x >>> 1")).toMatchObject({ status: "counterexample", equivalent: false });
        expect(proof("x & 1", "x")).toMatchObject({ status: "counterexample" });
        expect(expressionSimplify("((x+y) ^ z) + 2*((x+y) & z)", options, 512, "z3"))
            .toMatchObject({ changed: true, verified: true, verification: "z3" });
        expect(expressionSimplify("x*(y+z)-x*y-x*z", options, 8, "z3"))
            .toMatchObject({ changed: true, verified: true, expression: "0", method: "z3" });
        expect(expressionSimplify("x & (x-1)", options, 2, "z3"))
            .toMatchObject({ changed: false, verified: false });
    });
    it("exhausts all pairs for general expressions and handles signed boundary patterns", () => {
        const options = { signed: true, width: 4, overflow: "wrap" } as const;
        expect(expressionEquivalence("x*y", "y*x", options, 256)).toMatchObject({
            method: "exhaustive", status: "verified", checked: 256
        });
        expect(expressionEquivalence("x*y", "y*x", options, 255)).toMatchObject({ status: "unknown", equivalent: null });
        expect(expressionEquivalence("x & 0x7", "x", options, 5)).toMatchObject({
            status: "counterexample", counterexample: { variables: { x: "-8" }, right: { hexadecimal: "0x8" } }
        });
        expect(expressionEquivalence("x", "x & 0xf", options, 5)).toMatchObject({ verified: true });
        expect(expressionSimplify("x & 0xf", options, 5)).toMatchObject({ expression: "x" });
        expect(expressionEquivalence("~(x + y)", "~x - y", options, 13)).toMatchObject({ verified: true });
        expect(expressionEquivalence("x ^ x", "0", { ...options, width: 1 }, 2)).toMatchObject({ verified: true });
        expect(expressionEquivalence("x ^ x", "0", { ...options, width: 1024 }, 1025)).toMatchObject({ verified: true });
    });

    it("agrees with independent full-domain comparisons on small words", () => {
        const options = { signed: false, width: 3, overflow: "wrap" } as const;
        const expressions: [string, (x: number, y: number) => number][] = [
            ["x + y", (x,y) => x+y], ["(x ^ y) + 2 * (x & y)", (x,y) => (x^y)+2*(x&y)],
            ["x", x => x], ["(x & 5) + (x & 2)", x => (x&5)+(x&2)], ["x & 1", x => x&1],
            ["~(x + y)", (x,y) => ~(x+y)], ["~x - y", (x,y) => ~x-y],
            ["(x + y) & 4", (x,y) => (x+y)&4], ["(x * y) - (y * x)", (x,y) => x*y-y*x],
            ["0", () => 0], ["x & (x - 1)", x => x&(x-1)], ["3 * (x | 2) + 7", x => 3*(x|2)+7]
        ];
        for (const [left, a] of expressions) for (const [right, b] of expressions) {
            let same = true;
            for (let x = 0; x < 8; x++) for (let y = 0; y < 8; y++) {
                if ((a(x,y) & 7) !== (b(x,y) & 7)) same = false;
            }
            const result = expressionEquivalence(left, right, options, 64);
            expect(result.equivalent, `${left} vs ${right}`).toBe(same);
            if ("counterexample" in result && result.counterexample) {
                const { x = "0", y = "0" } = result.counterexample.variables;
                expect(a(+x,+y) & 7).not.toBe(b(+x,+y) & 7);
            }
        }
    });
});

describe("typed expression evaluation", () => {
    it("matches native BigInt word arithmetic at sign boundaries and nonstandard widths", () => {
        let seed = 0x13579bdfn;
        for (const width of [1, 2, 7, 8, 16, 31, 32, 53, 63, 64, 65, 128, 1024]) {
            const sign = 1n << BigInt(width - 1);
            for (const signed of [false, true]) {
                const fit = (n: bigint) => signed ? BigInt.asIntN(width, n) : BigInt.asUintN(width, n);
                for (const bits of [0n, sign - 1n, sign, -1n, ...Array.from({ length: 8 }, () => {
                    seed = BigInt.asUintN(1024, seed * 6364136223846793005n + 1n);
                    return seed;
                })]) {
                    const x = fit(bits), y = fit(~seed), count = width - 1;
                    const steps: Step[] = [
                        { name: "x", op: "input", width, signed, value: String(x) },
                        { name: "y", op: "input", width, signed, value: String(y) },
                        { name: "sum", op: "add", left: "x", right: "y" },
                        { name: "product", op: "multiply", left: "sum", right: "x" },
                        { name: "shift", op: "shift_right", left: "x", count },
                        { name: "logical", op: "logical_shift_right", left: "x", count },
                        { name: "raw", op: "cast", mode: "reinterpret", from: "x", width, signed: !signed }
                    ];
                    if (width > 1) steps.push({ name: "low", op: "cast", mode: "truncate", from: "product", width: 1, signed: false });
                    const result = evaluateExpression(steps, { domain: "fixed_width_integer", overflow: "wrap" });
                    const decimal = (n: bigint) => ({ value: { decimal: String(n) } });
                    expect(result).toMatchObject({ results: {
                        sum: decimal(fit(x + y)), product: decimal(fit((x + y) * x)),
                        shift: decimal(x >> BigInt(count)), logical: decimal(fit(BigInt.asUintN(width, x) >> BigInt(count))),
                        raw: decimal(signed ? BigInt.asUintN(width, x) : BigInt.asIntN(width, x)),
                        ...(width > 1 ? { low: decimal(((x + y) * x) & 1n) } : {})
                    } });
                }
            }
        }
    });
    it("documents ambiguous numeric conventions and accepts leading decimal points", () => {
        expect(evaluateExpression("round(-2.5)", { domain: "number" })).toMatchObject({ value: -2, warnings: [expect.stringContaining("JavaScript")] });
        expect(evaluateExpression("round_away(-2.5)", { domain: "number" })).toMatchObject({ value: -3 });
        expect(evaluateExpression("010 + 1", { domain: "bigint" })).toMatchObject({ value: { decimal: "11" }, warnings: [expect.stringContaining("0o")] });
        expect(evaluateExpression("0o10 + 1", { domain: "bigint" })).toMatchObject({ value: { decimal: "9" } });
        expect(evaluateExpression(".5 + x", { domain: "number", variables: { x: ".5" } })).toMatchObject({ value: 1 });
        expect(evaluateExpression(".5e1 + .5", { domain: "decimal" })).toMatchObject({ value: "5.5" });
        expect(evaluateExpression("-.5", { domain: "rational" })).toMatchObject({ value: "-1/2" });
    });
    it("wraps intermediate powers without limiting the exponent to the output width", () => {
        const options = { domain: "fixed_width_integer", signed: false, width: 32, overflow: "wrap" } as const;
        expect(evaluateExpression("3 ** 9000", options)).toMatchObject({ value: { decimal: "386712609" }, overflowed: true, informationLoss: true });
        expect(evaluateExpression("3 ** e", { ...options, width: 8, variables: { e: 9000 } })).toMatchObject({ value: { decimal: "33" } });
        expect(() => evaluateExpression("3 ** 9000", { domain: "bigint" })).toThrow(/Exponent/);
        expect(() => evaluateExpression("3 ** -1", options)).toThrow(/nonnegative/);
    });
    it("evaluates computed counts and wrapping exponents independently of the result width", () => {
        const options = { domain: "fixed_width_integer", signed: false, width: 3, overflow: "wrap" } as const;
        expect(evaluateExpression({
            count: "4 + 4",
            power: "2 ** (4 + 4)",
            namedPower: "2 ** count",
            shifted: "1 >> (1 << 3)",
            rotated: "rol(1, 4 + 4)",
            extended: "zext(1, 4 + 4)"
        }, options)).toMatchObject({ results: {
            count: { value: { decimal: "0" }, overflowed: true },
            power: { value: { decimal: "0" } },
            namedPower: { value: { decimal: "1" } },
            shifted: { value: { decimal: "0" }, overflowed: false },
            rotated: { value: { decimal: "4" }, overflowed: false },
            extended: { value: { decimal: "1" }, overflowed: false }
        } });
        expect(evaluateExpression("1 >> (4 + 4)", { ...options, overflow: "error" }))
            .toMatchObject({ value: { decimal: "0" }, overflowed: false });
        expect(evaluateExpression("mask(0, 4 - 1)", { domain: "bitvector", width: 3 }))
            .toMatchObject({ bits: { binary: "0b111" } });
    });
    it("reports the bits discarded by truncation without treating signedness as overflow", () => {
        const result = evaluateExpression([
            { name: "source", op: "input", value: "0xff", width: 16, signed: false },
            { name: "negative", op: "input", value: "-1", width: 16, signed: true },
            { name: "clean", op: "cast", from: "source", mode: "truncate", width: 8, signed: true },
            { name: "loss", op: "cast", from: "negative", mode: "truncate", width: 8, signed: true }
        ], { domain: "fixed_width_integer" });
        expect(result).toMatchObject({ results: {
            clean: { value: { decimal: "-1" }, bits: { hexadecimal: "0xff" }, overflowed: false },
            loss: { value: { decimal: "-1" }, overflowed: false, bitsDiscarded: true, informationLoss: true,
                warnings: ["Truncation discarded nonzero high bits"] }
        } });
        expect(result).not.toHaveProperty("results.clean.informationLoss");
    });
    it("preserves unary operands in a traced power", () => {
        const traced = evaluateExpression("(-2) ** 2", { domain: "bigint", trace: true });
        expect(traced).toMatchObject({ parsed: "((-2) ** 2)", value: { decimal: "4" } });
        if (!("parsed" in traced) || !traced.parsed) throw new Error("Missing trace");
        expect(evaluateExpression(traced.parsed, { domain: "bigint" })).toMatchObject({ value: { decimal: "4" } });
    });
    it("identifies binary64 input loss without flagging equivalent decimal spellings or computed values", () => {
        const options = { domain: "number", variables: { x: "9007199254740993" } } as const;
        expect(evaluateExpression("x > 0", options)).toMatchObject({ warnings: [expect.stringContaining("9007199254740992")] });
        expect(() => evaluateExpression("9007199254740993", { domain: "number", precisionLoss: "error" })).toThrow("binary64");
        expect(evaluateExpression("x", { ...options, precisionLoss: "allow" })).not.toHaveProperty("warnings");
        expect(evaluateExpression({ a: "2 ** 60", b: "a + 0.10e1" }, { domain: "number", precisionLoss: "error" }))
            .toMatchObject({ results: { b: { exact: false } } });
    });
    it("selects the correct signed zero in binary64 min and max regardless of operand order", () => {
        expect(evaluateExpression({
            minimum: "atan2(min(0, -0), -1)", reverseMinimum: "atan2(min(-0, 0), -1)",
            maximum: "atan2(max(-0, 0), -1)", reverseMaximum: "atan2(max(0, -0), -1)"
        }, { domain: "number" })).toMatchObject({ results: {
            minimum: { value: -Math.PI }, reverseMinimum: { value: -Math.PI },
            maximum: { value: Math.PI }, reverseMaximum: { value: Math.PI }
        } });
    });
    it("keeps fractions exact through comparisons, powers and decimal display rounding", () => {
        expect(evaluateExpression({ a: "1/3 + 1/7", b: "max(a, 0.1) > 1/3", c: "2 ** -3" }, { domain: "rational" }))
            .toMatchObject({ results: { a: { value: "10/21" }, b: { value: true }, c: { value: "1/8" } } });
        const steps = { a: "1/3", b: "a*3" };
        expect(evaluateExpression(steps, { domain: "decimal", precision: 2 }))
            .toMatchObject({ results: { a: { value: "0.33", rounded: true }, b: { value: "1.00", exact: true } } });
        expect(evaluateExpression(steps, { domain: "decimal" }, ["b"])).toMatchObject({ results: { b: { value: "1" } } });
        expect(evaluateExpression("01/3", { domain: "decimal", precision: 2 }))
            .toMatchObject({ value: "0.33", warnings: [expect.stringContaining("Leading-zero"), expect.stringContaining("Rounded")] });
        expect(() => evaluateExpression("1/3", { domain: "decimal" })).toThrow("Repeating decimal");
        expect(() => evaluateExpression("1 | 2", { domain: "rational" })).toThrow("integer operands");
    });
    it("evaluates precedence and large exact integer variables", () => {
        expect(evaluateExpression("(base + index * stride + field_offset) & mask", {
            domain: "bigint",
            variables: { base: "0x140000000", index: "3", stride: "0x20", field_offset: "8", mask: "0xffff" }
        })).toMatchObject({ kind: "bigint", exact: true, value: { hexadecimal: "0x68" } });
    });
    it("preserves fixed-width signed arithmetic shift semantics", () => {
        expect(evaluateExpression("value >> 3", { domain: "fixed_width_integer", width: 8, signed: true, variables: { value: "-2" } })).toMatchObject({ value: { decimal: "-1" } });
        expect(evaluateExpression("value >>> 3", { domain: "fixed_width_integer", width: 8, signed: true, variables: { value: "-2" } })).toMatchObject({ value: { decimal: "31" } });
    });
    it("supports bitvector masks and rejects executable syntax", () => {
        expect(evaluateExpression("rol(value, 1) & mask(0, 4)", { domain: "bitvector", width: 8, variables: { value: "0x81" } })).toMatchObject({ bits: { hexadecimal: "0x03" } });
        expect(() => evaluateExpression("globalThis.process.exit()", { domain: "bigint" })).toThrow("Unexpected character");
        expect(() => evaluateExpression("1.5 + 2", { domain: "bigint" })).toThrow("Decimal literals");
        expect(() => evaluateExpression("1 ? 2", { domain: "bigint" })).toThrow("Unexpected character");
    });
    it("uses the explicit width for bigint rotations and right shifts", () => {
        const options = { domain: "bigint", width: 8 } as const;
        expect(evaluateExpression("rol(0x81, 1)", options)).toEqual({ kind: "bigint", exact: true, value: { decimal: "3", hexadecimal: "0x3" } });
        expect(evaluateExpression("ror(0x81, 8)", options)).toMatchObject({ value: { hexadecimal: "0x81" } });
        expect(evaluateExpression("ashr(0x80, 7)", options)).toMatchObject({ value: { decimal: "-1" } });
        expect(evaluateExpression("lshr(0x80, 7)", options)).toMatchObject({ value: { decimal: "1" } });
        expect(() => evaluateExpression("lshr(-1, 1)", options)).toThrow("does not fit unsigned 8-bit integer");
    });
    it("reports fixed-width overflow even when the final result is boolean", () => {
        expect(evaluateExpression("(255 + 1) == 0", { domain: "fixed_width_integer", width: 8, signed: false, overflow: "wrap" }))
            .toMatchObject({ value: true, overflowed: true, warnings: ["Intermediate overflow handled with wrap"] });
    });
    it("binds bitwise operators tighter than comparisons", () => {
        expect(evaluateExpression("x & 0xff == 0x41", { domain: "bigint", variables: { x: "0x1241" } })).toMatchObject({ kind: "boolean", value: true });
        expect(evaluateExpression("1 << 2 | 1", { domain: "bigint" })).toMatchObject({ value: { decimal: "5" } });
        expect(evaluateExpression("1 | 6 ^ 3 & 5", { domain: "bigint" })).toMatchObject({ value: { decimal: "7" } });
        expect(evaluateExpression("-2 ** 2", { domain: "bigint" })).toMatchObject({ value: { decimal: "-4" } });
        expect(evaluateExpression("2 ** 3 ** 2", { domain: "bigint" })).toMatchObject({ value: { decimal: "512" } });
    });
    it("supports C-style sign and zero extension casts", () => {
        expect(evaluateExpression("sext(0xff, 8)", { domain: "bigint" })).toMatchObject({ value: { decimal: "-1" } });
        expect(evaluateExpression("base + sext(disp, 8)", { domain: "bigint", variables: { base: "0x1000", disp: "0xf0" } })).toMatchObject({ value: { hexadecimal: "0xff0" } });
        expect(evaluateExpression("zext(0x1ff, 8)", { domain: "bigint" })).toMatchObject({ value: { decimal: "255" } });
        expect(evaluateExpression("sext(0x80, 8)", { domain: "bitvector", width: 32 })).toMatchObject({ bits: { hexadecimal: "0xffffff80" } });
        expect(() => evaluateExpression("sext(1, 0)", { domain: "bigint" })).toThrow("Cast width");
    });
    it("rejects non-decimal text for number-domain variables", () => {
        expect(evaluateExpression("x + 1", { domain: "number", variables: { x: "2.5e1" } })).toMatchObject({ value: 26 });
        expect(() => evaluateExpression("x + 1", { domain: "number", variables: { x: "" } })).toThrow("not decimal number text");
        expect(evaluateExpression("2 ** 60", { domain: "number" })).toMatchObject({ exact: false, value: 2 ** 60 });
        expect(() => evaluateExpression("10 ** 400", { domain: "number" })).toThrow("not finite");
        expect(() => evaluateExpression("x + 1", { domain: "number", variables: { x: "0x10" } })).toThrow("not decimal number text");
    });
    it("offers number-domain functions and constants without leaking them into exact domains", () => {
        expect(evaluateExpression("sqrt(2) ** 2", { domain: "number" })).toMatchObject({ kind: "number", exact: false });
        expect(evaluateExpression("atan2(1, 1) * 4", { domain: "number" })).toMatchObject({ value: Math.PI });
        expect(evaluateExpression("log(e) + cos(pi)", { domain: "number" })).toMatchObject({ value: 0 });
        expect(evaluateExpression("pi + 1", { domain: "number", variables: { pi: 3 } })).toMatchObject({ value: 4 });
        expect(evaluateExpression("hypot(3, 4)", { domain: "number" })).toMatchObject({ value: 5 });
        expect(() => evaluateExpression("sqrt(4)", { domain: "bigint" })).toThrow('requires domain "number"');
        expect(() => evaluateExpression("pi", { domain: "bigint" })).toThrow("Variable 'pi' is not defined");
        expect(() => evaluateExpression("atan2(1)", { domain: "number" })).toThrow("atan2 expects 2 arguments");
    });
    it("binds earlier step results as variables in their domain", () => {
        expect(evaluateExpression({ low: "x & 0xff", high: "x >> 8", swapped: "(low << 8) | high" }, { domain: "bitvector", width: 16, variables: { x: "0x1234" } }))
            .toMatchObject({ kind: "steps", results: { swapped: { bits: { hexadecimal: "0x3412" } } } });
        expect(evaluateExpression({ r: "2.5", area: "pi * r ** 2" }, { domain: "number" }))
            .toMatchObject({ results: { area: { value: Math.PI * 6.25 } } });
        expect(() => evaluateExpression({ "1bad": "1" }, { domain: "bigint" })).toThrow("must be an identifier");
        expect(() => evaluateExpression({}, { domain: "bigint" })).toThrow("at least one");
    });
    it("names the missing option for width-bound domains", () => {
        expect(() => evaluateExpression("1", { domain: "bitvector" })).toThrow("Domain bitvector requires width");
        expect(() => evaluateExpression("1", { domain: "fixed_width_integer", width: 8 })).toThrow("Domain fixed_width_integer requires signed");
    });
    it("divides with C truncation through div and keeps '/' exact", () => {
        expect(evaluateExpression("div(-7, 2)", { domain: "bigint" })).toMatchObject({ value: { decimal: "-3" } });
        expect(evaluateExpression("-7 % 2", { domain: "bigint" })).toMatchObject({ value: { decimal: "-1" } });
        expect(() => evaluateExpression("7 / 2", { domain: "bigint" })).toThrow("div(a, b) truncates toward zero");
        expect(() => evaluateExpression("div(-128, -1)", { domain: "fixed_width_integer", width: 8, signed: true })).toThrow("does not fit");
        expect(evaluateExpression("div(-128, -1)", { domain: "fixed_width_integer", width: 8, signed: true, overflow: "wrap" })).toMatchObject({ value: { decimal: "-128" }, overflowed: true });
        expect(() => evaluateExpression("div(1, 0)", { domain: "bigint" })).toThrow("must not be zero");
        expect(() => evaluateExpression("div(4, 2)", { domain: "bitvector", width: 8 })).toThrow("explicit integer interpretation");
    });
    it("locates parse errors", () => {
        expect(() => evaluateExpression("(a + 1", { domain: "bigint", variables: { a: "1" } })).toThrow("Expected ')', found at end of expression");
        expect(() => evaluateExpression("a + * 2", { domain: "bigint", variables: { a: "1" } })).toThrow("Expected a value, found '*' at offset 4");
        expect(() => evaluateExpression("a 2", { domain: "bigint", variables: { a: "1" } })).toThrow("Expected an operator, found '2' at offset 2");
        expect(() => evaluateExpression("a +", { domain: "bigint", variables: { a: "1" } })).toThrow("Expected a value, found at end of expression");
    });
});
