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
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { Arithmetic } from "./Classes/Arithmetic.js";
import { Statistics } from "./Classes/Statistics.js";
import { Trigonometric } from "./Classes/Trigonometric.js";
import { IntegerConversion } from "./Classes/IntegerConversion.js";
import { registerExactTools } from "./Exact/registerTools.js";
import { addTool } from "./Exact/Tool.js";
import { requireSafeBinary64 } from "./Exact/Numeric.js";

// Resolves from both src/ (tests) and build/ (runtime) to the package root.
const { version } = createRequire(import.meta.url)("../package.json") as { version: string };

const binary64Input = z.number().finite().refine(
    (value) => !Number.isInteger(value) || Number.isSafeInteger(value),
    "Unsafe integer: pass exact integer text to bigint_calculate"
);
const numberList = (purpose: string) => ({ numbers: z.array(binary64Input).min(1).describe(`Array of numbers to ${purpose}`) });
const oneNumber = (description: string) => ({ number: binary64Input.describe(description) });

// Legacy tools: binary64 in, plain number text out; unsafe integer and non-finite results become typed errors.
function addBinary64Tool<Shape extends z.ZodRawShape>(
    server: McpServer, name: string, description: string, shape: Shape,
    calculate: (args: z.objectOutputType<Shape, z.ZodTypeAny>) => number
) {
    addTool(server, name, description, shape, (args) => ({
        kind: "number", exact: false, precision: "binary64",
        value: requireSafeBinary64(calculate(args), "Binary64 result (use bigint_calculate for exact integers)")
    }), (result) => String(result.value));
}

export default function createServer() {
    const mathServer = new McpServer({
        name: "math",
        version
    }, {
        instructions: "Use evaluate/calculate for restricted typed expressions, bigint_calculate for exact integers, fixed_width_* for signed/unsigned width semantics, and bitvector_calculate for raw bits. Pass exact integers as strings; do not pass unsafe JSON numbers. Rational/decimal tools preserve exactness or require explicit decimal-place precision and rounding. Complex, matrix, statistics, and numerical methods use explicitly approximate binary64 with bounded work and status. RE tools calculate only from supplied facts: obtain bytes, image bases, types, and sections from IDA MCP first. bytes_to_int and bytes_to_int_array accept IDA get_bytes output ('0x41 0x0') verbatim; float_decode turns raw bits into IEEE 754 values; evaluate supports sext(x, bits) and zext(x, bits) casts. Exact tools reject narrowing unless an explicit policy requests wrap, saturation, or truncation."
    })

    registerExactTools(mathServer);

    const conversionRequest = z.object({
        text: z.string().describe("Integer text (decimal, 0x hex, 0b binary, or 0o octal)"),
        size: z.number().int().optional().describe("Optional byte width (1-1024); omitted for minimum width")
    });
    const conversionInput = z.union([z.string(), conversionRequest]);
    addTool(mathServer, "int_convert", "Convert integer text to decimal, hex, little-endian bytes, ASCII, and binary", {
        inputs: z.union([conversionInput, z.array(conversionInput).min(1)]).describe("One integer or an array of integers; use strings to avoid precision loss")
    }, ({ inputs }) => ({ results: IntegerConversion.convert(inputs) }), (result) => JSON.stringify(result.results));

    addBinary64Tool(mathServer, "add", "Adds two numbers together", {
        firstNumber: binary64Input.describe("The first addend"),
        secondNumber: binary64Input.describe("The second addend")
    }, ({ firstNumber, secondNumber }) => Arithmetic.add(firstNumber, secondNumber));

    addBinary64Tool(mathServer, "subtract", "Subtracts the second number from the first number", {
        minuend: binary64Input.describe("The number to subtract from (minuend)"),
        subtrahend: binary64Input.describe("The number being subtracted (subtrahend)")
    }, ({ minuend, subtrahend }) => Arithmetic.subtract(minuend, subtrahend));

    addBinary64Tool(mathServer, "multiply", "Multiplies two numbers together", {
        firstNumber: binary64Input.describe("The first number"),
        secondNumber: binary64Input.describe("The second number")
    }, ({ firstNumber, secondNumber }) => Arithmetic.multiply(firstNumber, secondNumber));

    const division = {
        numerator: binary64Input.describe("The number being divided (numerator)"),
        denominator: binary64Input.describe("The number to divide by (denominator)")
    };
    addBinary64Tool(mathServer, "division", "Divides the first number by the second number", division,
        ({ numerator, denominator }) => Arithmetic.division(numerator, denominator));
    addBinary64Tool(mathServer, "modulo", "Divides two numbers and returns the remainder", division,
        ({ numerator, denominator }) => Arithmetic.modulo(numerator, denominator));

    addBinary64Tool(mathServer, "sum", "Adds any number of numbers together", numberList("sum"), ({ numbers }) => Arithmetic.sum(numbers));
    addBinary64Tool(mathServer, "mean", "Calculates the arithmetic mean of a list of numbers", numberList("find the mean of"), ({ numbers }) => Statistics.mean(numbers));
    addBinary64Tool(mathServer, "median", "Calculates the median of a list of numbers", numberList("find the median of"), ({ numbers }) => Statistics.median(numbers));
    addBinary64Tool(mathServer, "min", "Finds the minimum value from a list of numbers", numberList("find the minimum of"), ({ numbers }) => Statistics.min(numbers));
    addBinary64Tool(mathServer, "max", "Finds the maximum value from a list of numbers", numberList("find the maximum of"), ({ numbers }) => Statistics.max(numbers));

    addTool(mathServer, "mode", "Finds the most common number in a list of numbers", numberList("find the mode of"), ({ numbers }) => {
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
        addBinary64Tool(mathServer, name, description, oneNumber(parameter), ({ number }) => calculate(number));
    }

    return mathServer.server
}

async function main() {
    const server = createServer();

    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error("MCP Server running in stdio mode");
}

// Only start stdio when executed directly; imports can create an in-memory server.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main().catch((error) => {
        console.error("Server error:", error);
        process.exit(1);
    });
}
