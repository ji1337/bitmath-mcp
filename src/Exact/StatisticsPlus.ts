import { NumericError, requireFinite } from "./Numeric.js";

function samples(values: number[]): number[] {
    if (!Array.isArray(values) || values.length === 0 || values.length > 100000 || values.some((value) => !Number.isFinite(value))) {
        throw new NumericError("INVALID_DATA", "Expected 1 to 100000 finite observations");
    }
    return [...values];
}
function finite(value: number): number {
    return requireFinite(value, "Statistical result");
}
export function statisticsCalculate(
    operation: "variance" | "stddev" | "quantile" | "covariance" | "correlation",
    values: number[], other?: number[], quantile?: number, sample = false
) {
    const data = samples(values);
    if (operation === "quantile") {
        if (quantile === undefined || !Number.isFinite(quantile) || quantile < 0 || quantile > 1) {
            throw new NumericError("INVALID_QUANTILE", "Quantile must be from 0 to 1");
        }
        const sorted = [...data].sort((a, b) => a - b);
        const position = (sorted.length - 1) * quantile;
        const lower = Math.floor(position), upper = Math.ceil(position);
        const value = sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
        return { kind: "number", exact: false, precision: "binary64", operation, quantile, method: "linear_n_minus_1", value: finite(value) };
    }
    const divisor = sample ? data.length - 1 : data.length;
    if (divisor === 0) throw new NumericError("INVALID_SAMPLE", "Sample statistic requires at least two observations");
    const mean = finite(data.reduce((sum, value) => sum + value, 0) / data.length);
    if (operation === "variance" || operation === "stddev") {
        const variance = finite(data.reduce((sum, value) => sum + (value - mean) ** 2, 0) / divisor);
        return { kind: "number", exact: false, precision: "binary64", operation, sample, value: finite(operation === "stddev" ? Math.sqrt(variance) : variance) };
    }
    if (other === undefined) throw new NumericError("MISSING_OPERAND", "Second data set is required");
    const second = samples(other);
    if (second.length !== data.length) throw new NumericError("DIMENSION_MISMATCH", "Data sets must have equal lengths");
    const secondMean = finite(second.reduce((sum, value) => sum + value, 0) / second.length);
    const cross = finite(data.reduce((sum, value, index) => sum + (value - mean) * (second[index] - secondMean), 0));
    if (operation === "covariance") return { kind: "number", exact: false, precision: "binary64", operation, sample, value: finite(cross / divisor) };
    const leftSquares = finite(data.reduce((sum, value) => sum + (value - mean) ** 2, 0));
    const rightSquares = finite(second.reduce((sum, value) => sum + (value - secondMean) ** 2, 0));
    if (leftSquares === 0 || rightSquares === 0) throw new NumericError("INVALID_DOMAIN", "Correlation is undefined for constant data");
    return { kind: "number", exact: false, precision: "binary64", operation, value: finite(cross / Math.sqrt(leftSquares * rightSquares)) };
}
