import {
    fitValue, formatBits, formatInteger, gcd, interpretBits, modulus,
    NumericError, parseInteger, power, rawBits, requireInRange, requireResultSize,
    requireWidth, shiftDiscards, type OverflowPolicy
} from "./Numeric.js";

export type IntegerOperation = "add" | "subtract" | "multiply" | "divide_exact" | "divmod" | "modulo" | "power" | "gcd";
export type FixedOperation = "add" | "subtract" | "multiply";
export type CastMode = "value" | "reinterpret" | "sign_extend" | "zero_extend";
export type BitOperation = "and" | "or" | "xor" | "not" | "shift_left" | "shift_right" | "arithmetic_shift_right" | "rotate_left" | "rotate_right" | "extract" | "insert" | "set" | "clear" | "toggle" | "test" | "popcount" | "leading_zeros" | "trailing_zeros" | "bit_length" | "parity" | "byte_swap";

export function integerCalculate(operation: IntegerOperation, leftText: string, rightText: string) {
    const left = parseInteger(leftText);
    const right = parseInteger(rightText);
    if (["divide_exact", "divmod", "modulo"].includes(operation) && right === 0n) {
        throw new NumericError("DIVIDE_BY_ZERO", "Divisor must not be zero");
    }
    if (operation === "divmod") {
        return { kind: "bigint", operation, quotient: formatInteger(left / right), remainder: formatInteger(left % right) };
    }
    let value: bigint;
    switch (operation) {
        case "add": value = left + right; break;
        case "subtract": value = left - right; break;
        case "multiply": value = left * right; break;
        case "divide_exact":
            if (left % right !== 0n) throw new NumericError("NON_INTEGRAL_QUOTIENT", "Division has a nonzero remainder; use divmod");
            value = left / right;
            break;
        case "modulo": value = left % right; break;
        case "gcd": value = gcd(left, right); break;
        case "power": value = power(left, right); break;
    }
    return { kind: "bigint", operation, value: formatInteger(requireResultSize(value)) };
}

function fixedResult(value: bigint, width: number, signed: boolean, overflowed: boolean) {
    return {
        kind: "fixed_width_integer", width, signed, overflowed,
        value: formatInteger(value), bits: formatBits(rawBits(value, width), width)
    };
}

export function fixedWidthCalculate(operation: FixedOperation, leftText: string, rightText: string, width: number, signed: boolean, overflow: OverflowPolicy) {
    const left = requireInRange(parseInteger(leftText), width, signed);
    const right = requireInRange(parseInteger(rightText), width, signed);
    const result = operation === "add" ? left + right : operation === "subtract" ? left - right : left * right;
    const fitted = fitValue(result, width, signed, overflow);
    return { operation, ...fixedResult(fitted.value, width, signed, fitted.overflowed),
        ...(fitted.overflowed ? { informationLoss: true, overflow } : {}) };
}

export function fixedWidthConvert(
    valueText: string, sourceWidth: number, sourceSigned: boolean,
    targetWidth: number, targetSigned: boolean, mode: CastMode, overflow: OverflowPolicy
) {
    const source = requireInRange(parseInteger(valueText), sourceWidth, sourceSigned);
    requireWidth(targetWidth);
    if (mode !== "value" && overflow !== "error") {
        throw new NumericError("INVALID_ARGUMENTS", "Only value casts support wrap or saturate");
    }
    const sourceBits = rawBits(source, sourceWidth);
    if (mode === "reinterpret") {
        if (targetWidth !== sourceWidth) throw new NumericError("INVALID_CAST", "Reinterpretation requires identical widths");
        return { mode, ...fixedResult(interpretBits(sourceBits, targetWidth, targetSigned), targetWidth, targetSigned, false) };
    }
    if (mode === "sign_extend" || mode === "zero_extend") {
        if (targetWidth <= sourceWidth) throw new NumericError("INVALID_CAST", "Extension requires a larger target width");
        if (mode === "sign_extend" && (!sourceSigned || !targetSigned)) {
            throw new NumericError("INVALID_CAST", "Sign extension requires signed source and target");
        }
        if (mode === "zero_extend" && targetSigned) {
            throw new NumericError("INVALID_CAST", "Zero extension requires an unsigned target");
        }
        const extended = mode === "sign_extend" ? source : sourceBits;
        return { mode, ...fixedResult(extended, targetWidth, targetSigned, false) };
    }
    const fitted = fitValue(source, targetWidth, targetSigned, overflow);
    return { mode, ...fixedResult(fitted.value, targetWidth, targetSigned, fitted.overflowed),
        ...(fitted.overflowed ? { informationLoss: true, overflow } : {}) };
}

function bitvectorResult(value: bigint, width: number) {
    return { kind: "bitvector", width, value: formatInteger(value), bits: formatBits(value, width) };
}

export function bitvectorCalculate(
    operation: BitOperation, valueText: string, width: number,
    otherText?: string, count?: number, start?: number, length?: number
) {
    requireWidth(width);
    const value = requireInRange(parseInteger(valueText), width, false);
    const mask = modulus(width) - 1n;
    const slice = operation === "extract" || operation === "insert";
    if (otherText !== undefined && !["and", "or", "xor", "insert"].includes(operation)) {
        throw new NumericError("INVALID_ARGUMENTS", `${operation} does not take other`);
    }
    if (count !== undefined && !["shift_left", "shift_right", "arithmetic_shift_right", "rotate_left", "rotate_right"].includes(operation)) {
        throw new NumericError("INVALID_ARGUMENTS", `${operation} does not take count`);
    }
    if (start !== undefined && !slice && !["set", "clear", "toggle", "test"].includes(operation)) {
        throw new NumericError("INVALID_ARGUMENTS", `${operation} does not take start`);
    }
    if (length !== undefined && !slice) throw new NumericError("INVALID_ARGUMENTS", `${operation} does not take length`);
    let result: bigint;
    if (operation === "and" || operation === "or" || operation === "xor") {
        if (otherText === undefined) throw new NumericError("MISSING_OPERAND", "Other bitvector is required");
        const other = requireInRange(parseInteger(otherText), width, false);
        result = operation === "and" ? value & other : operation === "or" ? value | other : value ^ other;
    } else if (operation === "not") {
        result = mask ^ value;
    } else if (operation === "byte_swap") {
        if (width % 8 !== 0) throw new NumericError("INVALID_BYTE_WIDTH", "Byte swap requires a width divisible by 8");
        result = 0n;
        for (let rest = value, index = 0; index < width / 8; index++, rest >>= 8n) result = (result << 8n) | (rest & 0xffn);
    } else if (operation === "extract" || operation === "insert") {
        if (start === undefined || length === undefined || !Number.isInteger(start) || !Number.isInteger(length) || start < 0 || length < 1 || start + length > width) {
            throw new NumericError("INVALID_SLICE", "Slice needs a valid zero-based start and positive length within width");
        }
        if (operation === "extract") {
            result = (value >> BigInt(start)) & (modulus(length) - 1n);
            return { operation, ...bitvectorResult(result, length), sourceWidth: width, start };
        }
        if (otherText === undefined) throw new NumericError("MISSING_OPERAND", "Inserted bit pattern is required");
        const other = requireInRange(parseInteger(otherText), length, false);
        const sliceMask = (modulus(length) - 1n) << BigInt(start);
        result = (value & ~sliceMask) | (other << BigInt(start));
    } else if (["set", "clear", "toggle", "test"].includes(operation)) {
        if (start === undefined || !Number.isInteger(start) || start < 0 || start >= width) {
            throw new NumericError("INVALID_BIT_INDEX", "Bit index must be zero-based and within width");
        }
        const bit = 1n << BigInt(start);
        if (operation === "test") return { operation, kind: "boolean", width, bitIndex: start, inputKinds: { start: "bit_index" }, value: (value & bit) !== 0n };
        result = operation === "set" ? value | bit : operation === "clear" ? value & ~bit : value ^ bit;
    } else if (["popcount", "leading_zeros", "trailing_zeros", "bit_length", "parity"].includes(operation)) {
        const binary = value.toString(2);
        const count = operation === "popcount" ? [...binary].filter((bit) => bit === "1").length
            : operation === "leading_zeros" ? width - (value === 0n ? 0 : binary.length)
            : operation === "trailing_zeros" ? value === 0n ? width : binary.match(/0*$/)![0].length
            : operation === "bit_length" ? value === 0n ? 0 : binary.length
            : [...binary].filter((bit) => bit === "1").length % 2;
        return { operation, kind: "bigint", sourceWidth: width, value: formatInteger(BigInt(count)) };
    } else {
        if (count === undefined || !Number.isInteger(count) || count < 0 || count > 8192) {
            throw new NumericError("INVALID_SHIFT", "Count must be an integer from 0 to 8192");
        }
        const shift = BigInt(count);
        const rotation = BigInt(count % width);
        switch (operation) {
            case "shift_left": result = (value << shift) & mask; break;
            case "shift_right": result = value >> shift; break;
            case "arithmetic_shift_right": result = rawBits(interpretBits(value, width, true) >> shift, width); break;
            case "rotate_left": result = ((value << rotation) | (value >> (BigInt(width) - rotation))) & mask; break;
            case "rotate_right": result = ((value >> rotation) | (value << (BigInt(width) - rotation))) & mask; break;
            default: throw new NumericError("INVALID_OPERATION", "Unsupported bitvector operation");
        }
        if (operation === "shift_left" || operation === "shift_right" || operation === "arithmetic_shift_right") {
            const lost = shiftDiscards(value, shift, operation === "shift_left" ? "left" : "right", width);
            return { operation, ...bitvectorResult(result, width), bitsDiscarded: lost, informationLoss: lost };
        }
    }
    return { operation, ...bitvectorResult(result, width) };
}

export function bitvectorMask(width: number, start: number, length: number) {
    requireWidth(width);
    if (!Number.isInteger(start) || !Number.isInteger(length) || start < 0 || length < 1 || start + length > width) {
        throw new NumericError("INVALID_SLICE", "Mask needs a valid zero-based start and positive length within width");
    }
    const value = (modulus(length) - 1n) << BigInt(start);
    return { operation: "mask", valueKind: "bit_mask", start, length, ...bitvectorResult(value, width) };
}

export function fixedWidthShift(valueText: string, width: number, signed: boolean, count: number, mode: "logical_right" | "arithmetic_right") {
    const value = requireInRange(parseInteger(valueText), width, signed);
    if (mode === "arithmetic_right" && !signed) throw new NumericError("INVALID_SIGNEDNESS", "Arithmetic right shift requires a signed fixed-width integer");
    if (!Number.isInteger(count) || count < 0 || count > 8192) {
        throw new NumericError("INVALID_SHIFT", "Count must be an integer from 0 to 8192");
    }
    const bits = rawBits(value, width);
    const shifted = mode === "arithmetic_right"
        ? rawBits(interpretBits(bits, width, true) >> BigInt(count), width)
        : bits >> BigInt(count);
    const lost = shiftDiscards(bits, BigInt(count), "right");
    return { operation: mode, ...fixedResult(interpretBits(shifted, width, signed), width, signed, false),
        bitsDiscarded: lost, informationLoss: lost };
}
