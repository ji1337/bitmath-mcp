import { NumericError, requireFinite } from "./Numeric.js";

export type ComplexInput = [number, number];
function validate(value: ComplexInput): ComplexInput {
    if (!Array.isArray(value) || value.length !== 2 || !value.every(Number.isFinite)) throw new NumericError("INVALID_COMPLEX", "Complex value must be [finite real, finite imaginary]");
    return value;
}
function result(real: number, imaginary: number) {
    return { kind: "complex", exact: false, precision: "binary64", real: requireFinite(real, "Complex real part"), imaginary: requireFinite(imaginary, "Complex imaginary part") };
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
        return result(Math.log(Math.hypot(ar, ai)), Math.atan2(ai, ar));
    }
    if (operation === "sin") return result(Math.sin(ar) * Math.cosh(ai), Math.cos(ar) * Math.sinh(ai));
    if (operation === "cos") return result(Math.cos(ar) * Math.cosh(ai), -Math.sin(ar) * Math.sinh(ai));
    if (operation === "power" || operation === "roots") {
        if (exponent === undefined || !Number.isFinite(exponent)) throw new NumericError("INVALID_EXPONENT", "Finite exponent is required");
        if (operation === "roots") {
            if (!Number.isInteger(exponent) || exponent < 1 || exponent > 32) throw new NumericError("INVALID_EXPONENT", "Root degree must be an integer from 1 to 32");
            const magnitude = Math.hypot(ar, ai) ** (1 / exponent), angle = Math.atan2(ai, ar);
            return { kind: "complex_roots", exact: false, precision: "binary64", degree: exponent,
                values: Array.from({ length: exponent }, (_, index) => result(magnitude * Math.cos((angle + 2 * Math.PI * index) / exponent), magnitude * Math.sin((angle + 2 * Math.PI * index) / exponent))) };
        }
        if (ar === 0 && ai === 0 && exponent < 0) throw new NumericError("DIVIDE_BY_ZERO", "Zero cannot be raised to a negative power");
        const magnitude = Math.hypot(ar, ai) ** exponent, angle = Math.atan2(ai, ar) * exponent;
        return result(magnitude * Math.cos(angle), magnitude * Math.sin(angle));
    }
    if (rightInput === undefined) throw new NumericError("MISSING_OPERAND", "Second complex operand is required");
    const [br, bi] = validate(rightInput);
    if (operation === "add") return result(ar + br, ai + bi);
    if (operation === "subtract") return result(ar - br, ai - bi);
    if (operation === "multiply") return result(ar * br - ai * bi, ar * bi + ai * br);
    const scale = Math.max(Math.abs(br), Math.abs(bi));
    if (scale === 0) throw new NumericError("DIVIDE_BY_ZERO", "Complex divisor must not be zero");
    const r = br / scale, i = bi / scale, denominator = r * r + i * i;
    return result(((ar / scale) * r + (ai / scale) * i) / denominator, ((ai / scale) * r - (ar / scale) * i) / denominator);
}

function finiteMagnitude(real: number, imaginary: number) {
    const value = Math.hypot(real, imaginary);
    return requireFinite(value, "Complex magnitude");
}
