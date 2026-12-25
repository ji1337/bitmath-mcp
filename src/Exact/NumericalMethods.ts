import { binaryExponent, binaryUnits, NumericError, requireFinite, scaleBinary, scaledInteger, UNIT_EXPONENT } from "./Numeric.js";
import { compileExpression } from "./Expression.js";

function validNumber(value: number, name: string) {
    return requireFinite(value, name);
}
// Parse once; the methods below evaluate the same expression thousands of times.
function realFunction(expression: string): (x: number) => number {
    const evaluate = compileExpression(expression, { domain: "number" });
    return (x) => {
        const result = evaluate({ x });
        if (result.kind !== "number") throw new NumericError("TYPE_MISMATCH", "Numerical expression must return a number");
        return validNumber(result.value as number, "Function value");
    };
}
function options(tolerance: number, maxIterations: number) {
    if (!Number.isFinite(tolerance) || tolerance <= 0) throw new NumericError("INVALID_TOLERANCE", "Tolerance must be positive and finite");
    if (!Number.isInteger(maxIterations) || maxIterations < 1 || maxIterations > 10000) throw new NumericError("INVALID_LIMIT", "Iteration limit must be from 1 to 10000");
}

export function polynomialRoots(coefficients: number[]) {
    if (!Array.isArray(coefficients) || coefficients.length < 2 || coefficients.length > 3 || coefficients.some((value) => !Number.isFinite(value))) {
        throw new NumericError("INVALID_POLYNOMIAL", "Supply finite coefficients for a linear or quadratic polynomial, highest degree first");
    }
    const leading = coefficients.findIndex((value) => value !== 0);
    const coefficientsTrimmed = leading === -1 ? [] : coefficients.slice(leading);
    if (coefficientsTrimmed.length < 2) throw new NumericError("INVALID_POLYNOMIAL", "Polynomial has no unique roots");
    if (coefficientsTrimmed.length === 2) {
        const [a, b] = coefficientsTrimmed;
        return { kind: "roots", exact: false, precision: "binary64", degree: 1, roots: [{ real: validNumber(-b / a, "Root"), imaginary: 0 }] };
    }
    // Normalize the products b² and 4ac, not all coefficients by the largest one.
    // A common scale can erase c even when both roots are representable.
    const [a, b, c] = coefficientsTrimmed;
    const ea = binaryExponent(a), eb = binaryExponent(b), ec = binaryExponent(c);
    const productExponent = ea + ec;
    const productScale = Math.floor(productExponent / 2);
    const scale = c === 0 ? eb : b === 0 ? productScale : Math.max(eb, productScale);
    const scaledA = scaleBinary(a, -ea), scaledC = scaleBinary(c, -ec);
    const scaledB = scaleBinary(b, -scale);
    // Subtract the exact products before rounding, so nearly equal products
    // cannot turn two distinct roots into a repeated root.
    const [unitsA, unitsB, unitsC] = coefficientsTrimmed.map(binaryUnits);
    const unitsDiscriminant = unitsB * unitsB - 4n * unitsA * unitsC;
    const discriminant = scaledInteger(unitsDiscriminant, 2 * (UNIT_EXPONENT - scale));
    const original = scaledInteger(unitsDiscriminant, 2 * UNIT_EXPONENT);
    const reported = Number.isFinite(original) && (original !== 0 || unitsDiscriminant === 0n) ? { discriminant: original } : {};
    if (discriminant < 0) {
        const normalizedB = scaleBinary(b, -eb);
        const real = validNumber(scaleBinary(-normalizedB / (2 * scaledA), eb - ea), "Root") || 0;
        const imaginary = validNumber(scaleBinary(Math.sqrt(-discriminant) / Math.abs(2 * scaledA), scale - ea), "Root");
        return { kind: "roots", exact: false, precision: "binary64", degree: 2, ...reported, roots: [{ real, imaginary }, { real, imaginary: -imaginary }] };
    }
    if (discriminant === 0) {
        const real = validNumber(scaleBinary(-scaledB / (2 * scaledA), scale - ea), "Root");
        return { kind: "roots", exact: false, precision: "binary64", degree: 2, ...reported, roots: [{ real, imaginary: 0, multiplicity: 2 }] };
    }
    const q = -0.5 * (scaledB + Math.sign(b || 1) * Math.sqrt(discriminant));
    const first = validNumber(scaleBinary(q / scaledA, scale - ea), "Root");
    const second = validNumber(scaleBinary(scaledC / q, ec - scale), "Root");
    return { kind: "roots", exact: false, precision: "binary64", degree: 2, ...reported, roots: [{ real: first, imaginary: 0 }, { real: second, imaginary: 0 }] };
}

export function numericalRoot(expression: string, lower: number, upper: number, tolerance = 1e-10, maxIterations = 100) {
    options(tolerance, maxIterations);
    validNumber(lower, "Lower bound"); validNumber(upper, "Upper bound");
    if (lower >= upper) throw new NumericError("INVALID_INTERVAL", "Lower bound must be less than upper bound");
    const evaluate = compileExpression(expression, { domain: "number" });
    const warnings = new Set<string>();
    function sample(x: number) {
        const result = evaluate({ x });
        if (typeof result.value !== "number") throw new NumericError("TYPE_MISMATCH", "Numerical expression must return a number");
        const y = result.value;
        let sign = Math.sign(y);
        if ("underflow" in result && result.underflow) {
            if (result.underflow === "intermediate") {
                throw new NumericError("UNDERFLOW", "Intermediate underflow makes the function sign unreliable. Rescale the expression.");
            }
            // IEEE 754 preserves the sign of a nonzero value rounded to zero.
            sign = Object.is(y, -0) ? -1 : 1;
            warnings.add("Function values underflowed to zero. Bisection retained their signs.");
        }
        return { x, sign, residual: Math.abs(y) };
    }

    let a = sample(lower), b = sample(upper);
    function finish(point: ReturnType<typeof sample>, iterations: number, converged: boolean) {
        const bracket = point.sign === 0 ? [point.x, point.x] : [a.x, b.x];
        return { kind: "number", exact: false, precision: "binary64", method: "bisection", value: point.x,
            residual: point.residual, bracket, converged, iterations, tolerance,
            ...(warnings.size ? { warnings: [...warnings] } : {}) };
    }
    if (a.sign === 0) return finish(a, 0, true);
    if (b.sign === 0) return finish(b, 0, true);
    if (a.sign === b.sign) throw new NumericError("NOT_BRACKETED", "Endpoint function values must have opposite signs");
    const initialResidual = Math.max(a.residual, b.residual);
    for (let iteration = 1; iteration <= maxIterations; iteration++) {
        const middle = a.x < 0 && b.x > 0 ? (a.x + b.x) / 2 : a.x + (b.x - a.x) / 2;
        const adjacent = middle === a.x || middle === b.x;
        const best = a.residual <= b.residual ? a : b;
        const point = adjacent ? best : sample(middle);
        const narrow = adjacent || b.x - a.x <= tolerance;
        if (point.sign === 0 || (narrow && point.residual <= tolerance)) return finish(point, iteration, true);
        if (narrow && point.residual > initialResidual) {
            warnings.add("Residual grew across a narrow bracket. Check for a discontinuity.");
            return finish(point, iteration, false);
        }
        if (adjacent) return finish(point, iteration, false);
        if (point.sign === a.sign) a = point;
        else b = point;
    }
    return finish(a.residual <= b.residual ? a : b, maxIterations, false);
}

function simpson(f: (x: number) => number, lower: number, upper: number, segments: number) {
    const step = (upper - lower) / segments;
    let sum = f(lower) + f(upper);
    for (let index = 1; index < segments; index++) sum += (index % 2 === 0 ? 2 : 4) * f(lower + index * step);
    return validNumber(sum * step / 3, "Integral");
}
export function numericalIntegrate(expression: string, lower: number, upper: number, segments = 100, tolerance = 1e-8) {
    validNumber(lower, "Lower bound"); validNumber(upper, "Upper bound");
    if (!Number.isInteger(segments) || segments < 2 || segments > 2000 || segments % 2 !== 0) throw new NumericError("INVALID_SEGMENTS", "Simpson segments must be even and from 2 to 2000");
    if (!Number.isFinite(tolerance) || tolerance <= 0) throw new NumericError("INVALID_TOLERANCE", "Tolerance must be positive and finite");
    const f = realFunction(expression);
    const coarse = simpson(f, lower, upper, segments);
    let count = segments * 2;
    let value = simpson(f, lower, upper, count);
    let errorEstimate = validNumber(Math.abs(value - coarse) / 15, "Integration error estimate");
    // Nested grids can sample the same phase throughout a periodic function.
    // Before accepting convergence, check an even grid with different spacing.
    if (errorEstimate <= tolerance) {
        const check = simpson(f, lower, upper, count + 2);
        if (Math.abs(check - value) > tolerance) {
            count = 2 * count + 2;
            value = simpson(f, lower, upper, count);
            errorEstimate = validNumber(Math.abs(value - check), "Integration error estimate");
        }
    }
    return { kind: "number", exact: false, precision: "binary64", method: "simpson", value, errorEstimate,
        converged: errorEstimate <= tolerance, segments: count, tolerance };
}
export function numericalDifferentiate(expression: string, x: number, step = 1e-5, tolerance = 1e-6) {
    validNumber(x, "Evaluation point");
    if (!Number.isFinite(step) || step <= 0 || !Number.isFinite(tolerance) || tolerance <= 0) throw new NumericError("INVALID_TOLERANCE", "Step and tolerance must be positive and finite");
    const half = step / 2;
    const lower = x - step, upper = x + step;
    const nearLower = x - half, nearUpper = x + half;
    if (nearLower === x || nearUpper === x || (nearLower === lower && nearUpper === upper)) {
        throw new NumericError("STEP_TOO_SMALL", "Step is too small at this binary64 magnitude");
    }
    const f = realFunction(expression), center = f(x);
    function slope(high: number, low: number, width: number) {
        const change = high - low;
        return Number.isFinite(change) ? change / width : high / width - low / width;
    }
    function difference(lo: number, hi: number) {
        const left = x - lo, right = hi - x;
        const weight = 1 / (1 + left / right);
        // The samples can be unevenly spaced after rounding the coordinates.
        const value = weight * slope(center, f(lo), left) + (1 - weight) * slope(f(hi), center, right);
        return { value, left, right };
    }
    const coarse = difference(lower, upper), fine = difference(nearLower, nearUpper);
    const ratio = (coarse.left / fine.left) * (coarse.right / fine.right);
    const errorEstimate = validNumber(Math.abs(fine.value - coarse.value) / (ratio - 1), "Differentiation error estimate");
    return { kind: "number", exact: false, precision: "binary64", method: "central_difference", value: validNumber(fine.value, "Derivative"), errorEstimate,
        converged: errorEstimate <= tolerance, step: half, tolerance };
}
