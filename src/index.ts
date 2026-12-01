#!/usr/bin/env node
/**
 * Math MCP Server
 *
 * This file implements a Model Context Protocol (MCP) server that provides
 * various mathematical operations as tools. Each tool accepts numeric inputs
 * and returns the calculated result.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { Arithmetic } from "./Classes/Arithmetic.js";
import { Statistics } from "./Classes/Statistics.js";
import { Trigonometric } from "./Classes/Trigonometric.js";
import { registerExactTools, registerExpressionTool } from "./Exact/registerTools.js";
import { parseToolsets, toolsetRegistrar, type ToolAdder } from "./Exact/Tool.js";
import { requireSafeBinary64 } from "./Exact/Numeric.js";

// Resolves from both src/ (tests) and build/ (runtime) to the package root.
const { version } = createRequire(import.meta.url)("../package.json") as { version: string };

const INSTRUCTIONS = [
    "Exact math for reverse engineering. Integers may be text (decimal, 0x, 0b, 0o, '_' separators) or safe JSON integers (magnitude at most 2^53 - 1).",
    "evaluate handles most address and bit math in one call, e.g. {\"expression\": \"base + idx * 8 + 0x10\", \"variables\": {...}}; pass {name: expression, ...} to chain dependent steps in one call.",
    "Facts come from the caller: read bytes, image bases, and section headers with IDA MCP first. bytes_to_int and bytes_to_int_array accept IDA get_bytes output ('0x41 0x0') as is; float_decode takes a raw integer bit pattern.",
    "Exact tools never round or truncate silently: overflow, narrowing, and repeating decimals need an explicit policy. Approximate tools return exact: false.",
    "Failures return {ok: false, error: {code, message}}; fix the named argument and retry."
].join(" ");

export type ServerOptions = {
    // Comma-separated toolsets (integer, address, expression, scalar, approximate, legacy), "default", or "all".
    toolsets?: string;
};

const binary64Input = () => z.number().finite().refine(
    (value) => !Number.isInteger(value) || Number.isSafeInteger(value),
    "Unsafe integer: pass exact integer text to bigint_calculate"
);
const numberList = (purpose: string) => ({ numbers: z.array(binary64Input()).min(1).describe(`Array of numbers to ${purpose}`) });
const oneNumber = (description: string) => ({ number: binary64Input().describe(description) });

// Legacy tools: binary64 in, plain number text out; unsafe integer and non-finite results become typed errors.
function binary64Tool(add: ToolAdder) {
    return <Shape extends z.ZodRawShape>(name: string, description: string, shape: Shape, calculate: (args: z.objectOutputType<Shape, z.ZodTypeAny>) => number) =>
        add(name, description, shape, (args) => ({
            kind: "number", exact: false, precision: "binary64",
            value: requireSafeBinary64(calculate(args), "Binary64 result (use bigint_calculate for exact integers)")
        }), (result) => String(result.value));
}

// The original math-mcp tools, kept for existing clients; evaluate and statistics_calculate cover all of them.
function registerLegacyTools(add: ToolAdder) {
    const addBinary64 = binary64Tool(add);
    addBinary64("add", "Adds two numbers together", {
        firstNumber: binary64Input().describe("The first addend"),
        secondNumber: binary64Input().describe("The second addend")
    }, ({ firstNumber, secondNumber }) => Arithmetic.add(firstNumber, secondNumber));

    addBinary64("subtract", "Subtracts the second number from the first number", {
        minuend: binary64Input().describe("The number to subtract from (minuend)"),
        subtrahend: binary64Input().describe("The number being subtracted (subtrahend)")
    }, ({ minuend, subtrahend }) => Arithmetic.subtract(minuend, subtrahend));

    addBinary64("multiply", "Multiplies two numbers together", {
        firstNumber: binary64Input().describe("The first number"),
        secondNumber: binary64Input().describe("The second number")
    }, ({ firstNumber, secondNumber }) => Arithmetic.multiply(firstNumber, secondNumber));

    const division = () => ({
        numerator: binary64Input().describe("The number being divided (numerator)"),
        denominator: binary64Input().describe("The number to divide by (denominator)")
    });
    addBinary64("division", "Divides the first number by the second number", division(),
        ({ numerator, denominator }) => Arithmetic.division(numerator, denominator));
    addBinary64("modulo", "Divides two numbers and returns the remainder", division(),
        ({ numerator, denominator }) => Arithmetic.modulo(numerator, denominator));

    addBinary64("sum", "Adds any number of numbers together", numberList("sum"), ({ numbers }) => Arithmetic.sum(numbers));
    addBinary64("mean", "Calculates the arithmetic mean of a list of numbers", numberList("find the mean of"), ({ numbers }) => Statistics.mean(numbers));
    addBinary64("median", "Calculates the median of a list of numbers", numberList("find the median of"), ({ numbers }) => Statistics.median(numbers));
    addBinary64("min", "Finds the minimum value from a list of numbers", numberList("find the minimum of"), ({ numbers }) => Statistics.min(numbers));
    addBinary64("max", "Finds the maximum value from a list of numbers", numberList("find the maximum of"), ({ numbers }) => Statistics.max(numbers));

    add("mode", "Finds the most common number in a list of numbers", numberList("find the mode of"), ({ numbers }) => {
        const { modeResult, maxFrequency } = Statistics.mode(numbers);
        return { kind: "mode", exact: false, precision: "binary64", modes: modeResult, frequency: maxFrequency };
    }, (result) => `Entries (${result.modes.join(', ')}) appeared ${result.frequency} times`);

    const unary: Array<[name: string, description: string, parameter: string, calculate: (value: number) => number]> = [
        ["floor", "Rounds a number down to the nearest integer", "The number to round down", Arithmetic.floor],
        ["ceiling", "Rounds a number up to the nearest integer", "The number to round up", Arithmetic.ceil],
        ["round", "Rounds a number to the nearest integer", "The number to round", Arithmetic.round],
        ["sin", "Calculates the sine of a number in radians", "The number in radians to find the sine of", Trigonometric.sin],
        ["arcsin", "Calculates the arcsine (in radians) of a number", "The number to find the arcsine of", Trigonometric.arcsin],
        ["cos", "Calculates the cosine of a number in radians", "The number in radians to find the cosine of", Trigonometric.cos],
        ["arccos", "Calculates the arccosine (in radians) of a number", "The number to find the arccosine of", Trigonometric.arccos],
        ["tan", "Calculates the tangent of a number in radians", "The number in radians to find the tangent of", Trigonometric.tan],
        ["arctan", "Calculates the arctangent (in radians) of a number", "The number to find the arctangent of", Trigonometric.arctan],
        ["radiansToDegrees", "Converts a radian value to its equivalent in degrees", "The number in radians to convert to degrees", Trigonometric.radiansToDegrees],
        ["degreesToRadians", "Converts a degree value to its equivalent in radians", "The number in degrees to convert to radians", Trigonometric.degreesToRadians]
    ];
    for (const [name, description, parameter, calculate] of unary) {
        addBinary64(name, description, oneNumber(parameter), ({ number }) => calculate(number));
    }

    registerExpressionTool(add, "calculate");
}

export default function createServer(options: ServerOptions = {}) {
    const mathServer = new McpServer({ name: "math", version }, { instructions: INSTRUCTIONS });
    const toolset = toolsetRegistrar(mathServer, parseToolsets(options.toolsets ?? process.env.MATH_MCP_TOOLSETS));
    registerExactTools(toolset);
    registerLegacyTools(toolset("legacy"));
    return mathServer.server;
}

async function main() {
    const server = createServer();

    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error("MCP Server running in stdio mode");
}

function isMainModule(entry: string | undefined): boolean {
    if (entry === undefined) return false;
    if (import.meta.url === pathToFileURL(entry).href) return true;
    try {
        return import.meta.url === pathToFileURL(realpathSync(entry)).href;
    } catch {
        return false;
    }
}

// Resolve the entry point because npm can launch the CLI through a symlink.
if (isMainModule(process.argv[1])) {
    main().catch((error) => {
        console.error("Server error:", error);
        process.exit(1);
    });
}
