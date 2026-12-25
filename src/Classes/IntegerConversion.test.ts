import { describe, expect, it } from "vitest";
import { IntegerConversion } from "./IntegerConversion.js";

describe("IntegerConversion", () => {
    it("returns IDA-compatible representations for a printable byte", () => {
        expect(IntegerConversion.convert({ text: "0x41" })).toEqual([{
            input: "0x41",
            result: {
                decimal: "65",
                hexadecimal: "0x41",
                bytes: "41",
                ascii: "A",
                binary: "0b1000001"
            },
            error: null
        }]);
    });

    it("preserves integers beyond JavaScript's safe number range", () => {
        expect(IntegerConversion.convert("0x123456789abcdef0")[0].result).toEqual({
            decimal: "1311768467463790320",
            hexadecimal: "0x123456789abcdef0",
            bytes: "f0 de bc 9a 78 56 34 12",
            ascii: null,
            binary: "0b1001000110100010101100111100010011010101111001101111011110000"
        });
    });

    it("encodes positive high-bit values without signed overflow", () => {
        expect(IntegerConversion.convert({ text: "0xff", size: 1 })[0].result?.bytes).toBe("ff");
        expect(IntegerConversion.convert("128")[0].result?.bytes).toBe("80");
    });

    it("encodes negative values as little-endian two's complement", () => {
        expect(IntegerConversion.convert({ text: "-0x81", size: 2 })[0].result).toEqual({
            decimal: "-129",
            hexadecimal: "-0x81",
            bytes: "7f ff",
            ascii: null,
            binary: "-0b10000001"
        });
        expect(IntegerConversion.convert("-128")[0].result?.bytes).toBe("80");
    });

    it("uses the requested width and strips only trailing NUL bytes for ASCII", () => {
        expect(IntegerConversion.convert({ text: "0x4241", size: 4 })[0].result).toMatchObject({
            bytes: "41 42 00 00",
            ascii: "AB"
        });
        expect(IntegerConversion.convert("0")[0].result).toMatchObject({ bytes: "00", ascii: "" });
        expect(IntegerConversion.convert("0x0141")[0].result?.ascii).toBeNull();
    });

    it("accepts decimal, binary, and octal text with signs and separators", () => {
        const results = IntegerConversion.convert(["+1_000", "0b1010", "0o12"]);
        expect(results.map((item) => item.result?.decimal)).toEqual(["1000", "10", "10"]);
    });

    it("reports invalid and overflowing entries without dropping other results", () => {
        const results = IntegerConversion.convert([
            { text: "bad" },
            { text: "0x100", size: 1 },
            { text: "-129", size: 1 },
            { text: "0x41" }
        ]);
        expect(results[0]).toEqual({ input: "bad", result: null, error: "Invalid number: bad" });
        expect(results[1].error).toContain("too big for 1 bytes");
        expect(results[2].error).toContain("too big for 1 bytes");
        expect(results[3].result?.ascii).toBe("A");
    });

    it("uses the shared exact parser for whitespace and oversized inputs", () => {
        expect(IntegerConversion.convert(" 0x41 ")[0].result?.decimal).toBe("65");
        expect(IntegerConversion.convert("1".padEnd(9000, "0"))[0].error).toContain("exceeds 8192 bits");
    });

    it("accepts separated binary input within the bit limit", () => {
        const digits = "1".repeat(4099);
        const result = IntegerConversion.convert(`0b${[...digits].join("_")}`)[0];
        expect(result.error).toBeNull();
        expect(result.result?.binary).toBe(`0b${digits}`);
        expect(result.result?.bytes).toBe(`${"ff ".repeat(512)}07`);
    });

    it("reports the byte limit when no supported width fits", () => {
        const input = `-0x8${"0".repeat(2046)}1`;
        const result = IntegerConversion.convert(input)[0];
        expect(result.result).toBeNull();
        expect(result.error).toContain("exceeds the 1024-byte limit");
    });

    it("rejects invalid byte sizes", () => {
        expect(IntegerConversion.convert({ text: "1", size: 0 })[0].error).toContain("Size must be between");
        expect(IntegerConversion.convert({ text: "1", size: 1025 })[0].error).toContain("Size must be between");
    });
});
