import { binaryUnits, NumericError, requireFinite, scaledInteger, UNIT_EXPONENT } from "./Numeric.js";
import { rationalToBinary64 } from "./FloatBits.js";

export type ComplexInput = [number, number];
function validate(value: ComplexInput): ComplexInput {
    if (!Array.isArray(value) || value.length !== 2 || !value.every(Number.isFinite)) throw new NumericError("INVALID_COMPLEX", "Complex value must be [finite real, finite imaginary]");
    return value;
}
function result(real: number, imaginary: number) {
    return { kind: "complex", exact: false, precision: "binary64", real: requireFinite(real, "Complex real part"), imaginary: requireFinite(imaginary, "Complex imaginary part") };
}
function multiply([ar, ai]: ComplexInput, [br, bi]: ComplexInput): ComplexInput {
    const [a, b, c, d] = [ar, ai, br, bi].map(binaryUnits);
    return [
        requireFinite(scaledInteger(a * c - b * d, 2 * UNIT_EXPONENT), "Complex real part"),
        requireFinite(scaledInteger(a * d + b * c, 2 * UNIT_EXPONENT), "Complex imaginary part")
    ];
}
function divide([ar, ai]: ComplexInput, [br, bi]: ComplexInput): ComplexInput {
    if (br === 0 && bi === 0) throw new NumericError("DIVIDE_BY_ZERO", "Complex divisor must not be zero");
    const [a, b, c, d] = [ar, ai, br, bi].map(binaryUnits);
    const denominator = c * c + d * d;
    return [
        requireFinite(rationalToBinary64(a * c + b * d, denominator), "Complex real part"),
        requireFinite(rationalToBinary64(b * c - a * d, denominator), "Complex imaginary part")
    ];
}
function integerPower(value: ComplexInput, exponent: number): ComplexInput {
    if (exponent === 0) return [1, 0];
    let factor = exponent < 0 ? divide([1, 0], value) : value;
    let power: ComplexInput = [1, 0];
    for (let remaining = Math.abs(exponent); remaining >= 1;) {
        if (remaining % 2 === 1) power = multiply(power, factor);
        remaining = Math.floor(remaining / 2);
        if (remaining >= 1) factor = multiply(factor, factor);
    }
    return power;
}
function logMagnitude(real: number, imaginary: number) {
    const scale = Math.max(Math.abs(real), Math.abs(imaginary));
    return Math.log(scale) + Math.log(Math.hypot(real / scale, imaginary / scale));
}
export function complexCalculate(
    operation: "add" | "subtract" | "multiply" | "divide" | "magnitude" | "argument" | "conjugate" | "power" | "roots" | "exp" | "log" | "sin" | "cos",
    leftInput: ComplexInput, rightInput?: ComplexInput, exponent?: number
) {
    const [ar, ai] = validate(leftInput);
    if (operation === "magnitude") return { kind: "number", exact: false, precision: "binary64", value: finiteMagnitude(ar, ai) };
    if (operation === "argument") return { kind: "number", exact: false, precision: "binary64", unit: "radians", value: requireFinite(Math.atan2(ai, ar), "Complex argument") };
    if (operation === "conjugate") return result(ar, -ai);
    if (operation === "exp") return result(Math.exp(ar) * Math.cos(ai), Math.exp(ar) * Math.sin(ai));
    if (operation === "log") {
        if (ar === 0 && ai === 0) throw new NumericError("INVALID_DOMAIN", "Complex logarithm is undefined at zero");
        return result(logMagnitude(ar, ai), Math.atan2(ai, ar));
    }
    if (operation === "sin") return result(Math.sin(ar) * Math.cosh(ai), Math.cos(ar) * Math.sinh(ai));
    if (operation === "cos") return result(Math.cos(ar) * Math.cosh(ai), -Math.sin(ar) * Math.sinh(ai));
    if (operation === "power" || operation === "roots") {
        if (exponent === undefined || !Number.isFinite(exponent)) throw new NumericError("INVALID_EXPONENT", "Finite exponent is required");
        if (operation === "roots") {
            if (!Number.isInteger(exponent) || exponent < 1 || exponent > 32) throw new NumericError("INVALID_EXPONENT", "Root degree must be an integer from 1 to 32");
            const norm = Math.hypot(ar, ai), angle = Math.atan2(ai, ar);
            const magnitude = Number.isFinite(norm) ? norm ** (1 / exponent) : Math.exp(logMagnitude(ar, ai) / exponent);
            return { kind: "complex_roots", exact: false, precision: "binary64", degree: exponent,
                values: exponent === 1 ? [result(ar, ai)] : Array.from({ length: exponent }, (_, index) =>
                    result(magnitude * Math.cos((angle + 2 * Math.PI * index) / exponent), magnitude * Math.sin((angle + 2 * Math.PI * index) / exponent))) };
        }
        if (ar === 0 && ai === 0 && exponent < 0) throw new NumericError("DIVIDE_BY_ZERO", "Zero cannot be raised to a negative power");
        if (Number.isInteger(exponent)) return result(...integerPower([ar, ai], exponent));
        const norm = Math.hypot(ar, ai);
        const magnitude = Number.isFinite(norm) ? norm ** exponent : Math.exp(logMagnitude(ar, ai) * exponent);
        const angle = Math.atan2(ai, ar) * exponent;
        return result(magnitude * Math.cos(angle), magnitude * Math.sin(angle));
    }
    if (rightInput === undefined) throw new NumericError("MISSING_OPERAND", "Second complex operand is required");
    const [br, bi] = validate(rightInput);
    if (operation === "add") return result(ar + br, ai + bi);
    if (operation === "subtract") return result(ar - br, ai - bi);
    if (operation === "multiply") return result(...multiply([ar, ai], [br, bi]));
    return result(...divide([ar, ai], [br, bi]));
}

function finiteMagnitude(real: number, imaginary: number) {
    const value = Math.hypot(real, imaginary);
    return requireFinite(value, "Complex magnitude");
}
