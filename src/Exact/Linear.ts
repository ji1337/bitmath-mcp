import { binaryExponent, NumericError, requireFinite, scaleBinary } from "./Numeric.js";

function finite(value: number): number {
    return requireFinite(value, "Linear-algebra result");
}
function vector(input: number[]): number[] {
    if (!Array.isArray(input) || input.length < 1 || input.length > 32 || input.some((value) => !Number.isFinite(value))) {
        throw new NumericError("INVALID_VECTOR", "Vector must have 1 to 32 finite entries");
    }
    return [...input];
}
function matrix(input: number[][]): number[][] {
    if (!Array.isArray(input) || input.length < 1 || input.length > 32 || !Array.isArray(input[0]) || input[0].length < 1 || input[0].length > 32 || input.some((row) => !Array.isArray(row) || row.length !== input[0].length || row.some((value) => !Number.isFinite(value)))) {
        throw new NumericError("INVALID_MATRIX", "Matrix must be rectangular with 1 to 32 finite rows and columns");
    }
    return input.map((row) => [...row]);
}
function checkedVector(values: number[]) { return values.map(finite); }
function checkedMatrix(values: number[][]) { return values.map(checkedVector); }

export function vectorCalculate(operation: "dot" | "cross" | "norm", leftInput: number[], rightInput?: number[]) {
    const left = vector(leftInput);
    if (operation === "norm") return { kind: "number", exact: false, precision: "binary64", value: finite(Math.hypot(...left)) };
    if (rightInput === undefined) throw new NumericError("MISSING_OPERAND", "Second vector is required");
    const right = vector(rightInput);
    if (operation === "dot") {
        if (left.length !== right.length) throw new NumericError("DIMENSION_MISMATCH", "Dot product requires equal vector lengths");
        return { kind: "number", exact: false, precision: "binary64", value: finite(left.reduce((sum, value, index) => sum + value * right[index], 0)) };
    }
    if (left.length !== 3 || right.length !== 3) throw new NumericError("DIMENSION_MISMATCH", "Cross product requires two 3D vectors");
    return { kind: "vector", exact: false, precision: "binary64", dimensions: 3, value: checkedVector([
        left[1] * right[2] - left[2] * right[1],
        left[2] * right[0] - left[0] * right[2],
        left[0] * right[1] - left[1] * right[0]
    ]) };
}

function requireSquare(value: number[][]) {
    if (value.length !== value[0].length) throw new NumericError("DIMENSION_MISMATCH", "Operation requires a square matrix");
}
function pivotRow(work: number[][], column: number): number {
    let pivot = column;
    for (let row = column + 1; row < work.length; row++) {
        if (Math.abs(work[row][column]) > Math.abs(work[pivot][column])) pivot = row;
    }
    return pivot;
}
function threshold(value: number[][], tolerance: number) {
    if (!Number.isFinite(tolerance) || tolerance < 0 || tolerance >= 1) throw new NumericError("INVALID_TOLERANCE", "Tolerance must be finite and in [0, 1)");
    return tolerance * Math.max(...value.flat().map(Math.abs));
}
function inverseOrSolve(a: number[][], right: number[][], tolerance: number) {
    const n = a.length, columns = right[0].length, limit = threshold(a, tolerance);
    const work = a.map((row, index) => [...row, ...right[index]]);
    for (let column = 0; column < n; column++) {
        const pivot = pivotRow(work, column);
        if (Math.abs(work[pivot][column]) <= limit) throw new NumericError("SINGULAR_MATRIX", "Matrix is singular or below the requested pivot tolerance");
        [work[pivot], work[column]] = [work[column], work[pivot]];
        const scale = work[column][column];
        for (let j = column; j < n + columns; j++) work[column][j] /= scale;
        for (let row = 0; row < n; row++) {
            if (row === column) continue;
            const factor = work[row][column];
            for (let j = column; j < n + columns; j++) work[row][j] -= factor * work[column][j];
        }
    }
    return checkedMatrix(work.map((row) => row.slice(n)));
}
function eigen2x2(a: number[][]) {
    if (a.length !== 2 || a[0].length !== 2) throw new NumericError("DIMENSION_MISMATCH", "Eigen analysis currently supports 2x2 matrices");
    const [[aa, b], [c, d]] = a, trace = aa + d, determinant = aa * d - b * c;
    const discriminant = trace * trace - 4 * determinant;
    const imaginary = discriminant < 0 ? Math.sqrt(-discriminant) / 2 : 0;
    const realOffset = discriminant >= 0 ? Math.sqrt(discriminant) / 2 : 0;
    const values = discriminant >= 0
        ? [{ real: finite(trace / 2 + realOffset), imaginary: 0 }, { real: finite(trace / 2 - realOffset), imaginary: 0 }]
        : [{ real: finite(trace / 2), imaginary: finite(imaginary) }, { real: finite(trace / 2), imaginary: finite(-imaginary) }];
    const vectors = discriminant > 0 ? values.map(({ real }) => {
        const candidate = Math.abs(b) + Math.abs(real - aa) > Math.abs(c) + Math.abs(real - d) ? [b, real - aa] : [real - d, c];
        const norm = Math.hypot(...candidate);
        return norm === 0 ? null : checkedVector(candidate.map((value) => value / norm));
    }) : [null, null];
    return { kind: "eigenpairs", exact: false, precision: "binary64", values, vectors, warnings: discriminant <= 0 ? ["Real eigenvectors omitted for complex or repeated eigenvalues"] : [] };
}

export function matrixCalculate(
    operation: "multiply" | "transpose" | "determinant" | "inverse" | "norm" | "solve" | "eigen_2x2",
    leftInput: number[][], rightMatrix?: number[][], rightVector?: number[], tolerance = 1e-12
) {
    const left = matrix(leftInput), rows = left.length, columns = left[0].length;
    if (operation === "transpose") return { kind: "matrix", exact: false, precision: "binary64", rows: columns, columns: rows,
        value: left[0].map((_, column) => left.map((row) => row[column])) };
    if (operation === "norm") return { kind: "number", exact: false, precision: "binary64", norm: "frobenius", value: finite(Math.hypot(...left.flat())) };
    if (operation === "multiply") {
        if (rightMatrix === undefined) throw new NumericError("MISSING_OPERAND", "Second matrix is required");
        const right = matrix(rightMatrix);
        if (columns !== right.length) throw new NumericError("DIMENSION_MISMATCH", "Inner matrix dimensions must match");
        const value = checkedMatrix(left.map((row) => right[0].map((_, column) => row.reduce((sum, entry, index) => sum + entry * right[index][column], 0))));
        return { kind: "matrix", exact: false, precision: "binary64", rows, columns: right[0].length, value };
    }
    requireSquare(left);
    if (operation === "eigen_2x2") return eigen2x2(left);
    if (operation === "determinant") {
        const limit = threshold(left, tolerance);
        let product = 1, exponent = 0, belowTolerance = false;
        for (let column = 0; column < rows; column++) {
            const pivot = pivotRow(left, column);
            const diagonal = finite(left[pivot][column]);
            if (diagonal === 0) return { kind: "number", exact: false, precision: "binary64", value: 0, belowTolerance: true, tolerance };
            belowTolerance ||= Math.abs(diagonal) <= limit;
            if (pivot !== column) {
                [left[pivot], left[column]] = [left[column], left[pivot]];
                product = -product;
            }
            // A later pivot can compensate for an extremely small or large one.
            const power = binaryExponent(diagonal);
            product *= scaleBinary(diagonal, -power);
            exponent += power;
            for (let row = column + 1; row < rows; row++) {
                const factor = left[row][column] / diagonal;
                for (let j = column + 1; j < rows; j++) left[row][j] = finite(left[row][j] - factor * left[column][j]);
            }
        }
        const value = finite(scaleBinary(product, exponent));
        if (value === 0) throw new NumericError("UNDERFLOW", "Nonzero pivot product underflows binary64");
        return { kind: "number", exact: false, precision: "binary64", value, belowTolerance, tolerance,
            ...(belowTolerance ? { warnings: ["A nonzero pivot is at or below tolerance. The determinant may be sensitive to rounding."] } : {}) };
    }
    if (operation === "inverse") {
        const identity = Array.from({ length: rows }, (_, row) => Array.from({ length: rows }, (_, column) => row === column ? 1 : 0));
        return { kind: "matrix", exact: false, precision: "binary64", rows, columns, tolerance, value: inverseOrSolve(left, identity, tolerance) };
    }
    if (rightVector === undefined) throw new NumericError("MISSING_OPERAND", "Right-hand vector is required");
    const right = vector(rightVector);
    if (right.length !== rows) throw new NumericError("DIMENSION_MISMATCH", "Right-hand vector length must match matrix rows");
    const solution = inverseOrSolve(left, right.map((value) => [value]), tolerance).map((row) => row[0]);
    const residualNorm = finite(Math.hypot(...left.map((row, index) => row.reduce((sum, value, column) => sum + value * solution[column], 0) - right[index])));
    return { kind: "vector", exact: false, precision: "binary64", dimensions: rows, tolerance, value: solution, residualNorm };
}
