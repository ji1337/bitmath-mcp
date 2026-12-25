<h1 align="center">
  <img src="https://raw.githubusercontent.com/ji1337/bitmath-mcp/v0.4.0/.github/bitmath-mcp.png" width="100%" alt="bitmath-mcp — Exact arithmetic for binary analysis">
</h1>

<p align="center">
  <a href="https://github.com/ji1337/bitmath-mcp/actions/workflows/ci.yml"><img src="https://github.com/ji1337/bitmath-mcp/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI status for main"></a>
  <a href="https://www.npmjs.com/package/bitmath-mcp"><img src="https://img.shields.io/npm/v/bitmath-mcp?color=cb3837" alt="npm"></a>
  &nbsp; <strong>English</strong> · <a href="https://github.com/ji1337/bitmath-mcp/blob/main/README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="#quick-start"><strong>Quick start</strong></a> &nbsp;·&nbsp;
  <a href="#working-with-binary-data">Binary analysis</a> &nbsp;·&nbsp;
  <a href="#expressions">Expressions</a> &nbsp;·&nbsp;
  <a href="#mba-simplification">MBA</a> &nbsp;·&nbsp;
  <a href="#toolsets">Toolsets</a> &nbsp;·&nbsp;
  <a href="#development">Development</a>
</p>

**bitmath-mcp** gives AI agents **exact arithmetic and data checks for reverse engineering**. It runs locally over MCP. Your disassembler or debugger supplies the bytes, addresses and types. bitmath-mcp checks what follows from them.

| Evidence | What the agent can check |
| --- | --- |
| [Memory bytes](#decode-bytes-and-check-the-interpretation) | Which signed and unsigned values fit the observed byte order? |
| [Addresses and offsets](#require-explicit-inputs) | Which virtual address and file offset correspond to an RVA? |
| [Field accesses](#reconstruct-a-structure-from-observations) | Which fields overlap, and where might there be padding? |

**Where does this x86-64 call go?** In this example, the instruction at `0x140001020` is `E8 DB FF FF FF`. The next instruction starts at `0x140001025`.

The address is 64 bits wide, but the displacement is a signed 32-bit integer. Read the last four bytes in little-endian order to get `0xffffffdb`. `relative_target` interprets that as **−37 bytes** from the next instruction, so the call lands at **`0x140001000`**.

<details>
<summary>Reproduce the calculation with <code>relative_target</code></summary>

```json
{
  "instructionEnd": "0x140001025", "addressWidth": 64,
  "displacement": "0xffffffdb", "displacementWidth": 32,
  "displacementKind": "raw_bits", "strict": true
}
```

The response preserves the encoded bits in `displacementBits`, the signed offset in `displacement` and the destination in `value`.

</details>

## Quick start

Install [Node.js LTS](https://nodejs.org/) with npm. Run the latest version from [npm](https://www.npmjs.com/package/bitmath-mcp) without cloning or building the project.

```sh
npx -y bitmath-mcp
```

The server waits for MCP messages on **stdio**. For normal use, let your client start it with one of the configurations below. The first launch downloads the package and dependencies. The examples pin `0.11.2` so you can choose when to upgrade.

### Codex

Add this table to [`~/.codex/config.toml`](https://developers.openai.com/codex/mcp/#configure-with-configtoml) and reconnect.

```toml
[mcp_servers.bitmath-mcp]
command = "npx"
args = ["-y", "bitmath-mcp@0.11.2"]
startup_timeout_sec = 60
# env = { MATH_MCP_TOOLSETS = "integer,address,expression" }
```

Leave `env` commented for the default tools. Uncomment it to limit discovery to integer, address and expression tools. For [MBA simplification](#mba-simplification), add `symbolic` to your toolsets.

<details>
<summary>Clients that use mcpServers JSON</summary>

```json
{
  "mcpServers": {
    "bitmath-mcp": {
      "command": "npx",
      "args": ["-y", "bitmath-mcp@0.11.2"]
    }
  }
}
```

</details>

<details>
<summary>OpenCode</summary>

```json
{
  "mcp": {
    "bitmath-mcp": {
      "type": "local",
      "command": ["npx", "-y", "bitmath-mcp@0.11.2"]
    }
  }
}
```

</details>

<details>
<summary>Local checkout and existing installations</summary>

```sh
git clone https://github.com/ji1337/bitmath-mcp.git
cd bitmath-mcp
npm ci
```

Set the client command to `node` and pass the absolute path to `build/index.js` as its only argument. The compiled server is included. Existing checkouts can keep their folder name, client alias and `MATH_MCP_TOOLSETS` settings. To update the Git remote, run `git remote set-url origin https://github.com/ji1337/bitmath-mcp.git`.

</details>

> [!TIP]
> Agents may skip available tools. Include this instruction in your prompt or project `AGENTS.md` for consistent use.
>
> “Use bitmath-mcp for supported calculations and conversions, including intermediate steps. Check warnings and validation results before relying on the answer.”

## Working with binary data

Each JSON example below contains the **arguments** for the named tool. Get the original bytes, types, instruction boundaries and image base from your debugger, IDA database or file first. bitmath-mcp performs calculations locally and has no connection to those sources.

### Check byte order against a known value

**Do the bytes `12 34` match the 16-bit value `0x1234` on a little-endian machine?** Ask `integer_view` to check both observations in one call.

```json
{ "bits": "0x1234", "width": 16, "expected": { "bytes": "12 34", "endianness": "little" } }
```

| Check | Result |
| --- | --- |
| Byte count | Pass · two bytes |
| Byte order | Fail · `0x1234` requires `34 12` in little-endian order |

The tool returns `ok: true` and `valid: false`. The agent can tell you exactly which assumption to revisit.

### Decode bytes and check the interpretation

Call `bytes_to_int` with bytes in memory order. Both `bytes_to_int` and `bytes_to_int_array` warn when a single multi-byte token looks like an integer. For example, `0x1234` means bytes `12 34`, which decode to `0x3412` in little-endian order. Specifying `width` checks the byte count. If omitted, the tool derives it from the bytes and records it in `inputValidation.derived`.

```json
{
  "bytes": "fe ff",
  "width": 16,
  "signed": true,
  "endianness": "little",
  "strict": true
}
```

The result gives `value.decimal = "-2"`, `value.hexadecimal = "-0x2"` and `bits.hexadecimal = "0xfffe"`. Use `value` for signed arithmetic and `bits` for the encoded pattern.

To compare the pattern with an independent reading, call `integer_view`. It returns both signed and unsigned interpretations, plus both byte orders for byte-aligned widths.

```json
{
  "bits": "0xfffe",
  "width": 16,
  "expected": { "signed": -2, "bytes": "fe ff", "endianness": "little" }
}
```

Here `valid` is `true`. When a supplied representation disagrees, inspect `checks` for the failed comparison. Omit `expected` to inspect the pattern alone.

### Transform and verify bytes

These tools belong to the `integer` group.

`byte_transform` applies up to 16 steps to 4,096 bytes in memory order. For example, swap the two bytes in each word, then clear the high bit of each byte.

```json
{ "bytes": "42 c1 44 c3", "steps": [{ "op": "swap", "groupBytes": 2 }, { "op": "and", "mask": "0x7f" }] }
```

The result contains `bytes: "41 42 43 44"`, `ascii: "ABCD"` and `informationLoss: true`. Dots stand for non-printable bytes in the ASCII preview. Groups must be complete. Other byte operations are `or` and `xor` with a mask, `rol` and `ror` with a bit count from 0 to 7, `not` and `reverse_bits`.

`byte_checksum` accepts up to 65,536 bytes, including `[]`. Choose `crc32` (ISO-HDLC), `crc32c` (Castagnoli) or `fnv1a32`. Supply an unsigned integer as `expected` to check a stored checksum. This example checks the ASCII bytes of `123456789` and returns `valid: true`.

```json
{ "algorithm": "crc32", "bytes": "31 32 33 34 35 36 37 38 39", "expected": "0xcbf43926" }
```

### Identify a constant divisor

`constant_division` verifies a positive divisor over the full 8-, 16-, 32- or 64-bit input range. Supply the raw multiplier bits and the final shift after taking the high word. This sequence divides unsigned 32-bit values by **10**.

```json
{ "width": 32, "magicBits": "0xcccccccd", "shift": 3, "pattern": "unsigned_mulhi" }
```

Let `h` be the high word of `x * magic` with the signedness of the pattern. Choose the sequence you observed.

| Pattern | Value before the final right shift |
| --- | --- |
| `unsigned_mulhi` | `h` |
| `unsigned_add` | `h + ((x - h) >> 1)` |
| `signed_mulhi` | `h` with a nonnegative multiplier |
| `signed_add` | `h + x` with a negative multiplier |

Both signed patterns shift arithmetically and then add 1 for negative dividends. Pre-shifts and restricted input ranges are unsupported. A failed match returns `valid: false` with a reason and, when possible, a counterexample. A match proves equivalence for the supplied sequence only.

### Check a field layout

Call `field_extent` with byte offsets and sizes. Setting `validate` to `true` returns the results of all supplied constraints together.

```json
{
  "offset": 6,
  "size": 4,
  "structureSize": 8,
  "alignment": 2,
  "validate": true
}
```

The offset meets the alignment requirement, but the field ends at exclusive offset 10 in an 8-byte structure. The result reports `ok: true`, `valid: false` and a failed `bounds` check.

### Reconstruct a structure from observations

For `struct_layout`, give each field a name and a byte size. Supply its observed offset or an explicit alignment for placing it after all preceding fields.

```json
{
  "structureAlignment": 4,
  "fields": [
    { "name": "tag", "offset": 0, "size": 1 },
    { "name": "value", "size": 4, "alignment": 4 },
    { "name": "tail", "offset": 8, "size": 1 }
  ]
}
```

The inferred offset is 4. The last field ends at 9, and the aligned minimum size is 12. The two three-byte gaps may contain unobserved fields. No field type, ABI or padding is assumed. Supply `structureSize` to check bounds. Overlaps fail validation unless `allowOverlap` is true, in which case they are still listed.

### Inspect floating-point data

`float_scan` reads up to 256 consecutive words in memory order. It counts every class and lists special values by index and byte offset. Set `includeNormal: true` to list every word.

```json
{ "format": "f32", "endianness": "little", "bytes": "00 00 80 3f 00 00 00 80 2a 00 c0 ff" }
```

This gives a normal value, negative zero and a quiet NaN. The NaN retains its sign and raw bits `0xffc0002a`. Its payload `0x00002a` excludes the quiet bit. For a single word use `float_decode`, which also reports `payloadWidth` and `nanKind` for NaNs.

### Compute integer lanes, ULP distance and ABI layout

These three tools also run in `validate_batch`.

**`simd_lanes`** treats lane 0 as the least significant part of a register. Use `split` with raw unsigned register bits or `pack` with an array of interpreted integers. Binary operations accept either representation on each side.

```json
{
  "operation": "add", "width": 64, "laneWidth": 16, "signed": true,
  "left": [32767, -32768, 10, -2], "right": [1, -1, 2, -2], "overflow": "saturate"
}
```

Lanes 0 and 1 saturate, giving `0xfffc000c80007fff`. Inspect `overflowIndices` and the affected lanes' `unbounded` values. Add, subtract and multiply default to an overflow error. Choose `wrap` or `saturate` explicitly. Min and max use the declared signedness. Input values must always fit.

**`float_ulp`** returns the adjacent representable values of a raw IEEE word. Supply `otherBits` for an exact step count and `maxUlps` for an inclusive check.

```json
{ "format": "f32", "bits": "0x3f800000", "otherBits": "0x3f800001", "maxUlps": 1 }
```

The distance is `"1"`. Signed zeros have distance zero but different bits. Infinities are one step beyond the finite endpoints and clamp outwards. A NaN raises `UNORDERED_NAN`.

**`abi_layout`** computes field offsets, alignment, padding and size from a declaration. Use `msvc_x64` for Windows x64 or `sysv_amd64` for System V AMD64 LP64. An optional `pack` caps member alignment in bytes. Arrays use `count`.

```json
{
  "abi": "msvc_x64", "expectedSize": 8,
  "fields": [{ "name": "tag", "type": "char" }, { "name": "value", "type": "long", "expectedOffset": 4 }]
}
```

This matches Windows x64. Changing only the ABI to `sysv_amd64` gives offset 8 and size 16, so both observations fail. Expected values never affect placement. The model covers ordinary scalar fields and fixed arrays, excluding bit-fields, nested classes, inheritance and explicit over-alignment. Use `struct_layout` for partial observations.

### Cross-check tool results

`validate_batch` runs up to 32 checks using enabled tools. Here an independent float reading must agree with a memory dump.

```json
{
  "items": [
    { "tool": "bytes_to_int", "args": { "bytes": "2a 00 c0 ff", "signed": false, "endianness": "little" }, "expected": { "width": 32 } },
    { "tool": "float_decode", "args": { "format": "f32", "bits": "0xffc0002a" }, "expected": { "nanKind": "quiet", "bits.hexadecimal": { "item": 0, "path": "bits.hexadecimal" } } }
  ]
}
```

Each item must return its own `valid` or specify scalar expectations. Comparisons preserve JSON types and can reference earlier passing items by zero-based index. Strict mode applies wherever supported. Check overall `valid`, then inspect `errors`, `mismatches` and individual results. A successful batch call can contain failed checks.

### Keep large results small

Use `"output": "compact"` on the following tools. The standard response remains the default.

| Tool | Compact result |
| --- | --- |
| `bytes_to_int_array` | Decimal strings in memory order, with shared width, signedness and byte order |
| `simd_lanes` | Decimal lanes, packed bits, overflow indices and unbounded results for those lanes |
| `float_scan` | Identical raw words grouped with all original indices. Signed zeros and distinct NaN payloads stay separate. |
| `validate_batch` | Counts, failures and diagnostics with original indices. Clean successes are omitted. |

For `evaluate`, use `"format": "compact"`. Specify `signed` and arithmetic overflow policies only for `fixed_width_integer`. In `bigint`, a width constrains bit functions without limiting arithmetic. In batch comparisons, check computed fields rather than `ok` or `inputValidation`.

### Require explicit inputs

Set `strict: true` on the following tools when defaults could change the interpretation. Missing strict-mode inputs produce `MISSING_FACTS` with an `error.missing` list. For example, omitting `endianness` from the first example returns `error.missing = ["endianness"]`.

| Tool | Additional inputs required in strict mode |
| --- | --- |
| `bytes_to_int`, `bytes_to_int_array`, `int_to_bytes` | `endianness` |
| `rva_va` | `addressWidth` and `valueKind` |
| `file_rva` | `valueKind` |
| `indexed_address`, `align_address` | `addressWidth` |
| `relative_target` | `addressWidth`, `displacementWidth` and `displacementKind` |
| `evaluate`, legacy `calculate` | `domain`. The `number` domain also rejects detected input digit loss. |

Use `virtual_address`, `relative_virtual_address` or `file_offset` for `valueKind`. The tool checks the declared kind against the conversion direction. `file_rva` maps only the file-backed range of the supplied section. PE section header fields and RVAs must fit 32 unsigned bits.

For `relative_target`, supply the address immediately after the instruction. Use `signed_displacement` for a signed value or `raw_bits` for an encoded pattern. Supply `displacementWidth` for raw bits and for nonnegative values with a `0x`, `0b` or `0o` prefix. The address and displacement can have different widths.

Out-of-range targets raise `OUT_OF_RANGE` by default. Set `"overflow": "wrap"` only when the target wraps at the address width. For a 32-bit instruction end of `0xfffffffc` and a signed displacement of `8`, the result is `0x4`. The tool reports `overflowed: true`, `informationLoss: true` and the original sum in `unwrapped`. Input range checks still apply.

> [!IMPORTANT]
> `ok` means the calculation completed. `valid` tells you whether the supplied constraints passed. The caller is responsible for verifying the source data.

<details>
<summary><strong>How to read errors, warnings and input metadata</strong></summary>

- Check `isError` and `structuredContent.ok` first. On failure, read `error.code` and `error.message`. Expression errors can also identify a step, item index or token position.
- Check `valid` and `checks` when comparing constraints. For `int_convert`, inspect each entry in `results` for its own `error`.
- Read `inputValidation.defaults`, `derived` and `unchecked` when present. Tools that expose `source` accept a label or a map of supplied input names to labels. The server reports `sourceVerified: false` because the caller supplied the evidence.
- Check `exact`, `informationLoss` and `warnings` separately. A shift can discard nonzero bits (`bitsDiscarded`) even when `overflowed` is false. Compact expressions keep item-level diagnostics in `details`.

</details>

## Expressions

Use `evaluate` for a single `expression`, an ordered array of `steps`, or one formula applied to a list or range. Send large integers and exact decimal inputs as strings. Integer text accepts decimal, `0x`, `0b` and `0o` notation with optional underscore separators.

| Domain | Use it for | Rules |
| --- | --- | --- |
| `bigint` | Exact integer arithmetic | Default. Results are limited to 8192 bits. |
| `fixed_width_integer` | Machine integers | Supply `width` and `signed`. Arithmetic overflow defaults to `error`. Choose `wrap` or `saturate` explicitly. |
| `bitvector` | Raw patterns, shifts, masks and rotations | Supply `width` in bits. Use a fixed-width integer for arithmetic. |
| `rational` | Reduced fractions | Supports exact division and integer powers. |
| `decimal` | Base-10 output | Repeating outputs need `precision` in decimal places. Rounding defaults to `half_even`. |
| `number` | Approximate functions and constants | IEEE 754 binary64. `precisionLoss` controls input conversion warnings with `warn`, `error` or `allow`. |

### Mix integer widths in one call

Use typed `evaluate` steps for concrete values. Declare `width` and `signed` on each input and cast. Other operations inherit the left step's type. A second named operand must match it.

```json
{
  "domain": "fixed_width_integer", "format": "compact",
  "steps": [
    { "name": "x", "op": "input", "value": "-1", "width": 8, "signed": true },
    { "name": "sx", "op": "cast", "from": "x", "mode": "sign_extend", "width": 32, "signed": true },
    { "name": "zx", "op": "cast", "from": "x", "mode": "zero_extend", "width": 32, "signed": false }
  ],
  "return": ["sx", "zx"]
}
```

`sx` is −1 and `zx` is 255. Compact output keeps each type in `details`. Use `reinterpret` to keep the same bits, `truncate` to keep the low bits, or `value` to apply the arithmetic overflow policy. Filtering with `return` preserves loss warnings. Keep formula steps in a separate call.

### Chain steps without rounding intermediate values

```json
{
  "domain": "decimal",
  "steps": [
    { "name": "share", "expression": "1 / 3" },
    { "name": "total", "expression": "share * 3" }
  ],
  "precision": 2,
  "rounding": "half_even",
  "format": "compact"
}
```

The returned `results` contain `{"share":"0.33","total":"1.00"}`. The second step uses the exact fraction. Only the displayed share is rounded. Add `"return": ["total"]` to request just the total.

Steps run in order and bind names within one request. An `expression` object mapping names to formulas also works if your client preserves key order.

### Apply a formula to a range

```json
{
  "domain": "bigint",
  "expression": "start + i * stride",
  "variables": { "start": "0x20", "stride": 8 },
  "forEach": { "i": { "start": 0, "stop": 4 } },
  "format": "compact",
  "radix": "hex"
}
```

The compact response contains `"values": ["0x20","0x28","0x30","0x38"]`. Ranges exclude `stop` and default to a step of 1. For irregular inputs, use a list such as `"forEach": {"i": [0, 2, 5]}`. Standard batches return full objects under `results`.

<details>
<summary><strong>Operators, output formats and limits</strong></summary>

- Integer `/` requires an exact quotient. `div(a, b)` truncates toward zero. `%` follows the dividend's sign. `**` means power and `^` means XOR.
- `010` is decimal and produces a warning in expressions. Write `0o10` for octal. The `number`, `decimal` and `rational` domains accept `.5`.
- In the `number` domain, `round(-2.5)` follows JavaScript and returns `-2`. Use `round_away(-2.5)` for C-style rounding to `-3`. Both round to nearest and differ only on negative ties.
- Shift counts and the exponent in wrapping powers use integer arithmetic independent of the result width. With unsigned 3-bit wrapping, `1 >> (4 + 4)` shifts by 8. A previous step keeps its already computed value, including any wrap.
- Bitwise operators bind tighter than comparisons. Signed fixed-width `>>` performs an arithmetic shift and `>>>` a logical shift. Use `sext`, `zext`, `mask`, `popcount` and `bit_length` for bit operations. `rol`, `ror`, `ashr` and `lshr` require a width.
- In signed fixed-width expressions, direct operands of `&`, `|`, `^` and `~` may use a full-width hexadecimal, binary or octal pattern. For example, `x & 0x80000000` tests the sign bit at width 32. The result includes a warning when the pattern is interpreted as negative. Arithmetic and decimal inputs retain signed range checks.
- Use `trace: true` to inspect the parsed expression and up to 32 intermediate operations. Compact integer output accepts `decimal`, `hex` or `binary` for `radix`. Standard output preserves padded raw bits.
- Limits are 4096 characters, 256 tokens and 64 nesting levels per formula, 64 named steps per request and 256 inputs per batch. Fixed widths range from 1 to 1024 bits.

</details>

### MBA simplification

The optional `symbolic` toolset simplifies mixed Boolean-arithmetic (MBA) expressions and checks whether two fixed-width formulas agree.

**1,206 → 11 syntax tree nodes.** Given the full `eval_mix` function, one call to `expression_simplify` reduced its return expression to this line and proved that changing `d` cannot affect the result.

```c
return ((a * b + c) ^ (b - a)) ^ 0x4d91U;
```

The built-in solver verified the result for **every** combination of four `uint32_t` inputs under 32-bit wrapping arithmetic. No C compiler or Z3 installation was needed.

<details>
<summary><strong>Try a small example</strong> · 17 nodes → 3</summary>

Enable `MATH_MCP_TOOLSETS=default,symbolic` in your [client configuration](#quick-start). Pass these arguments to `expression_simplify`.

```json
{
  "width": 32, "signed": false, "overflow": "wrap", "solver": "native",
  "expression": "(x ^ y) + ((x & y) << 1) + ((z * (z + 1)) & 1)"
}
```

The tool returns `(x + y)` with `verified: true` and `eliminatedVariables: ["z"]`. The XOR and carry terms reconstruct addition. The product of consecutive integers is even, so its low bit is always zero.

</details>

<details>
<summary><strong>Reproduce eval_mix</strong> · Full C input and verification result</summary>

Call `expression_simplify` with `syntax: "c_uint32"`, `width: 32`, `signed: false`, `overflow: "wrap"` and `solver: "native"`. Pass the full source below as `expression`.

```c
#include <stdint.h>

uint32_t eval_mix(uint32_t a, uint32_t b, uint32_t c, uint32_t d) {
    return (((0xa13d8c14 * ((0x9e3779b9 * (
        (0xe8ab7815 * (a & 0x71b3e92d) * (b & 0x9e42c576))
      + (0x62d3a980 * (a & 0x71b3e92d) * (b & 0x61bd3a89))
      + (0xb480de6e * (a & 0x8e4c16d2) * (b & 0x9e42c576))
      + (0xdea90d3b * (a & 0x8e4c16d2) * (b & 0x61bd3a89))
      + (0x4b7f2193 * (a ^ 0x71b3e92d) * (b & 0x9e42c576))
      + (0x9d2c5681 * (a & 0x71b3e92d) * (b ^ 0x9e42c576))
      + (0xefc6001f * (a | 0x71b3e92d) * (b & 0x61bd3a89))
      + (0x3190f2a7 * (a & 0x8e4c16d2) * (b | 0x9e42c576))
      + (0xa84f4e29 * (b & 0x9e42c576))
      + (0x83bcdb8a * (a & 0x71b3e92d))
      + (0xdf68c38d * (b & 0x61bd3a89))
      + (0xfb67a406 * (a & 0x8e4c16d2))
      ))
      + (0x7f4a7c14 * ((((c >> 2) << 2) + (c & 3)) + (((((d + d + 1) * (d + d + 1) * (d + d + 1)) ^ (d + d + 1)) & 7) * ((a * c) + b))))
      + (0x243f6a88 * (((-((((d + d + 1) * (d + d + 1)) >> 3) & 1)) & (~(((~a) | c) & (a | (~c))))) ^ ((~(-((((d + d + 1) * (d + d + 1)) >> 3) & 1))) & ((a | c) - (a & c)))))
      + 0x31415926)
   + 0xe9a3d94b * ((0x632be59c * ((0x740933cd + (0x20b88400 * a * a + 0x2c1b3c6d * a + 0x517cc1b7) * (0x7b470565 + (0x20b88400 * a * a + 0x2c1b3c6d * a + 0x517cc1b7) * (0x499b0c00 + (0x20b88400 * a * a + 0x2c1b3c6d * a + 0x517cc1b7) * (0xcaa00000 + (0x20b88400 * a * a + 0x2c1b3c6d * a + 0x517cc1b7) * 0xc0000000)))) * ((b ^ ((b << 9) & 0x6b3a5f00)) ^ (((b ^ ((b << 9) & 0x6b3a5f00)) << 9) & 0x6b3a5f00) ^ (((b ^ ((b << 9) & 0x6b3a5f00)) << 18) & 0x603a0000) ^ (((b ^ ((b << 9) & 0x6b3a5f00)) << 27) & 0x60000000))))
      + (0x45d9f3b1 * (
        (0xc71c71cb * (~(b & 0x5be0cd19) & (c ^ d))) +
        (0xfffffffb * (~b & (c ^ d) & 0xa41f32e6)) +
        (0x1c71c71a * (b & (c ^ 0x5be0cd19) & ~d)) +
        (0x1c71c71e * ((b & 0x5be0cd19) ^ (c & d))) +
        (0x71c71c72 * ((b ^ c) | (d & 0xa41f32e6))) +
        (0x1c71c722 * (b & c & d & 0x5be0cd19)) +
        (0xc71c71c8 * ((b | 0xa41f32e6) & (c ^ d))) +
        (0x71c71c72 * ((b ^ 0x5be0cd19) & (c | ~d))) +
        (0x55555557 * (~(b ^ d ^ 0x5be0cd19) & c)) +
        (0x38e38e37 * ((b ^ c ^ 0x5be0cd19) & d)) +
        (0x8e38e38e * (~(b | d) & (c | 0x5be0cd19))) +
        (0xe38e38e4 * (c & (b | d) & 0xa41f32e6)) +
        (0xaaaaaaa8 * ((b | 0x5be0cd19) & (c | d))) +
        (0x1c71c71c * ((b | c) ^ (d & 0x5be0cd19))) +
        (0x38e38e3a * ((b ^ d) & (c ^ 0x5be0cd19)))
      ))
      + (0x119de1f3 * (((((((a ^ c) ^ (((a ^ c) << 11) | ((a ^ c) >> 21)) ^ (((a ^ c) << 16) | ((a ^ c) >> 16))) ^ 0x7e2a91b3) << 10) | ((((a ^ c) ^ (((a ^ c) << 11) | ((a ^ c) >> 21)) ^ (((a ^ c) << 16) | ((a ^ c) >> 16))) ^ 0x7e2a91b3) >> 22)) ^ (((((a ^ c) ^ (((a ^ c) << 11) | ((a ^ c) >> 21)) ^ (((a ^ c) << 16) | ((a ^ c) >> 16))) ^ 0x7e2a91b3) << 21) | ((((a ^ c) ^ (((a ^ c) << 11) | ((a ^ c) >> 21)) ^ (((a ^ c) << 16) | ((a ^ c) >> 16))) ^ 0x7e2a91b3) >> 11)) ^ (((((a ^ c) ^ (((a ^ c) << 11) | ((a ^ c) >> 21)) ^ (((a ^ c) << 16) | ((a ^ c) >> 16))) ^ 0x7e2a91b3) << 26) | ((((a ^ c) ^ (((a ^ c) << 11) | ((a ^ c) >> 21)) ^ (((a ^ c) << 16) | ((a ^ c) >> 16))) ^ 0x7e2a91b3) >> 6))) ^ 0x51d1a2ec))
      + 0x27182818)
   + 0xd2d37423 * ((0x85a308d3 * (((~((~a) & (~((b & 0x33335555) + (b & 0xccccaaaa))))) * ((a | b) - (a ^ b))) + ((~((~a) | b)) * (~(a | (~b))))))
      + (0x3c6ef372 * (c + (((d * (d + 1) * (d + 2) * (d + 3) * (d + 4) * (d + 5)) & 15) * (a ^ b))))
      + (0xbb67ae85 * (((2 * (a | c)) - (a ^ c)) - ((a & c) << 1)))
      + 0x16180339)
   + 0xa804e535
   + (((((d * d) + d) * (((d * d) + d) + 2)) & 7) * (b + c))) ^ ((((((((b & (~a)) - ((~b) & a)) ^ ((((b & (~a)) - ((~b) & a)) << 5) | (((b & (~a)) - ((~b) & a)) >> 27)) ^ ((((b & (~a)) - ((~b) & a)) << 16) | (((b & (~a)) - ((~b) & a)) >> 16))) ^ 0xa9531f27) << 6) | (((((b & (~a)) - ((~b) & a)) ^ ((((b & (~a)) - ((~b) & a)) << 5) | (((b & (~a)) - ((~b) & a)) >> 27)) ^ ((((b & (~a)) - ((~b) & a)) << 16) | (((b & (~a)) - ((~b) & a)) >> 16))) ^ 0xa9531f27) >> 26)) ^ ((((((b & (~a)) - ((~b) & a)) ^ ((((b & (~a)) - ((~b) & a)) << 5) | (((b & (~a)) - ((~b) & a)) >> 27)) ^ ((((b & (~a)) - ((~b) & a)) << 16) | (((b & (~a)) - ((~b) & a)) >> 16))) ^ 0xa9531f27) << 22) | (((((b & (~a)) - ((~b) & a)) ^ ((((b & (~a)) - ((~b) & a)) << 5) | (((b & (~a)) - ((~b) & a)) >> 27)) ^ ((((b & (~a)) - ((~b) & a)) << 16) | (((b & (~a)) - ((~b) & a)) >> 16))) ^ 0xa9531f27) >> 10)) ^ ((((((b & (~a)) - ((~b) & a)) ^ ((((b & (~a)) - ((~b) & a)) << 5) | (((b & (~a)) - ((~b) & a)) >> 27)) ^ ((((b & (~a)) - ((~b) & a)) << 16) | (((b & (~a)) - ((~b) & a)) >> 16))) ^ 0xa9531f27) << 27) | (((((b & (~a)) - ((~b) & a)) ^ ((((b & (~a)) - ((~b) & a)) << 5) | (((b & (~a)) - ((~b) & a)) >> 27)) ^ ((((b & (~a)) - ((~b) & a)) << 16) | (((b & (~a)) - ((~b) & a)) >> 16))) ^ 0xa9531f27) >> 5))) ^ 0xa06705d4) ^ 0x2e7a9c41) ^ (0x2e7a9c41 ^ (((d | 0x4d91) ^ (d & 0xffffb26e)) ^ (((((d << 1) + 1) * ((d << 1) + 1) * ((d << 1) + 1) * ((d << 1) + 1) * ((d << 1) + 1)) ^ ((d << 1) + 1)) & 15))));
}
```

Selected fields returned by bitmath-mcp v0.10.0

```json
{
  "before": { "shape": "general", "nodes": 1206, "repeatedSubexpressions": 348 },
  "after": { "shape": "general", "nodes": 11, "repeatedSubexpressions": 0 },
  "expression": "((((a * b) + c) ^ (b - a)) ^ 0x4d91)",
  "eliminatedVariables": ["d"],
  "verificationMethod": "word_algebra",
  "verified": true
}
```

</details>

<details>
<summary><strong>Release checks</strong> · 14 C functions, 2,538,000 comparisons</summary>

| v0.10.0 regression case | Nodes before → after | What the simplifier found |
| --- | ---: | --- |
| Masked products and rotations | 1,206 → 11 | `d` has no effect on `eval_mix` |
| Mixed 32-bit and 64-bit casts | 789 → 13 | Only the low 32 bits of `a` matter, with sign extension |
| Variable rotations | 69 → 3 | `a ^ 0x5a3cU` is independent of `b` and `c` |
| Widened multiplication | 115 → 3 | `(uint64_t)x * (uint64_t)y` preserves the high half |

Node counts describe the translated expressions. For functions with locals, the input count covers assignment right-hand sides and the return expression. A smaller tree does not predict runtime speed.

All 14 development examples simplified in one call each with Z3 disabled. As a separate check, we compiled the original and simplified C functions with Clang to WebAssembly. Across the suite, **2,538,000 boundary and seeded random comparisons produced zero mismatches**. These cases were used during development, so they measure regression coverage. See [proof methods and limits](#check-fixed-width-identities-opt-in) for what `verified` means.

</details>

Enable the two symbolic tools with `MATH_MCP_TOOLSETS=default,symbolic`. Use `expression_equivalence` to check your own rewrite. If the expressions differ, a counterexample shows the inputs and both results. An `unknown` result leaves the question open.

### Check fixed-width identities (opt-in)

Set `MATH_MCP_TOOLSETS=default,symbolic` on the server and reconnect. With npm, use `npx -y bitmath-mcp@0.11.2`. These tools compare final integer words under explicit wrapping arithmetic. They do not compare intermediate overflows, CPU flags or C undefined behavior.

Call `expression_equivalence` with two expressions. Every variable ranges over all values of the declared type.

```json
{
  "width": 32, "signed": false, "overflow": "wrap",
  "left": "(x ^ y) + 2 * (x & y)", "right": "x + y"
}
```

This identity is verified in 97 assignments. For sums of independent bitwise contributions with constant coefficients, checking zero and each bit position separately covers the full domain, including position-dependent masks. Unsigned expressions can also be verified by reducing their difference modulo the word size. If these methods do not apply, the default check enumerates assignments. At 8 bits, comparing `x & (x - 1)` with `0` gives `unknown` with `maxCases: 3` and a counterexample at `x = 3` with `maxCases: 4`.

| Status | Meaning |
| --- | --- |
| `verified` | The final words agree for every input. |
| `counterexample` | Replay the returned variables to see the disagreement. |
| `unknown` | The budget ran out. Equivalence is undecided. |
| `unsupported` | An operation lies outside the supported integer subset. |

`expression_simplify` takes the same word settings and one `expression` instead of `left` and `right`. It folds constants, reconstructs masked linear combinations and simplifies repeated subexpressions. For unsigned words it also cancels rotated XOR terms and factors common products such as `t*x + t*y - 2*t*(x&y)` into `t*(x^y)`. The example below reduces to `3 * x + 3 * y + 7 * z + 2`.

```json
{ "width": 16, "signed": false, "overflow": "wrap", "expression": "3*(x^y)+6*(x&y)+7*z+2" }
```

Use integer literals, names, parentheses, `+ - * & | ^ ~` and literal shift counts. `>>` uses the declared signedness and `>>>` always shifts logically. Both tools require `width`, `signed` and `overflow: "wrap"`. Built-in checks default to 16,384 assignments, with a maximum of 65,536 and a separate node budget. Reconstruction considers up to 12 variables within that budget. `unchanged` does not imply minimality.

**C input** · Pass source text to `expression_simplify` with `syntax: "c_uint32"` or `"c_uint64"` according to the return type. The server neither compiles code nor opens files. It returns a word expression and lists eliminated variables.

```json
{
  "syntax": "c_uint32", "width": 32, "signed": false, "overflow": "wrap",
  "solver": "native",
  "expression": "uint32_t f(uint32_t x) { return ((x >> 3) << 3) + (x & 7u); }"
}
```

This returns `x`. For a single return expression, match all parameters to the unsigned return width. Use literal shift counts below the left operand's width. The 32-bit mode accepts decimal and hexadecimal literals with an optional U suffix and no casts.

With `"syntax": "c_uint64", "width": 64, "signed": false`, use `uint64_t` parameters, U/LL/ULL literals and explicit `int32_t`, `uint32_t`, `int64_t` or `uint64_t` casts. For example, `(uint64_t)(int32_t)x` sign-extends the low 32 bits. The returned `cAssumptions` specify 32-bit int, 64-bit long long, two's-complement narrowing and arithmetic signed right shifts. Signed binary arithmetic and signed left shifts are rejected. Verification compares the translated word expression to the simplified result under these assumptions.

Symbolic inputs and translated expressions allow 16,384 characters and 8,192 tokens per expression. Regular `evaluate` keeps its 4,096-character and 256-token limits.

For a single expression, `solver: "native"` checks the result against the translated input. Large unsigned expressions are split at operator boundaries. The simplifier reuses repeated subexpressions and tracks forced or inverted bits through masked XOR shifts. When present, `blocks` counts processed blocks and `projections` counts replacements proved by local decision diagrams.

**Local variables** · With `native`, pass up to 128 straight-line statements with initialized unsigned locals, reassignments and a final return. Supported patterns include masked rotations, exact constant quotients, a recognized 32-bit parallel population-count helper, and selected 32-to-64-bit products. Branches, loops, arbitrary calls, pointers and signed locals are unsupported.

For `verificationMethod: "c_statements"`, verification composes local identities and bounded checks as each statement is substituted. It does not run an independent whole-program solver. Check `rules` and `parameterWidths`. Use `cExpression` when copying the result into C. For example, a 64-bit product of two 32-bit parameters needs `(uint64_t)x * (uint64_t)y` to avoid truncation.

**Proof scope** · Both symbolic tools accept `output: "compact"`. It drops tree details and unchanged formula echoes but keeps warnings, proof limits and counterexamples. Use standard output to inspect a rejected formula. Check `status` and `scope` before relying on a result. A proof covers the final word (`word_value`) or the return bits (`return_value`). A caller's `source` label is never verified.

**Hex-Rays pseudocode** · In `expression_simplify`, use `syntax: "hexrays"` and `signed: false` for the raw return bits. Confirm the return width and wrapping arithmetic in the disassembly, even when the decompiler prints `__int64` for an EAX result.

**Shifts and assignments** · Check each `>>` against the instructions. The promoted left operand selects arithmetic shift for signed types and logical shift for unsigned types. For `int x` with bits `0x80000000`, `x >> 1` yields `0xc0000000` and `(unsigned int)x >> 1` yields `0x40000000`. Version 0.11.0 assumed logical shifts throughout. The Hex-Rays reader now accepts `+= -= *= &= |= ^= <<= >>=` on initialized scalars and supported fields. Plain `evaluate` formulas remain assignment-free.

```json
{
  "syntax": "hexrays", "width": 32, "signed": false, "overflow": "wrap", "solver": "native",
  "expression": "__int64 __fastcall f(int x, int y) { int v2; dword_401000 = 1; v2 = x ^ y; return v2 + 2 * (x & y); }"
}
```

The result is `x + y`. **Only the return word is checked.** Compare `declaredReturnWidth` with `width`. Keep any stores listed in `excludedWrites` when reproducing the function. Simple `__usercall` and `__userpurge` register annotations are checked against the requested width and returned as metadata.

Use `"endianness": "little"` or `"big"` for indexed reads and writes such as `BYTE1(x)`. On a 32-bit word, `HIBYTE(x)` selects bits 31–24 regardless of byte order. The parser also handles unsigned `__PAIR16__`, `__PAIR32__`, `__PAIR64__` and constant-count `__ROLn__` / `__RORn__` helpers for 1, 2, 4 or 8 bytes within the word. Unresolved byte promotions, variable rotations and selected remainders must cancel. Branches, pointers, global reads and general calls are unsupported.

**Verification** · On `expression_equivalence`, choose a proof method with `solver`. For single expressions, `expression_simplify` with a solver requires a final check before returning a changed formula. The original is retained on an inconclusive result.

| Solver | Behavior |
| --- | --- |
| `native` | Built-in algebra, bit-position or exhaustive checks, followed by a decision diagram if still undecided. No external process. |
| `bdd` | Independently compare output bits using reduced ordered binary decision diagrams. Replay differing inputs locally. The graph is limited to 60,000 nodes, 500,000 gate calls and recursion depth 384. Large products can exhaust these limits and return `unknown`. |
| `z3` | Optional external check. Set `BITMATH_Z3_PATH` to the absolute path of a trusted Z3 executable. Runs synchronously with a two-second solver timeout. |

The independent TypeScript implementation draws on [GAMBA](https://doi.org/10.1109/EuroSPW59978.2023.00053) for subexpression substitution and [Skees (2024)](https://arxiv.org/abs/2406.10016) for position-dependent masks.

### Numerical results

For determinants, `belowTolerance` flags small pivots while nonzero pivots still contribute to the result. Inversion and solving reject pivots at or below the threshold. Quadratic results omit the discriminant if its original magnitude falls outside binary64 range.

Bisection assumes a continuous function. It accepts a zero or requires both the bracket width and absolute residual to meet `tolerance`. When no binary64 midpoint remains, it checks the endpoint with the smaller residual against the same tolerance. Detected underflow to zero preserves the sign for bracketing. Rescale the expression if intermediate underflow makes the sign unreliable.

Simpson integration checks a second grid spacing before accepting convergence. Its error estimate can still miss features between sample points.

Correlation is undefined when either data set is constant. Standard deviation is computed independently of the representable range of the variance. A positive variance too small for binary64 raises `UNDERFLOW`.

## Toolsets

The default catalog includes the first five groups. Set `MATH_MCP_TOOLSETS` to a comma-separated list to limit discovery. Add `symbolic` for word proofs or `legacy` for the original tools. Use `all` for both. The connected client's `tools/list` response gives the full parameter schemas.

| If you need to… | Start with | Toolset |
| --- | --- | --- |
| Compare a bit pattern with its signed value or bytes | `integer_view` | `integer` |
| Check a field or convert a file offset | `field_extent`, `file_rva` | `address` |
| Chain calculations or apply a formula to a range | `evaluate` | `expression` |
| Format a fraction with explicit rounding | `rational_to_decimal` | `scalar` |
| Summarize data or solve a linear system | `statistics_calculate`, `matrix_calculate` | `approximate` |

<details>
<summary><strong>Default tools and legacy compatibility</strong></summary>

| Group | Tools |
| --- | --- |
| `integer` | `integer_view`, `int_convert`, `bytes_to_int`, `bytes_to_int_array`, `int_to_bytes`, `byte_transform`, `byte_checksum`, `constant_division`, `bigint_calculate`, `fixed_width_calculate`, `fixed_width_convert`, `fixed_width_shift`, `bitvector_calculate`, `bitvector_mask`, `simd_lanes`, `float_encode`, `float_decode`, `float_scan`, `float_ulp`, `validate_batch` |
| `address` | `rva_va`, `file_rva`, `relative_target`, `indexed_address`, `align_address`, `field_extent`, `struct_layout`, `abi_layout`, `pointer_convert` |
| `expression` | `evaluate` |
| `scalar` | `rational_calculate`, `rational_to_decimal`, `decimal_calculate`, `modular_calculate`, `extended_gcd`, `is_prime`, `factor_bounded`, `euler_phi`, `combinatorial`, `binomial_pmf` |
| `approximate` | `statistics_calculate`, `complex_calculate`, `vector_calculate`, `matrix_calculate`, `polynomial_roots`, `numerical_root`, `numerical_integrate`, `numerical_differentiate`, `normal_probability` |
| `legacy` | Original arithmetic, statistics and trigonometry tools, plus `calculate` with tracing enabled by default |
| `symbolic` | `expression_equivalence`, `expression_simplify` |

For clients upgrading from v0.2.0, read address results from `value` and fixed-width patterns from `bits.hexadecimal`. Legacy arithmetic tools retain plain-text `content`. The `size` option on `int_convert` is in **bytes**, while `width` on the typed tools is in **bits**.

</details>

## Development

Run `npm run typecheck` and `npm test` after editing TypeScript. Run `npm run build` to refresh the tracked `build/` files, then restart the MCP connection to load the new code.

---

bitmath-mcp is based on [EthanHenrickson/math-mcp](https://github.com/EthanHenrickson/math-mcp). The `int_convert` tool was adapted from [IDA Pro MCP](https://github.com/mrexodia/ida-pro-mcp). [MIT license](https://github.com/ji1337/bitmath-mcp/blob/main/LICENSE)
