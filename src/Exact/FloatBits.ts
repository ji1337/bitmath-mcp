import { bitLength, formatBits, NumericError, parseInteger, requireInRange } from "./Numeric.js";
import { bytesToIntArray, type Endianness } from "./IntegerBytes.js";

export type FloatFormat = "f16" | "bf16" | "f32" | "f64";
type Layout = { exponentBits: number; fractionBits: number };
const LAYOUTS: Record<FloatFormat, Layout> = {
    f16: { exponentBits: 5, fractionBits: 10 },
    bf16: { exponentBits: 8, fractionBits: 7 },
    f32: { exponentBits: 8, fractionBits: 23 },
    f64: { exponentBits: 11, fractionBits: 52 }
};
const DECIMAL_TEXT = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/;
const MAX_TEXT = 1100;

type Parsed =
    | { negative: boolean; special: "nan" | "infinity" }
    | { negative: boolean; special?: undefined; numerator: bigint; denominator: bigint; tiny?: boolean; huge?: boolean };

function parseDecimal(text: string): Parsed {
    const trimmed = text.trim().toLowerCase();
    if (trimmed.length > MAX_TEXT) throw new NumericError("INVALID_FLOAT", `Float text exceeds ${MAX_TEXT} characters`);
    const special = trimmed.match(/^([+-]?)(nan|inf|infinity)$/);
    if (special) return { negative: special[1] === "-", special: special[2] === "nan" ? "nan" : "infinity" };
    const match = trimmed.match(DECIMAL_TEXT);
    if (!match || match[2] + (match[3] ?? "") === "") {
        throw new NumericError("INVALID_FLOAT", "Expected decimal text such as '0.1', '-0', '1e-7', 'inf', or 'nan'");
    }
    const negative = match[1] === "-", digits = BigInt(match[2] + (match[3] ?? ""));
    const exponent = Number(match[4] ?? "0") - (match[3]?.length ?? 0);
    if (digits === 0n) return { negative, numerator: 0n, denominator: 1n };
    // digits < 10^1100, so these exponents lie far outside every supported format's range.
    if (exponent > 1500) return { negative, numerator: 1n, denominator: 1n, huge: true };
    if (exponent < -2700) return { negative, numerator: 0n, denominator: 1n, tiny: true };
    return exponent >= 0
        ? { negative, numerator: digits * 10n ** BigInt(exponent), denominator: 1n }
        : { negative, numerator: digits, denominator: 10n ** BigInt(-exponent) };
}

// Round a positive rational to the nearest representable value, ties to even, as IEEE 754 requires.
function encodeMagnitude(numerator: bigint, denominator: bigint, { exponentBits, fractionBits }: Layout) {
    if (numerator === 0n) return { field: 0n, fraction: 0n, rounded: false };
    const bias = 2 ** (exponentBits - 1) - 1, minExponent = 1 - bias, maxField = (1n << BigInt(exponentBits)) - 1n;
    let exponent = bitLength(numerator) - bitLength(denominator);
    if (exponent >= 0 ? numerator < denominator << BigInt(exponent) : numerator << BigInt(-exponent) < denominator) exponent--;
    const subnormal = exponent < minExponent;
    const scale = (subnormal ? minExponent : exponent) - fractionBits;
    const n = scale < 0 ? numerator << BigInt(-scale) : numerator, d = scale > 0 ? denominator << BigInt(scale) : denominator;
    let significand = n / d;
    const remainder = n % d;
    if (remainder * 2n > d || (remainder * 2n === d && (significand & 1n) === 1n)) significand++;
    // Rounding can carry into the next binade, including from the largest subnormal to the smallest normal.
    const implicit = 1n << BigInt(fractionBits);
    let field = subnormal ? 0n : BigInt(exponent + bias);
    if (subnormal) {
        if (significand === implicit) field = 1n;
    } else if (significand === implicit << 1n) {
        significand >>= 1n;
        field++;
    }
    if (field >= maxField) return undefined;
    return { field, fraction: significand & (implicit - 1n), rounded: remainder !== 0n };
}

// The denominator must be positive. Rounding can produce a signed zero or infinity.
export function rationalToBinary64(numerator: bigint, denominator: bigint): number {
    const negative = numerator < 0n;
    const encoded = encodeMagnitude(negative ? -numerator : numerator, denominator, LAYOUTS.f64);
    if (encoded === undefined) return negative ? -Infinity : Infinity;
    const sign = negative ? 1n << 63n : 0n;
    const view = new DataView(new ArrayBuffer(8));
    view.setBigUint64(0, sign | (encoded.field << 52n) | encoded.fraction);
    return view.getFloat64(0);
}

function describe(format: FloatFormat, negative: boolean, field: bigint, fraction: bigint) {
    const { exponentBits, fractionBits } = LAYOUTS[format];
    const bias = 2 ** (exponentBits - 1) - 1, maxField = (1n << BigInt(exponentBits)) - 1n, total = 1 + exponentBits + fractionBits;
    const bits = (negative ? 1n << BigInt(total - 1) : 0n) | (field << BigInt(fractionBits)) | fraction;
    const sign = negative ? "-" : "";
    const fields = { sign: negative ? 1 : 0, exponentField: Number(field), fraction: `0x${fraction.toString(16)}` };
    if (field === maxField) {
        const nan = fraction !== 0n;
        const quietBit = 1n << BigInt(fractionBits - 1);
        const quiet = (fraction & quietBit) !== 0n;
        return { kind: "float", format, class: nan ? "nan" : "infinity", decimal: nan ? "NaN" : `${sign}Infinity`, ...fields, exponent: null,
            ...(nan ? { quiet, nanKind: quiet ? "quiet" : "signaling", payloadWidth: fractionBits - 1,
                payload: formatBits(fraction & (quietBit - 1n), fractionBits - 1) } : {}), bits: formatBits(bits, total) };
    }
    const exponent = field === 0n ? 1 - bias : Number(field) - bias;
    // Every supported format's values are exactly representable as binary64, so this product is exact.
    const magnitude = Number(field === 0n ? fraction : fraction | (1n << BigInt(fractionBits))) * 2 ** (exponent - fractionBits);
    return { kind: "float", format, class: field === 0n ? (fraction === 0n ? "zero" : "subnormal") : "normal",
        ...(field === 0n && fraction === 0n ? { negativeZero: negative } : {}),
        decimal: sign + roundTripDecimal(format, magnitude, field, fraction), ...fields, exponent, bits: formatBits(bits, total) };
}

// Use the fewest significant digits that round to the same bits.
function roundTripDecimal(format: FloatFormat, magnitude: number, field: bigint, fraction: bigint): string {
    if (format === "f64" || magnitude === 0) return String(magnitude);
    function encode(text: string) {
        const parsed = parseDecimal(text);
        return parsed.special === undefined ? encodeMagnitude(parsed.numerator, parsed.denominator, LAYOUTS[format]) : undefined;
    }
    for (let digits = 1; digits <= 17; digits++) {
        let text = magnitude.toPrecision(digits);
        let encoded = encode(text);
        // At a normal power of two, the upper rounding interval can be twice as wide.
        if (field > 1n && fraction === 0n && encoded && encoded.field < field) {
            const [mantissa, exponent] = magnitude.toExponential(digits - 1).split("e");
            const next = BigInt(mantissa.replace(".", "")) + 1n;
            text = Number(`${next}e${Number(exponent) - digits + 1}`).toPrecision(digits);
            encoded = encode(text);
        }
        if (encoded?.field === field && encoded.fraction === fraction) {
            const [mantissa, exponent] = text.split("e");
            const trimmed = mantissa.includes(".") ? mantissa.replace(/\.?0+$/, "") : mantissa;
            return exponent === undefined ? trimmed : `${trimmed}e${exponent}`;
        }
    }
    return String(magnitude);
}

export function floatEncode(format: FloatFormat, valueText: string) {
    const layout = LAYOUTS[format], maxField = (1n << BigInt(layout.exponentBits)) - 1n;
    const parsed = parseDecimal(valueText);
    if (parsed.special !== undefined) {
        // NaN encodes as the canonical quiet NaN.
        const fraction = parsed.special === "nan" ? 1n << BigInt(layout.fractionBits - 1) : 0n;
        return { operation: "encode", input: valueText, rounded: false, ...describe(format, parsed.negative, maxField, fraction) };
    }
    const encoded = parsed.huge ? undefined : encodeMagnitude(parsed.numerator, parsed.denominator, layout);
    if (encoded === undefined) throw new NumericError("OVERFLOW", `Value exceeds the largest finite ${format}; pass 'inf' to encode infinity`);
    const rounded = encoded.rounded || parsed.tiny === true;
    return { operation: "encode", input: valueText, rounded, ...describe(format, parsed.negative, encoded.field, encoded.fraction),
        ...(rounded ? { informationLoss: true, warnings: [encoded.field === 0n && encoded.fraction === 0n ? `Underflowed to zero in ${format}` : `Rounded to nearest ${format} (ties to even)`] } : {}) };
}

export function floatDecode(format: FloatFormat, bitsText: string) {
    const { exponentBits, fractionBits } = LAYOUTS[format], total = 1 + exponentBits + fractionBits;
    const bits = requireInRange(parseInteger(bitsText), total, false);
    const field = (bits >> BigInt(fractionBits)) & ((1n << BigInt(exponentBits)) - 1n);
    return { operation: "decode", ...describe(format, bits >> BigInt(total - 1) === 1n, field, bits & ((1n << BigInt(fractionBits)) - 1n)) };
}

export const MAX_FLOAT_ELEMENTS = 256;

// IEEE sign-magnitude order becomes a contiguous integer rank when both zeros
// share rank 0. Work on the source bits, including when the format is binary64.
export function floatUlp(format: FloatFormat, bitsText: string, otherBits?: string, maxUlps?: string) {
    const { exponentBits, fractionBits } = LAYOUTS[format];
    const width = 1 + exponentBits + fractionBits;
    const sign = 1n << BigInt(width - 1);
    const infinity = ((1n << BigInt(exponentBits)) - 1n) << BigInt(fractionBits);
    function position(text: string) {
        const bits = requireInRange(parseInteger(text), width, false);
        const magnitude = bits & (sign - 1n);
        if (magnitude > infinity) throw new NumericError("UNORDERED_NAN", "NaN has no numeric neighbors or ULP distance");
        return { bits, rank: bits & sign ? -magnitude : magnitude };
    }
    const current = position(bitsText);
    function neighbor(rank: bigint) {
        // Approaching zero from below produces -0. Infinities clamp outwards.
        const negative = rank < 0n || (rank === 0n && current.rank < 0n);
        const pattern = negative ? sign | -rank : rank;
        const { bits, decimal } = floatDecode(format, String(pattern));
        return { bits: bits.hexadecimal, decimal };
    }
    const result = {
        kind: "float_ulp", format, exact: true, bits: formatBits(current.bits, width),
        nextDown: neighbor(current.rank === -infinity ? -infinity : current.rank - 1n),
        nextUp: neighbor(current.rank === infinity ? infinity : current.rank + 1n)
    };
    if (otherBits === undefined) {
        if (maxUlps !== undefined) throw new NumericError("MISSING_FACTS", "maxUlps requires otherBits");
        return result;
    }
    const other = position(otherBits);
    const distance = current.rank > other.rank ? current.rank - other.rank : other.rank - current.rank;
    const limit = maxUlps === undefined ? undefined : parseInteger(maxUlps);
    if (limit !== undefined && limit < 0n) throw new NumericError("OUT_OF_RANGE", "maxUlps must be nonnegative");
    return { ...result, otherBits: formatBits(other.bits, width), sameBits: current.bits === other.bits,
        distance: distance.toString(), ...(limit === undefined ? {} : { maxUlps: limit.toString(), valid: distance <= limit }) };
}

export function floatScan(format: FloatFormat, bytes: string, endianness: Endianness, includeNormal = false) {
    const { exponentBits, fractionBits } = LAYOUTS[format];
    const width = 1 + exponentBits + fractionBits;
    const array = bytesToIntArray(bytes, width, false, endianness);
    if (array.count > MAX_FLOAT_ELEMENTS) throw new NumericError("TOO_MANY_ELEMENTS", `At most ${MAX_FLOAT_ELEMENTS} floats per call`);
    const counts = { normal: 0, subnormal: 0, zero: 0, infinity: 0, nan: 0 };
    const entries = [];
    for (const [index, word] of array.values.entries()) {
        const value = floatDecode(format, word.hexadecimal);
        counts[value.class as keyof typeof counts]++;
        if (!includeNormal && value.class === "normal") continue;
        const { bits, sign, decimal, class: classification } = value;
        entries.push({ index, byteOffset: index * (width / 8), bits: bits.hexadecimal, sign, class: classification, decimal,
            ...("nanKind" in value && value.payload ? { nanKind: value.nanKind, payload: value.payload.hexadecimal, payloadWidth: value.payloadWidth } : {}),
            ...("negativeZero" in value && value.class === "zero" ? { negativeZero: value.negativeZero } : {}) });
    }
    return { kind: "float_scan", format, width, endianness, count: array.count, counts, includeNormal, entries,
        ...(array.warnings ? { warnings: array.warnings } : {}) };
}
