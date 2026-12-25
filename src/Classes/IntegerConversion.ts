import { integerPreview, parseInteger, NumericError } from "../Exact/Numeric.js";

export type NumberConversion = string | { text: string; size?: number };

export type ConvertedNumber = {
    decimal: string;
    hexadecimal: string;
    bytes: string;
    ascii: string | null;
    binary: string;
};

export type IntConvertResult = {
    input: string;
    result: ConvertedNumber | null;
    error: string | null;
};

const MAX_BYTES = 1024;
export class IntegerConversion {
    static convert(inputs: NumberConversion | NumberConversion[]): IntConvertResult[] {
        const requests = Array.isArray(inputs) ? inputs : [inputs];
        return requests.map((request) => this.convertOne(request));
    }

    private static convertOne(request: NumberConversion): IntConvertResult {
        const text = typeof request === "string" ? request : request.text;
        let value: bigint;
        try {
            value = parseInteger(text);
        } catch (cause) {
            const input = integerPreview(text);
            const message = cause instanceof NumericError && cause.code === "INTEGER_TOO_LARGE"
                ? cause.message
                : `Invalid number: ${input}`;
            return { input, result: null, error: message };
        }
        const requestedSize = typeof request === "string" ? undefined : request.size;
        if (requestedSize !== undefined && (!Number.isInteger(requestedSize) || requestedSize < 1 || requestedSize > MAX_BYTES)) {
            return { input: text, result: null, error: `Size must be between 1 and ${MAX_BYTES} bytes` };
        }

        let size = requestedSize ?? 1;
        while (requestedSize === undefined && size <= MAX_BYTES &&
            (value < 0n ? value < -(1n << BigInt(size * 8 - 1)) : value >= (1n << BigInt(size * 8)))) {
            size++;
        }

        const bits = BigInt(size * 8);
        if (size > MAX_BYTES || value < -(1n << (bits - 1n)) || value >= (1n << bits)) {
            const input = integerPreview(text);
            const error = size > MAX_BYTES
                ? `Number ${input} exceeds the ${MAX_BYTES}-byte limit`
                : `Number ${input} is too big for ${size} bytes`;
            return { input, result: null, error };
        }

        let encoded = value < 0n ? (1n << bits) + value : value;
        const bytes: number[] = [];
        for (let i = 0; i < size; i++) {
            bytes.push(Number(encoded & 0xffn));
            encoded >>= 8n;
        }

        let asciiLength = bytes.length;
        while (asciiLength > 0 && bytes[asciiLength - 1] === 0) {
            asciiLength--;
        }
        const asciiBytes = bytes.slice(0, asciiLength);
        const ascii = asciiBytes.every((byte) => byte >= 32 && byte <= 126)
            ? String.fromCharCode(...asciiBytes)
            : null;
        const prefix = value < 0n ? "-" : "";
        const absolute = value < 0n ? -value : value;

        return {
            input: text,
            result: {
                decimal: value.toString(10),
                hexadecimal: `${prefix}0x${absolute.toString(16)}`,
                bytes: bytes.map((byte) => byte.toString(16).padStart(2, "0")).join(" "),
                ascii,
                binary: `${prefix}0b${absolute.toString(2)}`
            },
            error: null
        };
    }
}
