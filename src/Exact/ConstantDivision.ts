import { bounds, formatBits, formatInteger, interpretBits, NumericError, parseInteger, requireInRange } from "./Numeric.js";

type Pattern = "unsigned_mulhi" | "unsigned_add" | "signed_mulhi" | "signed_add";

// Let h be the high word of x * magic. The unsigned add form averages x and h
// before shifting. The signed add form adds x to h to compensate for a negative
// multiplier. Both signed forms add 1 for negative dividends after shifting.
export function constantDivision(magicText: string, width: number, shift: number, pattern: Pattern) {
    const bits = requireInRange(parseInteger(magicText), width, false);
    if (shift < 0 || shift >= width) throw new NumericError("INVALID_SHIFT", "Post-shift must be less than the word width");
    const signed = pattern === "signed_mulhi" || pattern === "signed_add";
    const magic = interpretBits(bits, width, signed);
    if (signed && (magic < 0n) !== (pattern === "signed_add")) {
        throw new NumericError("INVALID_ARGUMENTS", "For signed division by a positive constant, signed_add requires a negative magic word and signed_mulhi a nonnegative one");
    }
    const word = 1n << BigInt(width);
    const multiplier = pattern === "unsigned_add" ? bits + word : bits;
    const scale = word << BigInt(shift + (pattern === "unsigned_add" ? 1 : 0));
    const { min, max } = bounds(width, signed);
    const facts = {
        kind: "constant_division", pattern, width, shift, signed, exact: true,
        magicBits: formatBits(bits, width), magic: formatInteger(magic),
        inputRange: { min: min.toString(), max: max.toString() }
    };
    // The first positive x with quotient 1 uniquely identifies a possible positive divisor.
    if (multiplier === 0n || multiplier * max < scale) {
        return { ...facts, valid: false, reason: "No positive quotient in range for a representable positive divisor" };
    }
    const divisor = (scale + multiplier - 1n) / multiplier;

    // For magnitude n = q*d + r, the error numerator relative to q is
    // q*(d*multiplier - scale) + r*multiplier - bias. It must lie in [0, scale).
    // bias is 1 on the negative side because ceil(n*m/scale)-1 = floor((n*m-1)/scale).
    // Both coefficients are nonnegative. The minimum is at n=1 or d, the maximum
    // at the last complete block's end or the range limit. Check those exact points.
    for (const negative of signed ? [false, true] : [false]) {
        const limit = negative ? -min : max;
        const bias = negative ? 1n : 0n;
        for (const n of [1n, divisor, limit - limit % divisor - 1n, limit]) {
            if (n === 0n) continue;
            const actual = (n * multiplier - bias) / scale;
            const expected = n / divisor;
            if (actual !== expected) {
                const sign = negative ? -1n : 1n;
                return { ...facts, valid: false, reason: "Quotients differ within the input range",
                    counterexample: { input: (n * sign).toString(), actual: (actual * sign).toString(),
                        divisionBy: divisor.toString(), expected: (expected * sign).toString() } };
            }
        }
    }
    return { ...facts, valid: true, divisor: formatInteger(divisor), rounding: "toward_zero" };
}
