import { describe, expect, it } from "vitest";
import { floatDecode, floatEncode, floatScan, floatUlp, rationalToBinary64 } from "./FloatBits.js";

const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer);
const f64 = new Float64Array(1), u64 = new BigUint64Array(f64.buffer);
const nativeF32 = (value: number) => { f32[0] = value; return BigInt(u32[0]); };
const nativeF64 = (value: number) => { f64[0] = value; return u64[0]; };
// Exact decimal expansion of a binary64 value, so the f32 reference involves a single rounding step.
function exactDecimal(value: number): string {
    const bits = nativeF64(value), field = Number((bits >> 52n) & 0x7ffn), fraction = bits & ((1n << 52n) - 1n);
    const significand = field === 0 ? fraction : fraction | (1n << 52n), exponent = (field === 0 ? 1 : field) - 1075;
    const digits = exponent >= 0 ? (significand << BigInt(exponent)).toString() : `${significand * 5n ** BigInt(-exponent)}e${exponent}`;
    return (bits >> 63n === 1n ? "-" : "") + digits;
}

describe("IEEE 754 bit patterns", () => {
    it("counts representable steps across zero while preserving signed-zero neighbors", () => {
        expect(floatUlp("f32", "0x80000000", "0", "0")).toMatchObject({
            distance: "0", sameBits: false, valid: true, nextDown: { bits: "0x80000001" }, nextUp: { bits: "0x00000001" }
        });
        expect(floatUlp("f16", "0x8001", "1", "1")).toMatchObject({ distance: "2", valid: false, nextUp: { decimal: "-0" } });
        expect(floatUlp("bf16", "1")).toMatchObject({ nextDown: { decimal: "0" } });
        expect(floatUlp("f32", "0xbf800000")).toMatchObject({ nextDown: { bits: "0xbf800001" }, nextUp: { bits: "0xbf7fffff" } });
    });

    it("handles binade boundaries, infinities and distances beyond safe integer precision", () => {
        expect(floatUlp("f16", "0x0400", "0x03ff")).toMatchObject({ nextDown: { bits: "0x03ff" }, distance: "1" });
        expect(floatUlp("bf16", "0x7f80")).toMatchObject({ nextDown: { bits: "0x7f7f" }, nextUp: { decimal: "Infinity" } });
        expect(floatUlp("f64", "0xfff0000000000000", "0x7ff0000000000000")).toMatchObject({
            distance: "18437736874454810624", nextUp: { bits: "0xffefffffffffffff" }, nextDown: { decimal: "-Infinity" }
        });
        expect(() => floatUlp("f32", "0x7fc00000")).toThrow("NaN");
        expect(() => floatUlp("f16", "0", "0x7c01")).toThrow("NaN");
        expect(() => floatUlp("f16", "0", undefined, "1")).toThrow("requires otherBits");
        expect(() => floatUlp("f16", "0", "1", "-1")).toThrow("nonnegative");
    });

    it("keeps the quiet bit out of the NaN payload in every format", () => {
        expect(floatDecode("f16", "0x7e01")).toMatchObject({ nanKind: "quiet", payloadWidth: 9, payload: { hexadecimal: "0x001" } });
        expect(floatDecode("bf16", "0x7f81")).toMatchObject({ nanKind: "signaling", payloadWidth: 6, payload: { hexadecimal: "0x01" } });
        expect(floatDecode("f32", "0xffc0002a")).toMatchObject({ sign: 1, quiet: true, payloadWidth: 22, payload: { hexadecimal: "0x00002a" } });
        expect(floatDecode("f64", "0x7ff8000000000000")).toMatchObject({ nanKind: "quiet", payloadWidth: 51, payload: { hexadecimal: "0x0000000000000" } });
        expect(floatDecode("f64", "0x7ff0000000000000")).not.toHaveProperty("payload");
    });

    it("scans special values by memory position without normalizing signed zero or NaN", () => {
        const bytes = "00 00 80 3f 00 00 00 80 01 00 00 00 00 00 80 7f 2a 00 c0 ff 01 00 80 7f";
        expect(floatScan("f32", bytes, "little")).toMatchObject({
            count: 6, counts: { normal: 1, zero: 1, subnormal: 1, infinity: 1, nan: 2 },
            entries: [{ index: 1, byteOffset: 4, negativeZero: true }, { index: 2, class: "subnormal" },
                { index: 3, class: "infinity" }, { index: 4, sign: 1, payload: "0x00002a", nanKind: "quiet" },
                { index: 5, nanKind: "signaling", bits: "0x7f800001" }]
        });
        expect(floatScan("f16", "3c 00 00 00", "big", true).entries).toMatchObject([{ decimal: "1" }, { negativeZero: false }]);
        expect(() => floatScan("f64", "ff", "little")).toThrow("whole number");
        expect(() => floatScan("f16", "0000".repeat(257), "little")).toThrow("256");
    });

    it("decodes common float constants found in binaries", () => {
        expect(floatDecode("f32", "0x3dcccccd")).toMatchObject({ class: "normal", decimal: "0.1", sign: 0, exponent: -4 });
        expect(floatDecode("f32", "0x3f800000")).toMatchObject({ decimal: "1" });
        expect(floatDecode("f64", "0x400921fb54442d18")).toMatchObject({ decimal: String(Math.PI) });
        expect(floatDecode("f32", "0x80000000")).toMatchObject({ class: "zero", decimal: "-0", sign: 1 });
        expect(floatDecode("f32", "0x7f800000")).toMatchObject({ class: "infinity", decimal: "Infinity" });
        expect(floatDecode("f32", "0x7fc00000")).toMatchObject({ class: "nan", quiet: true });
        expect(floatDecode("f32", "0x7f800001")).toMatchObject({ class: "nan", quiet: false });
        expect(floatDecode("f32", "0x00000001")).toMatchObject({ class: "subnormal", decimal: "1e-45" });
        expect(floatDecode("bf16", "0x3f80")).toMatchObject({ decimal: "1" });
        expect(() => floatDecode("f16", "0x10000")).toThrow("does not fit");
    });

    it("uses the shorter round-trip decimal on the wider side of a power of two", () => {
        const bf16 = floatDecode("bf16", "0x0400");
        expect(bf16.decimal).toBe("1.51e-36");
        expect(floatEncode("bf16", bf16.decimal).bits).toEqual(bf16.bits);

        const f32 = floatDecode("f32", "0x0f800000");
        expect(f32.decimal).toBe("1.2621775e-29");
        expect(nativeF32(Number(f32.decimal))).toBe(0x0f800000n);
    });

    it("converts exact rational values directly to binary64", () => {
        expect(rationalToBinary64((1n << 53n) + 1n, 1n)).toBe(2 ** 53);
        expect(rationalToBinary64((1n << 53n) + 3n, 1n)).toBe(2 ** 53 + 4);
        expect(rationalToBinary64(-1n, 1n << 1075n)).toBe(-0);
        expect(rationalToBinary64(3n, 1n << 1075n)).toBe(2 * Number.MIN_VALUE);
        expect(rationalToBinary64(1n << 1024n, 1n)).toBe(Infinity);
    });

    it("encodes with round-to-nearest-even and reports rounding", () => {
        expect(floatEncode("f32", "0.1")).toMatchObject({ rounded: true, bits: { hexadecimal: "0x3dcccccd" } });
        expect(floatEncode("f32", "0.5")).toMatchObject({ rounded: false, bits: { hexadecimal: "0x3f000000" } });
        expect(floatEncode("f16", "65504")).toMatchObject({ rounded: false, bits: { hexadecimal: "0x7bff" } });
        expect(() => floatEncode("f16", "65520")).toThrow("largest finite f16");
        expect(floatEncode("f64", "-0")).toMatchObject({ class: "zero", sign: 1 });
        expect(floatEncode("f32", "1e-60")).toMatchObject({ class: "zero", rounded: true, warnings: ["Underflowed to zero in f32"] });
        expect(floatEncode("f32", "nan")).toMatchObject({ bits: { hexadecimal: "0x7fc00000" } });
        expect(() => floatEncode("f32", "0x10")).toThrow("Expected decimal text");
    });

    it("rounds decimal text once, unlike Float32Array(Number(text))", () => {
        // The binary64 nearest to this text is an exact f32 tie; converting through binary64 picks the farther f32.
        expect(floatEncode("f32", "1.7974212765693665")).toMatchObject({ bits: { hexadecimal: "0x3fe611e7" } });
        expect(floatEncode("f32", "-38.10153007507324")).toMatchObject({ bits: { hexadecimal: "0xc21867f7" } });
    });

    it("matches native binary32 and binary64 conversion bit for bit", () => {
        const samples = ["3.4028235e38", "1.17549435e-38", "1.4e-45", "7e-46", "5e-324", "2.2250738585072014e-308", "123456789.123456789"];
        // Fixed-seed LCG keeps the run reproducible; magnitudes stay below the largest finite f32.
        let seed = 12345;
        const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
        for (let index = 0; index < 2000; index++) samples.push(String((random() - 0.5) * 10 ** (Math.floor(random() * 78) - 40)));
        for (const text of samples) {
            expect(BigInt(floatEncode("f64", text).bits.hexadecimal)).toBe(nativeF64(Number(text)));
            expect(BigInt(floatEncode("f32", exactDecimal(Number(text))).bits.hexadecimal)).toBe(nativeF32(Number(text)));
            const decoded = floatDecode("f32", `0x${nativeF32(Number(text)).toString(16)}`);
            expect(BigInt(floatEncode("f32", decoded.decimal).bits.hexadecimal)).toBe(nativeF32(Number(text)));
        }
    });
});
