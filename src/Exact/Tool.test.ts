import { describe, expect, it } from "vitest";
import { z } from "zod";
import { DEFAULT_TOOLSETS, describeIssues, parseArguments, parseToolsets, suggest, TOOLSETS } from "./Tool.js";
import { integer } from "./Params.js";

describe("toolset selection", () => {
    it("keeps legacy and symbolic tools opt-in", () => {
        expect([...parseToolsets(undefined)]).toEqual([...DEFAULT_TOOLSETS]);
        expect([...parseToolsets(" ")]).toEqual([...DEFAULT_TOOLSETS]);
        expect(parseToolsets("default").has("legacy")).toBe(false);
        expect(parseToolsets("default").has("symbolic")).toBe(false);
    });
    it("combines names, default, and all case-insensitively", () => {
        expect([...parseToolsets("Integer, address")]).toEqual(["integer", "address"]);
        expect([...parseToolsets("default,legacy,symbolic")].sort()).toEqual([...TOOLSETS].sort());
        expect([...parseToolsets("all")]).toEqual([...TOOLSETS]);
        expect(() => parseToolsets("integer,bits")).toThrow("Unknown toolset bits");
    });
});

describe("argument issue text", () => {
    const schema = z.object({ left: integer("x"), mode: z.enum(["a", "b"]), nested: z.object({ size: z.number() }).optional() }).strict();
    const issues = (input: unknown) => {
        const parsed = schema.safeParse(input, { reportInput: true });
        if (parsed.success) throw new Error("expected failure");
        return describeIssues(parsed.error.issues, ["left", "mode", "nested"]);
    };
    it("writes one path-prefixed clause per issue", () => {
        expect(issues({ left: "1", mode: "c" })).toBe("mode: 'c' is not valid; expected one of a, b");
        expect(issues({ mode: "a" })).toBe("left: Required");
        expect(issues({ left: "1", mode: "a", nested: { size: "4" } })).toBe("nested.size: Expected number, received string");
        expect(issues({ left: null, mode: "a", lefty: 1 }))
            .toBe("left: expected string or number, received null; Unknown argument 'lefty' (did you mean 'left'?); valid arguments: left, mode, nested");
    });
    it("surfaces the custom message from a union branch", () => {
        expect(issues({ left: 2 ** 54, mode: "a" })).toContain("left: JSON number 18014398509481984 is outside the safe integer range");
        expect(issues({ left: 1.5, mode: "a" })).toBe("left: Expected integer, received float");
    });
    it("suggests by shared prefix or small edit distance only", () => {
        expect(suggest("rotate", ["rotate_left", "rotate_right", "test"])).toEqual(["rotate_left", "rotate_right"]);
        expect(suggest("divmode", ["divide_exact", "divmod"])).toEqual(["divmod"]);
        expect(suggest("aligment", ["alignment", "direction"])).toEqual(["alignment"]);
        expect(suggest("q", ["a", "b"])).toEqual([]);
        expect(suggest("frobnicate", ["add", "subtract"])).toEqual([]);
    });
});

describe("argument repair", () => {
    const schema = z.object({ imageBase: z.string(), operation: z.enum(["shift_left", "rotate_left", "add"]), endianness: z.enum(["little", "big"]).default("little") }).strict();
    const keys = ["imageBase", "operation", "endianness"];
    it("renames keys that differ only in case or separators", () => {
        expect(parseArguments(schema, keys, { image_base: "1", operation: "add" })).toEqual({ imageBase: "1", operation: "add", endianness: "little" });
        expect(parseArguments(schema, keys, { ImageBase: "1", Operation: "Shift-Left", ENDIANNESS: "Big" })).toEqual({ imageBase: "1", operation: "shift_left", endianness: "big" });
    });
    it("maps aliases only onto valid options and leaves the input untouched", () => {
        const input = { imageBase: "1", operation: "shl", endianness: "le" };
        expect(parseArguments(schema, keys, input)).toEqual({ imageBase: "1", operation: "shift_left", endianness: "little" });
        expect(input.operation).toBe("shl");
        expect(() => parseArguments(schema, keys, { imageBase: "1", operation: "sar" })).toThrow("'sar' is not valid");
        expect(() => parseArguments(schema, keys, { imageBase: "1", operation: "add", endian: "big" })).toThrow("Unknown argument 'endian'");
    });
});
