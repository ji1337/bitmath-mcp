import { describe, expect, it } from "vitest";
import { evaluateExpression } from "./Expression.js";
import { matrixCalculate, vectorCalculate } from "./Linear.js";
import { numericalIntegrate, numericalRoot, polynomialRoots } from "./NumericalMethods.js";
import { relativeTarget } from "./ReverseEngineering.js";
import { statisticsCalculate } from "./StatisticsPlus.js";

describe("silent wrong answers", () => {
    it("keeps both eigenvalues across scales and near a repeated root", () => {
        const cases = [
            { matrix: [[1e8, 0], [0, 1e-8]], expected: [1e8, 1e-8] },
            { matrix: [[1, 1e-9], [1e-9, 1]], expected: [1 + 1e-9, 1 - 1e-9] },
            { matrix: [[1e-200, 0], [0, 2e-200]], expected: [2e-200, 1e-200] },
            { matrix: [[1e200, 0], [0, 2e200]], expected: [2e200, 1e200] },
            { matrix: [[-1e200, 0], [0, -1e-200]], expected: [-1e-200, -1e200] },
            { matrix: [[0, 1e200], [1e-200, 0]], expected: [1, -1] }
        ];
        for (const { matrix, expected } of cases) {
            const result = matrixCalculate("eigen_2x2", matrix);
            if (!("values" in result) || !("vectors" in result)) throw new Error("Expected eigenpairs");
            result.values.forEach(({ real, imaginary }, index) => {
                expect(real / expected[index]).toBeCloseTo(1, 14);
                expect(imaginary).toBe(0);
                const vector = result.vectors[index];
                if (!vector) throw new Error("Expected a real eigenvector");
                expect(Math.hypot(...vector)).toBeCloseTo(1, 14);
                matrix.forEach(([a, b], row) => {
                    const residual = a * vector[0] + b * vector[1] - real * vector[row];
                    expect(residual / Math.abs(real)).toBeCloseTo(0, 13);
                });
            });
        }
    });
    it("distinguishes complex and repeated eigenvalues at extreme scales", () => {
        expect(matrixCalculate("eigen_2x2", [[0, -1e200], [1e200, 0]])).toMatchObject({
            values: [{ real: 0, imaginary: 1e200 }, { real: 0, imaginary: -1e200 }], vectors: [null, null]
        });
        expect(matrixCalculate("eigen_2x2", [[1e-200, 1], [0, 1e-200]])).toMatchObject({
            values: [{ real: 1e-200, imaginary: 0 }, { real: 1e-200, imaginary: 0 }], vectors: [null, null]
        });
    });
    it("rejects constant inputs on either side before normalizing correlation", () => {
        const x = [0.1, 0.1, 0.1], y = [0.7, 0.7, 0.7];
        for (const [left, right] of [[x, y], [x, [1, 2, 3]], [[1, 2, 3], y]]) {
            expect(() => statisticsCalculate("correlation", left, right)).toThrow(/constant/);
        }
        expect(statisticsCalculate("variance", x)).toMatchObject({ value: 0 });
    });
    it("preserves small deviations and bounded correlations independently of scale", () => {
        const tiny = [1e-200, 2e-200, 3e-200];
        const result = statisticsCalculate("stddev", [1e-200, 3e-200]);
        if (!("value" in result) || typeof result.value !== "number") throw new Error("Expected a scalar");
        expect(result.value / 1e-200).toBeCloseTo(1, 14);
        expect(statisticsCalculate("correlation", tiny, [1, 2, 3])).toMatchObject({ value: expect.closeTo(1, 14) });
        expect(statisticsCalculate("correlation", tiny, [3e200, 2e200, 1e200])).toMatchObject({ value: expect.closeTo(-1, 14) });
        expect(statisticsCalculate("covariance", tiny, [1e200, 2e200, 3e200], undefined, true)).toMatchObject({ value: expect.closeTo(1, 14) });
        expect(() => statisticsCalculate("variance", tiny)).toThrow(/underflow/);
    });
    it("retains cancellation terms in sums and dot products", () => {
        expect(statisticsCalculate("sum", [1e308, 1e308, -1e308])).toMatchObject({ value: 1e308 });
        expect(vectorCalculate("dot", [1e16, 1, -1e16], [1, 1, 1])).toMatchObject({ value: 1 });
        expect(vectorCalculate("dot", [1e308, 1, -1e308], [2, 1, 2])).toMatchObject({ value: 1 });
    });
    it("requires a narrow bracket for small residuals and checks periodic integrands off the nested grid", () => {
        expect(numericalRoot("1e-20*(x-0.3)", 0, 1)).toMatchObject({ value: expect.closeTo(0.3, 9), converged: true });
        expect(numericalRoot("(x-1)**9", 0, 3)).toMatchObject({ value: expect.closeTo(1, 9), converged: true });
        expect(numericalIntegrate("sin(x*pi*200)**2", 0, 1)).toMatchObject({ value: expect.closeTo(0.5, 10), converged: true });
    });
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
