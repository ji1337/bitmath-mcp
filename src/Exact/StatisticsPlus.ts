import { binaryExponent, binaryUnits, NumericError, requireFinite, scaleBinary, scaledInteger, UNIT_EXPONENT } from "./Numeric.js";

function samples(values: number[]): number[] {
    if (!Array.isArray(values) || values.length === 0 || values.length > 100000 || values.some((value) => !Number.isFinite(value))) {
        throw new NumericError("INVALID_DATA", "Expected 1 to 100000 finite observations");
    }
    return [...values];
}
function finite(value: number): number {
    return requireFinite(value, "Statistical result");
}
// Neumaier compensated summation: exact for sums such as [1e16, 1, -1e16] that naive addition gets wrong.
function sum(values: number[]): number {
    let total = 0, compensation = 0;
    for (const value of values) {
        const next = total + value;
        compensation += Math.abs(total) >= Math.abs(value) ? (total - next) + value : (value - next) + total;
        total = next;
    }
    const result = total + compensation;
    if (Number.isFinite(result)) return result;
    // Retry only overflowing sums, retaining small terms through cancellation.
    const units = values.reduce((acc, value) => acc + binaryUnits(value), 0n);
    return scaledInteger(units, UNIT_EXPONENT);
}

function average(values: number[]): number {
    const total = sum(values);
    if (Number.isFinite(total)) return total / values.length;
    // The mean can be finite even when summing the original observations overflows.
    const scale = values.reduce((largest, value) => Math.max(largest, Math.abs(value)), 0);
    return (sum(values.map((value) => value / scale)) / values.length) * scale;
}

function result(operation: string, value: number) {
    return { kind: "number", exact: false, precision: "binary64", operation, value: finite(value) };
}

// Scale before subtraction, then center relative to the midpoint of the range.
// This keeps small spreads around a large offset and avoids squaring raw inputs.
function centered(values: number[]) {
    let min = values[0], max = values[0];
    for (const value of values) {
        min = Math.min(min, value);
        max = Math.max(max, value);
    }
    const exponent = binaryExponent(Math.max(Math.abs(min), Math.abs(max)));
    const midpoint = (scaleBinary(min, -exponent) + scaleBinary(max, -exponent)) / 2;
    const offsets = values.map(value => scaleBinary(value, -exponent) - midpoint);
    const mean = sum(offsets) / values.length;
    return { constant: min === max, exponent, deviations: offsets.map(value => value - mean) };
}

function sumSquares(values: number[]) {
    return sum(values.map(value => value * value));
}

export function statisticsCalculate(
    operation: "sum" | "mean" | "median" | "mode" | "min" | "max" | "variance" | "stddev" | "quantile" | "covariance" | "correlation",
    values: number[], other?: number[], quantile?: number, sample = false
) {
    const data = samples(values);
    if (operation === "sum") return result(operation, sum(data));
    if (operation === "mean") return result(operation, average(data));
    if (operation === "min" || operation === "max") return result(operation, data.reduce((best, value) => operation === "min" ? Math.min(best, value) : Math.max(best, value)));
    if (operation === "median") quantile = 0.5;
    if (operation === "mode") {
        const counts = new Map<number, number>();
        for (const value of data) counts.set(value, (counts.get(value) ?? 0) + 1);
        // A loop rather than Math.max(...values): spreading 100000 arguments can exceed the engine's argument limit.
        let frequency = 0;
        for (const count of counts.values()) frequency = Math.max(frequency, count);
        return { kind: "mode", exact: false, precision: "binary64", operation, modes: [...counts].filter(([, count]) => count === frequency).map(([value]) => value), frequency };
    }
    if (operation === "quantile" || operation === "median") {
        if (quantile === undefined || !Number.isFinite(quantile) || quantile < 0 || quantile > 1) {
            throw new NumericError("INVALID_QUANTILE", "Quantile must be from 0 to 1");
        }
        data.sort((a, b) => a - b);
        const position = (data.length - 1) * quantile;
        const lower = Math.floor(position), upper = Math.ceil(position);
        const low = data[lower], high = data[upper], weight = position - lower;
        const span = high - low;
        const value = Number.isFinite(span) ? low + span * weight : low * (1 - weight) + high * weight;
        return { kind: "number", exact: false, precision: "binary64", operation, quantile, method: "linear_n_minus_1", value: finite(value) };
    }
    const divisor = sample ? data.length - 1 : data.length;
    if (divisor === 0) throw new NumericError("INVALID_SAMPLE", "Sample statistic requires at least two observations");
    const left = centered(data);
    if (operation === "variance" || operation === "stddev") {
        const variance = sumSquares(left.deviations) / divisor;
        const value = operation === "stddev" ? scaleBinary(Math.sqrt(variance), left.exponent)
            : scaleBinary(variance, 2 * left.exponent);
        if (value === 0 && !left.constant) throw new NumericError("UNDERFLOW", `${operation} underflows binary64`);
        return { ...result(operation, value), sample };
    }
    if (other === undefined) throw new NumericError("MISSING_OPERAND", "Second data set is required");
    const second = samples(other);
    if (second.length !== data.length) throw new NumericError("DIMENSION_MISMATCH", "Data sets must have equal lengths");
    const right = centered(second);
    const cross = sum(left.deviations.map((value, index) => value * right.deviations[index]));
    if (operation === "covariance") {
        const value = scaleBinary(cross / divisor, left.exponent + right.exponent);
        if (value === 0 && cross !== 0) throw new NumericError("UNDERFLOW", "Covariance underflows binary64");
        return { ...result(operation, value), sample };
    }
    if (left.constant || right.constant) throw new NumericError("INVALID_DOMAIN", "Correlation is undefined for constant data");
    const scale = Math.sqrt(sumSquares(left.deviations) * sumSquares(right.deviations));
    return result(operation, Math.max(-1, Math.min(1, cross / scale)));
}
