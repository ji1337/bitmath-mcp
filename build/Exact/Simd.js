import { fitValue, formatBits, interpretBits, NumericError, parseInteger, rawBits, requireInRange } from "./Numeric.js";
export function simdLanes({ operation, width, laneWidth, signed, left, right, overflow }) {
    const count = width / laneWidth;
    const unary = operation === "split" || operation === "pack";
    if (operation === "split" && Array.isArray(left))
        throw new NumericError("INVALID_ARGUMENTS", "Split requires raw register bits");
    if (operation === "pack" && !Array.isArray(left))
        throw new NumericError("INVALID_ARGUMENTS", "Pack requires lane values");
    if (unary !== (right === undefined))
        throw new NumericError("INVALID_ARGUMENTS", unary ? "Unexpected right operand" : "Missing right operand");
    const arithmetic = operation === "add" || operation === "subtract" || operation === "multiply";
    if (!arithmetic && overflow !== undefined)
        throw new NumericError("INVALID_ARGUMENTS", "Only arithmetic operations accept overflow");
    const policy = overflow ?? "error";
    const shift = BigInt(laneWidth), mask = (1n << shift) - 1n;
    function unpack(input) {
        if (Array.isArray(input)) {
            if (input.length !== count)
                throw new NumericError("INVALID_ARGUMENTS", `Expected exactly ${count} lane values`);
            return input.map((text, index) => {
                try {
                    return requireInRange(parseInteger(text), laneWidth, signed);
                }
                catch (error) {
                    if (error instanceof NumericError)
                        throw new NumericError(error.code, error.message, { index });
                    throw error;
                }
            });
        }
        const bits = requireInRange(parseInteger(input), width, false);
        return Array.from({ length: count }, (_, i) => interpretBits((bits >> (BigInt(i) * shift)) & mask, laneWidth, signed));
    }
    const a = unpack(left);
    const b = right === undefined ? undefined : unpack(right);
    const overflowIndices = [];
    let packed = 0n;
    const lanes = a.map((x, index) => {
        const y = b?.[index] ?? 0n;
        let result = x;
        switch (operation) {
            case "add":
                result = x + y;
                break;
            case "subtract":
                result = x - y;
                break;
            case "multiply":
                result = x * y;
                break;
            case "min":
                result = x < y ? x : y;
                break;
            case "max":
                result = x > y ? x : y;
                break;
        }
        try {
            const { value, overflowed } = fitValue(result, laneWidth, signed, policy);
            if (overflowed)
                overflowIndices.push(index);
            const bits = rawBits(value, laneWidth);
            packed |= bits << (BigInt(index) * shift);
            return { index, value: String(value), bits: formatBits(bits, laneWidth).hexadecimal,
                ...(overflowed ? { unbounded: String(result) } : {}) };
        }
        catch (error) {
            if (error instanceof NumericError)
                throw new NumericError(error.code, error.message, { index });
            throw error;
        }
    });
    return { kind: "simd", operation, width, laneWidth, signed, count, laneOrder: "least_significant_first",
        bits: formatBits(packed, width), lanes, exact: true, ...(arithmetic ? { overflow: policy } : {}),
        overflowed: overflowIndices.length > 0, overflowIndices, informationLoss: overflowIndices.length > 0 };
}
