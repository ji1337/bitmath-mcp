import { byteOrderWarning, parseByteText } from "./IntegerBytes.js";
import { formatBits, formatInteger, NumericError, parseInteger, requireInRange } from "./Numeric.js";
export const TRANSFORM_LIMIT = 4096;
export const CHECKSUM_LIMIT = 65536;
function readBytes(text, limit) {
    const bytes = text === "" ? [] : parseByteText(text);
    if (bytes.length > limit)
        throw new NumericError("TOO_MANY_ELEMENTS", `At most ${limit} bytes per call`);
    return bytes;
}
export function byteTransform(text, steps) {
    const bytes = readBytes(text, TRANSFORM_LIMIT);
    if (!bytes.length)
        throw new NumericError("INVALID_BYTES", "Supply at least one byte");
    let informationLoss = false;
    for (const step of steps) {
        if (step.op === "swap") {
            const size = step.groupBytes;
            if (bytes.length % size)
                throw new NumericError("BYTE_LENGTH_MISMATCH", `Expected whole groups of ${size} bytes`);
            for (let offset = 0; offset < bytes.length; offset += size) {
                for (let i = offset, j = offset + size - 1; i < j; i++, j--) {
                    [bytes[i], bytes[j]] = [bytes[j], bytes[i]];
                }
            }
            continue;
        }
        const mask = "mask" in step ? Number(requireInRange(parseInteger(step.mask), 8, false)) : 0;
        for (let i = 0; i < bytes.length; i++) {
            const b = bytes[i];
            switch (step.op) {
                case "xor":
                    bytes[i] = b ^ mask;
                    break;
                case "and":
                    bytes[i] = b & mask;
                    break;
                case "or":
                    bytes[i] = b | mask;
                    break;
                case "not":
                    bytes[i] = b ^ 0xff;
                    break;
                case "rol":
                    bytes[i] = ((b << step.count) | (b >>> (8 - step.count))) & 0xff;
                    break;
                case "ror":
                    bytes[i] = ((b >>> step.count) | (b << (8 - step.count))) & 0xff;
                    break;
                case "reverse_bits": {
                    let reversed = 0;
                    for (let bit = 0; bit < 8; bit++)
                        reversed = (reversed << 1) | ((b >>> bit) & 1);
                    bytes[i] = reversed;
                    break;
                }
            }
            if ((step.op === "and" || step.op === "or") && bytes[i] !== b)
                informationLoss = true;
        }
    }
    return {
        kind: "bytes", exact: true, count: bytes.length, informationLoss,
        bytes: bytes.map(b => b.toString(16).padStart(2, "0")).join(" "),
        ascii: bytes.map(b => b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : ".").join(""),
        ...byteOrderWarning(text)
    };
}
function checksum(bytes, algorithm) {
    if (algorithm === "fnv1a32") {
        let hash = 0x811c9dc5;
        for (const b of bytes)
            hash = Math.imul(hash ^ b, 0x01000193);
        return hash >>> 0;
    }
    // Reflected CRC-32/ISO-HDLC and CRC-32C use the same initial and final XOR.
    const polynomial = algorithm === "crc32" ? 0xedb88320 : 0x82f63b78;
    let crc = 0xffffffff;
    for (const b of bytes) {
        crc ^= b;
        for (let i = 0; i < 8; i++)
            crc = (crc >>> 1) ^ ((crc & 1) ? polynomial : 0);
    }
    return ~crc >>> 0;
}
export function byteChecksum(text, algorithm, expected) {
    const bytes = readBytes(text, CHECKSUM_LIMIT);
    const value = BigInt(checksum(bytes, algorithm));
    const reference = expected === undefined ? undefined : requireInRange(parseInteger(expected), 32, false);
    return {
        kind: "checksum", algorithm, count: bytes.length, width: 32, exact: true,
        bits: formatBits(value, 32), value: formatInteger(value),
        ...(reference === undefined ? {} : { valid: value === reference, expected: formatBits(reference, 32) }),
        ...byteOrderWarning(text)
    };
}
