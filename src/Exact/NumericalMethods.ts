import { binaryExponent, NumericError, requireFinite, scaleBinary } from "./Numeric.js";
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
    const discriminant = scaledB * scaledB - scaleBinary(4 * scaledA * scaledC, productExponent - 2 * scale);
    const original = scaleBinary(discriminant, 2 * scale);
    const reported = Number.isFinite(original) && (original !== 0 || discriminant === 0) ? { discriminant: original } : {};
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
    const f = realFunction(expression);
    let a = lower, b = upper, fa = f(a), fb = f(b);
    if (fa === 0) return { kind: "number", exact: false, precision: "binary64", method: "bisection", value: a, residual: 0, converged: true, iterations: 0, tolerance };
    if (fb === 0) return { kind: "number", exact: false, precision: "binary64", method: "bisection", value: b, residual: 0, converged: true, iterations: 0, tolerance };
    if (Math.sign(fa) === Math.sign(fb)) throw new NumericError("NOT_BRACKETED", "Endpoint function values must have opposite signs");
    const initialResidual = Math.max(Math.abs(fa), Math.abs(fb));
    let middle = a, fm = fa, iterations = 0;
    for (; iterations < maxIterations; iterations++) {
        middle = a < 0 && b > 0 ? (a + b) / 2 : a + (b - a) / 2;
        fm = f(middle);
        const residual = Math.abs(fm);
        const narrow = b - a <= tolerance;
        const converged = fm === 0 || (narrow && residual <= tolerance);
        const growing = narrow && residual > initialResidual;
        if (converged || growing || middle === a || middle === b) {
            return { kind: "number", exact: false, precision: "binary64", method: "bisection", value: middle,
                residual, bracket: fm === 0 ? [middle, middle] : [a, b], converged, iterations: iterations + 1, tolerance,
                ...(!converged && growing ? { warnings: ["Residual grew across a narrow bracket. Check for a discontinuity."] } : {}) };
        }
        if (Math.sign(fm) === Math.sign(fa)) { a = middle; fa = fm; }
        else { b = middle; fb = fm; }
    }
    return { kind: "number", exact: false, precision: "binary64", method: "bisection", value: validNumber(middle, "Root"), residual: validNumber(Math.abs(fm), "Residual"), bracket: [a, b], converged: false, iterations, tolerance };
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
    if (x + step === x || x - step === x || x + step / 2 === x || x - step / 2 === x) throw new NumericError("STEP_TOO_SMALL", "Step is too small at this binary64 magnitude");
    const f = realFunction(expression);
    const coarse = (f(x + step) - f(x - step)) / (2 * step);
    const half = step / 2, fine = (f(x + half) - f(x - half)) / (2 * half);
    const errorEstimate = validNumber(Math.abs(fine - coarse) / 3, "Differentiation error estimate");
    return { kind: "number", exact: false, precision: "binary64", method: "central_difference", value: validNumber(fine, "Derivative"), errorEstimate,
        converged: errorEstimate <= tolerance, step: half, tolerance };
}
