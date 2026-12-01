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

The original arithmetic, statistics, and trigonometry tools use IEEE-754 binary64 and may be approximate for fractional inputs. They reject unsafe integer inputs, non-finite results, and unsafe integer results. Use the exact tools below for integer work.

Every tool is annotated read-only and closed-world. The original tools still return plain number text in `content` and now also return `structuredContent` with typed error codes.

## Installation
> **Note:** Ensure you have [Node.js](https://nodejs.org/en/download) installed on your computer.

Just clone this repository and save it locally somewhere on your computer.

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

Replace `PATH\\TO\\PROJECT` with the actual path to where you cloned the repository.

> **Note:** This project comes prebuilt, so installation is easy but if you change anything in the code, rebuild the project with `npm run build`.

## Available Functions

The Math-MCP server provides the following mathematical operations:

### Integer Conversion
| Function | Description | Parameters |
|----------|-------------|------------|
| `int_convert` | Converts integer text to decimal, hex, little-endian bytes, printable ASCII, and binary | `inputs`: a string, `{ "text": "0x41", "size": 1 }`, or an array of either. `size` is an optional byte width (1-1024); omit it for minimum width. |

Each input returns `{ "input", "result", "error" }`. Conversion results contain `decimal`, `hexadecimal`, `bytes`, `ascii` (null for non-printable bytes), and `binary`. Supply integers as strings so values beyond JavaScript's safe integer range stay exact. Negative integers use two's-complement bytes.

### Exact Numbers and Bit Patterns

All exact integer inputs are strings (decimal, `0x`, `0b`, or `0o`). Results include both text and MCP `structuredContent`. The three value families are distinct: `bigint` has no signedness or fixed width; `fixed_width_integer` has an explicit width and signedness; `bitvector` is an unsigned raw bit pattern with an explicit width. Integer operations are limited to 8192-bit results and fixed-width/bitvector operations to 1024 bits.

| Tool | Purpose |
|------|---------|
| `bigint_calculate` | Exact add, subtract, multiply, exact division, quotient/remainder, modulo, power, and GCD |
| `fixed_width_calculate` | Signed/unsigned add, subtract, and multiply with `error` (default), `wrap`, or `saturate` overflow handling |
| `fixed_width_convert` | Explicit value cast, same-width signedness reinterpretation, sign extension, or zero extension |
| `bitvector_calculate` | AND, OR, XOR, NOT, logical/arithmetic shifts, rotates, extraction/insertion, individual-bit operations, and bit counts |
| `bitvector_mask` | Build a width-bounded mask from a zero-based start and length |
| `fixed_width_shift` | Distinguish logical from arithmetic right shift; arithmetic mode requires a signed fixed-width integer |
| `int_to_bytes` | Exact integer to bytes with explicit width, signedness, and endianness |
| `bytes_to_int` | Bytes to exact integer; byte count must match the declared width |
| `bytes_to_int_array` | Consecutive equal-width integers (jump tables, vtables, offset arrays), up to 1024 elements |
| `float_encode`, `float_decode` | IEEE 754 `f16`, `bf16`, `f32`, `f64` bits to and from decimal; encoding rounds to nearest even and reports `rounded` |

Byte strings are given in memory order as `ff00`, `ff 00`, `ff,00`, or IDA MCP `get_bytes` output (`0xff 0x0`), so an agent can pass `get_bytes` results through unchanged. `bitvector_calculate` also supports `byte_swap`. `float_decode` reports sign, exponent field, fraction, class (`zero`, `subnormal`, `normal`, `infinity`, `nan` with quiet bit), and the shortest decimal that re-encodes to the same bits.

`divide_exact` rejects a non-integral quotient; use `divmod` to obtain quotient and remainder. Bitvector shifts use the declared width and discard shifted-out bits; rotates preserve them.

### Typed Expressions and Scalar Mathematics

`evaluate` and its alias `calculate` parse a restricted AST. Supply `expression`, an explicit `domain` (`bigint`, `fixed_width_integer`, `bitvector`, or `number`), optional named `variables`, and `width`/`signed` when required. Exact-domain variables are integer strings. There is no JavaScript execution, property access, assignment, or arbitrary function call. Expressions are limited to 4096 characters, 256 tokens, and 64 nesting levels.

Supported operators include `+ - * / % **`, comparisons, `&& || !`, `& | ^ ~`, `<< >> >>>`, and parentheses. `**` is power and `^` is XOR. Precedence follows Python: bitwise operators bind tighter than comparisons, so `x & 0xff == 0x41` means `(x & 0xff) == 0x41`. In fixed-width signed expressions `>>` is arithmetic and `>>>` is logical; in bitvector expressions `>>` is logical. Functions include `abs`, `min`, `max`, `gcd`, `mask`, `rol`, `ror`, `ashr`, `lshr`, `popcount`, `bit_length`, and the C-style casts `sext(x, bits)` / `zext(x, bits)` (for example `base + sext(disp, 8)` applies an 8-bit signed displacement). The explicit approximate `number` domain also supports `sqrt`, `sin`, `cos`, `tan`, `log`, and `exp`. Integer division requires an integral quotient. Bitvector arithmetic is not implicitly interpreted as signed or unsigned integer arithmetic. Fixed-width arithmetic rejects overflow unless `overflow: "wrap"` or `"saturate"` is specified.

Example: `{"expression":"(base + index * stride + field_offset) & mask","domain":"bigint","variables":{"base":"0x140000000","index":"3","stride":"0x20","field_offset":"8","mask":"0xffff"}}` returns exact `0x68` with intermediate values.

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
| `statistics_calculate` | Population/sample variance and standard deviation, linear quantiles, covariance, correlation |
| `binomial_pmf`, `normal_probability` | Exact rational binomial PMF; approximate normal PDF/CDF with CDF approximation bound |
| `polynomial_roots` | Linear and quadratic roots, including complex roots |
| `numerical_root` | Bounded bisection of a safe number-domain expression in `x` |
| `numerical_integrate`, `numerical_differentiate` | Simpson integration and central differentiation with error estimates and convergence status |

Matrix and vector dimensions are explicit and limited to 32. Matrix inversion/solving uses a caller-visible pivot tolerance. Numerical methods expose tolerance, work limits, and `converged` rather than implying a guaranteed solution. Polynomial roots currently support degree 1 or 2; eigenpairs currently support 2x2 matrices.

### Reverse-Engineering Calculations

These tools only transform values supplied in the request. Use an IDA MCP to retrieve binary/database facts before calling Math MCP; Math MCP does not query IDA or infer missing addresses, sections, or types.

| Tool | Supplied facts and result |
|------|---------------------------|
| `rva_va` | Image base, RVA or VA, and address width |
| `relative_target` | End address of instruction and signed mathematical displacement |
| `indexed_address` | Base, index, stride, and address width |
| `file_rva` | File-backed section RVA, file offset, raw size, and value |
| `align_address` | Value, power-of-two alignment, direction, and address width |
| `field_extent` | Field offset, size, and optional enclosing structure size |
| `pointer_convert` | Source/target pointer width with explicit `error` or `truncate` narrowing policy |

### Arithmetic Operations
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
