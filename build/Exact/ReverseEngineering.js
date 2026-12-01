import { formatBits, formatInteger, NumericError, parseInteger, rawBits, requireInRange, requireResultSize } from "./Numeric.js";
function address(value, width) {
    if (width !== 16 && width !== 32 && width !== 64) {
        throw new NumericError("INVALID_ADDRESS_WIDTH", "Address width must be 16, 32, or 64 bits");
    }
    return formatInteger(requireInRange(value, width, false));
}
export function rvaVa(direction, imageBaseText, valueText, addressWidth) {
    const imageBase = parseInteger(imageBaseText);
    const value = parseInteger(valueText);
    address(imageBase, addressWidth);
    address(value, addressWidth);
    return { kind: "address", direction, addressWidth, result: address(direction === "rva_to_va" ? imageBase + value : value - imageBase, addressWidth) };
}
export function relativeTarget(instructionEndText, displacementText, addressWidth) {
    const instructionEnd = parseInteger(instructionEndText);
    const displacement = parseInteger(displacementText);
    address(instructionEnd, addressWidth);
    return { kind: "address", operation: "relative_target", addressWidth, result: address(instructionEnd + displacement, addressWidth) };
}
export function indexedAddress(baseText, indexText, strideText, addressWidth) {
    const base = parseInteger(baseText);
    const index = parseInteger(indexText);
    const stride = parseInteger(strideText);
    address(base, addressWidth);
    if (stride <= 0n)
        throw new NumericError("INVALID_STRIDE", "Stride must be positive");
    return { kind: "address", operation: "indexed_address", addressWidth, result: address(base + index * stride, addressWidth) };
}
export function fileRva(direction, valueText, sectionRvaText, sectionFileOffsetText, sectionRawSizeText) {
    const value = parseInteger(valueText);
    const sectionRva = parseInteger(sectionRvaText);
    const sectionFileOffset = parseInteger(sectionFileOffsetText);
    const sectionRawSize = parseInteger(sectionRawSizeText);
    if ([value, sectionRva, sectionFileOffset].some((entry) => entry < 0n) || sectionRawSize <= 0n) {
        throw new NumericError("INVALID_SECTION", "Section values must be nonnegative and raw size positive");
    }
    const sourceStart = direction === "file_offset_to_rva" ? sectionFileOffset : sectionRva;
    const targetStart = direction === "file_offset_to_rva" ? sectionRva : sectionFileOffset;
    const delta = value - sourceStart;
    if (delta < 0n || delta >= sectionRawSize) {
        throw new NumericError("UNMAPPED_OFFSET", "Value is outside the section's file-backed range");
    }
    return { kind: "address", direction, result: formatInteger(targetStart + delta) };
}
export function alignAddress(valueText, alignmentText, direction, addressWidth) {
    const value = parseInteger(valueText);
    const alignment = parseInteger(alignmentText);
    address(value, addressWidth);
    if (alignment <= 0n || (alignment & (alignment - 1n)) !== 0n) {
        throw new NumericError("INVALID_ALIGNMENT", "Alignment must be a positive power of two");
    }
    const result = direction === "up" ? ((value + alignment - 1n) / alignment) * alignment : (value / alignment) * alignment;
    return { kind: "address", operation: "align", direction, addressWidth, result: address(result, addressWidth) };
}
export function fieldExtent(offsetText, sizeText, structureSizeText) {
    const offset = parseInteger(offsetText), size = parseInteger(sizeText);
    if (offset < 0n || size < 0n)
        throw new NumericError("INVALID_FIELD", "Field offset and size must be nonnegative");
    const end = requireResultSize(offset + size);
    if (structureSizeText !== undefined) {
        const structureSize = parseInteger(structureSizeText);
        if (structureSize < 0n || end > structureSize)
            throw new NumericError("FIELD_OUT_OF_BOUNDS", "Field extends beyond supplied structure size");
    }
    return { kind: "offset", operation: "field_extent", offset: formatInteger(offset), size: formatInteger(size), endExclusive: formatInteger(end) };
}
export function pointerConvert(valueText, sourceWidth, targetWidth, narrowing) {
    const value = requireInRange(parseInteger(valueText), sourceWidth, false);
    const truncated = value > (1n << BigInt(targetWidth)) - 1n;
    if (truncated && narrowing === "error")
        throw new NumericError("OVERFLOW", "Pointer does not fit target width; request explicit truncation");
    const result = rawBits(value, targetWidth);
    return { kind: "address", operation: "pointer_convert", sourceWidth, targetWidth, truncated,
        value: formatInteger(result), bits: formatBits(result, targetWidth) };
}
