import { describe, expect, it } from "vitest";
import { complexCalculate } from "./Complex.js";
import { matrixCalculate, vectorCalculate } from "./Linear.js";
import { statisticsCalculate } from "./StatisticsPlus.js";

describe("approximate advanced numerical domains", () => {
    it("returns typed complex results and rejects zero division", () => {
        expect(complexCalculate("multiply", [1, 2], [3, 4])).toMatchObject({ kind: "complex", real: -5, imaginary: 10, exact: false });
        const roots = complexCalculate("roots", [1, 0], undefined, 2) as { kind: string; values: Array<{ real: number; imaginary: number }> };
        expect(roots.kind).toBe("complex_roots"); expect(roots.values[0].real).toBeCloseTo(1); expect(roots.values[0].imaginary).toBeCloseTo(0);
        expect(() => complexCalculate("divide", [1, 0], [0, 0])).toThrow("must not be zero");
    });
    it("retains finite complex results for large powers and operands", () => {
        expect(complexCalculate("power", [0, 1], undefined, 1e15)).toMatchObject({ real: 1, imaginary: 0 });
        expect(complexCalculate("divide", [1.7e308, 1.7e308], [1, 1])).toMatchObject({ real: 1.7e308, imaginary: 0 });
        expect(complexCalculate("log", [1.5e308, 1.5e308])).toMatchObject({
            real: expect.closeTo(709.9482473405542, 10), imaginary: Math.PI / 4
        });
    });
    it("keeps vector and matrix dimensions explicit", () => {
        expect(vectorCalculate("dot", [1, 2, 3], [4, 5, 6])).toMatchObject({ value: 32 });
        expect(vectorCalculate("cross", [1, 0, 0], [0, 1, 0])).toMatchObject({ value: [0, 0, 1], dimensions: 3 });
        expect(matrixCalculate("multiply", [[1, 2], [3, 4]], [[2, 0], [1, 2]])).toMatchObject({ value: [[4, 4], [10, 8]] });
        const inverse = matrixCalculate("inverse", [[1, 2], [3, 4]]) as { value: number[][] };
        expect(inverse.value[0][0]).toBeCloseTo(-2); expect(inverse.value[0][1]).toBeCloseTo(1); expect(inverse.value[1][0]).toBeCloseTo(1.5); expect(inverse.value[1][1]).toBeCloseTo(-0.5);
        expect(matrixCalculate("solve", [[2, 0], [0, 4]], undefined, [6, 8])).toMatchObject({ value: [3, 2], residualNorm: 0 });
        expect(() => matrixCalculate("multiply", [[1, 2]], [[1, 2]])).toThrow("Inner matrix dimensions");
        expect(matrixCalculate("multiply", [[1e10]], [[1e10]])).toMatchObject({ value: [[1e20]] });
        expect(matrixCalculate("multiply", [[1e16, 1, -1e16]], [[1], [1], [1]])).toMatchObject({ value: [[1]] });
        expect(() => matrixCalculate("multiply", [[1e200]], [[1e200]])).toThrow("not finite");
    });
    it("does not mutate inputs and marks approximate statistics", () => {
        const values = [1, 2, 3, 4];
        expect(statisticsCalculate("variance", values)).toMatchObject({ value: 1.25, exact: false });
        expect(statisticsCalculate("stddev", values, undefined, undefined, true)).toMatchObject({ value: Math.sqrt(5 / 3) });
        expect(statisticsCalculate("quantile", values, undefined, 0.75)).toMatchObject({ value: 3.25 });
        expect(statisticsCalculate("quantile", [1e308, 1e308], undefined, 0.5)).toMatchObject({ value: 1e308 });
        expect(statisticsCalculate("variance", [1e308, 1e308])).toMatchObject({ value: 0 });
        expect(values).toEqual([1, 2, 3, 4]);
        expect(() => statisticsCalculate("correlation", [1, 1], [2, 3])).toThrow("constant");
    });
    it("retains covariance after cancellation of larger products", () => {
        const n = 100000000;
        expect(statisticsCalculate("covariance", [n, n + 1, -n, -n - 1], [n + 2, -n - 1, -n - 2, n + 1]))
            .toMatchObject({ value: -0.5 });
        const large = 1e200;
        expect(statisticsCalculate("covariance", [large, large, -large, -large, 1, -1], [large, -large, -large, large, 1, -1]))
            .toMatchObject({ value: 1 / 3 });
    });
    it("covers the legacy aggregates with compensated summation", () => {
        expect(statisticsCalculate("sum", [1e16, 1, -1e16])).toMatchObject({ value: 1 });
        expect(statisticsCalculate("sum", Array(10).fill(0.1))).toMatchObject({ value: 1 });
        expect(statisticsCalculate("mean", [1, 2, 3, 4])).toMatchObject({ value: 2.5 });
        expect(statisticsCalculate("median", [3, 1, 2])).toMatchObject({ value: 2 });
        expect(statisticsCalculate("median", [4, 1, 3, 2])).toMatchObject({ value: 2.5 });
        expect(statisticsCalculate("min", [3, -1, 2])).toMatchObject({ value: -1 });
        expect(statisticsCalculate("max", [3, -1, 2])).toMatchObject({ value: 3 });
        expect(statisticsCalculate("mode", [1, 2, 2, 3, 3])).toMatchObject({ kind: "mode", modes: [2, 3], frequency: 2 });
        expect(statisticsCalculate("max", Array.from({ length: 100000 }, (_, index) => index))).toMatchObject({ value: 99999 });
    });
    it("keeps finite aggregates when a naive intermediate would overflow", () => {
        const maximum = Number.MAX_VALUE;
        expect(statisticsCalculate("mean", [maximum, maximum])).toMatchObject({ value: maximum });
        expect(statisticsCalculate("median", [-maximum, maximum])).toMatchObject({ value: 0 });
        const values = [-1e100, 1e100];
        expect(statisticsCalculate("correlation", values, values)).toMatchObject({ value: expect.closeTo(1) });
    });
});
