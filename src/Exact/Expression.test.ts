import { describe, expect, it } from "vitest";
import { evaluateExpression } from "./Expression.js";

describe("typed expression evaluation", () => {
    it("evaluates precedence and large exact integer variables", () => {
        expect(evaluateExpression("(base + index * stride + field_offset) & mask", {
            domain: "bigint",
            variables: { base: "0x140000000", index: "3", stride: "0x20", field_offset: "8", mask: "0xffff" }
        })).toMatchObject({ kind: "bigint", exact: true, value: { hexadecimal: "0x68" } });
    });
    it("preserves fixed-width signed arithmetic shift semantics", () => {
        expect(evaluateExpression("value >> 3", { domain: "fixed_width_integer", width: 8, signed: true, variables: { value: "-2" } })).toMatchObject({ value: { decimal: "-1" } });
        expect(evaluateExpression("value >>> 3", { domain: "fixed_width_integer", width: 8, signed: true, variables: { value: "-2" } })).toMatchObject({ value: { decimal: "31" } });
    });
    it("supports bitvector masks and rejects executable syntax", () => {
        expect(evaluateExpression("rol(value, 1) & mask(0, 4)", { domain: "bitvector", width: 8, variables: { value: "0x81" } })).toMatchObject({ bits: { hexadecimal: "0x03" } });
        expect(() => evaluateExpression("globalThis.process.exit()", { domain: "bigint" })).toThrow("Unexpected character");
        expect(() => evaluateExpression("1.5 + 2", { domain: "bigint" })).toThrow("Decimal literals");
        expect(() => evaluateExpression("1 ? 2", { domain: "bigint" })).toThrow("Unexpected character");
    });
    it("binds bitwise operators tighter than comparisons", () => {
        expect(evaluateExpression("x & 0xff == 0x41", { domain: "bigint", variables: { x: "0x1241" } })).toMatchObject({ kind: "boolean", value: true });
        expect(evaluateExpression("1 << 2 | 1", { domain: "bigint" })).toMatchObject({ value: { decimal: "5" } });
        expect(evaluateExpression("1 | 6 ^ 3 & 5", { domain: "bigint" })).toMatchObject({ value: { decimal: "7" } });
        expect(evaluateExpression("-2 ** 2", { domain: "bigint" })).toMatchObject({ value: { decimal: "-4" } });
        expect(evaluateExpression("2 ** 3 ** 2", { domain: "bigint" })).toMatchObject({ value: { decimal: "512" } });
    });
    it("supports C-style sign and zero extension casts", () => {
        expect(evaluateExpression("sext(0xff, 8)", { domain: "bigint" })).toMatchObject({ value: { decimal: "-1" } });
        expect(evaluateExpression("base + sext(disp, 8)", { domain: "bigint", variables: { base: "0x1000", disp: "0xf0" } })).toMatchObject({ value: { hexadecimal: "0xff0" } });
        expect(evaluateExpression("zext(0x1ff, 8)", { domain: "bigint" })).toMatchObject({ value: { decimal: "255" } });
        expect(evaluateExpression("sext(0x80, 8)", { domain: "bitvector", width: 32 })).toMatchObject({ bits: { hexadecimal: "0xffffff80" } });
        expect(() => evaluateExpression("sext(1, 0)", { domain: "bigint" })).toThrow("Cast width");
    });
    it("rejects non-decimal text for number-domain variables", () => {
        expect(evaluateExpression("x + 1", { domain: "number", variables: { x: "2.5e1" } })).toMatchObject({ value: 26 });
        expect(() => evaluateExpression("x + 1", { domain: "number", variables: { x: "" } })).toThrow("not decimal number text");
        expect(evaluateExpression("2 ** 60", { domain: "number" })).toMatchObject({ exact: false, value: 2 ** 60 });
        expect(() => evaluateExpression("10 ** 400", { domain: "number" })).toThrow("not finite");
        expect(() => evaluateExpression("x + 1", { domain: "number", variables: { x: "0x10" } })).toThrow("not decimal number text");
    });
});
