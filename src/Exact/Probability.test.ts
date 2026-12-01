import { describe, expect, it } from "vitest";
import { binomialPmf, normalProbability } from "./Probability.js";

describe("probability tools", () => {
    it("returns exact rational binomial probabilities", () => {
        expect(binomialPmf(3, 2, "1/2")).toMatchObject({ kind: "rational", exact: true, text: "3/8" });
        expect(binomialPmf(0, 0, "0")).toMatchObject({ text: "1/1" });
        expect(() => binomialPmf(3, 4, "1/2")).toThrow("successes");
    });
    it("labels approximate normal probabilities", () => {
        expect(normalProbability("cdf", 0)).toMatchObject({ kind: "number", exact: false, approximation: "Abramowitz-Stegun 26.2.17", absoluteErrorBound: 7.5e-8 });
        expect(Math.abs(normalProbability("cdf", 1.96).value - 0.9750021048517795)).toBeLessThanOrEqual(7.5e-8);
        expect(normalProbability("cdf", 0).value).toBeCloseTo(0.5, 6);
        expect(normalProbability("pdf", 0).value).toBeCloseTo(1 / Math.sqrt(2 * Math.PI), 8);
        expect(() => normalProbability("cdf", 0, 0, 0)).toThrow("positive");
    });
});
