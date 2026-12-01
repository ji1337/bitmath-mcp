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
    it("reports convergence and failure for bisection", () => {
        const result = numericalRoot("x ** 2 - 2", 1, 2);
        expect(result.converged).toBe(true); expect(result.value).toBeCloseTo(Math.sqrt(2), 8);
        expect(numericalRoot("x ** 2 - 2", 1, 2, 1e-20, 1).converged).toBe(false);
        expect(() => numericalRoot("x ** 2 + 2", 1, 2)).toThrow("opposite signs");
        expect(() => numericalRoot("process.exit()", 1, 2)).toThrow("Unexpected character");
    });
    it("returns approximate integrals and derivatives with error estimates", () => {
        const integral = numericalIntegrate("x ** 2", 0, 1);
        expect(integral.value).toBeCloseTo(1 / 3, 8); expect(integral.converged).toBe(true);
        const derivative = numericalDifferentiate("x ** 2", 3);
        expect(derivative.value).toBeCloseTo(6, 6); expect(derivative.converged).toBe(true);
        expect(() => numericalDifferentiate("x", 1e12, 1e-5)).toThrow("too small");
        expect(numericalIntegrate("x ** 10", 0, 100).value / (100 ** 11 / 11)).toBeCloseTo(1, 6);
    });
});
