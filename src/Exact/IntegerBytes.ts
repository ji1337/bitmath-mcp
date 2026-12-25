import { formatBits, formatInteger, interpretBits, NumericError, parseInteger, rawBits, requireInRange, requireWidth } from "./Numeric.js";

export type Endianness = "little" | "big";

function requireByteWidth(width: number) {
    requireWidth(width);
    if (width % 8 !== 0) {
        throw new NumericError("INVALID_BYTE_WIDTH", "Byte conversion requires a width divisible by 8");
    }
}

function describeValue(value: bigint, width: number, signed: boolean, endianness: Endianness, bytes: number[]) {
    return {
        kind: "fixed_width_integer", width, signed, endianness,
        value: formatInteger(value), bits: formatBits(rawBits(value, width), width),
        bytes: bytes.map((byte) => byte.toString(16).padStart(2, "0")).join(" ")
    };
}

export function intToBytes(valueText: string, width: number, signed: boolean, endianness: Endianness) {
    requireByteWidth(width);
    const value = requireInRange(parseInteger(valueText), width, signed);
    let encoded = rawBits(value, width);
    const bytes: number[] = [];
    for (let index = 0; index < width / 8; index++) {
        bytes.push(Number(encoded & 0xffn));
        encoded >>= 8n;
    }
    if (endianness === "big") bytes.reverse();
    return describeValue(value, width, signed, endianness, bytes);
}

const INVALID_BYTES = "Bytes must be contiguous hex ('ff00') or separated bytes ('ff 00', 'ff,00', or IDA get_bytes '0xff 0x0')";

// Separated tokens may carry a 0x prefix and drop the leading zero, which is how IDA MCP get_bytes formats bytes.
export function parseByteText(text: string): number[] {
    if (/(?:^|,)\s*,|,\s*$/.test(text)) throw new NumericError("INVALID_BYTES", "Empty byte between or beside commas");
    const tokens = text.trim().split(/[\s,]+/).filter(Boolean);
    if (tokens.length === 0) throw new NumericError("INVALID_BYTES", INVALID_BYTES);
    if (tokens.length === 1) {
        const hex = tokens[0].replace(/^0[xX]/, "");
        if (/^[\da-fA-F]$/.test(hex)) return [Number.parseInt(hex, 16)];
        if (!/^(?:[\da-fA-F]{2})+$/.test(hex)) throw new NumericError("INVALID_BYTES", INVALID_BYTES);
        return hex.match(/.{2}/g)!.map((pair) => Number.parseInt(pair, 16));
    }
    return tokens.map((token) => {
        const match = token.match(/^(?:0[xX])?([\da-fA-F]{1,2})$/);
        if (!match) throw new NumericError("INVALID_BYTES", INVALID_BYTES);
        return Number.parseInt(match[1], 16);
    });
}

function decode(bytes: number[], width: number, signed: boolean, endianness: Endianness): bigint {
    const ordered = endianness === "little" ? [...bytes].reverse() : bytes;
    let bits = 0n;
    for (const byte of ordered) bits = (bits << 8n) | BigInt(byte);
    return interpretBits(bits, width, signed);
}

// A multi-byte 0x token looks like an integer literal, even though the parser reads bytes left to right.
export function byteOrderWarning(text: string) {
    return /^0x[\da-f]{4,}$/i.test(text.trim())
        ? { warnings: ["Read the 0x token as bytes in memory order. For an integer bit pattern, use integer_view."] }
        : {};
}

// Width defaults to the byte count, so a caller only states it to have the length checked.
export function bytesToInt(bytesText: string, width: number | undefined, signed: boolean, endianness: Endianness) {
    const bytes = parseByteText(bytesText);
    width ??= bytes.length * 8;
    requireByteWidth(width);
    if (bytes.length !== width / 8) {
        throw new NumericError("BYTE_LENGTH_MISMATCH", `Expected exactly ${width / 8} bytes, got ${bytes.length}`);
    }
    return { ...describeValue(decode(bytes, width, signed, endianness), width, signed, endianness, bytes),
        ...byteOrderWarning(bytesText) };
}

export const MAX_ARRAY_ELEMENTS = 1024;

// The input is always a raw pattern. Comparisons never truncate the supplied reference values.
export function integerView(bitsText: string, width: number, expected?: {
    signed?: string; unsigned?: string; bytes?: string; endianness?: Endianness;
}) {
    const bits = requireInRange(parseInteger(bitsText), width, false);
    const signed = interpretBits(bits, width, true);
    const checks = [];
    if (expected?.signed !== undefined) checks.push({ name: "signed", passed: signed === parseInteger(expected.signed) });
    if (expected?.unsigned !== undefined) checks.push({ name: "unsigned", passed: bits === parseInteger(expected.unsigned) });
    if (expected?.bytes !== undefined) {
        if (!expected.endianness) throw new NumericError("INVALID_ARGUMENTS", "Supply expected.endianness with expected.bytes");
        requireByteWidth(width);
        const bytes = parseByteText(expected.bytes);
        const correctLength = bytes.length === width / 8;
        checks.push({ name: "byte_length", passed: correctLength });
        if (correctLength) checks.push({ name: "bytes", passed: decode(bytes, width, false, expected.endianness) === bits });
    } else if (expected?.endianness !== undefined) {
        throw new NumericError("INVALID_ARGUMENTS", "expected.endianness requires expected.bytes");
    }
    if (expected && !checks.length) throw new NumericError("INVALID_ARGUMENTS", "Supply an expected representation to compare");
    const bytes = width % 8 === 0 ? {
        littleEndian: intToBytes(bitsText, width, false, "little").bytes,
        bigEndian: intToBytes(bitsText, width, false, "big").bytes
    } : undefined;
    return {
        kind: "bitvector", valueKind: "raw_bits", exact: true, width, bits: formatBits(bits, width),
        interpretations: { signed: signed.toString(), unsigned: bits.toString() },
        ...(expected?.bytes !== undefined ? byteOrderWarning(expected.bytes) : {}),
        ...(bytes ? { bytes } : {}),
        ...(checks.length ? { valid: checks.every(check => check.passed), checks } : {})
    };
}

// Decodes consecutive equal-width elements, e.g. a jump table or vtable read with one get_bytes call.
export function bytesToIntArray(bytesText: string, width: number, signed: boolean, endianness: Endianness) {
    requireByteWidth(width);
    const bytes = parseByteText(bytesText), size = width / 8;
    if (bytes.length % size !== 0) {
        throw new NumericError("BYTE_LENGTH_MISMATCH", `${bytes.length} bytes is not a whole number of ${size}-byte elements`);
    }
    if (bytes.length / size > MAX_ARRAY_ELEMENTS) {
        throw new NumericError("TOO_MANY_ELEMENTS", `At most ${MAX_ARRAY_ELEMENTS} elements per call`);
    }
    const values = [];
    for (let offset = 0; offset < bytes.length; offset += size) {
        values.push(formatInteger(decode(bytes.slice(offset, offset + size), width, signed, endianness)));
    }
    return { kind: "fixed_width_integer_array", width, signed, endianness, count: values.length, countKind: "element_count", values,
        ...byteOrderWarning(bytesText) };
}
