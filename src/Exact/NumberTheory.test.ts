import { describe, expect, it } from "vitest";
import { boundedFactor, combinatorial, eulerPhi, extendedGcdCalculate, modularCalculate, primalityTest } from "./NumberTheory.js";

describe("bounded exact number theory", () => {
    it("performs modular operations and rejects missing inverses", () => {
        expect(modularCalculate("power", "2", "17", "10")).toMatchObject({ value: { decimal: "4" } });
        expect(modularCalculate("inverse", "3", "11")).toMatchObject({ value: { decimal: "4" } });
        expect(() => modularCalculate("inverse", "2", "4")).toThrow("not coprime");
        expect(extendedGcdCalculate("30", "12")).toMatchObject({ gcd: { decimal: "6" } });
    });
    it("uses deterministic uint64 primality and bounded factorization", () => {
        expect(primalityTest("18446744073709551557")).toMatchObject({ value: true, deterministic: true });
        expect(primalityTest("561")).toMatchObject({ value: false });
        expect(() => primalityTest("18446744073709551616")).toThrow("unsigned 64-bit");
        expect(boundedFactor("84")).toMatchObject({ complete: true, factors: [{ prime: "2", exponent: 2 }, { prime: "3", exponent: 1 }, { prime: "7", exponent: 1 }] });
        expect(boundedFactor("1000003", 1)).toMatchObject({ complete: true });
        expect(eulerPhi("36")).toMatchObject({ value: { decimal: "12" } });
    });
    it("computes exact combinatorial values", () => {
        expect(combinatorial("combinations", "10", "3")).toMatchObject({ value: { decimal: "120" } });
        expect(combinatorial("permutations", "10", "3")).toMatchObject({ value: { decimal: "720" } });
        expect(() => combinatorial("combinations", "3", "4")).toThrow("0 <= k <= n");
    });
});
