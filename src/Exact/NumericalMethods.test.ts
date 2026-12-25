import { describe, expect, it } from "vitest";
import { numericalDifferentiate, numericalIntegrate, numericalRoot, polynomialRoots } from "./NumericalMethods.js";

describe("bounded approximate numerical methods", () => {
    it("solves linear and quadratic polynomials", () => {
        expect(polynomialRoots([2, -4])).toMatchObject({ degree: 1, roots: [{ real: 2, imaginary: 0 }] });
        expect(polynomialRoots([1, 0, 1])).toMatchObject({ degree: 2, roots: [{ real: 0, imaginary: 1 }, { real: 0, imaginary: -1 }] });
        expect(() => polynomialRoots([0, 0])).toThrow("no unique roots");
        expect(polynomialRoots([0, 2, -4])).toMatchObject({ degree: 1, roots: [{ real: 2, imaginary: 0 }] });
        expect(() => polynomialRoots([0, 0, 5])).toThrow("no unique roots");
    });
    it("keeps distinct roots when the two discriminant products round together", () => {
        expect(polynomialRoots([1, 100000001, 2500000050000000])).toMatchObject({
            discriminant: 1, roots: [{ real: -50000001, imaginary: 0 }, { real: -50000000, imaginary: 0 }]
        });
    });
    it("preserves a subnormal root just above the rounding midpoint", () => {
        expect(polynomialRoots([1, 1.9999999999999998, Number.MIN_VALUE])).toMatchObject({
            roots: [{ real: -1.9999999999999998, imaginary: 0 }, { real: -Number.MIN_VALUE, imaginary: 0 }]
        });
    });
    it("reports convergence and failure for bisection", () => {
        const result = numericalRoot("x ** 2 - 2", 1, 2);
        expect(result.converged).toBe(true); expect(result.value).toBeCloseTo(Math.sqrt(2), 8);
        expect(numericalRoot("x ** 2 - 2", 1, 2, 1e-20, 1).converged).toBe(false);
        expect(() => numericalRoot("x ** 2 + 2", 1, 2)).toThrow("opposite signs");
        expect(() => numericalRoot("process.exit()", 1, 2)).toThrow("Unexpected character");
    });
    it("accepts a small residual when the bracket reaches binary64 spacing", () => {
        const log = numericalRoot("log(x / 2000003) + 1e-17", 1, 1e8);
        expect(log).toMatchObject({ value: 2000003, residual: 1e-17, converged: true });
        expect(log.bracket[1] - log.bracket[0]).toBeGreaterThan(log.tolerance);
        const sine = numericalRoot("sin(x)", 942479, 942481);
        expect(sine.converged).toBe(true);
        expect(sine.residual).toBeLessThanOrEqual(sine.tolerance);
    });
    it("checks the better endpoint and still rejects a large residual between adjacent floats", () => {
        const lower = 1e6, upper = 1000000.0000000001;
        expect(numericalRoot("(x - 1000000.0000000001) + 1e-13", lower, upper))
            .toMatchObject({ value: upper, residual: 1e-13, converged: true });
        expect(numericalRoot("(x - 1000000.0000000001) * 10 + 4e-10", lower, upper))
            .toMatchObject({ value: upper, residual: 4e-10, converged: false });
    });
    it("distinguishes a root from an underflowed function value", () => {
        expect(numericalRoot("(x - 0.3) ** 701", 0, 1.2))
            .toMatchObject({ value: 0.3, converged: true, warnings: [expect.stringContaining("underflow")] });
        expect(numericalRoot("x ** 701", 0, 1)).toMatchObject({ value: 0, iterations: 0, converged: true });
        expect(() => numericalRoot("exp(x)", -1000, -900)).toThrow("opposite signs");
        expect(() => numericalRoot("1e-400 * (x - 0.3)", 0, 1)).toThrow("Intermediate underflow");
    });
    it("returns approximate integrals and derivatives with error estimates", () => {
        const integral = numericalIntegrate("x ** 2", 0, 1);
        expect(integral.value).toBeCloseTo(1 / 3, 8); expect(integral.converged).toBe(true);
        const derivative = numericalDifferentiate("x ** 2", 3);
        expect(derivative.value).toBeCloseTo(6, 6); expect(derivative.converged).toBe(true);
        expect(numericalDifferentiate("x", 1e9)).toMatchObject({ value: 1, errorEstimate: 0, converged: true });
        expect(numericalDifferentiate("(x - 1) ** 2", 1, 3e-16, 1e-20)).toMatchObject({
            value: expect.closeTo(0, 20), converged: true
        });
        expect(() => numericalDifferentiate("x", 1e12, 1e-5)).toThrow("too small");
        expect(numericalIntegrate("x ** 10", 0, 100).value / (100 ** 11 / 11)).toBeCloseTo(1, 6);
    });
});
