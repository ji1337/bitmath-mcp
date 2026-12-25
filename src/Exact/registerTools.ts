import { z } from "zod";
import { bitvectorCalculate, bitvectorMask, fixedWidthCalculate, fixedWidthConvert, fixedWidthShift, integerCalculate } from "./Operations.js";
import type { ToolAdder, Toolset } from "./Tool.js";
import { alignAddress, fieldExtent, fileRva, indexedAddress, pointerConvert, relativeTarget, rvaVa } from "./ReverseEngineering.js";
import { bytesToInt, bytesToIntArray, integerView, intToBytes, MAX_ARRAY_ELEMENTS } from "./IntegerBytes.js";
import { floatDecode, floatEncode, floatScan, floatUlp, MAX_FLOAT_ELEMENTS } from "./FloatBits.js";
import { abiLayout, scalarTypes, structLayout } from "./StructLayout.js";
import { simdLanes } from "./Simd.js";
import { expressionEquivalence, expressionSimplify } from "./Symbolic.js";
import { byteChecksum, byteTransform, CHECKSUM_LIMIT, TRANSFORM_LIMIT } from "./ByteOperations.js";
import { constantDivision } from "./ConstantDivision.js";
import { isStepName, MAX_STEPS, SYMBOLIC_LIMITS } from "./Expression.js";
import { evaluateRequest, MAX_BATCH } from "./ExpressionRequest.js";
import { decimalCalculate, rationalCalculate, rationalToDecimal } from "./Scalars.js";
import { boundedFactor, combinatorial, eulerPhi, extendedGcdCalculate, modularCalculate, primalityTest } from "./NumberTheory.js";
import { statisticsCalculate } from "./StatisticsPlus.js";
import { complexCalculate } from "./Complex.js";
import { matrixCalculate, vectorCalculate } from "./Linear.js";
import { numericalDifferentiate, numericalIntegrate, numericalRoot, polynomialRoots } from "./NumericalMethods.js";
import { binomialPmf, normalProbability } from "./Probability.js";
import { IntegerConversion } from "../Classes/IntegerConversion.js";
import {
    addressWidth, approximate, bitWidth, byteOrder, byteString, decimalPlaces, defaultAddressWidth,
    exactNumber, integer, overflowPolicy, roundingMode, signedness
} from "./Params.js";

const BYTES = "Bytes in memory order: 'ff00', 'ff 00', IDA get_bytes output '0xff 0x0', or an array of byte numbers";
const outputMode = (description: string) => z.enum(["standard", "compact"]).optional().describe(description);

export function registerExactTools(toolset: (name: Toolset) => ToolAdder) {
    registerIntegerTools(toolset("integer"));
    registerAddressTools(toolset("address"));
    registerExpressionTool(toolset("expression"), "evaluate");
    registerScalarTools(toolset("scalar"));
    registerApproximateTools(toolset("approximate"));
    registerSymbolicTools(toolset("symbolic"));
}

function registerSymbolicTools(add: ToolAdder) {
    const options = {
        output: outputMode("Compact omits repeated formulas and tree details. Keeps proof status, limits, assumptions and counterexamples."),
        width: bitWidth("Shared integer width in bits, 1-1024"),
        signed: signedness(),
        overflow: z.literal("wrap").describe("Compare final word values under modular arithmetic, excluding intermediate flags"),
        maxCases: z.int().min(1).max(65536).optional().describe("Built-in assignment budget, default 16384. A separate node budget may lower it"),
        solver: z.enum(["native", "bdd", "z3"]).optional().describe("native: built-in proofs with diagram fallback. bdd: independent bit-level check. z3: external BITMATH_Z3_PATH. Require a final check for single expressions. C statements use native local proofs.")
    };
    const formula = () => z.string().min(1).max(SYMBOLIC_LIMITS.characters).describe("Integer literals, names, parentheses, + - * & | ^ ~ and << >> >>> with literal counts");
    add("expression_equivalence", "Compare two formulas for all inputs at one width. Check status for proof, counterexample or unknown. Only final word values are compared.", {
        ...options, left: formula(), right: formula()
    }, ({ left, right, maxCases = 16384, solver, output, ...word }) =>
        symbolicOutput(expressionEquivalence(left, right, word, maxCases, solver), output));
    add("expression_simplify", "Simplify one formula or the return value of straight-line unsigned C or Hex-Rays pseudocode. Check verified, assumptions and excludedWrites. Prefer cExpression for C. Unchanged does not imply minimality.", {
        ...options, expression: formula(),
        syntax: z.enum(["c_uint32", "c_uint64", "hexrays"]).optional().describe("C by return width, or hexrays for 32/64-bit return bits (signed:false). In hexrays, >> follows the promoted left type. Confirm signed shifts and excludedWrites. Omit for formulas."),
        endianness: z.enum(["little", "big"]).optional().describe("Hex-Rays only. Required for memory-indexed helpers such as BYTE1 and WORD2. LO/HI select by significance.")
    }, ({ expression, maxCases = 16384, solver, syntax, endianness, output, ...word }) =>
        symbolicOutput(expressionSimplify(expression, word, maxCases, solver, syntax, endianness), output));
}

function symbolicOutput(result: Record<string, unknown>, output?: "standard" | "compact") {
    if (output !== "compact") return result;
    const { left, right, before, after, rejectedExpression, expression, ...summary } = result;
    if (before && typeof before === "object" && "nodes" in before) summary.before = { nodes: before.nodes };
    if (after && typeof after === "object" && "nodes" in after) summary.after = { nodes: after.nodes };
    if (rejectedExpression !== undefined) summary.rejectedExpressionOmitted = true;
    // An unchanged translation from C can still be useful. A plain formula is already in the request.
    if (expression !== undefined && (result.changed || (result.syntax && result.status === "unchanged"))) summary.expression = expression;
    if (summary.parameters) delete summary.variables;
    return summary;
}

function registerIntegerTools(add: ToolAdder) {
    const conversionInput = () => z.union([integer("Integer text or safe JSON integer"), z.object({
        text: z.string().describe("Integer text"),
        size: z.number().int().optional().describe("Byte width 1-1024; omit for minimum width")
    }).strict()]);
    add("int_convert", "Show an integer as decimal, hex, little-endian bytes, ASCII, and binary (IDA int_convert format)", {
        inputs: z.union([conversionInput(), z.array(conversionInput()).min(1)]).describe("One integer or an array; use text outside the safe JSON integer range")
    }, ({ inputs }) => {
        return { results: IntegerConversion.convert(Array.isArray(inputs) ? inputs : [inputs]) };
    }, (result) => JSON.stringify(result.results));

    add("bigint_calculate", "Exact unbounded integer arithmetic (up to 8192 bits)", {
        operation: z.enum(["add", "subtract", "multiply", "divide_exact", "divmod", "modulo", "power", "gcd"]).describe("divide_exact rejects remainders; divmod truncates toward zero"),
        left: integer("Left operand"),
        right: integer("Right operand")
    }, ({ operation, left, right }) => integerCalculate(operation, left, right));

    add("fixed_width_calculate", "C-style fixed-width add/subtract/multiply with explicit overflow handling", {
        operation: z.enum(["add", "subtract", "multiply"]),
        left: integer("Left operand; must fit the width"),
        right: integer("Right operand; must fit the width"),
        width: bitWidth(), signed: signedness(), overflow: overflowPolicy()
    }, ({ operation, left, right, width, signed, overflow }) => fixedWidthCalculate(operation, left, right, width, signed, overflow));

    add("fixed_width_convert", "Cast between fixed-width integer types: value cast, same-width reinterpretation, sign or zero extension", {
        value: integer("Value in the source type"),
        sourceWidth: bitWidth("Source width in bits"), sourceSigned: signedness("Source is signed"),
        targetWidth: bitWidth("Target width in bits"), targetSigned: signedness("Target is signed"),
        mode: z.enum(["value", "reinterpret", "sign_extend", "zero_extend"]).describe("value keeps the number (overflow policy applies); reinterpret keeps the bits"),
        overflow: overflowPolicy()
    }, ({ value, sourceWidth, sourceSigned, targetWidth, targetSigned, mode, overflow }) =>
        fixedWidthConvert(value, sourceWidth, sourceSigned, targetWidth, targetSigned, mode, overflow));

    add("fixed_width_shift", "Logical or arithmetic right shift of a signed or unsigned fixed-width integer", {
        value: integer("Value; must fit the width"), width: bitWidth(), signed: signedness(),
        count: z.number().int().min(0).max(8192).describe("Shift count"),
        mode: z.enum(["logical_right", "arithmetic_right"]).describe("arithmetic_right requires signed")
    }, ({ value, width, signed, count, mode }) => fixedWidthShift(value, width, signed, count, mode));

    add("bitvector_calculate", "Raw unsigned bit-pattern operations at an explicit width: logic, shifts, rotates, slices, single bits, counts, byte swap", {
        operation: z.enum(["and", "or", "xor", "not", "shift_left", "shift_right", "arithmetic_shift_right", "rotate_left", "rotate_right", "extract", "insert", "set", "clear", "toggle", "test", "popcount", "leading_zeros", "trailing_zeros", "bit_length", "parity", "byte_swap"]),
        value: integer("Unsigned bit pattern"),
        width: bitWidth(),
        other: integer("Second pattern for and/or/xor, or the slice for insert").optional(),
        count: z.number().int().min(0).max(8192).optional().describe("Count for shifts and rotates"),
        start: z.number().int().min(0).optional().describe("Zero-based low bit for extract/insert, or the bit index for set/clear/toggle/test"),
        length: z.number().int().min(1).optional().describe("Slice length for extract/insert")
    }, ({ operation, value, width, other, count, start, length }) => bitvectorCalculate(operation, value, width, other, count, start, length));

    add("bitvector_mask", "Mask of `length` one bits starting at zero-based bit `start`", {
        width: bitWidth(),
        start: z.number().int().min(0).describe("Lowest set bit"),
        length: z.number().int().min(1).describe("Number of set bits")
    }, ({ width, start, length }) => bitvectorMask(width, start, length));

    add("integer_view", "Interpret raw bits as signed, unsigned and both byte orders. Optionally compare independent representations using valid and checks.", {
        bits: integer("Unsigned raw bit pattern, e.g. 0xff"),
        width: bitWidth(),
        expected: z.object({
            signed: integer("Expected signed value").optional(),
            unsigned: integer("Expected unsigned value").optional(),
            bytes: byteString(BYTES).optional(),
            endianness: z.enum(["little", "big"]).optional().describe("Required with expected bytes")
        }).strict().optional()
    }, ({ bits, width, expected }) => integerView(bits, width, expected));

    add("int_to_bytes", "Encode an integer as fixed-width bytes", {
        value: integer("Value; must fit the width"),
        width: bitWidth("Width in bits, divisible by 8"), signed: signedness(), endianness: byteOrder()
    }, ({ value, width, signed, endianness }) => intToBytes(value, width, signed, endianness));

    add("bytes_to_int", "Decode one fixed-width integer from memory bytes. Ask for missing byte order before interpreting multi-byte values.", {
        bytes: byteString(BYTES),
        width: bitWidth("Width in bits (default 8 * byte count)").optional(), signed: signedness(), endianness: byteOrder()
    }, ({ bytes, width, signed, endianness }) => bytesToInt(bytes, width, signed, endianness));

    add("bytes_to_int_array", `Decode consecutive equal-width integers (jump tables, vtables, offset arrays), up to ${MAX_ARRAY_ELEMENTS} elements`, {
        bytes: byteString(BYTES),
        width: bitWidth("Element width in bits, divisible by 8"), signed: signedness(), endianness: byteOrder(),
        output: outputMode("Compact returns values as decimal strings in memory order")
    }, ({ bytes, width, signed, endianness, output }) => {
        const result = bytesToIntArray(bytes, width, signed, endianness);
        return output === "compact" ? { ...result, output, values: result.values.map(v => v.decimal) } : result;
    });

    add("byte_transform", "Apply steps in order to bytes. Return memory-order hex and printable ASCII (dot for other bytes). Swap reverses each whole group.", {
        bytes: byteString(`${BYTES}. Max ${TRANSFORM_LIMIT} bytes`, TRANSFORM_LIMIT),
        steps: z.array(z.union([
            z.object({ op: z.enum(["xor", "and", "or"]), mask: integer("Unsigned 8-bit mask") }).strict(),
            z.object({ op: z.enum(["rol", "ror"]), count: z.int().min(0).max(7) }).strict(),
            z.object({ op: z.literal("swap"), groupBytes: z.int().min(2).max(TRANSFORM_LIMIT) }).strict(),
            z.object({ op: z.enum(["not", "reverse_bits"]) }).strict()
        ])).min(1).max(16).describe("All steps except swap operate independently on each byte")
    }, ({ bytes, steps }) => byteTransform(bytes, steps));

    add("byte_checksum", "Compute a non-cryptographic checksum of raw bytes in order. Optionally compare the unsigned 32-bit result with expected.", {
        bytes: byteString(`${BYTES}. Max ${CHECKSUM_LIMIT} bytes. Use [] for empty input`, CHECKSUM_LIMIT, true),
        algorithm: z.enum(["crc32", "crc32c", "fnv1a32"]).describe("CRC-32/ISO-HDLC, CRC-32C (Castagnoli), or FNV-1a 32"),
        expected: integer("Unsigned checksum, not a memory byte string").optional()
    }, ({ bytes, algorithm, expected }) => byteChecksum(bytes, algorithm, expected));

    add("constant_division", "Identify a positive integer divisor only if the specified multiply-high sequence matches truncating division over the entire word range. No pre-shift.", {
        width: z.union([z.literal(8), z.literal(16), z.literal(32), z.literal(64)]).describe("Dividend and multiplier width in bits"),
        magicBits: integer("Raw unsigned multiplier bits, even for signed multiply-high"),
        shift: z.int().min(0).max(63).describe("Final shift after taking the high word and any correction, excluding the averaging shift"),
        pattern: z.enum(["unsigned_mulhi", "unsigned_add", "signed_mulhi", "signed_add"]).describe(
            "h = high word of x * magic. Shift h, or h + ((x - h) >> 1) for unsigned_add, or h + x for signed_add. Both signed forms use arithmetic shift then add 1 if x < 0.")
    }, ({ magicBits, width, shift, pattern }) => constantDivision(magicBits, width, shift, pattern));

    const vector = () => z.union([integer("Unsigned register bits"), z.array(integer("Lane value with the declared signedness")).min(1).max(64)]);
    add("simd_lanes", "Pack, split or calculate on independent integer lanes. Lane 0 is least significant. Raw registers are unsigned bits, arrays contain interpreted values.", {
        operation: z.enum(["split", "pack", "add", "subtract", "multiply", "min", "max"]),
        width: z.union([z.literal(64), z.literal(128), z.literal(256), z.literal(512)]).describe("Register width in bits"),
        laneWidth: z.union([z.literal(8), z.literal(16), z.literal(32), z.literal(64)]).describe("Integer lane width in bits"),
        signed: signedness(), left: vector().describe("Register bits for split, lane array for pack, either for binary operations"),
        right: vector().optional().describe("Second vector, required only for binary operations"),
        overflow: z.enum(["error", "wrap", "saturate"]).optional().describe("Per-lane policy for add, subtract and multiply only. Defaults to error"),
        output: outputMode("Compact returns decimal lanes plus packed bits and overflow details")
    }, ({ output, ...args }) => {
        const result = simdLanes(args);
        if (output !== "compact") return result;
        const { lanes, ...meta } = result;
        return { ...meta, output, lanes: lanes.map(lane => lane.value),
            ...(meta.overflowed ? { unbounded: Object.fromEntries(meta.overflowIndices.map(i => [i, lanes[i].unbounded])) } : {}) };
    });

    const floatFormat = () => z.enum(["f16", "bf16", "f32", "f64"]).describe("IEEE 754 binary16, bfloat16, binary32, or binary64");
    add("float_encode", "Encode decimal text as IEEE 754 bits (round to nearest even; reports rounding)", {
        format: floatFormat(),
        value: exactNumber("Decimal text such as '0.1', '-0', '1e-7', 'inf', or 'nan'; JSON numbers use their shortest decimal text")
    }, ({ format, value }) => floatEncode(format, value));
    add("float_decode", "Decode IEEE 754 bits including signed zero, NaN kind and payload, exponent, fraction and round-trip decimal", {
        format: floatFormat(),
        bits: integer("Raw bit pattern, e.g. '0x3dcccccd'; decode memory bytes with bytes_to_int first")
    }, ({ format, bits }) => floatDecode(format, bits));

    add("float_ulp", "Find adjacent IEEE values and optional representable-step distance. Signed zeros share a position. Infinities are endpoints. NaNs are unordered.", {
        format: floatFormat(), bits: integer("Raw unsigned bits in this format"),
        otherBits: integer("Second raw word in the same format for ULP distance").optional(),
        maxUlps: integer("Inclusive nonnegative distance limit for validation. Requires otherBits").optional()
    }, ({ format, bits, otherBits, maxUlps }) => floatUlp(format, bits, otherBits, maxUlps));

    add("float_scan", `Classify up to ${MAX_FLOAT_ELEMENTS} consecutive IEEE 754 words. Report counts and zero-based positions of zeros, subnormals, infinities and NaNs.`, {
        format: floatFormat(), bytes: byteString(BYTES, MAX_FLOAT_ELEMENTS * 8),
        endianness: z.enum(["little", "big"]).describe("Byte order within each floating-point word"),
        includeNormal: z.boolean().optional().describe("Also list normal values, default false"),
        output: outputMode("Compact groups identical words and lists every original index")
    }, ({ format, bytes, endianness, includeNormal, output }) => {
        const result = floatScan(format, bytes, endianness, includeNormal);
        if (output !== "compact") return result;
        const { entries, ...meta } = result;
        const words = new Map<string, Omit<typeof entries[number], "index" | "byteOffset"> & { indices: number[] }>();
        for (const { index, byteOffset, ...word } of entries) {
            const group = words.get(word.bits);
            if (group) group.indices.push(index);
            else words.set(word.bits, { ...word, indices: [index] });
        }
        return { ...meta, output, groups: [...words.values()] };
    });
}

function registerAddressTools(add: ToolAdder) {
    const valueKind = () => z.enum(["virtual_address", "relative_virtual_address", "file_offset"]).optional()
        .describe("Check the input value's declared kind against direction");
    add("rva_va", "Convert between RVA and virtual address using a supplied image base", {
        direction: z.enum(["rva_to_va", "va_to_rva"]),
        imageBase: integer("Image base"),
        value: integer("RVA or VA to convert"),
        valueKind: valueKind(),
        addressWidth: defaultAddressWidth()
    }, ({ direction, imageBase, value, addressWidth, valueKind }) => rvaVa(direction, imageBase, value, addressWidth, valueKind));

    add("relative_target", "Branch or RIP-relative target: instruction end address + signed displacement", {
        instructionEnd: integer("Address of the next instruction (instruction address + length)"),
        displacement: integer("Signed value by default. Nonnegative prefixed values require displacementWidth. Use raw_bits for encoded patterns"),
        displacementWidth: bitWidth("Width of the encoded displacement, independent of addressWidth").optional(),
        displacementKind: z.enum(["signed_displacement", "raw_bits"]).optional(),
        addressWidth: defaultAddressWidth(),
        overflow: z.enum(["error", "wrap"]).optional().describe("Out-of-range targets error by default. Use wrap to reduce only the sum to addressWidth bits.")
    }, ({ instructionEnd, displacement, addressWidth, displacementWidth, displacementKind, overflow }) =>
        relativeTarget(instructionEnd, displacement, addressWidth, displacementWidth, displacementKind, overflow));

    add("indexed_address", "Element address: base + index * stride", {
        base: integer("Array base address"), index: integer("Element index"), stride: integer("Element size in bytes"),
        addressWidth: defaultAddressWidth()
    }, ({ base, index, stride, addressWidth }) => indexedAddress(base, index, stride, addressWidth));

    add("file_rva", "Convert between file offset and RVA inside one file-backed section (values from the section header)", {
        direction: z.enum(["file_offset_to_rva", "rva_to_file_offset"]),
        value: integer("File offset or RVA to convert"),
        valueKind: valueKind(),
        sectionRva: integer("Section VirtualAddress"),
        sectionFileOffset: integer("Section PointerToRawData"),
        sectionRawSize: integer("Section SizeOfRawData")
    }, ({ direction, value, sectionRva, sectionFileOffset, sectionRawSize, valueKind }) =>
        fileRva(direction, value, sectionRva, sectionFileOffset, sectionRawSize, valueKind));

    add("align_address", "Round an address up or down to a power-of-two alignment", {
        value: integer("Address"), alignment: integer("Power-of-two alignment, e.g. 0x1000"),
        direction: z.enum(["up", "down"]), addressWidth: defaultAddressWidth()
    }, ({ value, alignment, direction, addressWidth }) => alignAddress(value, alignment, direction, addressWidth));

    add("field_extent", "End offset of a structure field, optionally checked against the structure size", {
        offset: integer("Field offset"), size: integer("Field size in bytes"),
        structureSize: integer("Structure size in bytes").optional(),
        alignment: integer("Required alignment of the field offset in bytes").optional(),
        validate: z.boolean().optional().describe("Return valid and checks for failed constraints instead of throwing")
    }, ({ offset, size, structureSize, alignment, validate }) => fieldExtent(offset, size, structureSize, alignment, validate));

    add("struct_layout", "Infer missing offsets from explicit alignments in declaration order. Check bounds and overlaps, report uncovered byte ranges and minimum size. No ABI guesses.", {
        fields: z.array(z.object({
            name: z.string().trim().min(1).max(64),
            size: integer("Positive size in bytes"),
            offset: integer("Byte offset from the structure start. If omitted, align after all preceding fields").optional(),
            alignment: integer("Power-of-two byte alignment of this offset. Required if offset is absent").optional()
        }).strict()).min(1).max(64),
        structureSize: integer("Known size in bytes for bounds checks").optional(),
        structureAlignment: integer("Explicit power of two for rounding minimum size and checking structureSize").optional(),
        allowOverlap: z.boolean().optional().describe("Allow union-like overlap while reporting it. Default false")
    }, ({ fields, structureSize, structureAlignment, allowOverlap }) => structLayout(fields, structureSize, structureAlignment, allowOverlap));

    add("abi_layout", "Lay out ordinary scalar fields and fixed arrays in declaration order. Check observed offsets and size independently. Excludes bit-fields, explicit alignment and inheritance.", {
        abi: z.enum(["msvc_x64", "sysv_amd64"]).describe("Windows x64 MSVC or System V AMD64 LP64"),
        fields: z.array(z.object({
            name: z.string().trim().min(1).max(64), type: z.enum(scalarTypes),
            count: integer("Array length, default 1").optional(),
            expectedOffset: integer("Observed byte offset to check, never used for placement").optional()
        }).strict()).min(1).max(64),
        pack: z.union([z.literal(1), z.literal(2), z.literal(4), z.literal(8), z.literal(16)]).optional()
            .describe("Explicit member alignment cap in bytes. Omit for natural alignment"),
        expectedSize: integer("Observed sizeof in bytes to check").optional()
    }, ({ abi, fields, pack, expectedSize }) => abiLayout(abi, fields, pack, expectedSize));

    add("pointer_convert", "Convert a pointer between 16/32/64-bit widths; narrowing needs truncate", {
        value: integer("Pointer value"),
        sourceWidth: addressWidth("Source width in bits"), targetWidth: addressWidth("Target width in bits"),
        narrowing: z.enum(["error", "truncate"]).default("error").describe("Narrowing policy (default error)")
    }, ({ value, sourceWidth, targetWidth, narrowing }) => pointerConvert(value, sourceWidth, targetWidth, narrowing));
}
export function registerExpressionTool(add: ToolAdder, name: "evaluate" | "calculate") {
    const description = name === "calculate" ? "Alias of evaluate with tracing enabled by default" : [
        "Compute concrete values. For mixed widths use typed steps in fixed_width_integer. For all-input proofs use expression_equivalence when enabled.",
        "Operators, loosest first as in Python: || && comparisons | ^ & << >> >>> + - * / % ** and unary - ~ !.",
        "In integer domains '/' must divide exactly (div(a, b) truncates toward zero) and '%' takes the dividend's sign, as in C.",
        "Functions: abs min max gcd div sext(x, bits) zext(x, bits) mask(start, length) popcount bit_length; with a width: rol ror ashr lshr (x, count).",
        "The number domain adds sqrt cbrt exp log log2 log10 sin cos tan asin acos atan atan2 hypot floor ceil round (JS ties toward +infinity) round_away (C ties away from zero) trunc and pi, e.",
        "Use expression or steps. Each step binds its exact or binary64 result before output rounding."
    ].join(" ");
    const expressionText = () => z.string().min(1).max(4096);
    const stepName = () => z.string().refine(isStepName, "Step name must be an identifier and cannot be reserved");
    const input = () => z.union([z.string(), z.number().finite(), z.boolean()]);
    const endpoint = () => z.int();
    const word = { name: stepName(), width: bitWidth(), signed: z.boolean() };
    const operand = { name: stepName(), left: stepName() };
    const typed = z.discriminatedUnion("op", [
        z.object({ ...word, op: z.literal("input"), value: integer("Integer literal or variable name") }).strict(),
        z.object({ ...word, op: z.literal("cast"), from: stepName(),
            mode: z.enum(["value", "reinterpret", "sign_extend", "zero_extend", "truncate"])
                .describe("truncate keeps low bits. Only value uses the arithmetic overflow policy.") }).strict(),
        z.object({ ...operand, op: z.enum(["add", "subtract", "multiply", "and", "or", "xor"]),
            right: integer("Same-type step or integer literal") }).strict(),
        z.object({ ...operand, op: z.enum(["shift_left", "shift_right", "logical_shift_right"]), count: z.int().min(0).max(8192) }).strict(),
        z.object({ ...operand, op: z.literal("not") }).strict()
    ]);
    add(name, description, {
        expression: z.union([expressionText(), z.record(stepName(), expressionText())]).optional()
            .describe("Formula or ordered {name: formula} map"),
        steps: z.array(z.union([typed, z.object({ name: stepName(), expression: expressionText() }).strict()])).min(1).max(MAX_STEPS).optional()
            .describe("Use only {name,expression} steps or only typed ops. Typed ops take width/signed on input and cast only. left/from name a prior step. shift_right follows signedness."),
        return: z.array(stepName()).min(1).max(MAX_STEPS).optional().describe("Only return these named steps"),
        forEach: z.record(stepName(), z.union([
            z.array(input()).min(1).max(MAX_BATCH),
            z.object({ start: endpoint(), stop: endpoint(), step: endpoint().optional() }).strict()
        ])).optional().describe("One variable for a single formula, e.g. {i:[1,2]} or {i:{start:0,stop:8}}. Stop excluded, max 256"),
        format: z.enum(["standard", "compact"]).optional().describe("Compact shares metadata across results"),
        radix: z.enum(["decimal", "hex", "binary"]).optional().describe("Compact integer output only"),
        domain: z.enum(["bigint", "fixed_width_integer", "bitvector", "number", "decimal", "rational"]).default("bigint")
            .describe("Exact bigint by default. Fixed integers and bits need width. Decimal and rational use exact fractions. Number uses binary64"),
        variables: z.record(z.string(), input()).optional().describe("Named inputs. Use text for large integers and exact decimals"),
        precision: decimalPlaces(),
        rounding: roundingMode().removeDefault().optional(),
        precisionLoss: z.enum(["warn", "error", "allow"]).optional().describe("Number input digit loss, default warn"),
        width: bitWidth("Shared formula width. In bigint this scopes bit functions only. Omit for typed steps.").optional(),
        signed: z.boolean().optional().describe("Required for fixed_width_integer formulas. Omit for typed steps. Prefixed bitwise masks can use the full bit pattern."),
        overflow: overflowPolicy(),
        trace: z.boolean().default(name === "calculate").describe("Also return the fully parenthesized parse and intermediate values")
    }, evaluateRequest);
}

function registerScalarTools(add: ToolAdder) {
    add("rational_calculate", "Exact fraction arithmetic and comparison; results are reduced", {
        operation: z.enum(["add", "subtract", "multiply", "divide", "compare"]),
        left: exactNumber("Integer, decimal, or 'p/q' text"),
        right: exactNumber("Integer, decimal, or 'p/q' text")
    }, ({ operation, left, right }) => rationalCalculate(operation, left, right));

    add("rational_to_decimal", "Convert a fraction to decimal text; repeating decimals need decimal places", {
        value: exactNumber("Integer, decimal, or 'p/q' text"), precision: decimalPlaces(), rounding: roundingMode()
    }, ({ value, precision, rounding }) => rationalToDecimal(value, precision, rounding));

    add("decimal_calculate", "Exact base-10 arithmetic; division rounds only when given decimal places", {
        operation: z.enum(["add", "subtract", "multiply", "divide", "compare"]),
        left: exactNumber("Decimal text"), right: exactNumber("Decimal text"),
        precision: decimalPlaces(), rounding: roundingMode()
    }, ({ operation, left, right, precision, rounding }) => decimalCalculate(operation, left, right, precision, rounding));

    add("modular_calculate", "Modular add/subtract/multiply/power/inverse (e.g. multiplicative inverse mod 2^32)", {
        operation: z.enum(["add", "subtract", "multiply", "power", "inverse"]),
        left: integer("Value (base for power)"),
        right: integer("Second operand or exponent; omit for inverse").optional(),
        modulus: integer("Positive modulus")
    }, ({ operation, left, right, modulus }) => modularCalculate(operation, left, modulus, right));

    add("extended_gcd", "gcd(left, right) with Bezout coefficients x, y where left*x + right*y = gcd", {
        left: integer("Left value"), right: integer("Right value")
    }, ({ left, right }) => extendedGcdCalculate(left, right));

    add("is_prime", "Deterministic primality test for values up to 2^64 - 1", {
        value: integer("Value")
    }, ({ value }) => primalityTest(value));

    const budget = () => z.number().int().min(1).max(1000000).default(100000).describe("Trial-division budget (default 100000)");
    add("factor_bounded", "Prime factorization by bounded trial division; reports complete: false when the budget runs out", {
        value: integer("Positive value"), maxDivisions: budget()
    }, ({ value, maxDivisions }) => boundedFactor(value, maxDivisions));

    add("euler_phi", "Euler totient; fails if factorization does not complete within the budget", {
        value: integer("Positive value"), maxDivisions: budget()
    }, ({ value, maxDivisions }) => eulerPhi(value, maxDivisions));

    add("combinatorial", "Exact factorial n!, combinations C(n,k), or permutations P(n,k) for n <= 10000", {
        operation: z.enum(["factorial", "combinations", "permutations"]),
        n: integer("n"), k: integer("k; required for combinations and permutations").optional()
    }, ({ operation, n, k }) => combinatorial(operation, n, k));

    add("binomial_pmf", "Exact binomial probability P(X = successes) as a reduced fraction", {
        trials: z.number().int().min(0).max(1000).describe("Number of trials"),
        successes: z.number().int().min(0).max(1000).describe("Number of successes"),
        probability: exactNumber("Success probability as decimal or 'p/q' text")
    }, ({ trials, successes, probability }) => binomialPmf(trials, successes, probability));
}

function registerApproximateTools(add: ToolAdder) {
    const values = () => z.array(approximate()).min(1).max(100000);
    add("statistics_calculate", "Binary64 statistics: sum, mean, median, mode, min, max, variance, stddev, quantile, covariance, correlation", {
        operation: z.enum(["sum", "mean", "median", "mode", "min", "max", "variance", "stddev", "quantile", "covariance", "correlation"]),
        values: values().describe("Observations"),
        other: values().optional().describe("Second data set for covariance and correlation"),
        quantile: approximate("Quantile in [0, 1]").optional(),
        sample: z.boolean().default(false).describe("Use the sample (n - 1) divisor")
    }, ({ operation, values, other, quantile, sample }) => statisticsCalculate(operation, values, other, quantile, sample));

    // A fixed-length array rather than z.tuple: some model gateways reject the tuple form of
    // JSON Schema `items` ([{...}, {...}]) outright, while `minItems`/`maxItems` is accepted everywhere.
    const complex = () => z.array(approximate()).length(2).describe("[real, imaginary]");
    add("complex_calculate", "Binary64 complex arithmetic, polar parts, real powers, n-th roots (degree <= 32), exp/log/sin/cos", {
        operation: z.enum(["add", "subtract", "multiply", "divide", "magnitude", "argument", "conjugate", "power", "roots", "exp", "log", "sin", "cos"]),
        left: complex(), right: complex().optional(),
        exponent: approximate("Real exponent for power, or root degree for roots").optional()
    }, ({ operation, left, right, exponent }) => complexCalculate(operation, left as [number, number], right as [number, number] | undefined, exponent));

    const vector = () => z.array(approximate()).min(1).max(32);
    const matrix = () => z.array(vector()).min(1).max(32).describe("Rows of a matrix, at most 32x32");
    add("vector_calculate", "Binary64 dot product, 3D cross product, or Euclidean norm", {
        operation: z.enum(["dot", "cross", "norm"]), left: vector(), right: vector().optional()
    }, ({ operation, left, right }) => vectorCalculate(operation, left, right));

    add("matrix_calculate", "Binary64 matrix multiply, transpose, determinant, inverse, Frobenius norm, solve Ax = b, 2x2 eigenpairs", {
        operation: z.enum(["multiply", "transpose", "determinant", "inverse", "norm", "solve", "eigen_2x2"]),
        left: matrix(), rightMatrix: matrix().optional(), rightVector: vector().optional().describe("b for solve"),
        tolerance: z.number().finite().min(0).lt(1).default(1e-12).describe("Relative pivot threshold. Small nonzero pivots warn for determinant and reject inverse or solve")
    }, ({ operation, left, rightMatrix, rightVector, tolerance }) => matrixCalculate(operation, left, rightMatrix, rightVector, tolerance));

    add("polynomial_roots", "Roots of a linear or quadratic polynomial, including complex roots", {
        coefficients: z.array(approximate()).min(2).max(3).describe("Highest-degree coefficient first, e.g. [1, -3, 2]")
    }, ({ coefficients }) => polynomialRoots(coefficients));

    const fx = () => z.string().min(1).max(4096).describe("Number-domain expression in x, e.g. 'x ** 2 - 2'");
    add("numerical_root", "Bisection for a continuous function. Requires a zero or a small residual with a bracket within tolerance or at binary64 resolution", {
        expression: fx(), lower: approximate(), upper: approximate(),
        tolerance: z.number().finite().positive().default(1e-10), maxIterations: z.number().int().min(1).max(10000).default(100)
    }, ({ expression, lower, upper, tolerance, maxIterations }) => numericalRoot(expression, lower, upper, tolerance, maxIterations));

    add("numerical_integrate", "Simpson integral of f(x) from lower to upper with an error estimate", {
        expression: fx(), lower: approximate(), upper: approximate(),
        segments: z.number().int().min(2).max(2000).default(100).describe("Even segment count"),
        tolerance: z.number().finite().positive().default(1e-8)
    }, ({ expression, lower, upper, segments, tolerance }) => numericalIntegrate(expression, lower, upper, segments, tolerance));

    add("numerical_differentiate", "Central-difference derivative of f(x) at x with an error estimate", {
        expression: fx(), x: approximate(),
        step: z.number().finite().positive().default(1e-5), tolerance: z.number().finite().positive().default(1e-6)
    }, ({ expression, x, step, tolerance }) => numericalDifferentiate(expression, x, step, tolerance));

    add("normal_probability", "Normal distribution PDF or CDF (CDF absolute error below 7.5e-8)", {
        operation: z.enum(["pdf", "cdf"]), x: approximate(),
        mean: approximate().default(0), standardDeviation: z.number().finite().positive().default(1)
    }, ({ operation, x, mean, standardDeviation }) => normalProbability(operation, x, mean, standardDeviation));
}
