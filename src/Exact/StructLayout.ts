import { NumericError, parseInteger, requireInRange, requireResultSize } from "./Numeric.js";

type Field = { name: string; size: string; offset?: string; alignment?: string };

// Storage size equals natural alignment for these scalar types on both targets.
const common = {
    bool: 1, char: 1, short: 2, int: 4, "long long": 8, float: 4, double: 8, pointer: 8, size_t: 8,
    int8_t: 1, uint8_t: 1, int16_t: 2, uint16_t: 2, int32_t: 4, uint32_t: 4, int64_t: 8, uint64_t: 8
};
const abiTypes = {
    msvc_x64: { ...common, long: 4, wchar_t: 2, "long double": 8 },
    sysv_amd64: { ...common, long: 8, wchar_t: 4, "long double": 16 }
};
type Abi = keyof typeof abiTypes;
type Scalar = keyof typeof abiTypes.msvc_x64;
export const scalarTypes = Object.keys(abiTypes.msvc_x64) as Scalar[];

export function abiLayout(abi: Abi, fields: { name: string; type: Scalar; count?: string; expectedOffset?: string }[],
    pack?: number, expectedSize?: string) {
    const sizeWidth = abiTypes[abi].size_t * 8;
    let alignment = 1;
    const members = fields.map(field => {
        const elementSize = abiTypes[abi][field.type];
        const effective = Math.min(elementSize, pack ?? elementSize);
        alignment = Math.max(alignment, effective);
        const count = field.count === undefined ? 1n : parseInteger(field.count);
        if (count < 1n) throw new NumericError("INVALID_FIELD", `${field.name}: count must be positive`);
        return { name: field.name, type: field.type, count: String(count), elementSize: String(elementSize),
            size: String(requireInRange(count * BigInt(elementSize), sizeWidth, false)), alignment: String(effective) };
    });
    const layout = structLayout(members, undefined, String(alignment));
    requireInRange(BigInt(layout.minimumSize), sizeWidth, false);
    const checks = [];
    if (expectedSize !== undefined) {
        const expected = parseInteger(expectedSize);
        if (expected < 0n) throw new NumericError("INVALID_FIELD", "Expected size must be nonnegative");
        checks.push({ name: "size", expected: String(expected), actual: layout.minimumSize, passed: String(expected) === layout.minimumSize });
    }
    for (const [i, field] of fields.entries()) {
        if (field.expectedOffset === undefined) continue;
        const expected = parseInteger(field.expectedOffset);
        if (expected < 0n) throw new NumericError("INVALID_FIELD", "Expected offset must be nonnegative");
        const actual = layout.fields[i].offset;
        checks.push({ name: "offset", field: field.name, expected: String(expected), actual, passed: String(expected) === actual });
    }
    return { kind: "abi_layout", abi, exact: true, pack: pack ?? null, size: layout.minimumSize, alignment: String(alignment),
        fields: members.map((field, i) => ({ ...field, offset: layout.fields[i].offset, endExclusive: layout.fields[i].endExclusive })),
        padding: layout.gaps, ...(checks.length ? { valid: checks.every(c => c.passed), checks } : {}) };
}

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
