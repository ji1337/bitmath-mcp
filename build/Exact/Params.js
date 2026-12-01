import { z } from "zod";
// Each helper returns a fresh schema: zod-to-json-schema turns a reused instance into a "$ref",
// which hides the parameter's type and description from clients that do not resolve references.
export function integer(description) {
    return z.union([z.string(), z.number().int()]).transform((value, context) => {
        if (typeof value === "string")
            return value;
        if (Number.isSafeInteger(value))
            return String(value);
        context.addIssue({ code: z.ZodIssueCode.custom, message: `JSON number ${value} is outside the safe integer range; pass it as a string to preserve its digits` });
        return z.NEVER;
    }).describe(description);
}
// Exact decimal/rational text; JSON numbers are accepted when their shortest decimal text is what the caller meant.
export function exactNumber(description) {
    return z.union([z.string(), z.number().finite()]).transform((value, context) => {
        if (typeof value === "string")
            return value;
        if (Number.isSafeInteger(value) || !Number.isInteger(value))
            return Object.is(value, -0) ? "-0" : String(value);
        context.addIssue({ code: z.ZodIssueCode.custom, message: `JSON number ${value} is outside the safe integer range; pass it as a string to preserve its digits` });
        return z.NEVER;
    }).describe(description);
}
export function bitWidth(description = "Bit width, 1-1024") {
    return z.number().int().min(1).max(1024).describe(description);
}
export function addressWidth(description = "Address width in bits") {
    return z.union([z.literal(16), z.literal(32), z.literal(64)]).describe(description);
}
export function defaultAddressWidth() {
    return addressWidth("Address width in bits (default 64)").default(64);
}
export function signedness(description = "true for two's-complement signed, false for unsigned") {
    return z.boolean().describe(description);
}
export function overflowPolicy() {
    return z.enum(["error", "wrap", "saturate"]).default("error").describe("Overflow handling (default error)");
}
export function byteOrder() {
    return z.enum(["little", "big"]).default("little").describe("Byte order (default little)");
}
export function byteString(description) {
    return z.union([z.string(), z.array(z.number().int().min(0).max(255)).min(1)])
        .transform((value) => typeof value === "string" ? value : value.map((byte) => byte.toString(16).padStart(2, "0")).join(" "))
        .describe(description);
}
export function approximate(description) {
    const schema = z.number().finite();
    return description === undefined ? schema : schema.describe(description);
}
export function decimalPlaces() {
    return z.number().int().min(0).max(1024).optional().describe("Digits after the decimal point");
}
export function roundingMode() {
    return z.enum(["half_even", "half_up", "toward_zero", "floor", "ceiling"]).default("half_even").describe("Rounding mode (default half_even)");
}
