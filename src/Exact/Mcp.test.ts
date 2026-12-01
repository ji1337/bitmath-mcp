import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import createServer from "../index.js";

const openClients: Client[] = [];

afterEach(async () => {
    await Promise.all(openClients.splice(0).map((client) => client.close()));
});

async function connectedClient() {
    const server = createServer();
    const client = new Client({ name: "math-mcp-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    openClients.push(client);
    return client;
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
        expect(names).toContain("calculate");
        expect(names).toContain("decimal_calculate");
        expect(names).toContain("rational_calculate");
        expect(names).toContain("matrix_calculate");
        expect(names).toContain("numerical_root");
        expect(names).toContain("bitvector_mask");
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

    it("keeps legacy plain-text results and marks every tool read-only", async () => {
        const client = await connectedClient();
        const { tools } = await client.listTools();
        expect(tools.length).toBeGreaterThan(50);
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
        const client = await connectedClient();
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
});
