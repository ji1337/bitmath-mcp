import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import createServer from "../index.js";

const openClients: Client[] = [];

afterEach(async () => {
    await Promise.all(openClients.splice(0).map((client) => client.close()));
});

async function connectedClient(toolsets?: string) {
    const server = createServer({ toolsets });
    const client = new Client({ name: "bitmath-mcp-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    openClients.push(client);
    return client;
}

const LEGACY = ["add", "subtract", "multiply", "division", "modulo", "sum", "mean", "median", "min", "max", "mode", "floor", "ceiling", "round",
    "sin", "arcsin", "cos", "arccos", "tan", "arctan", "radiansToDegrees", "degreesToRadians", "calculate"];

async function errorOf(client: Client, name: string, args: Record<string, unknown>) {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError).toBe(true);
    return (result.structuredContent as { error: { code: string; message: string } }).error;
}

describe("MCP exact tools", () => {
    it("exposes distinct exact value families and RE tools", async () => {
        const client = await connectedClient();
        const names = (await client.listTools()).tools.map((tool) => tool.name);
        expect(names).toContain("bigint_calculate");
        expect(names).toContain("fixed_width_calculate");
        expect(names).toContain("bitvector_calculate");
        expect(names).toContain("rva_va");
        expect(names).toContain("int_convert");
        expect(names).toContain("evaluate");
        expect(names).toContain("decimal_calculate");
        expect(names).toContain("rational_calculate");
        expect(names).toContain("matrix_calculate");
        expect(names).toContain("numerical_root");
        expect(names).toContain("bitvector_mask");
        expect(names).toEqual(expect.arrayContaining(["byte_transform", "byte_checksum", "constant_division"]));
        expect(names.filter((name) => LEGACY.includes(name))).toEqual([]);
    });

    it("runs bounded byte steps in order and rejects incomplete groups and invalid operands", async () => {
        const client = await connectedClient("integer");
        const name = "byte_transform";
        const result = await client.callTool({ name, arguments: {
            bytes: "0x4100ff42", steps: [{ op: "xor", mask: "0x20" }, { op: "rol", count: 1 }, { op: "swap", groupBytes: 2 }]
        } });
        expect(result.structuredContent).toMatchObject({
            bytes: "40 c2 c4 bf", ascii: "@...", exact: true, informationLoss: false, warnings: [expect.stringContaining("memory order")]
        });
        const masked = await client.callTool({ name, arguments: {
            bytes: [1], steps: [{ op: "reverse_bits" }, { op: "ror", count: 1 }, { op: "not" },
                { op: "and", mask: "0xf0" }, { op: "or", mask: 1 }]
        } });
        expect(masked.structuredContent).toMatchObject({ bytes: "b1", informationLoss: true });
        expect(await errorOf(client, name, { bytes: "ff", steps: [{ op: "swap", groupBytes: 2 }] }))
            .toMatchObject({ code: "BYTE_LENGTH_MISMATCH" });
        expect(await errorOf(client, name, { bytes: "ff", steps: [{ op: "xor", mask: 256 }] })).toMatchObject({ code: "OUT_OF_RANGE" });
        expect(await errorOf(client, name, { bytes: "ff", steps: [{ op: "not", count: 1 }] })).toMatchObject({ code: "INVALID_ARGUMENTS" });
        expect(await errorOf(client, name, { bytes: "ff".repeat(4097), steps: [{ op: "not" }] })).toMatchObject({ code: "TOO_MANY_ELEMENTS" });
    });

    it("compares raw bytes with standard checksum vectors and preserves leading zeros", async () => {
        const client = await connectedClient("integer");
        const name = "byte_checksum";
        for (const [algorithm, expected] of [["crc32", "0xcbf43926"], ["crc32c", "0xe3069283"], ["fnv1a32", "0xbb86b11c"]]) {
            const result = await client.callTool({ name, arguments: { bytes: "31 32 33 34 35 36 37 38 39", algorithm, expected } });
            expect(result.structuredContent).toMatchObject({ valid: true, count: 9, bits: { hexadecimal: expected } });
        }
        const empty = await client.callTool({ name, arguments: { bytes: [], algorithm: "crc32", expected: 1 } });
        expect(empty.structuredContent).toMatchObject({ ok: true, valid: false, bits: { hexadecimal: "0x00000000" } });
        expect(await errorOf(client, name, { bytes: "00", algorithm: "crc32", expected: -1 })).toMatchObject({ code: "OUT_OF_RANGE" });
    });

    it("requires the division pattern and checks the final shift against the word width", async () => {
        const client = await connectedClient("integer");
        const name = "constant_division";
        const args = { magicBits: "0xcccccccd", width: 32, shift: 3 };
        expect(await errorOf(client, name, args)).toMatchObject({ code: "INVALID_ARGUMENTS" });
        expect(await errorOf(client, name, { ...args, pattern: "unsigned_mulhi", shift: 32 })).toMatchObject({ code: "INVALID_SHIFT" });
        const result = await client.callTool({ name, arguments: { ...args, pattern: "unsigned_mulhi" } });
        expect(result.structuredContent).toMatchObject({ valid: true, divisor: { decimal: "10" }, magicBits: { hexadecimal: args.magicBits } });
    });

    it("infers only explicitly aligned fields and keeps gaps separate from observed bytes", async () => {
        const client = await connectedClient("address");
        const name = "struct_layout";
        const fields = [
            { name: "tag", offset: 0, size: 1 }, { name: "value", size: 4, alignment: 4 },
            { name: "tail", offset: "0x8", size: 1 }
        ];
        const result = await client.callTool({ name, arguments: { fields, structureAlignment: 4, structureSize: 12 } });
        expect(result.structuredContent).toMatchObject({
            valid: true, extent: "9", minimumSize: "12", sizeAligned: true,
            fields: [{ inferred: false }, { offset: "4", endExclusive: "8", inferred: true }, { offset: "8" }],
            gaps: [{ offset: "1", size: "3" }, { offset: "9", size: "3" }]
        });
        expect(await errorOf(client, name, { fields: [{ name: "x", size: 4 }] })).toMatchObject({ code: "MISSING_FACTS" });
        expect(await errorOf(client, name, { fields, structureAlignment: 3 })).toMatchObject({ code: "INVALID_ALIGNMENT" });
        expect(await errorOf(client, name, { fields: [fields[0], fields[0]] })).toMatchObject({ code: "INVALID_FIELD" });
    });

    it("detects nested overlaps, out-of-order observations and bounds independently", async () => {
        const client = await connectedClient("address");
        const name = "struct_layout";
        const fields = [{ name: "inner", size: 1, offset: 3 }, { name: "outer", size: 8, offset: 0 },
            { name: "second", size: 2, offset: 6 }];
        const result = await client.callTool({ name, arguments: { fields } });
        expect(result.structuredContent).toMatchObject({ valid: false, gaps: [], fields: [
            { name: "outer", overlaps: ["inner", "second"] }, { overlaps: ["outer"] }, { overlaps: ["outer"] }
        ] });
        const union = await client.callTool({ name, arguments: { fields, allowOverlap: true } });
        expect(union.structuredContent).toMatchObject({ valid: true, extent: "8" });
        const short = await client.callTool({ name, arguments: { fields, allowOverlap: true, structureSize: 7, structureAlignment: 4 } });
        expect(short.structuredContent).toMatchObject({ valid: false, sizeAligned: false, fields: [
            { inBounds: false }, { inBounds: true }, { inBounds: false }
        ] });
    });

    it("compares independent tool results without accepting failed or missing references", async () => {
        const client = await connectedClient();
        const name = "validate_batch";
        const args = { bits: "0xffc0002a", format: "f32" };
        const items = [
            { tool: "bytes_to_int", args: { bytes: "2a 00 c0 ff", signed: false, endianness: "little" }, expected: { width: 32 } },
            { tool: "float_decode", args, expected: { "bits.hexadecimal": { item: 0, path: "bits.hexadecimal" }, nanKind: "quiet" } },
            { tool: "field_extent", args: { size: 4, offset: 6, structureSize: 8, validate: true } },
            { tool: "float_decode", args, expected: { class: { item: 2, path: "kind" } } },
            { tool: "bytes_to_int", args: { bytes: "ff", signed: true, strict: false }, expected: { width: 8 } },
            { tool: "integer_view", args: { bits: "0xff", width: 8, expected: { signed: -1 } } }
        ];
        const response = await client.callTool({ name, arguments: { items } });
        expect(response.structuredContent).toMatchObject({ ok: true, valid: false, passed: 3, errors: 1, mismatches: 2, results: [
            { valid: true, inputValidation: { strict: true } }, { valid: true },
            { valid: false, toolValid: false }, { valid: false, checks: [{ invalidReference: true }] },
            { ok: false, error: { code: "MISSING_FACTS" } }, { valid: true }
        ] });
    });

    it("limits batches to enabled tools and requires actual scalar comparisons", async () => {
        const client = await connectedClient("integer");
        const name = "validate_batch";
        const args = { format: "f16", bits: "0x8000" };
        const items = [
            { tool: "field_extent", args: {} }, { tool: name, args: {} }, { tool: "float_decode", args },
            { tool: "float_decode", args, expected: { "bits": "0x8000", "sign": "1", "missing": null } },
            { tool: "float_scan", args: { format: "f16", bytes: "80 00", endianness: "big" }, expected: { "counts.zero": 1, "entries.0.negativeZero": true } }
        ];
        const response = await client.callTool({ name, arguments: { items } });
        expect(response.structuredContent).toMatchObject({ valid: false, passed: 1, errors: 3, mismatches: 1, results: [
            { error: { code: "UNKNOWN_TOOL" } }, { error: { code: "UNKNOWN_TOOL" } }, { error: { code: "MISSING_FACTS" } },
            { checks: [{ missingOrNonScalar: true }, { actual: 1, passed: false }, { missingOrNonScalar: true }] }, { valid: true }
        ] });
        expect(await errorOf(client, name, { items: Array(33).fill(items[0]) })).toMatchObject({ code: "INVALID_ARGUMENTS" });
    });

    it("rejects mismatched domains and unused operands instead of silently ignoring them", async () => {
        const client = await connectedClient();
        for (const args of [
            { domain: "bigint", width: 8, overflow: "wrap" }, { domain: "bitvector", signed: true, width: 8 },
            { domain: "number", width: 32 }, { domain: "decimal", signed: false }
        ]) expect(await errorOf(client, "evaluate", { expression: "255+1", ...args })).toMatchObject({ code: "INVALID_ARGUMENTS" });
        for (const args of [
            { operation: "popcount", count: 2 }, { operation: "xor", other: 1, start: 4 },
            { operation: "not", other: 1 }, { operation: "test", start: 2, length: 2 }
        ]) expect(await errorOf(client, "bitvector_calculate", { value: 7, width: 8, ...args })).toMatchObject({ code: "INVALID_ARGUMENTS" });
        expect(await errorOf(client, "fixed_width_convert", { mode: "reinterpret", value: -1, sourceWidth: 8,
            sourceSigned: true, targetWidth: 8, targetSigned: false, overflow: "saturate" })).toMatchObject({ code: "INVALID_ARGUMENTS" });
    });

    it("keeps byte warnings, signed interpretations and exact positions in compact output", async () => {
        const client = await connectedClient();
        const args = { bytes: "0x8000fffe", width: 16, signed: true, endianness: "big", strict: true, output: "compact" };
        const array = await client.callTool({ name: "bytes_to_int_array", arguments: args });
        expect(array.structuredContent).toMatchObject({ values: ["-32768", "-2"], warnings: [expect.stringContaining("memory order")] });
        const view = await client.callTool({ name: "integer_view", arguments: {
            bits: "0x3412", width: 16, expected: { bytes: "0x1234", endianness: "little" }
        } });
        expect(view.structuredContent).toMatchObject({ valid: true, warnings: [expect.stringContaining("memory order")] });
        for (const bytes of ["ff,,00", "ff, ,00", ",ff", "0x1234,"]) {
            expect(await errorOf(client, "bytes_to_int_array", { ...args, bytes })).toMatchObject({ code: "INVALID_BYTES" });
        }
        const scan = await client.callTool({ name: "float_scan", arguments: {
            bytes: "8000 0000 8000 7e01 7e02".replaceAll(" ", ""), format: "f16", endianness: "big", output: "compact"
        } });
        expect(scan.structuredContent).toMatchObject({ count: 5, groups: [
            { bits: "0x8000", negativeZero: true, indices: [0, 2] }, { bits: "0x0000", negativeZero: false, indices: [1] },
            { payload: "0x001", indices: [3] }, { payload: "0x002", indices: [4] }
        ] });
    });

    it("keeps numerical loss details in compact responses and omits only clean batch successes", async () => {
        const client = await connectedClient();
        const vector = { operation: "add", left: [32767, 0, 0, 0], right: [1, 0, 0, 0], overflow: "wrap",
            width: 64, laneWidth: 16, signed: true, output: "compact" };
        const simd = await client.callTool({ name: "simd_lanes", arguments: vector });
        expect(simd.structuredContent).toMatchObject({ lanes: ["-32768", "0", "0", "0"], unbounded: { 0: "32768" }, overflowIndices: [0] });
        const tiny = await client.callTool({ name: "evaluate", arguments: { domain: "number", expression: "1e-200*1e-200", format: "compact" } });
        expect(tiny.structuredContent).toMatchObject({ underflow: "result", informationLoss: true });
        const batch = await client.callTool({ name: "validate_batch", arguments: { output: "compact", items: [
            { tool: "integer_view", args: { bits: 1, width: 8, expected: { signed: 1 } } },
            { tool: "simd_lanes", args: vector, expected: { "lanes.0": "-32768" } },
            { tool: "float_decode", args: { bits: 0, format: "f32" }, expected: { ok: true } },
            { tool: "struct_layout", args: { fields: [{ name: "x", size: 4, offset: 0 }], structureSize: 2 } },
            { tool: "bytes_to_int", args: { bytes: "ff", signed: false }, expected: { width: 8 } }
        ] } });
        expect(batch.structuredContent).toMatchObject({ valid: false, count: 5, passed: 2, mismatches: 2, errors: 1,
            results: [{ index: 1, informationLoss: true }, { index: 2, valid: false }, { index: 3, failedFields: ["x"] },
                { index: 4, error: { code: "MISSING_FACTS" } }] });
    });

    it("keeps unchecked structure bounds visible for aligned fields in compact batches", async () => {
        const client = await connectedClient();
        const args = { offset: 4, size: 8, alignment: 4, validate: true };
        const result = await client.callTool({ name: "validate_batch", arguments: { output: "compact", items: [
            { tool: "field_extent", args }, { tool: "field_extent", args: { ...args, structureSize: 12 } }
        ] } });
        expect(result.structuredContent).toMatchObject({ valid: true, passed: 2,
            results: [{ index: 0, inputValidation: { rangesChecked: false, unchecked: ["structureSize"] } }] });
    });

    it("keeps symbolic proofs opt-in and distinguishes unknown from a counterexample", async () => {
        const name = "expression_equivalence";
        const defaults = await connectedClient("default");
        expect((await defaults.listTools()).tools.map(t => t.name)).not.toContain(name);
        const client = await connectedClient("symbolic");
        expect((await client.listTools()).tools.map(t => t.name)).toEqual([name, "expression_simplify"]);
        const options = { width: 32, signed: false, overflow: "wrap" };
        const check = async (left: string, right: string, maxCases?: number) =>
            (await client.callTool({ name, arguments: { ...options, left, right, maxCases } })).structuredContent;
        expect(await check("(x ^ y) + 2 * (x & y)", "x + y")).toMatchObject({
            status: "verified", verified: true, equivalent: true, method: "bit_positions", checked: 97
        });
        expect(await check("(x & 0x55555555) + (x & 0xaaaaaaaa)", "x")).toMatchObject({ status: "verified", equivalent: true });
        expect(await check("x & 1", "x")).toMatchObject({
            status: "counterexample", equivalent: false,
            counterexample: { variables: { x: "2" }, left: { decimal: "0" }, right: { decimal: "2" } }
        });
        expect(await check("x & (x - 1)", "0", 3)).toMatchObject({ status: "unknown", equivalent: null, checked: 3 });
        expect(await check("x & (x - 1)", "0", 4)).toMatchObject({
            status: "counterexample", method: "exhaustive", counterexample: { variables: { x: "3" } }
        });
        expect(await check("x / x", "1")).toMatchObject({ status: "unsupported", equivalent: null });
        expect(await check("x + y", "y + x", 96)).toMatchObject({ status: "unknown", equivalent: null, requiredCases: 97 });
        expect(await errorOf(client, name, { ...options, left: "x", right: "x", overflow: "saturate" }))
            .toMatchObject({ code: "INVALID_ARGUMENTS" });
        expect(await errorOf(client, name, { ...options, left: "x +", right: "x" })).toMatchObject({ code: "INVALID_EXPRESSION" });
    });

    it("continues native verification when the internal difference exceeds the input depth limit", async () => {
        const client = await connectedClient("symbolic");
        let left = "x";
        for (let i = 0; i < 32; i++) left = "~(" + left + " >> " + (i === 0 ? 1 : 0) + ")";
        const args = { width: 32, signed: false, overflow: "wrap", maxCases: 32, solver: "native", left, right: "x >> 1" };
        const result = await client.callTool({ name: "expression_equivalence", arguments: args });
        expect(result.structuredContent).toMatchObject({ status: "verified", equivalent: true });
        expect(await errorOf(client, "expression_equivalence", { ...args, left: "~(" + left + ")" }))
            .toMatchObject({ code: "EXPRESSION_TOO_COMPLEX" });
    });

    it("preserves proof limits, counterexamples and caller declarations in compact symbolic results", async () => {
        const client = await connectedClient("symbolic");
        const args = { width: 32, signed: false, overflow: "wrap", output: "compact" };
        const compare = async (left: string, right: string, maxCases?: number) => (await client.callTool({
            name: "expression_equivalence", arguments: { ...args, left, right, maxCases, source: { left: "manual" } }
        })).structuredContent;
        const mismatch = await compare("x & 1", "x");
        expect(mismatch).toMatchObject({ status: "counterexample", scope: "word_value", equivalent: false,
            inputValidation: { sourceVerified: false, declaredSource: { left: "manual" } },
            counterexample: { variables: { x: "2" }, left: { decimal: "0" }, right: { decimal: "2" } } });
        expect(mismatch).not.toHaveProperty("left");
        expect(await compare("x + y", "y + x", 96)).toMatchObject({ status: "unknown", verified: false, requiredCases: 97 });
        const name = "expression_simplify";
        const unchanged = (await client.callTool({ name, arguments: { ...args, expression: "x * y", maxCases: 1 } })).structuredContent;
        expect(unchanged).toMatchObject({ status: "unchanged", verified: false, budgetExhausted: true, before: { nodes: 3 } });
        expect(unchanged).not.toHaveProperty("expression");
        const pseudo = (await client.callTool({ name, arguments: { ...args, syntax: "hexrays",
            expression: "__int64 f(int x) { dword_401000 = 1; return x ^ x; }" } })).structuredContent;
        expect(pseudo).toMatchObject({ scope: "return_value", declaredReturnWidth: 64, expression: "0", verified: true,
            assumptions: expect.any(Array), warnings: expect.arrayContaining([expect.stringContaining("low 32 bits")]),
            excludedWrites: ["dword_401000 = 1"] });
        expect(await errorOf(client, name, { ...args, expression: "x", source: { left: "missing" } }))
            .toMatchObject({ code: "INVALID_ARGUMENTS" });
    });

    it("simplifies only proved identities and never hides a rejected operand", async () => {
        const client = await connectedClient("default,symbolic");
        const name = "expression_simplify";
        const options = { width: 8, signed: false, overflow: "wrap" };
        const simplify = async (expression: string, maxCases?: number) =>
            (await client.callTool({ name, arguments: { ...options, expression, maxCases } })).structuredContent;
        expect(await simplify("((x ^ y) + 2 * (x & y))")).toMatchObject({
            changed: true, verified: true, expression: "x + y", method: "bit_positions"
        });
        expect(await simplify("(x & 0x55) + (x & 0xaa)")).toMatchObject({ expression: "x", verified: true });
        expect(await simplify("(x * y) ^ (x * y)")).toMatchObject({
            expression: "0", method: "identities", before: { repeatedSubexpressions: 1 }
        });
        expect(await simplify("(x * y) + (250 + 6)", 1)).toMatchObject({ expression: "(x * y)", verified: true, budgetExhausted: true });
        expect(await simplify("x * y", 1)).toMatchObject({ changed: false, status: "unchanged", budgetExhausted: true });
        expect(await simplify("rol(x, 1)")).toMatchObject({ status: "unsupported", verified: false });
        expect(await errorOf(client, name, { ...options, expression: "0 * 256" })).toMatchObject({ code: "OUT_OF_RANGE" });
    });

    it("keeps the solver path server-side and returns verified semi-linear reductions", async () => {
        const client = await connectedClient("symbolic");
        const name = "expression_simplify";
        const args = { width: 16, signed: false, overflow: "wrap", expression: "3*(x^y)+6*(x&y)+7*z+2" };
        const result = await client.callTool({ name, arguments: args });
        expect(result.structuredContent).toMatchObject({ status: "verified", method: "semilinear",
            expression: "3 * x + 3 * y + 7 * z + 2" });
        expect(await errorOf(client, name, { ...args, solver: "z3", path: "other" })).toMatchObject({ code: "INVALID_ARGUMENTS" });
        if (process.env.BITMATH_Z3_PATH) {
            const result = await client.callTool({ name, arguments: { ...args, solver: "z3" } });
            expect(result.structuredContent).toMatchObject({ changed: true, verification: "z3" });
        } else {
            expect(await errorOf(client, name, { ...args, solver: "z3" })).toMatchObject({ code: "SOLVER_UNAVAILABLE" });
        }
    });

    it("rejects line splices before removing comments and accepts a void parameter list", async () => {
        const client = await connectedClient("symbolic");
        const simplify = async (expression: string, syntax: string) => (await client.callTool({
            name: "expression_simplify", arguments: { expression, syntax, width: 32, signed: false, overflow: "wrap" }
        })).structuredContent;
        for (const syntax of ["c_uint32", "hexrays"]) {
            for (const newline of ["\n", "\r\n"]) {
                const source = "uint32_t f(uint32_t x) { uint32_t y; y = x; // " + "\\" + newline + "y = 0; return y ^ 0; }";
                expect(await simplify(source, syntax)).toMatchObject({ status: "unsupported", verified: false });
            }
        }
        expect(await simplify("uint32_t f(void) { uint32_t y = 1U; return y; }", "c_uint32"))
            .toMatchObject({ verified: true, expression: "1", parameters: [] });
    });

    it("checks typed constant counts, negative rotations and widened bit tests in Hex-Rays", async () => {
        const client = await connectedClient("symbolic");
        const run = async (body: string, width = 64) => {
            const word = "uint" + width + "_t";
            return (await client.callTool({ name: "expression_simplify", arguments: {
                width, signed: false, overflow: "wrap", syntax: "hexrays",
                expression: word + " f(" + word + " x) { " + body + " }"
            } })).structuredContent;
        };
        expect(await run("x >>= (unsigned int)1; return x;")).toMatchObject({ expression: "(x >> 1)" });
        expect(await run("return __ROL4__(x, -1) ^ __ROR4__(x, 1);", 32)).toMatchObject({ verified: true, expression: "0" });
        expect(await run("return __ROR4__(LODWORD(x), (int)1) ^ __ROR4__(LODWORD(x), 1);"))
            .toMatchObject({ verified: true, expression: "0" });
        expect(await run("return ((LODWORD(x) & 1) == 0ULL) ^ ((LODWORD(x) & 1) == 0);"))
            .toMatchObject({ verified: true, expression: "0" });
        for (const count of ["-1", "(unsigned int)-1", "(int)64"])
            expect(await run("return x >> " + count + ";")).toMatchObject({ status: "unsupported", verified: false });
    });

    it("scopes Hex-Rays proofs to return bits and records excluded writes", async () => {
        const client = await connectedClient("symbolic");
        const args = { width: 32, signed: false, overflow: "wrap", syntax: "hexrays" };
        const run = async (body: string) => (await client.callTool({ name: "expression_simplify", arguments: {
            ...args, expression: `__int64 __fastcall demo(int x, unsigned int y) { ${body} }`
        } })).structuredContent;
        const sample = await run("int v2; // edx\ndword_401000 = 1; v2 = (unsigned int)(x ^ y); return v2 + 2 * (x & y);");
        expect(sample).toMatchObject({ verified: true, scope: "return_value", excludedWrites: ["dword_401000 = 1"],
            expression: "x + y", warnings: expect.any(Array) });
        expect(await run("int v2; v2 = x; LOBYTE(v2) = y; return (unsigned __int8)v2 - (_BYTE)y;"))
            .toMatchObject({ verified: true, expression: "0" });
        for (const body of ["int v2; return v2;", "dword_401000 = 1; return dword_401000;", "x++; return x;",
            "int v2; if (x) v2=y; return v2;", "return foo(x);", "return x >> 32;", "return x % 0;",
            "return x % 3u;", "return x & 1 == 0;", "return (int16_t)x;", "return (unsigned __int64)x;",
            "int v; v += 1; return v;", "_BYTE b; b ^= 1; return b;", "dword_401000 ^= 1; return x;",
            "x >>= 32; return x;", "x >>= y; return x;"]) {
            expect(await run(body), body).toMatchObject({ verified: false, status: "unsupported" });
        }
    });

    it("does not prove a signed sign mask is zero and keeps shift assumptions in compact mode", async () => {
        const client = await connectedClient("symbolic");
        const run = async (expression: string) => (await client.callTool({ name: "expression_simplify", arguments: {
            width: 32, signed: false, overflow: "wrap", syntax: "hexrays", output: "compact", expression
        } })).structuredContent;
        const signed = await run("int f(int x) { return (x >> 31) & 2; }");
        expect(signed).toMatchObject({ ok: true, scope: "return_value", assumptions: expect.arrayContaining([expect.stringContaining("arithmetic 32")]) });
        expect(signed).not.toMatchObject({ verified: true, expression: "0" });
        expect(await run("int f(unsigned int x) { return (x >> 31) & 2; }"))
            .toMatchObject({ verified: true, expression: "0", assumptions: expect.arrayContaining([expect.stringContaining("logical 32")]) });
        expect(await run("int f(int x) { x += 1; x ^= 0x80; x ^= 0x80; return x - 1; }"))
            .toMatchObject({ verified: true, expression: "x" });
    });

    it("checks register annotations, returned bits and partial-word order in Hex-Rays input", async () => {
        const client = await connectedClient("symbolic");
        const name = "expression_simplify";
        const opts = { syntax: "hexrays", width: 32, signed: false, overflow: "wrap" };
        const call = async (expression: string, extra = {}) => (await client.callTool({
            name, arguments: { ...opts, expression, ...extra }
        })).structuredContent;
        const fn = (body: string) => "int __usercall f@<eax>(int x@<ecx>) { " + body + " }";
        expect(await call(fn("return __PAIR32__(HIWORD(x), LOWORD(x));"))).toMatchObject({
            status: "verified", expression: "x", returnRegister: "eax", parameterRegisters: {x: "ecx"}, declaredReturnWidth: 32
        });
        expect(await call("__int64 __userpurge f@<rax>(__int64 x@<rcx>) { return __PAIR64__(HIDWORD(x), LODWORD(x)); }",
            {width: 64})).toMatchObject({ verified: true, expression: "x" });
        expect(await call("__int64 f(int x) { return x; }")).toMatchObject({ declaredReturnWidth: 64, warnings: expect.any(Array) });
        expect(await call(fn("return BYTE1(x);"))).toMatchObject({ status: "unsupported", reason: expect.stringContaining("endianness") });
        for (const endianness of ["little", "big"]) {
            const expr = endianness === "little" ? "BYTE3(x)" : "BYTE0(x)";
            expect(await call(fn("return HIBYTE(x) ^ " + expr + ";"), { endianness })).toMatchObject({ expression: "0" });
            expect(await call(fn("BYTE1(x) = 0x1234; return BYTE1(x);"), { endianness }))
                .toMatchObject({ endianness, expression: expect.stringMatching(/^(52|0x34)$/) });
        }
        expect(await call(fn("return BYTE4(x);"), {endianness:"little"})).toMatchObject({ verified: false, status:"unsupported" });
        expect(await call(fn("return x;").replace("ecx","rcx"))).toMatchObject({ status: "unsupported" });
        expect(await call(fn("char v1; v1=x; return v1;"))).toMatchObject({ verified: false, status: "unsupported" });
        expect(await errorOf(client, name, { width: 32, signed: false, overflow: "wrap", expression: "x", endianness:"big" }))
            .toMatchObject({ code: "INVALID_ARGUMENTS" });
    });

    it("never exposes an unproved dependency on an abstracted operand", async () => {
        const client = await connectedClient("symbolic");
        const run = async (expr: string) => (await client.callTool({ name: "expression_simplify", arguments: {
            width: 32, signed: false, overflow: "wrap", syntax: "hexrays", solver: "native",
            expression: `int __cdecl sample(int x) { char v1; int v2; v2=__ROL4__(x,v1); return ${expr}; }`
        } })).structuredContent;
        expect(await run("x + (v2 & ~v2)")).toMatchObject({ verified: true, expression: "x", variables: ["x"] });
        expect(await run("x ^ v2")).toMatchObject({ verified: false });
        expect(await run("(x % 17u) - (x % 17u)")).toMatchObject({ verified: true, expression: "0" });
        expect(await run("(x % 17u) - (x % 19u)")).toMatchObject({ verified: false });
        expect(await run("((x & 1) == 0) ^ ((x & 1) != 0)")).toMatchObject({ verified: true, expression: "1" });
    });

    it("accepts long single-return uint32_t functions only in the explicit C subset", async () => {
        const client = await connectedClient("symbolic");
        const name = "expression_simplify";
        const options = { width: 32, signed: false, overflow: "wrap", syntax: "c_uint32" };
        const call = async (expression: string) => (await client.callTool({ name, arguments: { ...options, expression } })).structuredContent;
        const fn = (body: string) => `#include <stdint.h>\nstatic inline uint32_t combine(uint32_t a, uint32_t b) { return ${body}; }`;
        const zeros = Array(24).fill("((b & 0x7u) - (b & 7U))").join(" + ");
        expect(await call(fn(`a + /* zero terms */ ${zeros}`))).toMatchObject({
            functionName: "combine", parameters: ["a","b"], status: "verified", expression: "a", eliminatedVariables: ["b"]
        });
        expect(await call(fn("a + b - 2u*(a & b)"))).toMatchObject({ verified: true, expression: "a ^ b" });
        for (const bad of ["a >> 32", "a++", "a; return b", "a + other", "a + 010", "a + (1 << 31)", "foo(a)", "a + 4294967296U"]) {
            expect(await call(fn(bad)), bad).toMatchObject({ status: "unsupported", verified: false });
        }
        expect(await errorOf(client, name, { ...options, width: 64, expression: fn("a") })).toMatchObject({ code: "INVALID_ARGUMENTS" });
    });

    it("requires an explicit 64-bit C model and refuses undefined or ambiguous operations", async () => {
        const client = await connectedClient("symbolic");
        const name = "expression_simplify";
        const word = { width: 64, signed: false, overflow: "wrap", solver: "native", syntax: "c_uint64" };
        const fn = (s: string) => `uint64_t f(uint64_t x) { return ${s}; }`;
        const run = async (s: string) => (await client.callTool({ name, arguments: { ...word, expression: fn(s) } })).structuredContent;
        expect(await run("((uint64_t)(int32_t)x - (uint64_t)(uint32_t)x) ^ ((uint64_t)((int32_t)x >> 31) << 32)"))
            .toMatchObject({ verified: true, expression: "0", cAssumptions: expect.any(Array) });
        for (const s of ["(int32_t)x + 1", "(int64_t)x + (uint32_t)x", "(int32_t)x << 1", "(uint32_t)x >> 32",
            "x >> 64", "x << x", "x + 1L", "x + 0x10000000000000000ULL", "x + 010", "x / 2", "x++", "g(x)"]) {
            expect(await run(s), s).toMatchObject({ verified: false, status: "unsupported" });
        }
        for (const invalid of [{ width: 32 }, { signed: true }]) {
            expect(await errorOf(client, name, { ...word, ...invalid, expression: fn("x") })).toMatchObject({ code: "INVALID_ARGUMENTS" });
        }
    });

    it("binds initialized unsigned locals in order and rejects unsupported statements", async () => {
        const client = await connectedClient("symbolic");
        const call = async (body: string, solver = "native") => (await client.callTool({
            name: "expression_simplify", arguments: { syntax: "c_uint32", solver, width: 32, signed: false,
                overflow: "wrap", expression: `uint32_t f(uint32_t x) { ${body} }` }
        })).structuredContent;
        expect(await call("uint32_t u=x, v=u; u=u+1U; return u-v;"))
            .toMatchObject({ verified: true, expression: "1", eliminatedVariables: ["x"], verificationMethod: "c_statements" });
        for (const body of ["uint32_t z=z; return z;", "uint32_t x=1; return x;", "z=x; return z;",
            "uint32_t y=x; return y >> 32;", "uint32_t z=x; if (x) z=1; return z;",
            "uint32_t z=x; return mystery(z);", "uint32_t z=x; return (int32_t)z;",
            "uint32_t z=x; return x << z;", "uint32_t z=x; return z; return x;"]) {
            expect(await call(body), body).toMatchObject({ status: "unsupported", verified: false });
        }
        expect(await call("uint32_t z=x; return z;", "bdd")).toMatchObject({ status: "unsupported", verified: false });
    });

    it("requires exact rotate counts, quotient proofs and bounded widening", async () => {
        const client = await connectedClient("symbolic");
        const call = async (body: string, width = 32) => (await client.callTool({
            name: "expression_simplify", arguments: { syntax: "c_uint" + width, solver: "native", width, signed: false,
                overflow: "wrap", expression: `uint${width}_t f(uint32_t x, uint32_t y) { ${body} }` }
        })).structuredContent;
        const rot = "uint32_t k=y&31U; uint32_t v=(x<<k)|(x>>((32U-k)&31U)); return (v>>k)|(v<<((32U-k)&31U));";
        expect(await call(rot)).toMatchObject({ verified: true, expression: "x" });
        expect(await call(rot.replace("32U-k","31U-k"))).toMatchObject({ verified: false });
        const div = "uint32_t q=(uint32_t)(((uint64_t)x*0xaaaaaaabULL)>>33); uint32_t r=x-3U*q; return r*(r-1U)*(r-2U);";
        expect(await call(div)).toMatchObject({ verified: true, expression: "0" });
        expect(await call(div.replace("aaaaaaab", "aaaaaaaa"))).toMatchObject({ verified: false });
        expect(await call("uint64_t p=(uint64_t)x*y; return p;", 64)).toMatchObject({
            verified: true, expression: "(x * y)", cExpression: "(((uint64_t)x) * ((uint64_t)y))" });
        expect(await call("uint32_t p=x*y; return (uint64_t)p;", 64)).toMatchObject({ verified: false });
        expect(await call("uint32_t p=x+y; return (uint64_t)p;", 64)).toMatchObject({ verified: false });
    });

    it("requires the complete population-count helper and proves both selector outcomes", async () => {
        const client = await connectedClient("symbolic");
        const run = async (expression: string) => (await client.callTool({ name: "expression_simplify",
            arguments: { syntax: "c_uint32", solver: "native", width: 32, signed: false, overflow: "wrap", expression }
        })).structuredContent;
        const pop = `uint32_t bits(uint32_t a) { uint32_t v=a-((a>>1)&0x55555555U);
            v=(v&0x33333333U)+((v>>2)&0x33333333U); return (((v+(v>>4))&0x0f0f0f0fU)*0x01010101U)>>24; }
            uint32_t test(uint32_t x) { return bits(x) + bits(~x); }`;
        expect(await run(pop)).toMatchObject({ verified: true, expression: "32" });
        expect(await run(pop.replace("0x33333333U", "0x33333332U"))).toMatchObject({ verified: false });
        const flag = "uint32_t f(uint32_t x){ uint32_t b=(uint32_t)(((uint64_t)x-5ULL)>>63); return b*(b-1U); }";
        expect(await run(flag)).toMatchObject({ expression: "0", verified: true });
        expect(await run(flag.replace("b-1U","b-2U"))).toMatchObject({ verified: false });
    });

    it("splits large symbolic inputs without changing ordinary evaluation limits", async () => {
        const client = await connectedClient("default,symbolic");
        const word = { width: 32, signed: false, overflow: "wrap", solver: "native" };
        let zeros = "(((a & 0x00ff00ff) + (a & 0xff00ff00)) - a)";
        for (let i = 0; i < 7; i++) zeros = `(${zeros} + ${zeros})`;
        const formula = `(a * b) + ${zeros}`;
        const source = `uint32_t f(uint32_t a, uint32_t b) { return ${formula}; }`;
        const name = "expression_simplify";
        const result = await client.callTool({ name, arguments: { ...word, syntax: "c_uint32", expression: source } });
        expect(result.structuredContent).toMatchObject({ verified: true, after: { nodes: 3 }, blocks: expect.any(Number) });
        const eq = await client.callTool({ name: "expression_equivalence", arguments: { ...word, left: formula, right: "a*b" } });
        expect(eq.structuredContent).toMatchObject({ verified: true, equivalent: true });
        expect(await errorOf(client, "evaluate", { expression: formula })).toMatchObject({ code: "INVALID_ARGUMENTS" });
        expect(await errorOf(client, name, { ...word, expression: "x+".repeat(4096) + "x" }))
            .toMatchObject({ code: "EXPRESSION_TOO_COMPLEX" });
        expect(await errorOf(client, name, { ...word, expression: "x+".repeat(3000) + "x" }))
            .toMatchObject({ code: "EXPRESSION_TOO_COMPLEX" });
        expect(await errorOf(client, name, { ...word, expression: "x".repeat(16385) }))
            .toMatchObject({ code: "INVALID_ARGUMENTS" });
    });

    it("runs the native proof path through MCP without any external solver", async () => {
        const client = await connectedClient("symbolic");
        const word = { width: 32, signed: false, overflow: "wrap", solver: "native" };
        const result = await client.callTool({ name: "expression_simplify", arguments: {
            ...word, syntax: "c_uint32", expression: "uint32_t f(uint32_t x) { return ((x >> 3) << 3) + (x & 7u); }"
        } });
        expect(result.structuredContent).toMatchObject({ expression: "x", changed: true, verified: true,
            verification: "native", verificationMethod: "word_algebra" });
        const witness = await client.callTool({ name: "expression_equivalence", arguments: {
            ...word, left: "(x >> 31) & 1", right: "0", maxCases: 1
        } });
        expect(witness.structuredContent).toMatchObject({ method: "bdd", status: "counterexample",
            counterexample: { variables: { x: "2147483648" } } });
    });

    it("selects toolsets and keeps every parameter schema inline", async () => {
        const all = (await (await connectedClient("all")).listTools()).tools;
        const names = all.map((tool) => tool.name);
        for (const name of LEGACY) expect(names).toContain(name);
        expect(JSON.stringify(all)).not.toContain("$ref");
        const pair = { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 };
        expect(all.find(tool => tool.name === "complex_calculate")?.inputSchema.properties)
            .toMatchObject({ left: pair, right: pair });
        const address = (await (await connectedClient("address")).listTools()).tools.map((tool) => tool.name);
        expect(address).toEqual(["rva_va", "relative_target", "indexed_address", "file_rva", "align_address", "field_extent", "struct_layout", "abi_layout", "pointer_convert"]);
        expect(() => createServer({ toolsets: "integer,bogus" })).toThrow("Unknown toolset bogus");
    });

    it("returns structured exact values and typed errors over MCP", async () => {
        const client = await connectedClient();
        const exact = await client.callTool({
            name: "bigint_calculate",
            arguments: { operation: "add", left: "0xffffffffffffffff", right: "1" }
        });
        expect(exact.isError).toBeUndefined();
        expect(exact.structuredContent).toMatchObject({
            ok: true, kind: "bigint", value: { decimal: "18446744073709551616" }
        });

        const error = await client.callTool({
            name: "fixed_width_calculate",
            arguments: { operation: "add", left: "255", right: "1", width: 8, signed: false, overflow: "error" }
        });
        expect(error.isError).toBe(true);
        expect(error.structuredContent).toMatchObject({ ok: false, error: { code: "OVERFLOW" } });
    });

    it("preserves integer lane order and reports overflow independently for each lane", async () => {
        const client = await connectedClient("integer");
        const name = "simd_lanes";
        const base = { width: 64, laneWidth: 16, signed: true };
        const add = { ...base, operation: "add", left: [32767, -32768, 10, -2], right: [1, -1, 2, -2] };
        expect(await errorOf(client, name, add)).toMatchObject({ code: "OVERFLOW", index: 0 });
        const saturated = await client.callTool({ name, arguments: { ...add, overflow: "saturate" } });
        expect(saturated.structuredContent).toMatchObject({
            bits: { hexadecimal: "0xfffc000c80007fff" }, overflowIndices: [0, 1], informationLoss: true,
            lanes: [{ value: "32767", unbounded: "32768" }, { value: "-32768", unbounded: "-32769" }, { value: "12" }, { value: "-4" }]
        });
        const wrapped = await client.callTool({ name, arguments: { ...add, overflow: "wrap" } });
        expect(wrapped.structuredContent).toMatchObject({ bits: { hexadecimal: "0xfffc000c7fff8000" } });
        const split = await client.callTool({ name, arguments: { ...base, operation: "split", left: "0xfffc000c80007fff" } });
        expect(split.structuredContent).toMatchObject({ lanes: [{ value: "32767" }, { value: "-32768" }, { value: "12" }, { value: "-4" }] });
        expect(await errorOf(client, name, { ...base, operation: "pack", left: [1] })).toMatchObject({ code: "INVALID_ARGUMENTS" });
        expect(await errorOf(client, name, { ...add, left: [0, 0, 32768, 0], overflow: "wrap" })).toMatchObject({ code: "OUT_OF_RANGE", index: 2 });
    });

    it("keeps all bits in wide vectors and never propagates a carry to the next lane", async () => {
        const client = await connectedClient("integer");
        const name = "simd_lanes";
        const packed = await client.callTool({ name, arguments: {
            operation: "pack", width: 512, laneWidth: 64, signed: false, left: [0, 0, 0, 0, 0, 0, 0, "0x8000000000000000"]
        } });
        expect(packed.structuredContent).toMatchObject({ bits: { hexadecimal: "0x8" + "0".repeat(127) } });
        const result = await client.callTool({ name, arguments: {
            operation: "add", width: 128, laneWidth: 64, signed: false, left: "0xffffffffffffffff", right: 1, overflow: "wrap"
        } });
        expect(result.structuredContent).toMatchObject({ overflowIndices: [0], lanes: [{ value: "0" }, { value: "0" }] });
    });

    it("matches Clang record layouts for both x64 targets with and without a packing cap", async () => {
        const client = await connectedClient("address");
        const name = "abi_layout";
        const fields = [{ name: "tag", type: "char" }, { name: "code", type: "long" }, { name: "ptr", type: "pointer" },
            { name: "text", type: "wchar_t", count: 3 }, { name: "value", type: "long double" }, { name: "end", type: "char" }];
        for (const [abi, pack, size, alignment, offsets] of [
            ["msvc_x64", undefined, 40, 8, [0, 4, 8, 16, 24, 32]],
            ["sysv_amd64", undefined, 80, 16, [0, 8, 16, 24, 48, 64]],
            ["msvc_x64", 2, 30, 2, [0, 2, 6, 14, 20, 28]],
            ["sysv_amd64", 2, 48, 2, [0, 2, 10, 18, 30, 46]]
        ] as const) {
            const result = await client.callTool({ name, arguments: { abi, fields, pack, expectedSize: size } });
            expect(result.structuredContent).toMatchObject({ size: String(size), alignment: String(alignment), valid: true,
                fields: offsets.map(offset => ({ offset: String(offset) })) });
        }
        const mismatch = await client.callTool({ name, arguments: { abi: "msvc_x64", expectedSize: 16,
            fields: [fields[0], { ...fields[1], expectedOffset: 8 }] } });
        expect(mismatch.structuredContent).toMatchObject({ valid: false, size: "8", padding: [{ offset: "1", size: "3" }],
            checks: [{ passed: false, actual: "8" }, { passed: false, actual: "4" }] });
        expect(await errorOf(client, name, { abi: "msvc_x64", fields: [{ ...fields[1], count: 0 }] })).toMatchObject({ code: "INVALID_FIELD" });
    });

    it("validates SIMD, ULP and ABI checks together", async () => {
        const client = await connectedClient();
        const result = await client.callTool({ name: "validate_batch", arguments: { items: [
            { tool: "simd_lanes", args: { operation: "subtract", width: 64, laneWidth: 8, signed: false,
                left: 0, right: 1, overflow: "saturate" }, expected: { "lanes.0.value": "0", overflowed: true } },
            { tool: "float_ulp", args: { format: "f32", bits: "0x3f800000", otherBits: "0x3f800001", maxUlps: 1 } },
            { tool: "abi_layout", args: { abi: "sysv_amd64", fields: [{ name: "n", type: "long" }], expectedSize: 8 } }
        ] } });
        expect(result.structuredContent).toMatchObject({ valid: true, passed: 3, errors: 0 });
    });

    it("separates raw patterns, signed values and caller declarations in strict address calls", async () => {
        const client = await connectedClient("address");
        const input = { instructionEnd: "0x1010", displacement: "0xfffffff0", strict: true };
        expect(await errorOf(client, "relative_target", input)).toMatchObject({
            code: "MISSING_FACTS", missing: ["addressWidth", "displacementWidth", "displacementKind"]
        });
        const encoded = { ...input, address_width: 64, displacementWidth: 32, displacementKind: "raw_bits" };
        const target = await client.callTool({ name: "relative_target", arguments: { ...encoded, source: { displacement: "test data" } } });
        expect(target.structuredContent).toMatchObject({
            ok: true, valueKind: "virtual_address", value: { hexadecimal: "0x1000" }, displacement: { decimal: "-16" },
            inputValidation: { strict: true, sourceVerified: false, declaredSource: { displacement: "test data" } }
        });
        expect(await errorOf(client, "relative_target", { ...encoded, displacementKind: "signed_displacement" }))
            .toMatchObject({ code: "OUT_OF_RANGE" });
        expect(await errorOf(client, "rva_va", { value: 10, valueKind: "file_offset", imageBase: 0, direction: "rva_to_va" }))
            .toMatchObject({ code: "TYPE_MISMATCH" });
        const legacy = await client.callTool({ name: "relative_target", arguments: { instructionEnd: 16, displacement: -1 } });
        expect(legacy.structuredContent).toMatchObject({ inputValidation: {
            defaults: { addressWidth: 64, displacementKind: "signed_displacement" }, unchecked: ["displacementWidth"], rangesChecked: false
        } });
    });

    it("wraps only the final relative address on explicit request", async () => {
        const client = await connectedClient("address");
        const input = { instructionEnd: "0xfffffffc", displacement: 8, addressWidth: 32,
            displacementWidth: 8, displacementKind: "signed_displacement", strict: true };
        expect(await errorOf(client, "relative_target", input)).toMatchObject({ code: "OUT_OF_RANGE" });
        const wrap = { ...input, overflow: "wrap" };
        const forward = await client.callTool({ name: "relative_target", arguments: wrap });
        expect(forward.structuredContent).toMatchObject({
            overflow: "wrap", overflowed: true, informationLoss: true,
            value: { hexadecimal: "0x4" }, unwrapped: { hexadecimal: "0x100000004" }
        });
        const back = await client.callTool({ name: "relative_target", arguments: {
            ...wrap, instructionEnd: 0, displacement: "0xff", displacementKind: "raw_bits"
        } });
        expect(back.structuredContent).toMatchObject({
            displacement: { decimal: "-1" }, value: { hexadecimal: "0xffffffff" }, unwrapped: { decimal: "-1" }
        });
        expect(await errorOf(client, "relative_target", { ...wrap, instructionEnd: -1 })).toMatchObject({ code: "OUT_OF_RANGE" });
        expect(await errorOf(client, "relative_target", { ...wrap, displacement: 128 })).toMatchObject({ code: "OUT_OF_RANGE" });
    });

    it("warns only for a single multi-byte 0x token in byte decoders", async () => {
        const client = await connectedClient("integer");
        const input = { bytes: "0x1234", width: 16, signed: false, endianness: "little", strict: true };
        const decoded = await client.callTool({ name: "bytes_to_int", arguments: input });
        expect(decoded.structuredContent).toMatchObject({
            bytes: "12 34", value: { hexadecimal: "0x3412" }, warnings: [expect.stringContaining("memory order")]
        });
        const array = await client.callTool({ name: "bytes_to_int_array", arguments: { ...input, bytes: " 0X1234 ", width: 8 } });
        expect(array.structuredContent).toMatchObject({ count: 2, warnings: [expect.stringContaining("memory order")] });
        for (const bytes of ["0xff", "0x12 0x34", "1234", [18, 52]]) {
            const result = await client.callTool({ name: "bytes_to_int_array", arguments: { ...input, bytes, width: 8 } });
            expect(result.structuredContent).toMatchObject({ ok: true });
            expect(result.structuredContent).not.toHaveProperty("warnings");
        }
    });

    it("checks facts and byte representations without treating a mismatch as a tool failure", async () => {
        const client = await connectedClient();
        const args = { bytes: "fe ff", signed: true, strict: true };
        expect(await errorOf(client, "bytes_to_int", args)).toMatchObject({ code: "MISSING_FACTS", missing: ["endianness"] });
        const decoded = await client.callTool({ name: "bytes_to_int", arguments: { ...args, endianness: "little" } });
        expect(decoded.structuredContent).toMatchObject({ value: { decimal: "-2" }, inputValidation: { derived: { width: 16 } } });
        const view = await client.callTool({ name: "integer_view", arguments: {
            bits: "0xfffe", width: 16, expected: { signed: -2, unsigned: 65534, bytes: "ff fe", endianness: "little" }
        } });
        expect(view.structuredContent).toMatchObject({
            ok: true, valid: false, interpretations: { signed: "-2", unsigned: "65534" },
            bytes: { littleEndian: "fe ff", bigEndian: "ff fe" },
            checks: expect.arrayContaining([{ name: "bytes", passed: false }, { name: "signed", passed: true }])
        });
        const field = await client.callTool({ name: "field_extent", arguments: {
            offset: 3, size: 5, structureSize: 7, alignment: 2, validate: true
        } });
        expect(field.structuredContent).toMatchObject({ ok: true, valid: false,
            checks: [{ name: "bounds", passed: false }, { name: "alignment", passed: false }] });
    });

    it("honors strict expression inputs and retains loss flags in compact output", async () => {
        const client = await connectedClient("expression");
        expect(await errorOf(client, "evaluate", { strict: true, expression: "1" })).toMatchObject({ missing: ["domain"] });
        expect(await errorOf(client, "evaluate", { strict: true, domain: "number", expression: "9007199254740993" }))
            .toMatchObject({ code: "INPUT_PRECISION_LOSS" });
        const result = await client.callTool({ name: "evaluate", arguments: {
            strict: true, domain: "bitvector", width: 8, expression: "x >> 1", forEach: { x: [2, 3] }, format: "compact"
        } });
        expect(result.structuredContent).toMatchObject({ values: ["1", "1"], details: { 1: { bitsDiscarded: true, informationLoss: true } } });
    });

    it("keeps legacy plain-text results and marks every tool read-only", async () => {
        const client = await connectedClient("all");
        const { tools } = await client.listTools();
        expect(tools.every((tool) => tool.annotations?.readOnlyHint === true && tool.annotations?.openWorldHint === false)).toBe(true);
        const sum = await client.callTool({ name: "add", arguments: { firstNumber: 1.5, secondNumber: 2 } });
        expect(sum.content).toEqual([{ type: "text", text: "3.5" }]);
        expect(sum.structuredContent).toMatchObject({ ok: true, kind: "number", value: 3.5 });
        const mode = await client.callTool({ name: "mode", arguments: { numbers: [1, 2, 2, 3, 3] } });
        expect(mode.content).toEqual([{ type: "text", text: "Entries (2, 3) appeared 2 times" }]);
        const converted = await client.callTool({ name: "int_convert", arguments: { inputs: "0x41" } });
        expect(JSON.parse((converted.content as Array<{ text: string }>)[0].text)).toMatchObject([{ input: "0x41", result: { ascii: "A" } }]);
        const nonFinite = await client.callTool({ name: "arcsin", arguments: { number: 2 } });
        expect(nonFinite.structuredContent).toMatchObject({ ok: false, error: { code: "NON_FINITE" } });
    });

    it("chains IDA get_bytes output into decoding tools", async () => {
        const client = await connectedClient();
        const pointer = await client.callTool({ name: "bytes_to_int", arguments: { bytes: "0x0 0x10 0x0 0x40 0x1 0x0 0x0 0x0", width: 64, signed: false, endianness: "little" } });
        expect(pointer.structuredContent).toMatchObject({ ok: true, value: { hexadecimal: "0x140001000" } });
        const float = await client.callTool({ name: "float_decode", arguments: { format: "f32", bits: "0x3dcccccd" } });
        expect(float.structuredContent).toMatchObject({ ok: true, kind: "float", decimal: "0.1" });
        const table = await client.callTool({ name: "bytes_to_int_array", arguments: { bytes: "0x10 0x0 0x20 0x0", width: 16, signed: false, endianness: "little" } });
        expect(table.structuredContent).toMatchObject({ ok: true, count: 2, values: [{ hexadecimal: "0x10" }, { hexadecimal: "0x20" }] });
    });

    it("rejects unsafe legacy integer inputs and results over MCP", async () => {
        const client = await connectedClient("all");
        const unsafeInput = await client.callTool({
            name: "add",
            arguments: { firstNumber: 9007199254740992, secondNumber: 0 }
        });
        expect(unsafeInput.isError).toBe(true);

        const unsafeResult = await client.callTool({
            name: "add",
            arguments: { firstNumber: 9007199254740991, secondNumber: 1 }
        });
        expect(unsafeResult.isError).toBe(true);

        const approximate = await client.callTool({ name: "matrix_calculate", arguments: { operation: "multiply", left: [[9007199254740992]], rightMatrix: [[2]] } });
        expect(approximate.structuredContent).toMatchObject({ ok: true, value: [[18014398509481984]] });

        const nonFinite = await client.callTool({
            name: "division",
            arguments: { numerator: 1, denominator: 0 }
        });
        expect(nonFinite.isError).toBe(true);
    });

    it("evaluates typed expressions and returns stable semantic errors over MCP", async () => {
        const client = await connectedClient();
        const result = await client.callTool({ name: "evaluate", arguments: {
            expression: "(base + index * stride + field_offset) & mask", domain: "bigint",
            variables: { base: "0x140000000", index: "3", stride: "0x20", field_offset: "8", mask: "0xffff" }
        } });
        expect(result.structuredContent).toMatchObject({ ok: true, kind: "bigint", value: { hexadecimal: "0x68" } });
        const rejected = await client.callTool({ name: "evaluate", arguments: { expression: "process.exit()", domain: "bigint" } });
        expect(rejected.isError).toBe(true);
        expect(rejected.structuredContent).toMatchObject({ ok: false, error: { code: "INVALID_EXPRESSION" } });
        const decimal = await client.callTool({ name: "decimal_calculate", arguments: { operation: "divide", left: "1", right: "3", precision: 6 } });
        expect(decimal.structuredContent).toMatchObject({ ok: true, kind: "decimal", exact: false, value: "0.333333" });
        const matrix = await client.callTool({ name: "matrix_calculate", arguments: { operation: "multiply", left: [[1, 2]], rightMatrix: [[3], [4]] } });
        expect(matrix.structuredContent).toMatchObject({ ok: true, kind: "matrix", value: [[11]] });
    });

    it("reports argument mistakes as one-line INVALID_ARGUMENTS errors", async () => {
        const client = await connectedClient();
        expect(await errorOf(client, "bytes_to_int_array", { bytes: "0x41 0x0", signed: false }))
            .toEqual({ code: "INVALID_ARGUMENTS", message: "width: Required" });
        expect((await errorOf(client, "bigint_calculate", { operation: "add", right: "1" })).message).toBe("left: Required");
        const badEnum = await errorOf(client, "bitvector_calculate", { operation: "shift", value: "1", width: 8, count: 1 });
        expect(badEnum.message).toMatch(/^operation: 'shift' is not valid \(did you mean 'shift_left' or 'shift_right'\?\); expected one of and, or, xor, /);
        expect(await errorOf(client, "bytes_to_int", { bytes: "41 00", width: 16, signed: false, endian: "big" })).toEqual({
            code: "INVALID_ARGUMENTS",
            message: "Unknown argument 'endian' (did you mean 'endianness'?); valid arguments: bytes, width, signed, endianness, source, strict"
        });
        expect((await errorOf(client, "bigint_calculate", { operation: "add", left: 2 ** 60, right: "1" })).message)
            .toBe("left: JSON number 1152921504606847000 is outside the safe integer range; pass it as a string to preserve its digits");
        expect((await errorOf(client, "bigint_calculate", { operation: "add", left: true, right: "1" })).message)
            .toBe("left: expected string or number, received boolean");
    });

    it("accepts JSON integers, byte arrays, and documented defaults", async () => {
        const client = await connectedClient();
        const sum = await client.callTool({ name: "bigint_calculate", arguments: { operation: "add", left: 4096, right: 1 } });
        expect(sum.structuredContent).toMatchObject({ ok: true, value: { decimal: "4097" } });
        const bytes = await client.callTool({ name: "bytes_to_int", arguments: { bytes: [0x41, 0], width: 16, signed: false } });
        expect(bytes.structuredContent).toMatchObject({ ok: true, value: { hexadecimal: "0x41" } });
        const va = await client.callTool({ name: "rva_va", arguments: { direction: "rva_to_va", imageBase: "0x140000000", value: 0x1234 } });
        expect(va.structuredContent).toMatchObject({ ok: true, addressWidth: 64, value: { hexadecimal: "0x140001234" } });
        const address = await client.callTool({ name: "evaluate", arguments: { expression: "base + idx * 8", variables: { base: 4096, idx: 3 } } });
        expect(address.structuredContent).toEqual({ ok: true, kind: "bigint", exact: true, value: expect.objectContaining({ decimal: "4120" }),
            inputValidation: { typesChecked: true, sourceVerified: false, defaults: { domain: "bigint" } } });
        expect((await errorOf(client, "evaluate", { expression: "x + 1", variables: { x: 1.5 } })).code).toBe("PRECISION_LOSS");
    });

    it("repairs parameter-name case and enum spellings that cannot change meaning", async () => {
        const client = await connectedClient();
        const va = await client.callTool({ name: "rva_va", arguments: { direction: "RVA_TO_VA", image_base: "0x400000", value: "0x10", address_width: 32 } });
        expect(va.structuredContent).toMatchObject({ ok: true, direction: "rva_to_va", addressWidth: 32, value: { hexadecimal: "0x400010" } });
        const rotated = await client.callTool({ name: "bitvector_calculate", arguments: { operation: "rol", value: "0x81", width: 8, count: 1 } });
        expect(rotated.structuredContent).toMatchObject({ ok: true, bits: { hexadecimal: "0x03" } });
        const swapped = await client.callTool({ name: "int_to_bytes", arguments: { value: "0x1234", width: 16, signed: false, endianness: "BE" } });
        expect(swapped.structuredContent).toMatchObject({ ok: true, endianness: "big", bytes: "12 34" });
        // Both spellings of one parameter: the stray one is reported rather than silently dropped.
        expect((await errorOf(client, "rva_va", { direction: "rva_to_va", imageBase: "0x1", image_base: "0x2", value: "0" })).message)
            .toMatch(/^Unknown argument 'image_base' \(did you mean 'imageBase'\?\)/);
    });

    it("infers the bytes_to_int width from the byte count", async () => {
        const client = await connectedClient();
        const value = await client.callTool({ name: "bytes_to_int", arguments: { bytes: "0x0 0x10 0x0 0x40 0x1 0x0 0x0 0x0", signed: false } });
        expect(value.structuredContent).toMatchObject({ ok: true, width: 64, value: { hexadecimal: "0x140001000" }, bits: { hexadecimal: "0x0000000140001000" } });
        expect((value.structuredContent as { bits: object }).bits).not.toHaveProperty("binary");
        expect((await errorOf(client, "bytes_to_int", { bytes: "41 00 00", width: 32, signed: false })).code).toBe("BYTE_LENGTH_MISMATCH");
    });

    it("chains named evaluate steps and traces precedence on request", async () => {
        const client = await connectedClient();
        const steps = await client.callTool({ name: "evaluate", arguments: {
            expression: { end: "addr + 5", target: "end + sext(disp, 32)" },
            variables: { addr: "0x140001000", disp: "0xfffffff0" }
        } });
        expect(steps.structuredContent).toMatchObject({ ok: true, kind: "steps", results: {
            end: { value: { hexadecimal: "0x140001005" } }, target: { value: { hexadecimal: "0x140000ff5" } }
        } });
        expect(await errorOf(client, "evaluate", { expression: { a: "1", b: "c + a" } }))
            .toEqual({ code: "UNKNOWN_VARIABLE", message: "Step 'b': Variable 'c' is not defined", step: "b", variable: "c" });
        const traced = await client.callTool({ name: "evaluate", arguments: { expression: "1 + 2 * 3 << 1", trace: true } });
        expect(traced.structuredContent).toMatchObject({
            ok: true, value: { decimal: "14" }, parsed: "((1 + (2 * 3)) << 1)",
            intermediates: [{ operation: "*", value: "6" }, { operation: "+", value: "7" }, { operation: "<<", value: "14" }]
        });
    });

    it("selects ordered steps and retains hidden overflow and parse diagnostics", async () => {
        const client = await connectedClient("expression");
        const args = {
            steps: [{ name: "z", expression: "255 + 1" }, { name: "a", expression: "z + 1" }],
            domain: "fixed_width_integer", width: 8, signed: false, overflow: "wrap", return: ["a"], format: "compact", radix: "hex"
        };
        const call = await client.callTool({ name: "evaluate", arguments: args });
        expect(call.structuredContent).toEqual({
            ok: true, kind: "steps", domain: "fixed_width_integer", width: 8, signed: false, overflow: "wrap",
            exact: true, results: { a: "0x1" }, informationLoss: true, warnings: ["z: Intermediate overflow handled with wrap"]
        });
        expect(await errorOf(client, "evaluate", { ...args, expression: "1" })).toMatchObject({ code: "INVALID_ARGUMENTS" });
        expect(await errorOf(client, "evaluate", { steps: [args.steps[0], args.steps[0]] })).toMatchObject({ step: "z" });
        expect(await errorOf(client, "evaluate", { expression: { row: "x + * 2" } }))
            .toMatchObject({ code: "INVALID_EXPRESSION", step: "row", token: "*", position: 4 });
    });
    it("keeps types and loss across explicit conversions and filtered steps", async () => {
        const client = await connectedClient("expression");
        const args = { domain: "fixed_width_integer", variables: { raw: "0xff" }, strict: true, format: "compact",
            steps: [
                { name: "byte", op: "input", value: "raw", width: 8, signed: false },
                { name: "s", op: "cast", from: "byte", mode: "reinterpret", width: 8, signed: true },
                { name: "sx", op: "cast", from: "s", mode: "sign_extend", width: 64, signed: true },
                { name: "zx", op: "cast", from: "s", mode: "zero_extend", width: 64, signed: false },
                { name: "high", op: "add", left: "zx", right: 2 },
                { name: "low", op: "cast", from: "high", mode: "truncate", width: 8, signed: false },
                { name: "out", op: "xor", left: "low", right: "byte" }
            ], return: ["sx", "zx", "out"] };
        const response = await client.callTool({ name: "evaluate", arguments: args });
        expect(response.structuredContent).toMatchObject({ scope: "calculation", exact: true, informationLoss: true,
            results: { sx: "-1", zx: "255", out: "254" }, warnings: expect.arrayContaining([expect.stringContaining("low: Truncation")]),
            details: { sx: { width: 64, signed: true }, zx: { width: 64, signed: false }, out: { width: 8, signed: false } },
            inputValidation: { sourceVerified: false, strict: true, defaults: { overflow: "error" } } });
        const cast = { ...args.steps[5], mode: "value" };
        const steps = [...args.steps.slice(0, 5), cast];
        const value = { ...args, steps, return: ["low"] };
        expect(await errorOf(client, "evaluate", value)).toMatchObject({ step: "low" });
        const saturated = await client.callTool({ name: "evaluate", arguments: { ...value, overflow: "saturate" } });
        expect(saturated.structuredContent).toMatchObject({ results: { low: "255" }, details: { low: { overflowed: true, informationLoss: true } } });
    });

    it("rejects implicit width or sign changes, forward references and mixed step formats", async () => {
        const client = await connectedClient("expression");
        const input = { name: "a", op: "input", width: 8, signed: true, value: "-0xe" };
        const fail = (step: object, extra = {}) => errorOf(client, "evaluate", {
            domain: "fixed_width_integer", steps: [input, { name: "b", ...step }], ...extra
        });
        expect(await fail({ op: "input", value: "a", width: 16, signed: true })).toMatchObject({ code: "INVALID_CAST", step: "b" });
        expect(await fail({ op: "add", left: "a", right: "c" })).toMatchObject({ code: "UNKNOWN_VARIABLE", step: "b" });
        expect(await fail({ op: "cast", from: "a", mode: "truncate", width: 8, signed: false })).toMatchObject({ code: "INVALID_CAST" });
        for (const type of [{ width: 16, signed: true }, { width: 8, signed: false }]) {
            expect(await errorOf(client, "evaluate", { domain: "fixed_width_integer", steps: [input,
                { ...input, ...type, name: "b", value: "1" }, { name: "c", op: "add", left: "a", right: "b" }]
            })).toMatchObject({ code: "TYPE_MISMATCH", step: "c" });
        }
        expect(await fail({ expression: "a" })).toMatchObject({ code: "INVALID_ARGUMENTS" });
        expect(await fail({ op: "not", left: "a", right: 1 })).toMatchObject({ code: "INVALID_ARGUMENTS" });
        expect((await fail({ op: "add", left: "a", right: 1, width: 8 })).message).toBe("steps.1: Unknown argument 'width'");
        expect(await fail({ op: "not", left: "a" }, { width: 8 })).toMatchObject({ code: "INVALID_ARGUMENTS" });
        expect(await fail({ op: "not", left: "a" }, { domain: "bigint" })).toMatchObject({ code: "INVALID_ARGUMENTS" });
    });

    it("maps formulas over bounded ranges and lists, identifying the failing item", async () => {
        const client = await connectedClient("expression");
        const args = { expression: "i * 2", format: "compact", forEach: { i: { start: 5, stop: 0, step: -2 } } };
        const call = await client.callTool({ name: "evaluate", arguments: args });
        expect(call.structuredContent).toMatchObject({ kind: "batch", values: ["10", "6", "2"] });
        const decimal = await client.callTool({ name: "evaluate", arguments: {
            domain: "decimal", expression: "i/3", precision: 2, format: "compact", forEach: { i: [1, 3] }
        } });
        expect(decimal.structuredContent).toMatchObject({ exact: false, values: ["0.33", "1.00"], details: { 0: { rounded: true } } });
        expect(await errorOf(client, "evaluate", { expression: "6/i", forEach: { i: ["2", "0"] } }))
            .toMatchObject({ code: "DIVIDE_BY_ZERO", index: 1 });
        expect(await errorOf(client, "evaluate", { ...args, forEach: { i: { start: 0, stop: 257 } } }))
            .toMatchObject({ code: "INVALID_ARGUMENTS" });
    });

    it("applies the same exact input and expression rules across the registered tools", async () => {
        const client = await connectedClient("all");
        expect(await errorOf(client, "int_convert", { inputs: Number.MAX_SAFE_INTEGER + 1 }))
            .toMatchObject({ code: "INVALID_ARGUMENTS", message: expect.stringContaining("outside the safe integer range") });
        expect(await errorOf(client, "float_encode", { format: "f64", value: Number.MAX_SAFE_INTEGER + 1 }))
            .toMatchObject({ code: "INVALID_ARGUMENTS", message: expect.stringContaining("outside the safe integer range") });
        const zero = await client.callTool({ name: "float_encode", arguments: { format: "f32", value: "-0" } });
        expect(zero.structuredContent).toMatchObject({ ok: true, bits: { hexadecimal: "0x80000000" } });
        const alias = await client.callTool({ name: "calculate", arguments: { expression: { a: "1 + 2", b: "a + 1" } } });
        expect(alias.structuredContent).toMatchObject({ ok: true, results: { b: { parsed: "(a + 1)", value: { decimal: "4" } } } });
        const reserved = await errorOf(client, "evaluate", { expression: JSON.parse('{"__proto__":"1","a":"2"}') });
        expect(reserved).toMatchObject({ code: "INVALID_ARGUMENTS", message: expect.stringContaining("cannot be reserved") });
        const missing = await client.callTool({ name: "evaluate" });
        expect(missing.structuredContent).toMatchObject({ ok: false, error: { code: "INVALID_ARGUMENTS", message: "expression: Required" } });
    });
});
