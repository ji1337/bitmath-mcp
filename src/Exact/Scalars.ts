import { formatInteger, gcd, NumericError, parseInteger, requireResultSize } from "./Numeric.js";

export type RoundingMode = "half_even" | "half_up" | "toward_zero" | "floor" | "ceiling";
export type Fraction = { numerator: bigint; denominator: bigint };
// Optional exponent so JSON numbers such as 1e-7 (whose shortest text uses one) are accepted.
const DECIMAL = /^([+-]?)(?=\d|\.\d)(\d*)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/;

export function fraction(numerator: bigint, denominator: bigint): Fraction {
    if (denominator === 0n) throw new NumericError("DIVIDE_BY_ZERO", "Denominator must not be zero");
    if (denominator < 0n) { numerator = -numerator; denominator = -denominator; }
    const divisor = gcd(numerator, denominator);
    return { numerator: requireResultSize(numerator / divisor), denominator: requireResultSize(denominator / divisor) };
}
export function parseRational(input: string): Fraction {
    const separator = input.indexOf("/");
    if (separator !== -1) {
        if (input.indexOf("/", separator + 1) !== -1) throw new NumericError("INVALID_RATIONAL", "Expected integer, decimal, or numerator/denominator");
        return fraction(parseInteger(input.slice(0, separator)), parseInteger(input.slice(separator + 1)));
    }
    if (input.length > 4096) throw new NumericError("DECIMAL_TOO_LARGE", "Scalar input exceeds 4096 characters");
    const match = input.trim().match(DECIMAL);
    if (!match) return fraction(parseInteger(input), 1n);
    const scale = (match[3]?.length ?? 0) - Number(match[4] ?? "0");
    if (Math.abs(scale) > 1024) throw new NumericError("DECIMAL_TOO_LARGE", "Decimal scale exceeds 1024 places");
    const coefficient = BigInt(match[2] + (match[3] ?? "")) * (match[1] === "-" ? -1n : 1n);
    return scale >= 0 ? fraction(coefficient, 10n ** BigInt(scale)) : fraction(coefficient * 10n ** BigInt(-scale), 1n);
}
export function parseDecimal(input: string): Fraction {
    if (!DECIMAL.test(input.trim())) throw new NumericError("INVALID_DECIMAL", "Decimal operands must use base-10 notation");
    return parseRational(input);
}

export function rationalResult(value: Fraction) {
    return { kind: "rational", exact: true, numerator: formatInteger(value.numerator), denominator: formatInteger(value.denominator), text: `${value.numerator}/${value.denominator}` };
}
export function fractionArithmetic(operation: "add" | "subtract" | "multiply" | "divide", a: Fraction, b: Fraction): Fraction {
    return operation === "add" ? fraction(a.numerator * b.denominator + b.numerator * a.denominator, a.denominator * b.denominator)
        : operation === "subtract" ? fraction(a.numerator * b.denominator - b.numerator * a.denominator, a.denominator * b.denominator)
        : operation === "multiply" ? fraction(a.numerator * b.numerator, a.denominator * b.denominator)
        : fraction(a.numerator * b.denominator, a.denominator * b.numerator);
}

export function compareFractions(a: Fraction, b: Fraction) {
    const left = a.numerator * b.denominator, right = b.numerator * a.denominator;
    return left < right ? -1 : left > right ? 1 : 0;
}

export function rationalCalculate(operation: "add" | "subtract" | "multiply" | "divide" | "compare", leftText: string, rightText: string) {
    const a = parseRational(leftText), b = parseRational(rightText);
    if (operation === "compare") {
        return { kind: "rational", operation, exact: true, comparison: compareFractions(a, b) };
    }
    return { operation, ...rationalResult(fractionArithmetic(operation, a, b)) };
}

function terminatingPlaces(denominator: bigint): number | undefined {
    let rest = denominator, twos = 0, fives = 0;
    while (rest % 2n === 0n) { rest /= 2n; twos++; }
    while (rest % 5n === 0n) { rest /= 5n; fives++; }
    return rest === 1n ? Math.max(twos, fives) : undefined;
}
function roundedQuotient(numerator: bigint, denominator: bigint, mode: RoundingMode) {
    const negative = numerator < 0n;
    const magnitude = negative ? -numerator : numerator;
    let quotient = magnitude / denominator;
    const remainder = magnitude % denominator;
    const increment = mode === "ceiling" ? !negative && remainder !== 0n
        : mode === "floor" ? negative && remainder !== 0n
        : mode === "half_up" ? remainder * 2n >= denominator
        : mode === "half_even" ? remainder * 2n > denominator || (remainder * 2n === denominator && quotient % 2n !== 0n)
        : false;
    if (increment) quotient++;
    return { coefficient: negative ? -quotient : quotient, rounded: remainder !== 0n };
}
export function rationalToDecimal(valueText: string, precision?: number, rounding: RoundingMode = "half_even") {
    return formatDecimal(parseRational(valueText), precision, rounding);
}
export function formatDecimal(value: Fraction, precision?: number, rounding: RoundingMode = "half_even") {
    const exactPlaces = terminatingPlaces(value.denominator);
    if (precision === undefined && exactPlaces === undefined) throw new NumericError("NON_TERMINATING_DECIMAL", "Repeating decimal requires explicit precision and rounding");
    const places = precision ?? exactPlaces!;
    if (!Number.isInteger(places) || places < 0 || places > 1024) throw new NumericError("INVALID_PRECISION", "Decimal places must be from 0 to 1024");
    const scale = 10n ** BigInt(places);
    const { coefficient, rounded } = roundedQuotient(value.numerator * scale, value.denominator, rounding);
    // Check the reduced value so padding with decimal zeros does not increase its size.
    requireResultSize(coefficient / gcd(coefficient, scale));
    const negative = coefficient < 0n ? "-" : "";
    const digits = (coefficient < 0n ? -coefficient : coefficient).toString().padStart(places + 1, "0");
    const text = places === 0 ? `${negative}${digits}` : `${negative}${digits.slice(0, -places)}.${digits.slice(-places)}`;
    return { kind: "decimal", exact: !rounded, value: text, precision: places, rounding, rounded,
        ...(rounded ? { informationLoss: true, warnings: ["Rounded rational to requested decimal places"] } : {}) };
}
export function decimalCalculate(operation: "add" | "subtract" | "multiply" | "divide" | "compare", leftText: string, rightText: string, precision?: number, rounding: RoundingMode = "half_even") {
    const a = parseDecimal(leftText), b = parseDecimal(rightText);
    if (operation === "compare") {
        return { kind: "decimal", operation, exact: true, comparison: compareFractions(a, b) };
    }
    return { operation, ...formatDecimal(fractionArithmetic(operation, a, b), precision, rounding) };
}
