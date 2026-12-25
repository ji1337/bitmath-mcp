<h1 align="center">
  <img src=".github/math-mcp.png" width="100%" alt="math-mcp — Exact arithmetic for binary analysis">
</h1>

<p align="center">
  <a href="https://github.com/ji1337/math-mcp/actions/workflows/ci.yml"><img src="https://github.com/ji1337/math-mcp/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI status for main"></a>
</p>

<p align="center">
  <a href="#quick-start"><strong>Quick start</strong></a> &nbsp;·&nbsp;
  <a href="#working-with-binary-data">Binary data</a> &nbsp;·&nbsp;
  <a href="#expressions">Expressions</a> &nbsp;·&nbsp;
  <a href="#toolsets">Toolsets</a> &nbsp;·&nbsp;
  <a href="#development">Development</a>
</p>

**Math MCP** is a local [Model Context Protocol](https://modelcontextprotocol.io/) server for agents working with binary data. It decodes bytes, converts addresses and checks structure layouts. Results keep raw bits alongside interpreted values and flag lost precision.

## Quick start

Install [Node.js LTS](https://nodejs.org/) with npm, then run these commands in the directory where you want the checkout.

```sh
git clone https://github.com/ji1337/math-mcp.git
cd math-mcp
npm ci
```

The repository includes the compiled server. Configure your client to launch `node` with the **absolute path** to `build/index.js`. Replace the example path with your checkout and restart the MCP connection. The server uses **stdio** and waits for JSON-RPC messages on stdin.

### Codex

Add this table to `~/.codex/config.toml`. Uncomment the last line for a smaller tool catalog. [Codex MCP configuration](https://learn.chatgpt.com/docs/extend/mcp#configure-with-configtoml)

```toml
[mcp_servers.math-mcp]
command = "node"
args = ["D:/Projects/math-mcp/build/index.js"]
# env = { MATH_MCP_TOOLSETS = "integer,address,expression" }
```

<details>
<summary>Clients that use mcpServers JSON</summary>

```json
{
  "mcpServers": {
    "math-mcp": {
      "command": "node",
      "args": ["/absolute/path/to/math-mcp/build/index.js"]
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
    "math-mcp": {
      "type": "local",
      "command": ["node", "/absolute/path/to/math-mcp/build/index.js"]
    }
  }
}
```

</details>

To try the connection, ask your agent to use `integer_view` on `0xfffe` with a width of 16 bits. It should report **−2 signed** and **65534 unsigned**.

> [!TIP]
> Even when Math MCP is available, agents may perform calculations without calling it. For consistent use, include the following instruction in your prompt or add it to your project's `AGENTS.md` for future sessions.
>
> “Use Math MCP for all calculations and numeric conversions it supports, including intermediate steps.”

## Working with binary data

Each JSON example below contains the **arguments** for the named tool. Get the original bytes, types, instruction boundaries and image base from your debugger, IDA database or file first. Math MCP performs calculations locally and has no connection to those sources.

### Decode bytes and check the interpretation

Call `bytes_to_int` with bytes in memory order. Specifying `width` checks the byte count. If omitted, the tool derives it from the bytes and records it in `inputValidation.derived`.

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

Use `virtual_address`, `relative_virtual_address` or `file_offset` for `valueKind`. The tool checks the declared kind against the conversion direction. `file_rva` maps only the file-backed range of the supplied section.

For `relative_target`, supply the address immediately after the instruction. Use `signed_displacement` for a signed value or `raw_bits` for an encoded pattern. Supply `displacementWidth` for raw bits and for nonnegative values with a `0x`, `0b` or `0o` prefix. The address and displacement can have different widths.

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
- With fixed-width `overflow: "wrap"`, exponentiation wraps intermediate products. The nonnegative exponent may exceed the result width.
- Bitwise operators bind tighter than comparisons. Signed fixed-width `>>` performs an arithmetic shift and `>>>` a logical shift. Use `sext`, `zext`, `mask`, `popcount` and `bit_length` for bit operations. `rol`, `ror`, `ashr` and `lshr` require a width.
- In signed fixed-width expressions, direct operands of `&`, `|`, `^` and `~` may use a full-width hexadecimal, binary or octal pattern. For example, `x & 0x80000000` tests the sign bit at width 32. The result includes a warning when the pattern is interpreted as negative. Arithmetic and decimal inputs retain signed range checks.
- Use `trace: true` to inspect the parsed expression and up to 32 intermediate operations. Compact integer output accepts `decimal`, `hex` or `binary` for `radix`. Standard output preserves padded raw bits.
- Limits are 4096 characters, 256 tokens and 64 nesting levels per formula, 64 named steps per request and 256 inputs per batch. Fixed widths range from 1 to 1024 bits.

</details>

### Numerical results

For determinants, `belowTolerance` flags small pivots while nonzero pivots still contribute to the result. Inversion and solving reject pivots at or below the threshold. Quadratic results omit the discriminant if its original magnitude falls outside binary64 range.

Bisection assumes a continuous function. It accepts a zero or requires both the bracket width and absolute residual to meet `tolerance`. When no binary64 midpoint remains, it checks the endpoint with the smaller residual against the same tolerance. Detected underflow to zero preserves the sign for bracketing. Rescale the expression if intermediate underflow makes the sign unreliable.

Simpson integration checks a second grid spacing before accepting convergence. Its error estimate can still miss features between sample points.

Correlation is undefined when either data set is constant. Standard deviation is computed independently of the representable range of the variance. A positive variance too small for binary64 raises `UNDERFLOW`.

## Toolsets

The default catalog includes the first five groups. Set `MATH_MCP_TOOLSETS` to a comma-separated list to limit discovery. Use `all` or `default,legacy` to enable the original tools as well. The connected client's `tools/list` response gives the full parameter schemas.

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
| `integer` | `integer_view`, `int_convert`, `bytes_to_int`, `bytes_to_int_array`, `int_to_bytes`, `bigint_calculate`, `fixed_width_calculate`, `fixed_width_convert`, `fixed_width_shift`, `bitvector_calculate`, `bitvector_mask`, `float_encode`, `float_decode` |
| `address` | `rva_va`, `file_rva`, `relative_target`, `indexed_address`, `align_address`, `field_extent`, `pointer_convert` |
| `expression` | `evaluate` |
| `scalar` | `rational_calculate`, `rational_to_decimal`, `decimal_calculate`, `modular_calculate`, `extended_gcd`, `is_prime`, `factor_bounded`, `euler_phi`, `combinatorial`, `binomial_pmf` |
| `approximate` | `statistics_calculate`, `complex_calculate`, `vector_calculate`, `matrix_calculate`, `polynomial_roots`, `numerical_root`, `numerical_integrate`, `numerical_differentiate`, `normal_probability` |
| `legacy` | Original arithmetic, statistics and trigonometry tools, plus `calculate` with tracing enabled by default |

For clients upgrading from v0.2.0, read address results from `value` and fixed-width patterns from `bits.hexadecimal`. Legacy arithmetic tools retain plain-text `content`. The `size` option on `int_convert` is in **bytes**, while `width` on the typed tools is in **bits**.

</details>

## Development

Run `npm run typecheck` and `npm test` after editing TypeScript. Run `npm run build` to refresh the tracked `build/` files, then restart the MCP connection to load the new code.

---

Math MCP is based on [EthanHenrickson/math-mcp](https://github.com/EthanHenrickson/math-mcp). The `int_convert` tool was adapted from [IDA Pro MCP](https://github.com/mrexodia/ida-pro-mcp). [MIT license](LICENSE)
