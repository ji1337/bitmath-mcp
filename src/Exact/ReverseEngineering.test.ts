import { describe, expect, it } from "vitest";
import { alignAddress, fileRva, indexedAddress, relativeTarget, rvaVa } from "./ReverseEngineering.js";

describe("supplied-fact RE calculations", () => {
    it("converts between an RVA and a VA without looking up an image base", () => {
        expect(rvaVa("rva_to_va", "0x140000000", "0x1234", 64).result).toMatchObject({ hexadecimal: "0x140001234" });
        expect(rvaVa("va_to_rva", "0x140000000", "0x140001234", 64).result).toMatchObject({ hexadecimal: "0x1234" });
        expect(() => rvaVa("va_to_rva", "0x140000000", "0x1000", 64)).toThrow("does not fit");
    });

    it("uses explicit signed displacement and index stride", () => {
        expect(relativeTarget("0x1010", "-0x10", 32).result).toMatchObject({ hexadecimal: "0x1000" });
        expect(indexedAddress("0x1000", "3", "8", 32).result).toMatchObject({ hexadecimal: "0x1018" });
        expect(() => indexedAddress("0xffffffff", "1", "8", 32)).toThrow("does not fit");
    });

    it("maps only bytes backed by the supplied section", () => {
        expect(fileRva("file_offset_to_rva", "0x420", "0x1000", "0x400", "0x200").result).toMatchObject({ hexadecimal: "0x1020" });
        expect(fileRva("rva_to_file_offset", "0x1020", "0x1000", "0x400", "0x200").result).toMatchObject({ hexadecimal: "0x420" });
        expect(() => fileRva("rva_to_file_offset", "0x1200", "0x1000", "0x400", "0x200")).toThrow("file-backed range");
    });

    it("aligns within the address width and rejects non-power-of-two alignment", () => {
        expect(alignAddress("0x1011", "0x10", "up", 32).result).toMatchObject({ hexadecimal: "0x1020" });
        expect(alignAddress("0x1011", "0x10", "down", 32).result).toMatchObject({ hexadecimal: "0x1010" });
        expect(() => alignAddress("0x1011", "3", "up", 32)).toThrow("power of two");
    });
});
