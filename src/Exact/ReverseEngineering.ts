import { formatBits, formatInteger, interpretBits, NumericError, parseInteger, rawBits, requireInRange, requireResultSize } from "./Numeric.js";

function address(value: bigint, width: number) {
    if (width !== 16 && width !== 32 && width !== 64) {
        throw new NumericError("INVALID_ADDRESS_WIDTH", "Address width must be 16, 32, or 64 bits");
    }
    return formatInteger(requireInRange(value, width, false));
}

type LocationKind = "virtual_address" | "relative_virtual_address" | "file_offset";

function location(input: LocationKind, output: LocationKind, declared?: LocationKind) {
    if (declared !== undefined && declared !== input) {
        throw new NumericError("TYPE_MISMATCH", `Expected ${input} for this direction, received ${declared}`);
    }
    return { inputKind: input, valueKind: output };
}

export function rvaVa(direction: "rva_to_va" | "va_to_rva", imageBaseText: string, valueText: string, addressWidth: number, valueKind?: LocationKind) {
    const imageBase = parseInteger(imageBaseText);
    const value = parseInteger(valueText);
    address(imageBase, addressWidth);
    address(value, addressWidth);
    const toVa = direction === "rva_to_va";
    const kinds = toVa ? location("relative_virtual_address", "virtual_address", valueKind)
        : location("virtual_address", "relative_virtual_address", valueKind);
    return { kind: "address", ...kinds, inputKinds: { imageBase: "image_base", value: kinds.inputKind },
        direction, addressWidth, value: address(toVa ? imageBase + value : value - imageBase, addressWidth) };
}

export function relativeTarget(instructionEndText: string, displacementText: string, addressWidth: number,
    displacementWidth?: number, displacementKind: "signed_displacement" | "raw_bits" = "signed_displacement",
    overflow: "error" | "wrap" = "error") {
    const instructionEnd = parseInteger(instructionEndText);
    const input = parseInteger(displacementText);
    address(instructionEnd, addressWidth);
    if (displacementKind === "raw_bits" && displacementWidth === undefined) {
        throw new NumericError("INVALID_WIDTH", "Raw displacement bits require displacementWidth");
    }
    // A prefixed pattern has no inherent signed width, even when it fits the address.
    if (displacementWidth === undefined && /^\s*\+?0[xXbBoO]/.test(displacementText)) {
        throw new NumericError("INVALID_WIDTH", "Prefixed displacement is ambiguous without displacementWidth. For encoded bits also set displacementKind=raw_bits");
    }
    let displacement = input;
    if (displacementWidth !== undefined) {
        displacement = displacementKind === "raw_bits" ? interpretBits(input, displacementWidth, true)
            : requireInRange(input, displacementWidth, true);
    }
    const sum = instructionEnd + displacement;
    const target = overflow === "wrap" ? rawBits(sum, addressWidth) : sum;
    const overflowed = target !== sum;
    return {
        kind: "address", valueKind: "virtual_address", operation: "relative_target", addressWidth,
        inputKinds: { instructionEnd: "virtual_address", displacement: displacementKind },
        displacementKind, displacement: formatInteger(displacement),
        ...(displacementWidth === undefined ? {} : { displacementWidth, displacementBits: formatBits(rawBits(displacement, displacementWidth), displacementWidth) }),
        value: address(target, addressWidth),
        ...(overflow === "wrap" ? { overflow, overflowed, informationLoss: overflowed } : {}),
        ...(overflowed ? { unwrapped: formatInteger(sum) } : {})
    };
}

export function indexedAddress(baseText: string, indexText: string, strideText: string, addressWidth: number) {
    const base = parseInteger(baseText);
    const index = parseInteger(indexText);
    const stride = parseInteger(strideText);
    address(base, addressWidth);
    if (stride <= 0n) throw new NumericError("INVALID_STRIDE", "Stride must be positive");
    return { kind: "address", valueKind: "virtual_address", operation: "indexed_address", addressWidth,
        inputKinds: { base: "virtual_address", index: "element_index", stride: "byte_size" },
        value: address(base + index * stride, addressWidth) };
}

export function fileRva(
    direction: "file_offset_to_rva" | "rva_to_file_offset", valueText: string,
    sectionRvaText: string, sectionFileOffsetText: string, sectionRawSizeText: string, valueKind?: LocationKind
) {
    const value = parseInteger(valueText);
    const sectionRva = parseInteger(sectionRvaText);
    const sectionFileOffset = parseInteger(sectionFileOffsetText);
    const sectionRawSize = parseInteger(sectionRawSizeText);
    if ([value, sectionRva, sectionFileOffset].some((entry) => entry < 0n) || sectionRawSize <= 0n) {
        throw new NumericError("INVALID_SECTION", "Section values must be nonnegative and raw size positive");
    }
    const toRva = direction === "file_offset_to_rva";
    const kinds = toRva ? location("file_offset", "relative_virtual_address", valueKind)
        : location("relative_virtual_address", "file_offset", valueKind);
    requireInRange(sectionRva, 32, false);
    requireInRange(sectionFileOffset, 32, false);
    requireInRange(sectionRawSize, 32, false);
    if (!toRva) requireInRange(value, 32, false);
    const sourceStart = toRva ? sectionFileOffset : sectionRva;
    const targetStart = toRva ? sectionRva : sectionFileOffset;
    const delta = value - sourceStart;
    if (delta < 0n || delta >= sectionRawSize) {
        throw new NumericError("UNMAPPED_OFFSET", "Value is outside the section's file-backed range");
    }
    const target = targetStart + delta;
    return { kind: "address", ...kinds, direction,
        inputKinds: { value: kinds.inputKind, sectionRva: "relative_virtual_address", sectionFileOffset: "file_offset", sectionRawSize: "byte_size" },
        value: formatInteger(toRva ? requireInRange(target, 32, false) : target) };
}

export function alignAddress(valueText: string, alignmentText: string, direction: "up" | "down", addressWidth: number) {
    const value = parseInteger(valueText);
    const alignment = parseInteger(alignmentText);
    address(value, addressWidth);
    if (alignment <= 0n || (alignment & (alignment - 1n)) !== 0n) {
        throw new NumericError("INVALID_ALIGNMENT", "Alignment must be a positive power of two");
    }
    const result = direction === "up" ? ((value + alignment - 1n) / alignment) * alignment : (value / alignment) * alignment;
    return { kind: "address", valueKind: "aligned_address", operation: "align", direction, addressWidth, value: address(result, addressWidth) };
}

export function fieldExtent(offsetText: string, sizeText: string, structureSizeText?: string, alignmentText?: string, validate = false) {
    const offset = parseInteger(offsetText), size = parseInteger(sizeText);
    if (offset < 0n || size < 0n) throw new NumericError("INVALID_FIELD", "Field offset and size must be nonnegative");
    const end = requireResultSize(offset + size);
    const checks = [];
    if (structureSizeText !== undefined) {
        const structureSize = parseInteger(structureSizeText);
        if (structureSize < 0n) throw new NumericError("INVALID_FIELD", "Structure size must be nonnegative");
        checks.push({ name: "bounds", passed: end <= structureSize });
        if (!validate && end > structureSize) throw new NumericError("FIELD_OUT_OF_BOUNDS", "Field extends beyond supplied structure size");
    }
    if (alignmentText !== undefined) {
        const alignment = parseInteger(alignmentText);
        if (alignment <= 0n || (alignment & (alignment - 1n)) !== 0n) throw new NumericError("INVALID_ALIGNMENT", "Alignment must be a positive power of two");
        const passed = offset % alignment === 0n;
        checks.push({ name: "alignment", passed });
        if (!validate && !passed) throw new NumericError("MISALIGNED_FIELD", "Field offset does not meet the supplied alignment");
    }
    if (validate && !checks.length) throw new NumericError("INVALID_ARGUMENTS", "Validation requires structureSize or alignment");
    return { kind: "offset", valueKind: "byte_offset", operation: "field_extent", offset: formatInteger(offset),
        inputKinds: { offset: "byte_offset", size: "byte_size" },
        size: formatInteger(size), endExclusive: formatInteger(end),
        ...(checks.length ? { checks, valid: checks.every(check => check.passed) } : {}) };
}

export function pointerConvert(valueText: string, sourceWidth: 16 | 32 | 64, targetWidth: 16 | 32 | 64, narrowing: "error" | "truncate") {
    const value = requireInRange(parseInteger(valueText), sourceWidth, false);
    const truncated = value > (1n << BigInt(targetWidth)) - 1n;
    if (truncated && narrowing === "error") throw new NumericError("OVERFLOW", "Pointer does not fit target width; request explicit truncation");
    const result = rawBits(value, targetWidth);
    return { kind: "address", valueKind: "pointer", operation: "pointer_convert", sourceWidth, targetWidth, truncated, narrowing, informationLoss: truncated,
        value: formatInteger(result), bits: formatBits(result, targetWidth) };
}
