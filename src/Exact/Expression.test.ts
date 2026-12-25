import { describe, expect, it } from "vitest";
import { evaluateExpression } from "./Expression.js";
import { expressionEquivalence, expressionSimplify } from "./Symbolic.js";

describe("word expression proofs", () => {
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
    it("keeps fractions exact through comparisons, powers and decimal display rounding", () => {
        expect(evaluateExpression({ a: "1/3 + 1/7", b: "max(a, 0.1) > 1/3", c: "2 ** -3" }, { domain: "rational" }))
            .toMatchObject({ results: { a: { value: "10/21" }, b: { value: true }, c: { value: "1/8" } } });
        const steps = { a: "1/3", b: "a*3" };
        expect(evaluateExpression(steps, { domain: "decimal", precision: 2 }))
            .toMatchObject({ results: { a: { value: "0.33", rounded: true }, b: { value: "1.00", exact: true } } });
        expect(evaluateExpression(steps, { domain: "decimal" }, ["b"])).toMatchObject({ results: { b: { value: "1" } } });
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
