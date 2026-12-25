import { formatInteger, gcd, NumericError, power, requireResultSize, requireFinite } from "./Numeric.js";
import { parseRational } from "./Scalars.js";

export function binomialPmf(trials: number, successes: number, probabilityText: string) {
    if (!Number.isInteger(trials) || trials < 0 || trials > 1000 || !Number.isInteger(successes) || successes < 0 || successes > trials) {
        throw new NumericError("INVALID_DOMAIN", "Require 0 <= successes <= trials <= 1000");
    }
    const probability = parseRational(probabilityText);
    if (probability.numerator < 0n || probability.numerator > probability.denominator) throw new NumericError("INVALID_PROBABILITY", "Probability must be from 0 to 1");
    let combinations = 1n;
    for (let index = 1; index <= Math.min(successes, trials - successes); index++) combinations = requireResultSize(combinations * BigInt(trials - Math.min(successes, trials - successes) + index) / BigInt(index));
    const numerator = requireResultSize(combinations * power(probability.numerator, BigInt(successes)) * power(probability.denominator - probability.numerator, BigInt(trials - successes)));
    const denominator = power(probability.denominator, BigInt(trials));
    const divisor = gcd(numerator, denominator);
    return { kind: "rational", exact: true, distribution: "binomial", trials, successes,
        numerator: formatInteger(numerator / divisor), denominator: formatInteger(denominator / divisor), text: `${numerator / divisor}/${denominator / divisor}` };
}

export function normalProbability(operation: "pdf" | "cdf", x: number, mean = 0, standardDeviation = 1) {
    if (![x, mean, standardDeviation].every(Number.isFinite) || standardDeviation <= 0) throw new NumericError("INVALID_DISTRIBUTION", "Normal parameters must be finite and standard deviation positive");
    const difference = x - mean;
    const z = Number.isFinite(difference) ? difference / standardDeviation : x / standardDeviation - mean / standardDeviation;
    if (!Number.isFinite(z)) throw new NumericError("NON_FINITE", "Standardized value is not finite");
    if (operation === "pdf") {
        const logKernel = -z * z / 2;
        // A small deviation can bring an underflowing kernel back into range.
        const value = logKernel < -700 && standardDeviation < 1
            ? Math.exp(logKernel - Math.log(standardDeviation) - Math.log(2 * Math.PI) / 2)
            : (Math.exp(logKernel) / Math.sqrt(2 * Math.PI)) / standardDeviation;
        return { kind: "number", exact: false, precision: "binary64", distribution: "normal", operation, value: requireFinite(value, "Normal density") };
    }
    // Abramowitz-Stegun 26.2.17; absolute approximation error below 7.5e-8.
    const absolute = Math.abs(z), t = 1 / (1 + 0.2316419 * absolute);
    const density = Math.exp(-absolute * absolute / 2) / Math.sqrt(2 * Math.PI);
    const tail = density * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
    const value = z >= 0 ? 1 - tail : tail;
    return { kind: "number", exact: false, precision: "binary64", distribution: "normal", operation, value: requireFinite(value, "Normal cumulative probability"),
        approximation: "Abramowitz-Stegun 26.2.17", absoluteErrorBound: 7.5e-8 };
}
