import { formatInteger, NumericError, parseInteger, requireResultSize } from "./Numeric.js";
function modulo(value, modulus) { return ((value % modulus) + modulus) % modulus; }
function extendedGcd(a, b) {
    let oldR = a, r = b, oldS = 1n, s = 0n, oldT = 0n, t = 1n;
    while (r !== 0n) {
        const quotient = oldR / r;
        [oldR, r] = [r, oldR - quotient * r];
        [oldS, s] = [s, oldS - quotient * s];
        [oldT, t] = [t, oldT - quotient * t];
    }
    if (oldR < 0n)
        return { gcd: -oldR, x: -oldS, y: -oldT };
    return { gcd: oldR, x: oldS, y: oldT };
}
function modularPower(base, exponent, modulus) {
    if (modulus <= 0n)
        throw new NumericError("INVALID_MODULUS", "Modulus must be positive");
    if (exponent < 0n)
        throw new NumericError("INVALID_EXPONENT", "Exponent must be nonnegative");
    let result = 1n % modulus, factor = modulo(base, modulus), power = exponent;
    while (power > 0n) {
        if (power & 1n)
            result = result * factor % modulus;
        power >>= 1n;
        if (power > 0n)
            factor = factor * factor % modulus;
    }
    return result;
}
export function modularCalculate(operation, leftText, modulusText, rightText) {
    const left = parseInteger(leftText), m = parseInteger(modulusText);
    if (m <= 0n)
        throw new NumericError("INVALID_MODULUS", "Modulus must be positive");
    const right = rightText === undefined ? undefined : parseInteger(rightText);
    if (operation !== "inverse" && right === undefined)
        throw new NumericError("MISSING_OPERAND", "Right operand is required");
    let value;
    if (operation === "inverse") {
        const result = extendedGcd(left, m);
        if (result.gcd !== 1n)
            throw new NumericError("NO_INVERSE", "Value and modulus are not coprime");
        value = modulo(result.x, m);
    }
    else if (operation === "power")
        value = modularPower(left, right, m);
    else
        value = modulo(operation === "add" ? left + right : operation === "subtract" ? left - right : left * right, m);
    return { kind: "bigint", operation, modulus: formatInteger(m), exact: true, value: formatInteger(value) };
}
export function extendedGcdCalculate(leftText, rightText) {
    const result = extendedGcd(parseInteger(leftText), parseInteger(rightText));
    return { kind: "bigint", operation: "extended_gcd", exact: true, gcd: formatInteger(requireResultSize(result.gcd)), x: formatInteger(requireResultSize(result.x)), y: formatInteger(requireResultSize(result.y)) };
}
const UINT64_MAX = (1n << 64n) - 1n;
function isPrime64(n) {
    if (n < 2n)
        return false;
    for (const small of [2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n]) {
        if (n === small)
            return true;
        if (n % small === 0n)
            return false;
    }
    let d = n - 1n, s = 0;
    while ((d & 1n) === 0n) {
        d >>= 1n;
        s++;
    }
    for (const base of [2n, 325n, 9375n, 28178n, 450775n, 9780504n, 1795265022n]) {
        if (base % n === 0n)
            continue;
        let x = modularPower(base, d, n);
        if (x === 1n || x === n - 1n)
            continue;
        let witness = true;
        for (let i = 1; i < s; i++) {
            x = x * x % n;
            if (x === n - 1n) {
                witness = false;
                break;
            }
        }
        if (witness)
            return false;
    }
    return true;
}
export function primalityTest(valueText) {
    const value = parseInteger(valueText);
    if (value > UINT64_MAX)
        throw new NumericError("UNSUPPORTED_RANGE", "Deterministic primality test supports unsigned 64-bit values");
    return { kind: "boolean", operation: "is_prime", deterministic: true, range: "uint64", value: isPrime64(value) };
}
export function boundedFactor(valueText, maxDivisions = 100000) {
    const value = parseInteger(valueText);
    if (value < 1n)
        throw new NumericError("INVALID_DOMAIN", "Factorization requires a positive integer");
    if (!Number.isInteger(maxDivisions) || maxDivisions < 1 || maxDivisions > 1000000)
        throw new NumericError("INVALID_LIMIT", "Division limit must be from 1 to 1000000");
    let remaining = value, divisor = 2n, divisions = 0;
    const factors = [];
    while (divisor * divisor <= remaining && divisions < maxDivisions) {
        let exponent = 0;
        while (remaining % divisor === 0n) {
            remaining /= divisor;
            exponent++;
        }
        if (exponent)
            factors.push({ prime: divisor.toString(), exponent });
        divisor = divisor === 2n ? 3n : divisor + 2n;
        divisions++;
    }
    const complete = divisor * divisor > remaining || remaining <= UINT64_MAX && isPrime64(remaining);
    if (complete && remaining > 1n)
        factors.push({ prime: remaining.toString(), exponent: 1 });
    return { kind: "factorization", exact: true, complete, factors, remaining: complete ? "1" : remaining.toString(), trialDivisions: divisions };
}
export function eulerPhi(valueText, maxDivisions = 100000) {
    const value = parseInteger(valueText);
    const factors = boundedFactor(valueText, maxDivisions);
    if (!factors.complete)
        throw new NumericError("FACTORIZATION_INCOMPLETE", "Euler phi requires a complete factorization within the supplied budget");
    let result = value;
    for (const factor of factors.factors) {
        const prime = BigInt(factor.prime);
        result = result / prime * (prime - 1n);
    }
    return { kind: "bigint", operation: "euler_phi", exact: true, value: formatInteger(requireResultSize(result)), factorization: factors.factors };
}
export function combinatorial(operation, nText, kText) {
    const n = parseInteger(nText), k = kText === undefined ? undefined : parseInteger(kText);
    if (n < 0n || n > 10000n || (operation !== "factorial" && (k === undefined || k < 0n || k > n)))
        throw new NumericError("INVALID_DOMAIN", "Require 0 <= k <= n <= 10000");
    let result = 1n;
    if (operation === "factorial") {
        for (let i = 2n; i <= n; i++)
            result = requireResultSize(result * i);
    }
    else if (operation === "permutations") {
        for (let i = 0n; i < k; i++)
            result = requireResultSize(result * (n - i));
    }
    else {
        const count = k < n - k ? k : n - k;
        for (let i = 1n; i <= count; i++)
            result = requireResultSize(result * (n - count + i) / i);
    }
    return { kind: "bigint", operation, exact: true, value: formatInteger(result) };
}
