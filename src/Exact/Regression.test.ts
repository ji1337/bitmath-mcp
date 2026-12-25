import { describe, expect, it } from "vitest";
import { evaluateExpression } from "./Expression.js";
import { matrixCalculate } from "./Linear.js";
import { numericalRoot, polynomialRoots } from "./NumericalMethods.js";
import { relativeTarget } from "./ReverseEngineering.js";

describe("silent wrong answers", () => {
    it("refuses to guess the sign of a prefixed displacement", () => {
        expect(() => relativeTarget("0x140001000", "0xfffffffb", 64)).toThrow(/ambiguous/);
        expect(relativeTarget("0x140001000", "0xfffffffb", 64, 32, "raw_bits").value.hexadecimal).toBe("0x140000ffb");
        expect(relativeTarget("0x1010", "-0x10", 32).value.hexadecimal).toBe("0x1000");
    });
    it("does not report convergence at a pole", () => {
        expect(numericalRoot("tan(x)", 1, 2).converged).toBe(false);
        expect(numericalRoot("x*x - 2", 0, 2).converged).toBe(true);
    });
    it("keeps both roots when coefficients are tiny", () => {
        const result = polynomialRoots([1e-200, 3e-200, 2e-200]);
        expect(result.roots.map(root => root.real).sort((a, b) => a - b)).toEqual([-2, -1]);
        expect(result).not.toHaveProperty("discriminant");
    });
    it("preserves roots near the binary64 limit and with widely separated coefficients", () => {
        const large = Number.MAX_VALUE;
        expect(polynomialRoots([large, 0, -large]).roots.map(root => root.real)).toEqual([-1, 1]);
        const mixed = polynomialRoots([1e200, 0, -1e-200]);
        expect(mixed.roots.map(root => root.real / 1e-200)).toEqual([expect.closeTo(-1), expect.closeTo(1)]);
        expect(mixed).toMatchObject({ discriminant: expect.closeTo(4) });
    });
    it("accepts signed high-bit masks only in bitwise context and reports their interpretation", () => {
        const options = { domain: "fixed_width_integer", width: 32, signed: true, variables: { x: -1, high: "0x80000000" } } as const;
        for (const expression of ["x & 0x80000000", "high & x", "0 | high", "0 ^ high", "~0x7fffffff"]) {
            expect(evaluateExpression(expression, options)).toMatchObject({
                value: { decimal: "-2147483648" }, bits: { hexadecimal: "0x80000000" }, overflowed: false
            });
        }
        expect(evaluateExpression("~high", options)).toMatchObject({
            value: { decimal: "2147483647" }, warnings: [expect.stringContaining("0x80000000")]
        });
        for (const expression of ["0x80000000", "x + high", "x & 2147483648", "x & 0x100000000"]) {
            expect(() => evaluateExpression(expression, options)).toThrow(/fit|range|width/i);
        }
    });
    it("uses pivot tolerance as a warning for determinants while preserving solve and inverse checks", () => {
        const diagonal = [[1e13, 0], [0, 1]];
        expect(matrixCalculate("determinant", diagonal)).toMatchObject({ value: 1e13, belowTolerance: true });
        expect(matrixCalculate("determinant", diagonal, undefined, undefined, 0)).toMatchObject({ value: 1e13, belowTolerance: false });
        expect(matrixCalculate("determinant", [[0, 1], [1e13, 0]])).toMatchObject({ value: -1e13 });
        expect(matrixCalculate("determinant", [[1, 2], [2, 4]])).toMatchObject({ value: 0 });
        expect(() => matrixCalculate("inverse", diagonal)).toThrow(/pivot tolerance/);
        expect(() => matrixCalculate("solve", diagonal, undefined, [1, 1])).toThrow(/pivot tolerance/);
    });
    it("does not turn intermediate determinant underflow into a zero result", () => {
        const result = matrixCalculate("determinant", [[1e-200, 0, 0], [0, 1e-200, 0], [0, 0, 1e300]]);
        if (!("value" in result) || typeof result.value !== "number") throw new Error("Expected a scalar determinant");
        expect(result.value / 1e-100).toBeCloseTo(1, 12);
        expect(() => matrixCalculate("determinant", [[1e-200, 0], [0, 1e-200]])).toThrow(/underflows/);
    });
});
