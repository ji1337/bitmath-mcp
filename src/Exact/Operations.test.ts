import { describe, expect, it } from "vitest";
import { bitvectorCalculate, fixedWidthCalculate, fixedWidthConvert, integerCalculate } from "./Operations.js";

describe("bigint arithmetic", () => {
    it("preserves exact 64-bit and larger integer results", () => {
        expect(integerCalculate("add", "0xffffffffffffffff", "1")).toMatchObject({
            kind: "bigint", value: { decimal: "18446744073709551616", hexadecimal: "0x10000000000000000" }
        });
    });

    it("never converts non-integral division into an approximate result", () => {
        expect(() => integerCalculate("divide_exact", "5", "2")).toThrow("use divmod");
        expect(integerCalculate("divmod", "-5", "2")).toMatchObject({
            quotient: { decimal: "-2" }, remainder: { decimal: "-1" }
        });
        expect(() => integerCalculate("modulo", "1", "0")).toThrow("Divisor must not be zero");
    });

    it("supports bounded exact powers and gcd", () => {
        expect(integerCalculate("power", "2", "64")).toMatchObject({ value: { hexadecimal: "0x10000000000000000" } });
        expect(integerCalculate("gcd", "-24", "18")).toMatchObject({ value: { decimal: "6" } });
        expect(() => integerCalculate("power", "2", "8193")).toThrow("Exponent must be");
    });
});

describe("fixed-width integers", () => {
    it("rejects overflow by default and applies requested wrap or saturation", () => {
        expect(() => fixedWidthCalculate("add", "255", "1", 8, false, "error")).toThrow("does not fit");
        expect(fixedWidthCalculate("add", "255", "1", 8, false, "wrap")).toMatchObject({
            kind: "fixed_width_integer", signed: false, width: 8, overflowed: true,
            value: { decimal: "0" }, bits: { hexadecimal: "0x00" }
        });
        expect(fixedWidthCalculate("add", "127", "1", 8, true, "saturate")).toMatchObject({
            value: { decimal: "127" }, overflowed: true
        });
    });

    it("distinguishes numerical casting, reinterpretation, and extension", () => {
        expect(() => fixedWidthConvert("255", 8, false, 8, true, "value", "error")).toThrow("does not fit");
        expect(fixedWidthConvert("255", 8, false, 8, true, "reinterpret", "error")).toMatchObject({
            value: { decimal: "-1" }, bits: { hexadecimal: "0xff" }
        });
        expect(fixedWidthConvert("-1", 8, true, 16, true, "sign_extend", "error")).toMatchObject({
            value: { decimal: "-1" }, bits: { hexadecimal: "0xffff" }
        });
        expect(fixedWidthConvert("255", 8, false, 16, false, "zero_extend", "error")).toMatchObject({
            value: { decimal: "255" }, bits: { hexadecimal: "0x00ff" }
        });
        expect(() => fixedWidthConvert("1", 8, false, 4, false, "zero_extend", "error")).toThrow("larger target width");
    });
});

describe("bitvectors", () => {
    it("performs logical and rotate operations on raw width-bounded bits", () => {
        expect(bitvectorCalculate("and", "0xf0", 8, "0x3c")).toMatchObject({
            kind: "bitvector", width: 8, bits: { hexadecimal: "0x30" }
        });
        expect(bitvectorCalculate("rotate_left", "0x80", 8, undefined, 1)).toMatchObject({
            kind: "bitvector", width: 8, bits: { hexadecimal: "0x01" }
        });
        expect(bitvectorCalculate("shift_right", "0x80", 8, undefined, 1)).toMatchObject({
            bits: { hexadecimal: "0x40" }
        });
        expect(bitvectorCalculate("arithmetic_shift_right", "0x80", 8, undefined, 1)).toMatchObject({
            bits: { hexadecimal: "0xc0" }
        });
        expect(bitvectorCalculate("set", "0x00", 8, undefined, undefined, 3)).toMatchObject({ bits: { hexadecimal: "0x08" } });
        expect(bitvectorCalculate("popcount", "0xf0", 8)).toMatchObject({ value: { decimal: "4" } });
        expect(bitvectorCalculate("byte_swap", "0x12345678", 32)).toMatchObject({ bits: { hexadecimal: "0x78563412" } });
        expect(bitvectorCalculate("byte_swap", "0x00ff", 16)).toMatchObject({ bits: { hexadecimal: "0xff00" } });
        expect(() => bitvectorCalculate("byte_swap", "0x1", 12)).toThrow("divisible by 8");
    });

    it("requires explicit slice width and rejects signed numeric input", () => {
        expect(bitvectorCalculate("extract", "0xa5", 8, undefined, undefined, 4, 4)).toMatchObject({
            width: 4, start: 4, bits: { hexadecimal: "0xa" }
        });
        expect(() => bitvectorCalculate("not", "-1", 8)).toThrow("does not fit unsigned");
        expect(() => bitvectorCalculate("extract", "0xa5", 8, undefined, undefined, 7, 2)).toThrow("valid zero-based");
    });
});
