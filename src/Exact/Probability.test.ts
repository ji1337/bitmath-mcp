import { describe, expect, it } from "vitest";
import { binomialPmf, normalProbability } from "./Probability.js";

describe("probability tools", () => {
    it("returns exact rational binomial probabilities", () => {
        expect(binomialPmf(3, 2, "1/2")).toMatchObject({ kind: "rational", exact: true, text: "3/8" });
        expect(binomialPmf(0, 0, "0")).toMatchObject({ text: "1/1" });
        expect(() => binomialPmf(3, 4, "1/2")).toThrow("successes");
    });
    it("retains representable densities across extreme scales", () => {
        expect(normalProbability("pdf", 39e-300, 0, 1e-300).value / 2.089087249429239e-31).toBeCloseTo(1, 12);
        expect(normalProbability("pdf", 0, 0, 1e308).value).toBe(3.989422804014326e-309);
        expect(normalProbability("cdf", 1e308, -1e308, 1e308).value).toBe(normalProbability("cdf", 2).value);
    });
    it("labels approximate normal probabilities", () => {
        expect(normalProbability("cdf", 0)).toMatchObject({ kind: "number", exact: false, approximation: "Abramowitz-Stegun 26.2.17", absoluteErrorBound: 7.5e-8 });
        expect(Math.abs(normalProbability("cdf", 1.96).value - 0.9750021048517795)).toBeLessThanOrEqual(7.5e-8);
        expect(normalProbability("cdf", 0).value).toBeCloseTo(0.5, 6);
        expect(normalProbability("pdf", 0).value).toBeCloseTo(1 / Math.sqrt(2 * Math.PI), 8);
        expect(() => normalProbability("cdf", 0, 0, 0)).toThrow("positive");
    });
});
