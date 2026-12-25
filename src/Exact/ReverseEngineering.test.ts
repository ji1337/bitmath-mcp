import { describe, expect, it } from "vitest";
import { constantDivision } from "./ConstantDivision.js";
import { alignAddress, fileRva, indexedAddress, relativeTarget, rvaVa } from "./ReverseEngineering.js";
import { abiLayout } from "./StructLayout.js";

describe("supplied-fact RE calculations", () => {
    it("checks all 8-bit multiply-high sequences against direct execution for every dividend", () => {
        for (const pattern of ["unsigned_mulhi", "unsigned_add", "signed_mulhi", "signed_add"] as const) {
            const signed = pattern.startsWith("signed");
            const inputs = Array.from({ length: 256 }, (_, i) => signed ? i - 128 : i);
            const quotients = new Map<string, string>();
            for (let d = 1; d <= (signed ? 127 : 255); d++) {
                quotients.set(inputs.map(x => Math.trunc(x / d)).join(","), String(d));
            }
            for (let bits = 0; bits < 256; bits++) {
                if (signed && (bits >= 128) !== (pattern === "signed_add")) continue;
                const magic = signed && bits >= 128 ? bits - 256 : bits;
                for (let shift = 0; shift < 8; shift++) {
                    const outputs = inputs.map(x => {
                        let high = (x * magic) >> 8;
                        if (pattern === "unsigned_add") high += (x - high) >> 1;
                        if (pattern === "signed_add") high += x;
                        return (high >> shift) + (x < 0 ? 1 : 0);
                    });
                    const expected = quotients.get(outputs.join(","));
                    const result = constantDivision(String(bits), 8, shift, pattern);
                    expect(result.valid).toBe(expected !== undefined);
                    expect("divisor" in result ? result.divisor.decimal : undefined).toBe(expected);
                    if ("counterexample" in result) {
                        const c = result.counterexample;
                        expect(outputs[Number(c.input) - inputs[0]]).toBe(Number(c.actual));
                        expect(c.actual).not.toBe(c.expected);
                    }
                }
            }
        }
    });

    it("recognizes wide magic words without converting through a JS number", () => {
        expect(constantDivision("0xcccccccccccccccd", 64, 3, "unsigned_mulhi")).toMatchObject({ valid: true, divisor: { decimal: "10" } });
        expect(constantDivision("0x66666667", 32, 2, "signed_mulhi")).toMatchObject({ valid: true, divisor: { decimal: "10" } });
        expect(constantDivision("0x24924925", 32, 2, "unsigned_add")).toMatchObject({ valid: true, divisor: { decimal: "7" } });
        expect(constantDivision("0x92492493", 32, 2, "signed_add")).toMatchObject({ valid: true, divisor: { decimal: "7" } });
        expect(() => constantDivision("0x92492493", 32, 2, "signed_mulhi")).toThrow("signed_add");
    });

    it("converts between an RVA and a VA without looking up an image base", () => {
        expect(rvaVa("rva_to_va", "0x140000000", "0x1234", 64).value).toMatchObject({ hexadecimal: "0x140001234" });
        expect(rvaVa("va_to_rva", "0x140000000", "0x140001234", 64).value).toMatchObject({ hexadecimal: "0x1234" });
        expect(() => rvaVa("va_to_rva", "0x140000000", "0x1000", 64)).toThrow("does not fit");
    });

    it("uses explicit signed displacement and index stride", () => {
        expect(relativeTarget("0x1010", "-0x10", 32).value).toMatchObject({ hexadecimal: "0x1000" });
        expect(indexedAddress("0x1000", "3", "8", 32).value).toMatchObject({ hexadecimal: "0x1018" });
        expect(() => indexedAddress("0xffffffff", "1", "8", 32)).toThrow("does not fit");
    });

    it("maps only bytes backed by the supplied section", () => {
        expect(fileRva("file_offset_to_rva", "0x420", "0x1000", "0x400", "0x200").value).toMatchObject({ hexadecimal: "0x1020" });
        expect(fileRva("rva_to_file_offset", "0x1020", "0x1000", "0x400", "0x200").value).toMatchObject({ hexadecimal: "0x420" });
        expect(() => fileRva("rva_to_file_offset", "0x1200", "0x1000", "0x400", "0x200")).toThrow("file-backed range");
    });

    it("checks PE section fields and RVAs as unsigned 32-bit values", () => {
        expect(fileRva("file_offset_to_rva", "0x13ff", "0xfffff000", "0x400", "0x2000").value)
            .toMatchObject({ hexadecimal: "0xffffffff" });
        expect(() => fileRva("file_offset_to_rva", "0x1400", "0xfffff000", "0x400", "0x2000"))
            .toThrow("does not fit unsigned 32-bit integer");
        expect(() => fileRva("rva_to_file_offset", "0x100000000", "0xfffff000", "0x400", "0x2000"))
            .toThrow("does not fit unsigned 32-bit integer");
        expect(() => fileRva("file_offset_to_rva", "0x400", "0x1000", "0x400", "0x100000000"))
            .toThrow("does not fit unsigned 32-bit integer");
    });

    it("rejects ABI member and final sizes that do not fit size_t", () => {
        expect(() => abiLayout("sysv_amd64", [{ name: "items", type: "char", count: "0x10000000000000000" }]))
            .toThrow("does not fit unsigned 64-bit integer");
        expect(() => abiLayout("msvc_x64", [
            { name: "head", type: "int64_t" },
            { name: "tail", type: "char", count: "0xfffffffffffffff7" }
        ])).toThrow("does not fit unsigned 64-bit integer");
    });

    it("aligns within the address width and rejects non-power-of-two alignment", () => {
        expect(alignAddress("0x1011", "0x10", "up", 32).value).toMatchObject({ hexadecimal: "0x1020" });
        expect(alignAddress("0x1011", "0x10", "down", 32).value).toMatchObject({ hexadecimal: "0x1010" });
        expect(() => alignAddress("0x1011", "3", "up", 32)).toThrow("power of two");
    });
});
