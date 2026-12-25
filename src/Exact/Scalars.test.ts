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
    it("accepts the text of a reduced fraction whose operands fit separately", () => {
        const numerator = "1" + "0".repeat(2047);
        const denominator = "9".repeat(2048);
        const text = `${numerator}/${denominator}`;
        expect(rationalCalculate("divide", numerator, denominator)).toMatchObject({ text });
        expect(rationalToDecimal(text, 2)).toMatchObject({ value: "0.10" });
    });
    it("pads a large exact decimal without changing its size", () => {
        const value = "1" + "0".repeat(2466);
        expect(rationalToDecimal(value, 1)).toMatchObject({ value: value + ".0", exact: true });
    });
    it("uses explicit rounding modes", () => {
        expect(rationalToDecimal("1/8", 2, "half_even")).toMatchObject({ value: "0.12" });
        expect(rationalToDecimal("1/8", 2, "half_up")).toMatchObject({ value: "0.13" });
        expect(rationalToDecimal("-1/8", 2, "floor")).toMatchObject({ value: "-0.13" });
    });
    it("reads scientific notation exactly", () => {
        expect(decimalCalculate("add", "1e3", "2.5e-1")).toMatchObject({ value: "1000.25", exact: true });
        expect(rationalCalculate("multiply", "1E-2", "3")).toMatchObject({ text: "3/100" });
        expect(decimalCalculate("multiply", "1.5e+2", "2")).toMatchObject({ value: "300" });
        expect(() => decimalCalculate("add", "1e5000", "1")).toThrow();
    });
});
