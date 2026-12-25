import { describe, expect, it } from "vitest";
import { fitValue, formatBits, MAX_EXACT_BITS, parseInteger, rawBits, requireInRange, scaleBinary } from "./Numeric.js";

describe("exact numeric foundations", () => {
    it("bounds both parser work and the error text for invalid integer strings", () => {
        expect(() => parseInteger("9".repeat(16_000_000))).toThrow(expect.objectContaining({ code: "INTEGER_TOO_LARGE" }));
        expect(() => parseInteger("x".repeat(4096))).toThrow(/^Invalid integer: .{1,100}$/);
    });
    it("parses large signed and prefixed integer strings without a Number conversion", () => {
        expect(parseInteger("0xffff_ffff_ffff_ffff")).toBe(18446744073709551615n);
        expect(parseInteger("-0b1_0000")).toBe(-16n);
        expect(() => parseInteger("1.5")).toThrow("Invalid integer");
    });

    it("counts binary digits independently of valid digit separators", () => {
        const bits = MAX_EXACT_BITS - 1;
        expect(parseInteger("-0b1" + "_0".repeat(bits))).toBe(-(1n << BigInt(bits)));
        expect(() => parseInteger("0b1" + "0".repeat(MAX_EXACT_BITS)))
            .toThrow(expect.objectContaining({ code: "INTEGER_TOO_LARGE" }));
    });

    it("rounds binary scaling only once at the subnormal boundary", () => {
        const justAboveHalf = 0.5 + Number.EPSILON / 2;
        expect(scaleBinary(0.5, -1074)).toBe(0);
        expect(scaleBinary(justAboveHalf, -1074)).toBe(Number.MIN_VALUE);
        expect(scaleBinary(-justAboveHalf, -1074)).toBe(-Number.MIN_VALUE);
        expect(scaleBinary(4 * justAboveHalf, -1076)).toBe(Number.MIN_VALUE);
    });

    it("rejects input values outside their declared signedness and width", () => {
        expect(() => requireInRange(255n, 8, true)).toThrow("does not fit signed 8-bit");
        expect(() => requireInRange(-1n, 8, false)).toThrow("does not fit unsigned 8-bit");
    });

    it("only narrows with an explicit overflow policy", () => {
        expect(() => fitValue(256n, 8, false, "error")).toThrow("does not fit");
        expect(fitValue(256n, 8, false, "wrap")).toEqual({ value: 0n, overflowed: true });
        expect(fitValue(256n, 8, false, "saturate")).toEqual({ value: 255n, overflowed: true });
        expect(formatBits(rawBits(-1n, 8), 8)).toEqual({ hexadecimal: "0xff", binary: "0b11111111" });
    });
});
