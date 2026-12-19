import { describe, expect, it } from "vitest";
import { bitvectorCalculate, bitvectorMask, fixedWidthShift } from "./Operations.js";
import { evaluateExpression } from "./Expression.js";
import { bytesToInt, intToBytes } from "./IntegerBytes.js";
import { fieldExtent, pointerConvert } from "./ReverseEngineering.js";

describe("width, interpretation, and byte boundary semantics", () => {
    it("applies identical operand bounds to variables and literals without narrowing counts or explicit cast inputs", () => {
        const bits = { domain: "bitvector", width: 8, variables: { x: "0x100" } } as const;
        for (const input of ["x", "0x100"]) {
            expect(() => evaluateExpression(`abs(${input})`, bits)).toThrow("does not fit unsigned");
            expect(evaluateExpression(`zext(${input}, 8)`, bits)).toMatchObject({ bitsDiscarded: true, value: { decimal: "0" } });
        }
        const signed = { domain: "fixed_width_integer", width: 8, signed: true } as const;
        expect(evaluateExpression("-128", signed)).toMatchObject({ value: { decimal: "-128" } });
        expect(() => evaluateExpression("abs(-129)", signed)).toThrow("does not fit signed");
        expect(evaluateExpression("1 >> 256", signed)).toMatchObject({ value: { decimal: "0" }, informationLoss: true });
    });
    it("reports discarded one bits separately from overflow and rotations", () => {
        const options = { domain: "fixed_width_integer", width: 8, signed: false } as const;
        expect(evaluateExpression("0x80 << 1", options)).toMatchObject({ bitsDiscarded: true, informationLoss: true, overflowed: false });
        expect(evaluateExpression("0x40 << 1", options)).not.toHaveProperty("informationLoss");
        expect(evaluateExpression("ror(1, 1)", options)).not.toHaveProperty("bitsDiscarded");
        expect(bitvectorCalculate("shift_left", "128", 8, undefined, 8)).toMatchObject({ bitsDiscarded: true });
        expect(fixedWidthShift("-2", 8, true, 1, "arithmetic_right")).toMatchObject({ bitsDiscarded: false });
        expect(fixedWidthShift("-3", 8, true, 1, "arithmetic_right")).toMatchObject({ bitsDiscarded: true });
    });
    for (const width of [8, 16, 32, 64]) {
        it(`distinguishes logical and arithmetic shifts at ${width} bits`, () => {
            const highBit = 1n << BigInt(width - 1);
            const arithmetic = BigInt.asUintN(width, BigInt.asIntN(width, highBit) >> 1n);
            expect(bitvectorCalculate("arithmetic_shift_right", highBit.toString(), width, undefined, 1)).toMatchObject({ bits: { hexadecimal: `0x${arithmetic.toString(16).padStart(width / 4, "0")}` } });
            expect(bitvectorCalculate("shift_right", highBit.toString(), width, undefined, 1)).toMatchObject({ value: { decimal: (highBit >> 1n).toString() } });
            expect(fixedWidthShift("-2", width, true, 1, "arithmetic_right")).toMatchObject({ value: { decimal: "-1" } });
            expect(fixedWidthShift("-2", width, true, 1, "logical_right")).toMatchObject({ value: { decimal: ((BigInt.asUintN(width, -2n)) >> 1n).toString() } });
            expect(() => fixedWidthShift(highBit.toString(), width, false, 1, "arithmetic_right")).toThrow("signed fixed-width");
        });
    }
    it("handles inserts, individual bits, counts, rotations, and masks", () => {
        expect(bitvectorCalculate("insert", "0x00", 8, "0x3", undefined, 2, 2)).toMatchObject({ bits: { hexadecimal: "0x0c" } });
        expect(bitvectorCalculate("test", "0x08", 8, undefined, undefined, 3)).toMatchObject({ kind: "boolean", value: true });
        expect(bitvectorCalculate("leading_zeros", "0x08", 8)).toMatchObject({ value: { decimal: "4" } });
        expect(bitvectorCalculate("trailing_zeros", "0x08", 8)).toMatchObject({ value: { decimal: "3" } });
        expect(bitvectorCalculate("parity", "0x07", 8)).toMatchObject({ value: { decimal: "1" } });
        expect(bitvectorMask(8, 2, 3)).toMatchObject({ bits: { hexadecimal: "0x1c" } });
        expect(() => bitvectorCalculate("insert", "0", 8, "4", undefined, 2, 2)).toThrow("does not fit");
    });
    it("requires explicit widths, prevents hidden literal overflow, and reports wrapping", () => {
        expect(() => evaluateExpression("300 - 200", { domain: "fixed_width_integer", width: 8, signed: false })).toThrow("does not fit");
        expect(evaluateExpression("255 + 1", { domain: "fixed_width_integer", width: 8, signed: false, overflow: "wrap" })).toMatchObject({ overflowed: true, value: { decimal: "0" } });
        expect(evaluateExpression("ashr(0x80, 1)", { domain: "bitvector", width: 8 })).toMatchObject({ bits: { hexadecimal: "0xc0" } });
        expect(evaluateExpression("0x1e2 + 1", { domain: "bigint" })).toMatchObject({ value: { hexadecimal: "0x1e3" } });
        expect(evaluateExpression("1.5 < 2.5", { domain: "number" })).toEqual({ kind: "boolean", exact: false, value: true });
    });
    it("keeps 64-bit byte order, signedness, and pointer truncation explicit", () => {
        expect(intToBytes("-1", 64, true, "little")).toMatchObject({ bytes: "ff ff ff ff ff ff ff ff" });
        expect(bytesToInt("00 00 00 00 00 00 00 80", 64, true, "little")).toMatchObject({ value: { decimal: "-9223372036854775808" } });
        expect(pointerConvert("0x100000000", 64, 32, "truncate")).toMatchObject({ truncated: true, value: { decimal: "0" } });
        expect(() => pointerConvert("0x100000000", 64, 32, "error")).toThrow("does not fit");
        expect(fieldExtent("0x18", "8", "0x20")).toMatchObject({ endExclusive: { hexadecimal: "0x20" } });
        expect(() => fieldExtent("0x18", "9", "0x20")).toThrow("beyond supplied");
    });
});
