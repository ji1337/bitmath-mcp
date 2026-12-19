# Math-MCP

A Model Context Protocol (MCP) server that provides basic mathematical, statistical and trigonometric functions to Large Language Models (LLMs). This server enables LLMs to perform accurate numerical calculations through a simple API.

<a href="https://glama.ai/mcp/servers/exa5lt8dgd">
  <img width="380" height="200" src="https://glama.ai/mcp/servers/exa5lt8dgd/badge" alt="Math-MCP MCP server" />
</a>

## Features

- Basic arithmetic operations (addition, subtraction, multiplication, division, sum, modulo)
- Statistical functions (mean, median, mode, min, max)
- Rounding functions (floor, ceiling, round)
- Trigonometric functions (sin, cos, tan, and their inverses; degrees/radians conversions)
- Integer base, byte, and ASCII conversion (`int_convert`, adapted from [IDA Pro MCP](https://github.com/mrexodia/ida-pro-mcp))
- Exact integer, fixed-width integer, bitvector, and reverse-engineering calculations through MCP
- Safe typed expression evaluation, exact rational/decimal arithmetic, modular number theory, complex and linear algebra, probability, and bounded numerical methods

The original arithmetic, statistics, and trigonometry tools are available in the `legacy` toolset. They use IEEE-754 binary64 and reject unsafe integer inputs, non-finite results, and unsafe integer results. Use the exact tools for integer arithmetic.

Every tool is annotated read-only and closed-world. The original tools still return plain number text in `content` and now also return `structuredContent` with typed error codes.

## Installation
> **Note:** Ensure you have [Node.js](https://nodejs.org/en/download) installed on your computer.

Clone this repository and run `npm ci` in the checkout. The checkout includes the compiled server in `build/`. Run `npm run build` after changing the TypeScript source.

Then add this server to your MCP configuration file:

```json
"math": {
  "command": "node",
  "args": ["PATH\\TO\\PROJECT\\math-mcp\\build\\index.js"]
}
```

Here is an example for OpenCode

```json
{
  "mcp": {
    "math-mcp": {
      "type": "local",
      "command": [
        "node",
        "PATH\\TO\\PROJECT\\math-mcp\\build\\index.js"
      ]
    }
  }
}
```

Replace `PATH\\TO\\PROJECT` with the actual path to the checkout.

For Codex, add the server to `config.toml`. The optional `env` setting below limits the tool catalog to integer, address, and expression tools. [Codex MCP configuration](https://learn.chatgpt.com/docs/extend/mcp#configure-with-configtoml)

```toml
[mcp_servers.math]
command = "node"
args = ["D:/Projects/math-mcp/build/index.js"]
# env = { MATH_MCP_TOOLSETS = "integer,address,expression" }
```

## Toolsets and responses

The default catalog enables `integer`, `address`, `expression`, `scalar`, and `approximate`. Set `MATH_MCP_TOOLSETS` to a comma-separated list of groups to reduce what the client needs to discover. Use `all` or `default,legacy` to include the original tool names and the `calculate` alias.

Successful calls return `structuredContent` with `ok: true` plus the calculated fields. Check `isError` and read `structuredContent.error.code` and `.message` when a registered tool rejects arguments or a calculation. A client that only reads `content` receives text, and legacy arithmetic tools still return their original plain-text values. The tool catalog advertises canonical argument names and enum values. The server also accepts unambiguous differences in capitalization or separators, such as `image_base` for `imageBase` and `shift-left` for `shift_left`.

When updating a client written for v0.2.0, enable `legacy` if it calls the original names. Read `value` for address results from `rva_va`, `relative_target`, `indexed_address`, `file_rva`, and `align_address` (previously `result`). Read `bits.hexadecimal` for fixed-width results. The `bits.binary` field is emitted only through 32 bits. Set `trace: true` to request the former default trace on `evaluate`.

## Available Functions

The Math-MCP server provides the following mathematical operations:

### Integer Conversion
| Function | Description | Parameters |
|----------|-------------|------------|
| `int_convert` | Converts integers to decimal, hex, little-endian bytes, printable ASCII, and binary | `inputs` accepts integer text, a safe JSON integer, `{ "text": "0x41", "size": 1 }`, or an array of these. Omit `size` for the minimum byte width. |

Each input returns `{ "input", "result", "error" }`. Conversion results contain `decimal`, `hexadecimal`, `bytes`, `ascii` (null for non-printable bytes), and `binary`. Supply integers as strings so values beyond JavaScript's safe integer range stay exact. Negative integers use two's-complement bytes.

### Exact Numbers and Bit Patterns

Exact integer inputs accept safe JSON integers (magnitude at most `2^53 - 1`) and integer text in decimal, `0x`, `0b`, or `0o` form. Use text outside the safe range. `bigint` represents integers without a fixed width. `fixed_width_integer` carries a width and signedness, while `bitvector` carries a width and raw bits. Exact integer results are limited to 8192 bits, and fixed-width integers and bitvectors are limited to 1024 bits.

| Tool | Purpose |
|------|---------|
| `bigint_calculate` | Exact add, subtract, multiply, exact division, quotient/remainder, modulo, power, and GCD |
| `fixed_width_calculate` | Signed/unsigned add, subtract, and multiply with `error` (default), `wrap`, or `saturate` overflow handling |
| `fixed_width_convert` | Explicit value cast, same-width signedness reinterpretation, sign extension, or zero extension |
| `bitvector_calculate` | AND, OR, XOR, NOT, logical/arithmetic shifts, rotates, extraction/insertion, individual-bit operations, and bit counts |
| `bitvector_mask` | Build a width-bounded mask from a zero-based start and length |
| `fixed_width_shift` | Distinguish logical from arithmetic right shift; arithmetic mode requires a signed fixed-width integer |
| `int_to_bytes` | Exact integer to bytes with explicit width, signedness, and endianness |
| `bytes_to_int` | Bytes to exact integer. Width defaults to the input byte count in bits. An explicit width checks the byte count. |
| `integer_view` | Interpret unsigned `bits` at a given `width` as signed and unsigned integers. Byte-aligned widths also show both byte orders. Compare optional `expected` values with `valid` and `checks`. |
| `bytes_to_int_array` | Consecutive equal-width integers (jump tables, vtables, offset arrays), up to 1024 elements |
| `float_encode`, `float_decode` | IEEE 754 `f16`, `bf16`, `f32`, `f64` bits to and from decimal; encoding rounds to nearest even and reports `rounded` |

For `bytes_to_int` and `bytes_to_int_array`, pass bytes in memory order. Accepted forms include `ff00`, `ff 00`, `ff,00`, IDA MCP `get_bytes` text (`0xff 0x0`), and a JSON byte array such as `[255, 0]`. Supply `signed` explicitly. Byte order defaults to `little`.

`bitvector_calculate` also supports `byte_swap`. `float_decode` takes an integer bit pattern. For bytes from a file, decode them with `bytes_to_int` using the file's byte order and `signed: false`, then pass `value.hexadecimal` to `float_decode`. It reports the sign, exponent field, fraction, class, and the shortest round-trip decimal for finite values. For `float_encode`, pass decimal text to control the exact value that gets rounded, including `"-0"` for negative zero. Accepted JSON numbers use their shortest decimal text.

`divide_exact` rejects a non-integral quotient; use `divmod` to obtain quotient and remainder. Bitvector shifts use the declared width and discard shifted-out bits; rotates preserve them.

### Typed Expressions and Scalar Mathematics

`evaluate` accepts a formula or named steps with optional `variables`. Choose `bigint` (default), `fixed_width_integer`, `bitvector`, `rational`, `decimal`, or `number`. The two width-bound domains require `width`, and `fixed_width_integer` also requires `signed`. Expressions are limited to 4096 characters, 256 tokens, and 64 nesting levels.

`rational` and `decimal` keep exact fractions through all steps. They support arithmetic, integer powers, comparisons, `abs`, `min`, and `max`. Use text for exact decimal inputs. Returned repeating decimals require `precision` (decimal places). Only displayed results use `rounding` (default `half_even`). For `number`, `precisionLoss` controls warnings about lost input digits and unsafe JSON integers (`warn`, `error`, or `allow`). Binary64 arithmetic remains approximate.

Supported operators include `+ - * / % **`, comparisons, `&& || !`, `& | ^ ~`, `<< >> >>>`, and parentheses. `**` is power and `^` is XOR. Bitwise operators bind tighter than comparisons, so `x & 0xff == 0x41` means `(x & 0xff) == 0x41`. In fixed-width signed expressions `>>` is arithmetic and `>>>` is logical. In bitvector expressions `>>` is logical.

Integer `/` requires an exact quotient. Use `div(a, b)` for truncation toward zero. The remainder from `%` follows the dividend's sign. Fixed-width arithmetic uses `overflow: "error"` by default and reports overflow handled with `wrap` or `saturate`. The bitvector domain supports operations on raw bits. Use a fixed-width integer domain for signed or unsigned arithmetic.

Integer functions include `gcd`, `mask`, `popcount`, `bit_length`, and the casts `sext(x, bits)` and `zext(x, bits)`, which take the low `bits` bits before extending. The functions `rol`, `ror`, `ashr`, and `lshr` require `width`; in `bigint` their operands must be unsigned bit patterns of that width. The approximate `number` domain includes `sqrt`, `cbrt`, `exp`, `log`, `log2`, `log10`, `sin`, `cos`, `tan`, `asin`, `acos`, `atan`, `atan2`, `hypot`, `floor`, `ceil`, `round`, `trunc`, `pi`, and `e`.

Pass up to 64 dependent formulas as an `expression` map or a `steps` array of `{"name":"x","expression":"1/3"}` entries. Prefer the array when a client may reorder keys. Use `return` to select named results. `trace: true` adds `parsed` and up to 32 intermediate operations per expression. The legacy `calculate` alias enables tracing by default.

For a single formula, `forEach` binds one variable to a list or a range of up to 256 inputs. Ranges exclude `stop` and default to step 1. Errors identify the step, zero-based item index or token position when available.

```json
{"expression":"13 + i * 75","forEach":{"i":{"start":0,"stop":5}},"format":"compact"}
```

`format: "compact"` shares metadata across named `results` or batch `values`. Check `details` for per-item warnings and traces. Compact integer `radix` accepts `decimal`, `hex` or `binary` and preserves the mathematical sign. Use standard output for padded raw bits.

```json
{
  "expression": {
    "items": "unit * count",
    "total": "items + fee"
  },
  "variables": { "unit": "0x20", "count": 3, "fee": "0x10" },
  "trace": true
}
```

| Tool | Purpose |
|------|---------|
| `rational_calculate` | Exact reduced fraction arithmetic and comparison; accepts integer, decimal, or `numerator/denominator` text |
| `rational_to_decimal` | Decimal conversion; repeating results require explicit decimal-place `precision` and `rounding` |
| `decimal_calculate` | Base-10 arithmetic and comparison; exact where terminating, otherwise explicit rounding |
| `modular_calculate`, `extended_gcd` | Modular arithmetic, power, inverse, and Bezout coefficients |
| `is_prime`, `factor_bounded`, `euler_phi`, `combinatorial` | Deterministic unsigned-64-bit primality, budgeted factorization, totient, factorial, combinations, permutations |

Rounding modes are `half_even`, `half_up`, `toward_zero`, `floor`, and `ceiling`. Decimal `precision` means digits after the decimal point. Rounded results carry `exact: false`; exact integers and rationals are always serialized as strings, never unsafe JSON numbers.

### Approximate Advanced Mathematics

These tools explicitly use binary64 and return `exact: false`. They reject only non-finite inputs and results (NaN, ±Infinity); large magnitudes such as `1e20` are allowed. Integers above 2^53 are not exact in binary64, so use the exact tools when an integer must stay exact. The original arithmetic tools above keep the stricter unsafe-integer rule.

| Tool | Purpose |
|------|---------|
| `complex_calculate` | Complex arithmetic, magnitude, argument, conjugate, real powers, all roots up to degree 32, exp/log/sin/cos |
| `vector_calculate` | Dot and cross product, Euclidean norm |
| `matrix_calculate` | Multiplication, transpose, Frobenius norm, determinant, inverse, linear solve, 2x2 eigenpairs |
| `statistics_calculate` | Sum, mean, median, mode, min, max, population/sample variance and standard deviation, linear quantiles, covariance, correlation |
| `binomial_pmf`, `normal_probability` | Exact rational binomial PMF; approximate normal PDF/CDF with CDF approximation bound |
| `polynomial_roots` | Linear and quadratic roots, including complex roots |
| `numerical_root` | Bounded bisection of a safe number-domain expression in `x` |
| `numerical_integrate`, `numerical_differentiate` | Simpson integration and central differentiation with error estimates and convergence status |

Matrix and vector dimensions are explicit and limited to 32. Matrix inversion/solving uses a caller-visible pivot tolerance. Numerical methods expose tolerance, work limits, and `converged` rather than implying a guaranteed solution. Polynomial roots currently support degree 1 or 2; eigenpairs currently support 2x2 matrices.

### Reverse-Engineering Calculations

Supply observed facts from the binary or database. Where exposed, `source` accepts a label or a map of input names to labels. Math MCP echoes these declarations with `sourceVerified: false`. Check `inputValidation` for defaulted, derived and unchecked inputs. `exact` describes arithmetic. `valid` reports whether supplied constraints passed.

Use `strict: true` to require explicit address widths, location kinds on VA/RVA/file conversions, byte order on byte conversions and a domain on expressions. Strict `number` expressions reject input digit loss. Single-value byte decoding can derive the width from the byte count. Missing facts return `MISSING_FACTS` with a `missing` list.

```json
{"bits":"0xfffe","width":16,"expected":{"signed":-2,"bytes":"fe ff","endianness":"little"}}
```

The example above calls `integer_view`. Shifts flag discarded one bits separately from overflow. Check `informationLoss` and warnings for truncation, wrap, saturation or rounding, including compact per-item `details`.

| Tool | Supplied facts and result |
|------|---------------------------|
| `rva_va` | Image base, RVA or VA, and address width |
| `relative_target` | Instruction end and displacement. Strict calls require `addressWidth`, `displacementWidth` and `displacementKind` (`signed_displacement` or `raw_bits`). Raw bits always require a width. |
| `indexed_address` | Base, index, stride, and address width |
| `file_rva` | File-backed section RVA, file offset, raw size, and value |
| `align_address` | Value, power-of-two alignment, direction, and address width |
| `field_extent` | Field offset and size in bytes. Pass `validate: true` with `structureSize` or `alignment` to report all constraint failures together. |
| `pointer_convert` | Source/target pointer width with explicit `error` or `truncate` narrowing policy |

### Arithmetic Operations

The arithmetic, statistics, and trigonometry tables below require the `legacy` toolset.

| Function | Description | Parameters |
|----------|-------------|------------|
| `add` | Adds two numbers together | `firstNumber`: The first addend<br>`secondNumber`: The second addend |
| `subtract` | Subtracts the second number from the first number | `minuend`: The number to subtract from (minuend)<br>`subtrahend`: The number being subtracted (subtrahend) |
| `multiply` | Multiplies two numbers together | `firstNumber`: The first number<br>`secondNumber`: The second number |
| `division` | Divides the first number by the second number | `numerator`: The number being divided (numerator)<br>`denominator`: The number to divide by (denominator) |
| `sum` | Adds any number of numbers together | `numbers`: Array of numbers to sum |
| `modulo` | Divides two numbers and returns the remainder | `numerator`: The number being divided (numerator)<br>`denominator`: The number to divide by (denominator) |
| `floor` | Rounds a number down to the nearest integer | `number`: The number to round down |
| `ceiling` | Rounds a number up to the nearest integer | `number`: The number to round up |
| `round` | Rounds a number to the nearest integer | `number`: The number to round |

### Statistical Operations
| Function | Description | Parameters |
|----------|-------------|------------|
| `mean` | Calculates the arithmetic mean of a list of numbers | `numbers`: Array of numbers to find the mean of |
| `median` | Calculates the median of a list of numbers | `numbers`: Array of numbers to find the median of |
| `mode` | Finds the most common number in a list of numbers | `numbers`: Array of numbers to find the mode of |
| `min` | Finds the minimum value from a list of numbers | `numbers`: Array of numbers to find the minimum of |
| `max` | Finds the maximum value from a list of numbers | `numbers`: Array of numbers to find the maximum of |

### Trigonometric Operations
| Function | Description | Parameters |
|----------|-------------|------------|
| `sin` | Calculates the sine of a number in radians | `number`: The number in radians to find the sine of |
| `arcsin` | Calculates the arcsine (in radians) of a number | `number`: The number to find the arcsine of |
| `cos` | Calculates the cosine of a number in radians | `number`: The number in radians to find the cosine of |
| `arccos` | Calculates the arccosine (in radians) of a number | `number`: The number to find the arccosine of |
| `tan` | Calculates the tangent of a number in radians | `number`: The number in radians to find the tangent of |
| `arctan` | Calculates the arctangent (in radians) of a number | `number`: The number to find the arctangent of |
| `radiansToDegrees` | Converts a radian value to its equivalent in degrees | `number`: The number in radians to convert to degrees |
| `degreesToRadians` | Converts a degree value to its equivalent in radians | `number`: The number in degrees to convert to radians |
