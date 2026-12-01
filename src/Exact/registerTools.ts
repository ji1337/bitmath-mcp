import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { bitvectorCalculate, bitvectorMask, fixedWidthCalculate, fixedWidthConvert, fixedWidthShift, integerCalculate } from "./Operations.js";
import { addTool } from "./Tool.js";
import { alignAddress, fieldExtent, fileRva, indexedAddress, pointerConvert, relativeTarget, rvaVa } from "./ReverseEngineering.js";
import { bytesToInt, bytesToIntArray, intToBytes, MAX_ARRAY_ELEMENTS } from "./IntegerBytes.js";
import { floatDecode, floatEncode } from "./FloatBits.js";
import { evaluateExpression } from "./Expression.js";
import { decimalCalculate, rationalCalculate, rationalToDecimal } from "./Scalars.js";
import { boundedFactor, combinatorial, eulerPhi, extendedGcdCalculate, modularCalculate, primalityTest } from "./NumberTheory.js";
import { statisticsCalculate } from "./StatisticsPlus.js";
import { complexCalculate } from "./Complex.js";
import { matrixCalculate, vectorCalculate } from "./Linear.js";
import { numericalDifferentiate, numericalIntegrate, numericalRoot, polynomialRoots } from "./NumericalMethods.js";
import { binomialPmf, normalProbability } from "./Probability.js";

const integerText = z.string().describe("Exact integer text: decimal, 0x hex, 0b binary, or 0o octal; never pass a JSON number");
const width = z.number().int().min(1).max(1024).describe("Explicit bit width");
const addressWidth = z.union([z.literal(16), z.literal(32), z.literal(64)]).describe("Address width in bits");
const overflow = z.enum(["error", "wrap", "saturate"]).default("error").describe("Explicit overflow handling; default rejects overflow");

export function registerExactTools(server: McpServer) {
    addTool(server, "bigint_calculate", "Exact integer arithmetic up to 8192 bits; decimal/hex results, never binary64", {
        operation: z.enum(["add", "subtract", "multiply", "divide_exact", "divmod", "modulo", "power", "gcd"]),
        left: integerText,
        right: integerText
    }, ({ operation, left, right }) => integerCalculate(operation, left, right));

    addTool(server, "fixed_width_calculate", "Signed or unsigned fixed-width arithmetic with explicit overflow policy", {
        operation: z.enum(["add", "subtract", "multiply"]),
        left: integerText,
        right: integerText,
        width,
        signed: z.boolean(),
        overflow
    }, ({ operation, left, right, width, signed, overflow }) =>
        fixedWidthCalculate(operation, left, right, width, signed, overflow));

    addTool(server, "fixed_width_convert", "Explicit value cast, signedness reinterpretation, sign extension, or zero extension", {
        value: integerText,
        sourceWidth: width,
        sourceSigned: z.boolean(),
        targetWidth: width,
        targetSigned: z.boolean(),
        mode: z.enum(["value", "reinterpret", "sign_extend", "zero_extend"]),
        overflow
    }, ({ value, sourceWidth, sourceSigned, targetWidth, targetSigned, mode, overflow }) =>
        fixedWidthConvert(value, sourceWidth, sourceSigned, targetWidth, targetSigned, mode, overflow));

    addTool(server, "bitvector_calculate", "Fixed-width raw bit patterns; no implicit signed interpretation", {
        operation: z.enum(["and", "or", "xor", "not", "shift_left", "shift_right", "arithmetic_shift_right", "rotate_left", "rotate_right", "extract", "insert", "set", "clear", "toggle", "test", "popcount", "leading_zeros", "trailing_zeros", "bit_length", "parity", "byte_swap"]),
        value: integerText,
        width,
        other: integerText.optional().describe("Second bit pattern for and/or/xor or inserted slice"),
        count: z.number().int().min(0).max(8192).optional().describe("Shift or rotate count"),
        start: z.number().int().min(0).optional().describe("Zero-based low-bit index for extract"),
        length: z.number().int().min(1).optional().describe("Explicit extracted width")
    }, ({ operation, value, width, other, count, start, length }) =>
        bitvectorCalculate(operation, value, width, other, count, start, length));

    addTool(server, "bitvector_mask", "Create a width-bounded mask from a zero-based start and length", {
        width, start: z.number().int().min(0), length: z.number().int().min(1)
    }, ({ width, start, length }) => bitvectorMask(width, start, length));

    addTool(server, "fixed_width_shift", "Logical or arithmetic right shift of an explicitly signed/unsigned fixed-width integer", {
        value: integerText, width, signed: z.boolean(), count: z.number().int().min(0).max(8192),
        mode: z.enum(["logical_right", "arithmetic_right"])
    }, ({ value, width, signed, count, mode }) => fixedWidthShift(value, width, signed, count, mode));

    addTool(server, "int_to_bytes", "Encode an exact signed/unsigned integer to fixed-width bytes with explicit endianness", {
        value: integerText,
        width: width.describe("Width in bits; must be divisible by 8"),
        signed: z.boolean(),
        endianness: z.enum(["little", "big"])
    }, ({ value, width, signed, endianness }) =>
        intToBytes(value, width, signed, endianness));

    const byteText = z.string().describe("Hex bytes in memory order: 'ff00', 'ff 00', 'ff,00', or IDA MCP get_bytes output such as '0xff 0x0'");
    addTool(server, "bytes_to_int", "Decode exact fixed-width bytes with explicit signedness and endianness", {
        bytes: byteText,
        width: width.describe("Width in bits; must match the byte count exactly"),
        signed: z.boolean(),
        endianness: z.enum(["little", "big"])
    }, ({ bytes, width, signed, endianness }) =>
        bytesToInt(bytes, width, signed, endianness));

    addTool(server, "bytes_to_int_array", `Decode consecutive equal-width integers (jump tables, vtables, offset arrays) from one byte string; at most ${MAX_ARRAY_ELEMENTS} elements`, {
        bytes: byteText,
        width: width.describe("Element width in bits; the byte count must be a whole number of elements"),
        signed: z.boolean(),
        endianness: z.enum(["little", "big"])
    }, ({ bytes, width, signed, endianness }) =>
        bytesToIntArray(bytes, width, signed, endianness));

    const floatFormat = z.enum(["f16", "bf16", "f32", "f64"]).describe("IEEE 754 binary16, bfloat16, binary32, or binary64");
    addTool(server, "float_encode", "Encode decimal text as IEEE 754 bits with exact round-to-nearest-even; reports whether rounding occurred", {
        format: floatFormat,
        value: z.string().describe("Decimal text such as '0.1', '-0', '1e-7', 'inf', or 'nan'")
    }, ({ format, value }) => floatEncode(format, value));
    addTool(server, "float_decode", "Decode IEEE 754 bits to sign, exponent, fraction, class, and the shortest round-trip decimal", {
        format: floatFormat,
        bits: integerText.describe("Raw bit pattern as integer text, e.g. '0x3dcccccd'; use bytes_to_int first for memory bytes")
    }, ({ format, bits }) => floatDecode(format, bits));

    addTool(server, "rva_va", "Calculate RVA <-> virtual address from a supplied image base; no IDA access", {
        direction: z.enum(["rva_to_va", "va_to_rva"]),
        imageBase: integerText,
        value: integerText,
        addressWidth
    }, ({ direction, imageBase, value, addressWidth }) =>
        rvaVa(direction, imageBase, value, addressWidth));

    addTool(server, "relative_target", "Calculate an instruction target from its end address and signed displacement", {
        instructionEnd: integerText,
        displacement: integerText.describe("Signed mathematical displacement, not an uninterpreted encoded bit pattern"),
        addressWidth
    }, ({ instructionEnd, displacement, addressWidth }) =>
        relativeTarget(instructionEnd, displacement, addressWidth));

    addTool(server, "indexed_address", "Calculate base + index * stride from supplied values", {
        base: integerText,
        index: integerText,
        stride: integerText,
        addressWidth
    }, ({ base, index, stride, addressWidth }) =>
        indexedAddress(base, index, stride, addressWidth));

    addTool(server, "file_rva", "Convert an RVA and file offset within a supplied file-backed section", {
        direction: z.enum(["file_offset_to_rva", "rva_to_file_offset"]),
        value: integerText,
        sectionRva: integerText,
        sectionFileOffset: integerText,
        sectionRawSize: integerText
    }, ({ direction, value, sectionRva, sectionFileOffset, sectionRawSize }) =>
        fileRva(direction, value, sectionRva, sectionFileOffset, sectionRawSize));

    addTool(server, "align_address", "Align an address to a supplied power-of-two boundary", {
        value: integerText,
        alignment: integerText,
        direction: z.enum(["up", "down"]),
        addressWidth
    }, ({ value, alignment, direction, addressWidth }) =>
        alignAddress(value, alignment, direction, addressWidth));

    addTool(server, "field_extent", "Calculate field end offset from caller-supplied structure facts", {
        offset: integerText, size: integerText, structureSize: integerText.optional()
    }, ({ offset, size, structureSize }) => fieldExtent(offset, size, structureSize));
    addTool(server, "pointer_convert", "Convert pointer width with explicit truncation policy", {
        value: integerText, sourceWidth: addressWidth, targetWidth: addressWidth,
        narrowing: z.enum(["error", "truncate"]).default("error")
    }, ({ value, sourceWidth, targetWidth, narrowing }) => pointerConvert(value, sourceWidth, targetWidth, narrowing));

    const expressionSchema = {
        expression: z.string().min(1).max(4096),
        domain: z.enum(["bigint", "fixed_width_integer", "bitvector", "number"]),
        variables: z.record(z.union([integerText, z.number().finite(), z.boolean()])).optional(),
        width: width.optional(),
        signed: z.boolean().optional(),
        overflow
    };
    const evaluate = ({ expression, domain, variables, width, signed, overflow }: z.objectOutputType<typeof expressionSchema, z.ZodTypeAny>) =>
        evaluateExpression(expression, { domain, variables, width, signed, overflow });
    addTool(server, "evaluate", "Safely evaluate a typed numeric expression using a restricted AST; never executes JavaScript", expressionSchema, evaluate);
    addTool(server, "calculate", "Alias of evaluate for safe typed numeric expression evaluation", expressionSchema, evaluate);

    addTool(server, "rational_calculate", "Exact normalized rational arithmetic and comparison", {
        operation: z.enum(["add", "subtract", "multiply", "divide", "compare"]),
        left: z.string().describe("Exact integer, decimal, or numerator/denominator text"),
        right: z.string().describe("Exact integer, decimal, or numerator/denominator text")
    }, ({ operation, left, right }) => rationalCalculate(operation, left, right));

    addTool(server, "rational_to_decimal", "Convert a rational to decimal; repeating results require explicit decimal places", {
        value: z.string(), precision: z.number().int().min(0).max(1024).optional().describe("Decimal places"),
        rounding: z.enum(["half_even", "half_up", "toward_zero", "floor", "ceiling"]).default("half_even")
    }, ({ value, precision, rounding }) => rationalToDecimal(value, precision, rounding));

    addTool(server, "decimal_calculate", "Base-10 arithmetic with exact results where possible and explicit rounding for division", {
        operation: z.enum(["add", "subtract", "multiply", "divide", "compare"]),
        left: z.string(), right: z.string(), precision: z.number().int().min(0).max(1024).optional().describe("Decimal places"),
        rounding: z.enum(["half_even", "half_up", "toward_zero", "floor", "ceiling"]).default("half_even")
    }, ({ operation, left, right, precision, rounding }) => decimalCalculate(operation, left, right, precision, rounding));

    addTool(server, "modular_calculate", "Exact modular arithmetic, exponentiation, and inverse", {
        operation: z.enum(["add", "subtract", "multiply", "power", "inverse"]), left: integerText,
        right: integerText.optional(), modulus: integerText
    }, ({ operation, left, right, modulus }) => modularCalculate(operation, left, modulus, right));
    addTool(server, "extended_gcd", "Extended Euclidean algorithm with Bezout coefficients", {
        left: integerText, right: integerText
    }, ({ left, right }) => extendedGcdCalculate(left, right));
    addTool(server, "is_prime", "Deterministic primality testing for unsigned 64-bit integers", {
        value: integerText
    }, ({ value }) => primalityTest(value));
    addTool(server, "factor_bounded", "Bounded trial factorization; reports incomplete results explicitly", {
        value: integerText, maxDivisions: z.number().int().min(1).max(1000000).default(100000)
    }, ({ value, maxDivisions }) => boundedFactor(value, maxDivisions));
    addTool(server, "euler_phi", "Exact Euler totient when factorization completes within the supplied budget", {
        value: integerText, maxDivisions: z.number().int().min(1).max(1000000).default(100000)
    }, ({ value, maxDivisions }) => eulerPhi(value, maxDivisions));
    addTool(server, "combinatorial", "Exact factorial, combinations, or permutations within the result-size limit", {
        operation: z.enum(["factorial", "combinations", "permutations"]), n: integerText, k: integerText.optional()
    }, ({ operation, n, k }) => combinatorial(operation, n, k));

    const approximate = z.number().finite().describe("Approximate finite binary64 number; use exact tools for integers above 2^53 that must stay exact");
    addTool(server, "statistics_calculate", "Variance, standard deviation, quantile, covariance, or correlation using binary64", {
        operation: z.enum(["variance", "stddev", "quantile", "covariance", "correlation"]),
        values: z.array(approximate).min(1).max(100000), other: z.array(approximate).min(1).max(100000).optional(),
        quantile: approximate.optional(), sample: z.boolean().default(false)
    }, ({ operation, values, other, quantile, sample }) => statisticsCalculate(operation, values, other, quantile, sample));

    const complex = z.tuple([approximate, approximate]);
    addTool(server, "complex_calculate", "Complex arithmetic and elementary functions with explicit approximate binary64 results", {
        operation: z.enum(["add", "subtract", "multiply", "divide", "magnitude", "argument", "conjugate", "power", "roots", "exp", "log", "sin", "cos"]),
        left: complex, right: complex.optional(), exponent: approximate.optional()
    }, ({ operation, left, right, exponent }) => complexCalculate(operation, left, right, exponent));

    const vector = z.array(approximate).min(1).max(32);
    const matrix = z.array(vector).min(1).max(32);
    addTool(server, "vector_calculate", "Dot/cross products and Euclidean norm with explicit dimensions", {
        operation: z.enum(["dot", "cross", "norm"]), left: vector, right: vector.optional()
    }, ({ operation, left, right }) => vectorCalculate(operation, left, right));
    addTool(server, "matrix_calculate", "Matrix products, transpose, determinant, inverse, norm, linear solve, and 2x2 eigenpairs", {
        operation: z.enum(["multiply", "transpose", "determinant", "inverse", "norm", "solve", "eigen_2x2"]),
        left: matrix, rightMatrix: matrix.optional(), rightVector: vector.optional(), tolerance: z.number().finite().min(0).lt(1).default(1e-12)
    }, ({ operation, left, rightMatrix, rightVector, tolerance }) => matrixCalculate(operation, left, rightMatrix, rightVector, tolerance));

    addTool(server, "polynomial_roots", "Approximate linear and quadratic roots, including complex quadratic roots", {
        coefficients: z.array(approximate).min(2).max(3).describe("Highest-degree coefficient first")
    }, ({ coefficients }) => polynomialRoots(coefficients));
    addTool(server, "numerical_root", "Bounded bisection root finder over a safe number-domain expression in x", {
        expression: z.string().min(1).max(4096), lower: approximate, upper: approximate,
        tolerance: z.number().finite().positive().default(1e-10), maxIterations: z.number().int().min(1).max(10000).default(100)
    }, ({ expression, lower, upper, tolerance, maxIterations }) => numericalRoot(expression, lower, upper, tolerance, maxIterations));
    addTool(server, "numerical_integrate", "Composite Simpson integration with explicit error estimate and convergence status", {
        expression: z.string().min(1).max(4096), lower: approximate, upper: approximate,
        segments: z.number().int().min(2).max(2000).default(100), tolerance: z.number().finite().positive().default(1e-8)
    }, ({ expression, lower, upper, segments, tolerance }) => numericalIntegrate(expression, lower, upper, segments, tolerance));
    addTool(server, "numerical_differentiate", "Central-difference differentiation with explicit error estimate and convergence status", {
        expression: z.string().min(1).max(4096), x: approximate,
        step: approximate.refine((value) => value > 0, "Step must be positive").default(1e-5), tolerance: z.number().finite().positive().default(1e-6)
    }, ({ expression, x, step, tolerance }) => numericalDifferentiate(expression, x, step, tolerance));

    addTool(server, "binomial_pmf", "Exact binomial probability for rational success probability", {
        trials: z.number().int().min(0).max(1000), successes: z.number().int().min(0).max(1000), probability: z.string()
    }, ({ trials, successes, probability }) => binomialPmf(trials, successes, probability));
    addTool(server, "normal_probability", "Approximate normal PDF or CDF with explicit binary64 and CDF error bound", {
        operation: z.enum(["pdf", "cdf"]), x: approximate, mean: approximate.default(0), standardDeviation: approximate.refine((value) => value > 0, "Standard deviation must be positive").default(1)
    }, ({ operation, x, mean, standardDeviation }) => normalProbability(operation, x, mean, standardDeviation));
}
