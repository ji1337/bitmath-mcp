import { describe, expect, it } from "vitest";
import { decimalCalculate, rationalCalculate, rationalToDecimal } from "./Scalars.js";

describe("exact rational and controlled decimal", () => {
    it("reduces rational arithmetic without binary64", () => {
        expect(rationalCalculate("add", "1/3", "1/6")).toMatchObject({ text: "1/2", exact: true });
        expect(rationalCalculate("multiply", "0.1", "0.2")).toMatchObject({ text: "1/50", exact: true });
        expect(() => rationalCalculate("divide", "1", "0")).toThrow("Denominator must not be zero");
    });
    it("preserves terminating decimals and requires a precision for repeating ones", () => {
        expect(decimalCalculate("divide", "1", "8")).toMatchObject({ value: "0.125", exact: true });
        expect(() => rationalToDecimal("1/3")).toThrow("explicit precision");
        expect(rationalToDecimal("1/3", 4)).toMatchObject({ value: "0.3333", exact: false, rounded: true });
    });
    it("uses explicit rounding modes", () => {
        expect(rationalToDecimal("1/8", 2, "half_even")).toMatchObject({ value: "0.12" });
        expect(rationalToDecimal("1/8", 2, "half_up")).toMatchObject({ value: "0.13" });
        expect(rationalToDecimal("-1/8", 2, "floor")).toMatchObject({ value: "-0.13" });
    });
});
