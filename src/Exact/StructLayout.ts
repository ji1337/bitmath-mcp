import { NumericError, parseInteger, requireResultSize } from "./Numeric.js";

type Field = { name: string; size: string; offset?: string; alignment?: string };

function alignmentOf(text: string) {
    const n = parseInteger(text);
    if (n <= 0n || (n & (n - 1n)) !== 0n) throw new NumericError("INVALID_ALIGNMENT", "Alignment must be a positive power of two");
    return n;
}

function alignUp(n: bigint, alignment: bigint) {
    return requireResultSize((n + alignment - 1n) & -alignment);
}

// Offsets are relative to the start of the structure. Do not infer ABI alignment from size.
export function structLayout(fields: Field[], structureSize?: string, structureAlignment?: string, allowOverlap = false) {
    const size = structureSize === undefined ? undefined : parseInteger(structureSize);
    if (size !== undefined && size < 0n) throw new NumericError("INVALID_FIELD", "Structure size must be nonnegative");
    const alignment = structureAlignment === undefined ? undefined : alignmentOf(structureAlignment);
    const names = new Set<string>();
    let extent = 0n;
    const spans = fields.map(field => {
        if (names.has(field.name)) throw new NumericError("INVALID_FIELD", `Duplicate field name: ${field.name}`);
        names.add(field.name);
        const length = parseInteger(field.size);
        if (length <= 0n) throw new NumericError("INVALID_FIELD", `${field.name}: size must be positive`);
        const align = field.alignment === undefined ? undefined : alignmentOf(field.alignment);
        if (field.offset === undefined && align === undefined) {
            throw new NumericError("MISSING_FACTS", `${field.name}: supply offset or alignment to place this field`);
        }
        const start = field.offset === undefined ? alignUp(extent, align!) : parseInteger(field.offset);
        if (start < 0n) throw new NumericError("INVALID_FIELD", `${field.name}: offset must be relative to the structure start`);
        const end = requireResultSize(start + length);
        if (end > extent) extent = end;
        return { name: field.name, start, end, length, align, inferred: field.offset === undefined };
    });
    spans.sort((a, b) => a.start < b.start ? -1 : a.start > b.start ? 1 : 0);
    const minimumSize = alignment === undefined ? extent : alignUp(extent, alignment);
    const gaps = [];
    let covered = 0n;
    const layout = spans.map(field => {
        const { name, start, end, length, align, inferred } = field;
        const gapEnd = size !== undefined && size < start ? size : start;
        if (covered < gapEnd) gaps.push({ offset: String(covered), size: String(gapEnd - covered) });
        if (covered < end) covered = end;
        const overlaps = spans.filter(other => other !== field && other.start < end && other.end > start).map(other => other.name);
        const aligned = align === undefined || start % align === 0n;
        const inBounds = size === undefined || end <= size;
        return { name, offset: String(start), size: String(length), endExclusive: String(end), inferred,
            ...(align === undefined ? {} : { alignment: String(align), aligned }),
            ...(size === undefined ? {} : { inBounds }),
            ...(overlaps.length ? { overlaps } : {}),
            valid: aligned && inBounds && (allowOverlap || !overlaps.length) };
    });
    const boundary = size ?? minimumSize;
    if (covered < boundary) gaps.push({ offset: String(covered), size: String(boundary - covered) });
    const sizeAligned = size === undefined || alignment === undefined || size % alignment === 0n;
    return { kind: "struct_layout", exact: true, valid: sizeAligned && layout.every(f => f.valid),
        extent: String(extent), minimumSize: String(minimumSize), allowOverlap,
        ...(size === undefined ? {} : { structureSize: String(size) }),
        ...(alignment === undefined ? {} : { structureAlignment: String(alignment) }),
        ...(size !== undefined && alignment !== undefined ? { sizeAligned } : {}),
        fields: layout, gaps };
}
