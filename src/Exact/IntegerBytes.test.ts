import { describe, expect, it } from "vitest";
import { bytesToInt, bytesToIntArray, intToBytes } from "./IntegerBytes.js";

describe("explicit integer/byte conversions", () => {
    it("distinguishes little and big endian without changing the integer value", () => {
        expect(intToBytes("0x1234", 16, false, "little")).toMatchObject({ bytes: "34 12", value: { hexadecimal: "0x1234" } });
        expect(intToBytes("0x1234", 16, false, "big")).toMatchObject({ bytes: "12 34", value: { hexadecimal: "0x1234" } });
        expect(bytesToInt("34 12", 16, false, "little").value.decimal).toBe("4660");
        expect(bytesToInt("3412", 16, false, "big").value.hexadecimal).toBe("0x3412");
    });

    it("requires explicit signedness when decoding the high bit", () => {
        expect(bytesToInt("ff", 8, true, "little").value.decimal).toBe("-1");
        expect(bytesToInt("ff", 8, false, "little").value.decimal).toBe("255");
        expect(intToBytes("-1", 16, true, "big").bytes).toBe("ff ff");
        expect(() => intToBytes("-1", 8, false, "little")).toThrow("does not fit unsigned");
    });

    it("rejects implicit padding, truncation, and fractional byte widths", () => {
        expect(() => bytesToInt("ff", 16, false, "little")).toThrow("Expected exactly 2 bytes");
        expect(() => bytesToInt("ff 00", 8, false, "little")).toThrow("Expected exactly 1 bytes");
        expect(() => intToBytes("1", 7, false, "little")).toThrow("divisible by 8");
        expect(() => intToBytes("256", 8, false, "little")).toThrow("does not fit");
    });

    it("accepts IDA MCP get_bytes output directly", () => {
        expect(bytesToInt("0x78 0x56 0x34 0x12", 32, false, "little").value.hexadecimal).toBe("0x12345678");
        expect(bytesToInt("0x0 0xff", 16, false, "big").value.hexadecimal).toBe("0xff");
        expect(bytesToInt("de,ad", 16, false, "big").value.hexadecimal).toBe("0xdead");
        expect(bytesToInt("0x41", 8, false, "little").value.decimal).toBe("65");
        expect(() => bytesToInt("0x100 0x00", 16, false, "little")).toThrow("Bytes must be");
        expect(() => bytesToInt("f 00 00", 16, false, "little")).toThrow("got 3");
    });

    it("decodes arrays such as jump tables in memory order", () => {
        expect(bytesToIntArray("0x10 0x0 0x0 0x0 0xf0 0xff 0xff 0xff", 32, true, "little")).toMatchObject({
            count: 2, values: [{ decimal: "16" }, { decimal: "-16" }]
        });
        expect(() => bytesToIntArray("00 01 02", 16, false, "little")).toThrow("whole number");
    });

    it("round-trips every unsigned byte without narrowing", () => {
        for (let value = 0; value <= 255; value++) {
            const encoded = intToBytes(String(value), 8, false, "little");
            expect(bytesToInt(encoded.bytes, 8, false, "little").value.decimal).toBe(String(value));
        }
    });
});
