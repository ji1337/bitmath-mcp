export class NumericError extends Error {
    constructor(public readonly code: string, message: string, public readonly details: {
        step?: string; index?: number; position?: number; token?: string; operator?: string; variable?: string; missing?: string[];
    } = {}) {
        super(message);
        this.name = "NumericError";
    }
}

// Inputs are finite. log2 rounds to 1024 near MAX_VALUE, but 2 ** 1024 is infinite.
export function binaryExponent(value: number): number {
    return value === 0 ? 0 : Math.min(1023, Math.floor(Math.log2(Math.abs(value))));
}

// Use the smallest representable power of two in the final multiplication.
// Splitting earlier can round a subnormal intermediate before rounding the result.
export function scaleBinary(value: number, exponent: number): number {
    while (exponent > 1023) {
        value *= 2 ** 1023;
        exponent -= 1023;
    }
    while (exponent < UNIT_EXPONENT) {
        value *= 2 ** -1022;
        exponent += 1022;
    }
    return value * 2 ** exponent;
}

// Approximate tools: any finite binary64 is acceptable because results already carry exact: false.
export function requireFinite(value: number, context = "Result"): number {
    if (!Number.isFinite(value)) throw new NumericError("NON_FINITE", `${context} is not finite`);
    return value;
}

// Legacy tools: also reject integers above 2^53, where binary64 can no longer represent every integer.
export function requireSafeBinary64(value: number, context = "Result"): number {
    if (!Number.isFinite(value)) throw new NumericError("NON_FINITE", `${context} is not finite`);
    if (Number.isInteger(value) && !Number.isSafeInteger(value)) throw new NumericError("PRECISION_LOSS", `${context} is an unsafe binary64 integer`);
    return value;
}

export const MAX_EXACT_BITS = 8192;
export const MAX_WIDTH = 1024;
const INTEGER_TEXT = /^[+-]?(?:0[xX][\da-fA-F](?:_?[\da-fA-F])*|0[bB][01](?:_?[01])*|0[oO][0-7](?:_?[0-7])*|\d(?:_?\d)*)$/;

export function bitLength(value: bigint): number {
    const magnitude = value < 0n ? -value : value;
    return magnitude === 0n ? 0 : magnitude.toString(2).length;
}

// Every finite binary64 is an integer multiple of 2^-1074. Keep products in
// these units when their individual magnitudes can overflow before cancellation.
export const UNIT_EXPONENT = -1074;
export function binaryUnits(value: number): bigint {
    const view = new DataView(new ArrayBuffer(8));
    view.setFloat64(0, Math.abs(value));
    const bits = view.getBigUint64(0);
    const exponent = bits >> 52n;
    const fraction = bits & ((1n << 52n) - 1n);
    const units = exponent === 0n ? fraction : ((1n << 52n) | fraction) << (exponent - 1n);
    return value < 0 ? -units : units;
}

// Round to the binary64 significand (or the subnormal grid) before converting
// the integer. This also handles totals too large for a direct Number cast.
export function scaledInteger(value: bigint, exponent: number): number {
    if (value === 0n) return 0;
    const magnitude = value < 0n ? -value : value;
    const shift = Math.max(0, bitLength(magnitude) - 53, UNIT_EXPONENT - exponent);
    let high = magnitude >> BigInt(shift);
    if (shift > 0) {
        const remainder = magnitude - (high << BigInt(shift));
        const half = 1n << BigInt(shift - 1);
        if (remainder > half || (remainder === half && (high & 1n))) high++;
    }
    return scaleBinary(Number(value < 0n ? -high : high), exponent + shift);
}

// |value| < 2^8192 is equivalent to bitLength(value) <= 8192 without building a binary string.
const EXACT_LIMIT = 1n << BigInt(MAX_EXACT_BITS);
function exceedsExactBits(value: bigint): boolean {
    return (value < 0n ? -value : value) >= EXACT_LIMIT;
}

export function requireResultSize(value: bigint): bigint {
    if (exceedsExactBits(value)) {
        throw new NumericError("RESULT_TOO_LARGE", `Result exceeds ${MAX_EXACT_BITS} bits`);
    }
    return value;
}

export function gcd(left: bigint, right: bigint): bigint {
    let a = left < 0n ? -left : left;
    let b = right < 0n ? -right : right;
    while (b !== 0n) [a, b] = [b, a % b];
    return a;
}

// Wrapping bounds each product independently of the exponent's numeric value.
export function power(base: bigint, exponent: bigint, wrap?: (value: bigint) => bigint): bigint {
    if (exponent < 0n) throw new NumericError("INVALID_EXPONENT", "Exponent must be nonnegative");
    if (!wrap && exponent > BigInt(MAX_EXACT_BITS)) {
        throw new NumericError("INVALID_EXPONENT", `Exponent must be from 0 to ${MAX_EXACT_BITS}`);
    }
    const fit = wrap ?? requireResultSize;
    let result = 1n, factor = base, remaining = exponent;
    while (remaining > 0n) {
        if (remaining & 1n) result = fit(result * factor);
        remaining >>= 1n;
        if (remaining > 0n) factor = fit(factor * factor);
    }
    return result;
}

export function integerPreview(text: string) {
    return text.length <= 64 ? text : `${text.slice(0, 64)}… (${text.length} characters)`;
}

export function parseInteger(text: string): bigint {
    // A signed binary literal can separate every pair of digits.
    if (text.length > 2 * MAX_EXACT_BITS + 2) {
        throw new NumericError("INTEGER_TOO_LARGE", `Input exceeds ${MAX_EXACT_BITS} bits`);
    }
    const trimmed = text.trim();
    if (!INTEGER_TEXT.test(trimmed)) {
        throw new NumericError("INVALID_INTEGER", `Invalid integer: ${integerPreview(text)}`);
    }
    const negative = trimmed.startsWith("-");
    const magnitude = BigInt(trimmed.replace(/^[+-]/, "").replaceAll("_", ""));
    const value = negative ? -magnitude : magnitude;
    if (exceedsExactBits(value)) {
        throw new NumericError("INTEGER_TOO_LARGE", `Input exceeds ${MAX_EXACT_BITS} bits`);
    }
    return value;
}

export function formatInteger(value: bigint): { decimal: string; hexadecimal: string } {
    const sign = value < 0n ? "-" : "";
    const magnitude = value < 0n ? -value : value;
    return { decimal: value.toString(10), hexadecimal: `${sign}0x${magnitude.toString(16)}` };
}

export function requireWidth(width: number): void {
    if (!Number.isInteger(width) || width < 1 || width > MAX_WIDTH) {
        throw new NumericError("INVALID_WIDTH", `Width must be an integer from 1 to ${MAX_WIDTH} bits`);
    }
}

export function modulus(width: number): bigint {
    requireWidth(width);
    return 1n << BigInt(width);
}

export function bounds(width: number, signed: boolean): { min: bigint; max: bigint } {
    const limit = modulus(width);
    return signed
        ? { min: -(limit >> 1n), max: (limit >> 1n) - 1n }
        : { min: 0n, max: limit - 1n };
}

export function requireInRange(value: bigint, width: number, signed: boolean): bigint {
    const { min, max } = bounds(width, signed);
    if (value < min || value > max) {
        throw new NumericError("OUT_OF_RANGE", `${value} does not fit ${signed ? "signed" : "unsigned"} ${width}-bit integer`);
    }
    return value;
}

export function rawBits(value: bigint, width: number): bigint {
    const limit = modulus(width);
    return ((value % limit) + limit) % limit;
}

// Report discarded one bits separately from arithmetic overflow. Rotations discard nothing.
export function shiftDiscards(bits: bigint, count: bigint, direction: "left" | "right", width?: number): boolean {
    if (count === 0n) return false;
    if (direction === "right") return ((bits >> count) << count) !== bits;
    return width !== undefined && ((bits << count) >> BigInt(width)) !== 0n;
}

export function interpretBits(bits: bigint, width: number, signed: boolean): bigint {
    const limit = modulus(width);
    if (bits < 0n || bits >= limit) {
        throw new NumericError("OUT_OF_RANGE", `Bit pattern does not fit ${width} bits`);
    }
    return signed && bits >= (limit >> 1n) ? bits - limit : bits;
}

export function formatBits(bits: bigint, width: number): { hexadecimal: string; binary?: string } {
    requireWidth(width);
    const hexadecimal = `0x${bits.toString(16).padStart(Math.ceil(width / 4), "0")}`;
    // Binary text past 32 digits is hard to read reliably, so wider values show only hexadecimal.
    return width > 32 ? { hexadecimal } : { hexadecimal, binary: `0b${bits.toString(2).padStart(width, "0")}` };
}

export type OverflowPolicy = "error" | "wrap" | "saturate";

export function fitValue(value: bigint, width: number, signed: boolean, overflow: OverflowPolicy): { value: bigint; overflowed: boolean } {
    const { min, max } = bounds(width, signed);
    if (value >= min && value <= max) {
        return { value, overflowed: false };
    }
    if (overflow === "error") {
        throw new NumericError("OVERFLOW", `${value} does not fit ${signed ? "signed" : "unsigned"} ${width}-bit integer`);
    }
    if (overflow === "saturate") {
        return { value: value < min ? min : max, overflowed: true };
    }
    return { value: interpretBits(rawBits(value, width), width, signed), overflowed: true };
}
