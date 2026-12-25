<h1 align="center">
  <img src="https://raw.githubusercontent.com/ji1337/bitmath-mcp/v0.4.0/.github/bitmath-mcp.png" width="100%" alt="bitmath-mcp · 面向二进制分析的精确计算">
</h1>

<p align="center">
  <a href="https://github.com/ji1337/bitmath-mcp/actions/workflows/ci.yml"><img src="https://github.com/ji1337/bitmath-mcp/actions/workflows/ci.yml/badge.svg?branch=main" alt="main 分支构建状态"></a>
  <a href="https://www.npmjs.com/package/bitmath-mcp"><img src="https://img.shields.io/npm/v/bitmath-mcp?color=cb3837" alt="npm"></a>
  &nbsp; <a href="https://github.com/ji1337/bitmath-mcp/blob/main/README.md">English</a> · <strong>简体中文</strong>
</p>

<p align="center">
  <a href="#快速开始"><strong>快速开始</strong></a> &nbsp;·&nbsp;
  <a href="#配合-ida-使用">配合 IDA 使用</a> &nbsp;·&nbsp;
  <a href="#从观测数据推断结构体布局">结构体布局</a> &nbsp;·&nbsp;
  <a href="#一次完成多步计算">多步计算</a> &nbsp;·&nbsp;
  <a href="#mba-化简">MBA 化简</a>
</p>

**bitmath-mcp** 是面向逆向分析的**精确计算与数据核对助手**，通过本地 MCP 服务供 AI Agent 调用。Agent 从 IDA 或调试器中取得字节、地址和类型，再用 bitmath-mcp 核对计算结果是否符合这些原始数据。

| 手头的线索 | 可以核对的问题 |
| --- | --- |
| [内存字节](#核对内存字节与整数) | 按指定字节序读取，有符号和无符号解释分别是多少？ |
| [地址与偏移](#配合-ida-使用) | 已知 RVA，对应的虚拟地址和文件偏移分别是多少？ |
| [字段访问记录](#从观测数据推断结构体布局) | 哪些字段相互重叠？哪些空隙可能是对齐填充？ |

**这条 x86-64 `call` 指令的目标地址是多少？** 假设地址 `0x140001020` 处的指令字节为 `E8 DB FF FF FF`，下一条指令从 `0x140001025` 开始。

后四个字节按小端读作 `0xffffffdb`。地址是 64 位，指令里的相对位移是 32 位有符号数。`relative_target` 算出的位移为 **−37 字节**，目标地址为 **`0x140001000`**。

<details>
<summary>展开查看 <code>relative_target</code> 调用参数</summary>

```json
{
  "instructionEnd": "0x140001025", "addressWidth": 64,
  "displacement": "0xffffffdb", "displacementWidth": 32,
  "displacementKind": "raw_bits", "strict": true
}
```

结果中的 `displacementBits` 保留原始位模式，`displacement` 给出有符号位移，`value` 给出目标地址。指令边界和原始字节仍需对照反汇编结果确认。

</details>

## 快速开始

安装带 npm 的 [Node.js LTS](https://nodejs.org/)。用下面的命令从 [npm](https://www.npmjs.com/package/bitmath-mcp) 启动最新版。首次启动需要联网下载程序和依赖。

```sh
npx -y bitmath-mcp
```

服务启动后会等待标准输入中的 MCP 消息。日常使用时，由客户端按下面的配置自动启动即可。示例固定使用 `0.11.2`，升级时请更新版本号。

### Codex

在 [`~/.codex/config.toml`](https://developers.openai.com/codex/mcp/#configure-with-configtoml) 中加入以下配置后重新连接。

```toml
[mcp_servers.bitmath-mcp]
command = "npx"
args = ["-y", "bitmath-mcp@0.11.2"]
startup_timeout_sec = 60
# env = { MATH_MCP_TOOLSETS = "integer,address,expression" }
```

保留注释即可使用默认工具集。取消最后一行的注释，只加载整数、地址和表达式工具。需要 [MBA 化简](#mba-化简)时，在工具集列表中加上 `symbolic`。

<details>
<summary>使用 mcpServers 的客户端</summary>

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
<summary>从源码安装和更新旧仓库</summary>

```sh
git clone https://github.com/ji1337/bitmath-mcp.git
cd bitmath-mcp
npm ci
```

仓库已包含编译结果。将客户端的启动命令设为 `node`，唯一参数填写 `build/index.js` 的绝对路径。

已经安装过 `math-mcp` 的用户可以保留原目录、客户端别名和 `MATH_MCP_TOOLSETS` 配置。在旧仓库目录里运行 `git remote set-url origin https://github.com/ji1337/bitmath-mcp.git` 即可更新远程地址。

</details>

> [!TIP]
> 即使已连接工具，Agent 也可能自行心算。建议在会话或项目的 `AGENTS.md` 中写明以下要求。
>
> “凡是 bitmath-mcp 支持的计算和进制转换，包括中间步骤，都使用该工具完成。采用结果前，检查警告、精度和验证状态。”

## 配合 IDA 使用

先让 Agent 从 IDA 获取原始字节、类型、位宽、指令边界和镜像基址。bitmath-mcp 只处理传入的数据，无法验证这些信息的来源。工具支持 `strict: true` 时，建议开启它，让缺失的必要信息尽早暴露。

| 要解决的问题 | 使用的工具 | 需要留意 |
| --- | --- | --- |
| 已知内存中的字节，求整数 | `bytes_to_int`、`bytes_to_int_array` | 单个 `0x1234` 仍按内存顺序读取为 `12 34`，小端结果为 `0x3412`，并附带警告 |
| 已知位模式，核对有符号值和字节序 | `integer_view` | 传入 `expected` 后检查 `valid` 和各项 `checks` |
| 区分虚拟地址、RVA 和文件偏移 | `rva_va`、`file_rva` | 文件偏移换算需要对应节的原始数据范围，PE 节头字段和 RVA 须符合 32 位无符号范围 |
| 求相对跳转目标 | `relative_target` | 使用下一条指令的地址，分别声明地址宽度和位移宽度 |
| 检查结构体字段是否越界 | `field_extent` | 传入结构体大小并设置 `validate: true`，检查 `bounds` |

### 核对内存字节与整数

**内存里的 `12 34` 和反编译窗口里的 16 位整数 `0x1234`，在小端机器上能对上吗？** 把两份数据一起交给 `integer_view`。

```json
{ "bits": "0x1234", "width": 16, "expected": { "bytes": "12 34", "endianness": "little" } }
```

| 检查项 | 结果 |
| --- | --- |
| 字节数 | 通过，长度为两个字节 |
| 字节序 | 未通过，`0x1234` 按小端存储应为 `34 12` |

返回的 `ok: true` 表示工具执行成功，`valid: false` 表示两份数据互相矛盾。此时应回到原始数据，确认读取位置和字节序。

### 哪些情况下可以让地址回绕？

仅当目标机器的地址运算确实会回绕时，才显式指定 `"overflow": "wrap"`。例如，下面的 32 位地址加上有符号位移后超过了地址范围。

```json
{
  "instructionEnd": "0xfffffffc",
  "addressWidth": 32,
  "displacement": 8,
  "displacementWidth": 8,
  "displacementKind": "signed_displacement",
  "overflow": "wrap",
  "strict": true
}
```

结果为 `0x4`，`unwrapped` 保留原始和 `0x100000004`，`overflowed` 和 `informationLoss` 均为 `true`。省略 `overflow` 时会报 `OUT_OF_RANGE`。回绕只作用于最终结果，输入仍须符合各自的位宽。

### 批量变换字节与核对校验值

以下三个工具属于 `integer` 分组。

`byte_transform` 最多按顺序执行 16 步，输入上限为 4096 字节。下面先将每组两个字节对调，再清除各字节的最高位。

```json
{ "bytes": "42 c1 44 c3", "steps": [{ "op": "swap", "groupBytes": 2 }, { "op": "and", "mask": "0x7f" }] }
```

结果为 `41 42 43 44`，ASCII 预览为 `ABCD`，`informationLoss: true` 表示掩码操作改变了原始位。不可打印字节显示为点。分组不完整会报错。还支持 `xor`、`or`、`not`、`reverse_bits` 和按字节循环移位的 `rol`、`ror`。

`byte_checksum` 支持 `crc32`（ISO-HDLC）、`crc32c`（Castagnoli）和 `fnv1a32`。最多传入 65536 字节，空输入用 `[]`。可用 `expected` 传入无符号校验值，以下示例返回 `valid: true`。

```json
{ "algorithm": "crc32", "bytes": "31 32 33 34 35 36 37 38 39", "expected": "0xcbf43926" }
```

### 识别编译器优化后的常量除法

`constant_division` 根据原始乘数位模式、字长和最终右移位数，验证整个 8、16、32 或 64 位输入范围内是否都等价于除以同一个正整数。下例等价于无符号 32 位整数除以 **10**。

```json
{ "width": 32, "magicBits": "0xcccccccd", "shift": 3, "pattern": "unsigned_mulhi" }
```

设 `h` 为按指定符号计算的乘积高半部。`unsigned_mulhi` 直接右移 `h`，`unsigned_add` 先算 `h + ((x - h) >> 1)`，其中的右移一位不计入 `shift`。有符号形式中，`signed_mulhi` 使用非负乘数，`signed_add` 使用负乘数并先将 `h` 加上原输入。两者都在算术右移后对负输入加一。

不支持预移位、负除数和只对部分输入成立的优化。匹配失败时返回 `valid: false` 和原因，能找到反例时会列出具体输入及两种结果。使用前请核对指令形式。

### 从观测数据推断结构体布局

`struct_layout` 接受字段名、字节大小和已知偏移。如果偏移未知，必须提供字段对齐值，工具会在前面所有字段的末尾按此对齐值推断位置。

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

推断出的 `value` 偏移为 4，最后一个字段的结束偏移为 9，对齐后的最小大小为 12。两段各 3 字节的空隙也可能含有尚未观察到的字段。传入 `structureSize` 可检查越界。默认情况下重叠会导致验证失败，已知是联合体时可设置 `allowOverlap: true`，结果仍会列出重叠的字段。

### 查看浮点特殊值

`float_scan` 一次按内存顺序读取最多 256 个浮点数，统计每种类别的数量，默认只列出特殊值及其下标、字节偏移、符号和原始位。设置 `includeNormal: true` 可列出全部元素。

```json
{ "format": "f32", "endianness": "little", "bytes": "00 00 80 3f 00 00 00 80 2a 00 c0 ff" }
```

依次得到正常数、负零和静默 NaN。最后一个值的原始位为 `0xffc0002a`，去掉静默位后的载荷是 `0x00002a`。单个浮点数可用 `float_decode` 查看 NaN 类型、载荷和载荷位宽。载荷的实际含义需要结合数据来源判断。

### SIMD 整数通道、ULP 距离与 ABI 布局

以下三个工具都支持放进 `validate_batch` 交叉核对。

**`simd_lanes`** 将寄存器最低位所在的通道记为 0。`split` 接收无符号寄存器位模式，`pack` 接收按声明的符号解释的整数数组。双操作数计算允许两种表示混用。

```json
{
  "operation": "add", "width": 64, "laneWidth": 16, "signed": true,
  "left": [32767, -32768, 10, -2], "right": [1, -1, 2, -2], "overflow": "saturate"
}
```

第 0、1 通道发生饱和，结果为 `0xfffc000c80007fff`。`overflowIndices` 列出溢出位置，受影响通道的 `unbounded` 保留处理前的结果。加、减、乘默认遇到溢出就报错，可显式选择 `wrap` 或 `saturate`。最小值和最大值按各通道的符号比较。输入始终要符合声明的位宽。

**`float_ulp`** 根据原始位模式求相邻可表示值。传入 `otherBits` 可计算两者相隔的步数，`maxUlps` 指定允许的最大距离。

```json
{ "format": "f32", "bits": "0x3f800000", "otherBits": "0x3f800001", "maxUlps": 1 }
```

上例相差 1 步。正负零距离为 0，`sameBits` 为假。无穷大与同号最大有限值相隔 1 步，向外取相邻值仍为该无穷大。遇到 NaN 返回 `UNORDERED_NAN`。

**`abi_layout`** 按声明顺序和指定 ABI 计算字段偏移、对齐、填充和总大小。可用 `pack` 限制成员对齐，用 `count` 声明定长数组。

```json
{
  "abi": "msvc_x64", "expectedSize": 8,
  "fields": [{ "name": "tag", "type": "char" }, { "name": "value", "type": "long", "expectedOffset": 4 }]
}
```

这组观测符合 Windows x64 MSVC 布局。只把 ABI 改为 `sysv_amd64` 后，按 System V AMD64 LP64 规则算出的偏移为 8，总大小为 16，两项检查都会失败。观测值只参与核对。当前支持普通标量和定长数组，不涵盖位域、嵌套类、继承或显式超对齐。仅掌握部分字段时可用 `struct_layout`。

### 跨工具核对结果

`validate_batch` 一次最多验证 32 项。下例用内存中的字节核对另一处读出的浮点位模式。

```json
{
  "items": [
    { "tool": "bytes_to_int", "args": { "bytes": "2a 00 c0 ff", "signed": false, "endianness": "little" }, "expected": { "width": 32 } },
    { "tool": "float_decode", "args": { "format": "f32", "bits": "0xffc0002a" }, "expected": { "nanKind": "quiet", "bits.hexadecimal": { "item": 0, "path": "bits.hexadecimal" } } }
  ]
}
```

只调用已启用的工具，支持严格模式的工具会自动开启它。每项必须有自身的 `valid` 或提供 `expected`。比较保留 JSON 类型，引用只能指向前面通过的项，下标从 0 开始。请查看整体 `valid`、出错数 `errors` 和不匹配数 `mismatches`，再逐项核对详情。

### 减少长结果的上下文占用

以下工具可传入 `"output": "compact"`，省略该参数时保留标准输出。

| 工具 | 精简结果 |
| --- | --- |
| `bytes_to_int_array` | 按内存顺序返回十进制字符串，共享位宽、符号和字节序 |
| `simd_lanes` | 十进制通道数组、完整寄存器位、溢出位置及溢出前的值 |
| `float_scan` | 相同原始位只显示一次，保留所有下标，区分正负零及不同 NaN 载荷 |
| `validate_batch` | 返回计数、失败项和诊断信息，保留原下标，省略无警告且无需补充说明的成功项 |

`evaluate` 沿用 `"format": "compact"`。只有 `fixed_width_integer` 使用 `signed` 和算术溢出策略。给 `bigint` 传位宽只影响位函数，不会限制算术结果。批量验证请比较实际计算字段，不能用 `ok` 或 `inputValidation` 代替。

### MBA 化简

可选的 `symbolic` 工具集可以化简混合布尔算术（MBA）表达式，并验证两个定宽算式是否等价。

**语法树从 1,206 个节点缩到 11 个。** 把完整的 `eval_mix` 函数交给 `expression_simplify`，一次调用就能把返回表达式化成下面这一行，并证明第四个参数 `d` 取任何值都不影响结果。

```c
return ((a * b + c) ^ (b - a)) ^ 0x4d91U;
```

按 32 位无符号回绕运算，内置验证器证明了原式和化简结果对四个 `uint32_t` 参数的**所有取值组合**都等价。整个过程无需安装 C 编译器或 Z3。

<details>
<summary><strong>试一个短例子</strong> · 17 个节点 → 3 个</summary>

在[客户端配置](#快速开始)中启用 `MATH_MCP_TOOLSETS=default,symbolic`，将以下参数传给 `expression_simplify`。

```json
{
  "width": 32, "signed": false, "overflow": "wrap", "solver": "native",
  "expression": "(x ^ y) + ((x & y) << 1) + ((z * (z + 1)) & 1)"
}
```

工具返回 `(x + y)`、`verified: true` 和 `eliminatedVariables: ["z"]`。前两项分别给出异或结果和进位，合起来就是加法。两个连续整数之积一定是偶数，所以最后一项的最低位恒为零。

</details>

<details>
<summary><strong>复现 eval_mix</strong> · 完整 C 输入与验证结果</summary>

调用 `expression_simplify` 时设置 `syntax: "c_uint32"`、`width: 32`、`signed: false`、`overflow: "wrap"` 和 `solver: "native"`，将下方完整源码作为 `expression` 传入。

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

bitmath-mcp v0.10.0 实际返回的部分字段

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
<summary><strong>发布前验证</strong> · 14 个 C 函数，2,538,000 组对拍</summary>

| v0.10.0 回归案例 | 化简前后节点数 | 化简结果说明 |
| --- | ---: | --- |
| 掩码乘积与循环移位 | 1,206 → 11 | `eval_mix` 的结果与 `d` 无关 |
| 32 位与 64 位混合强转 | 789 → 13 | `a` 只取低 32 位，再做符号扩展 |
| 可变循环移位 | 69 → 3 | 结果为 `a ^ 0x5a3cU`，与 `b`、`c` 无关 |
| 扩宽乘法 | 115 → 3 | `(uint64_t)x * (uint64_t)y` 保留乘积的高 32 位 |

节点数统计转换后的表达式。带局部变量的函数统计各次赋值右侧及返回表达式。节点减少的比例不能用来推断程序提速幅度。

关闭 Z3 后，14 个开发样例均在各自的一次调用中完成化简。我们还用 Clang 将原始 C 和化简后的 C 分别编译为 WebAssembly，使用边界值和固定种子的随机输入进行独立对拍，**共 2,538,000 组，零差异**。这些样例参与过开发，结果反映的是回归测试覆盖情况。`verified` 的含义见[验证方法与适用范围](#定宽表达式等价性与化简按需启用)。

</details>

设置 `MATH_MCP_TOOLSETS=default,symbolic` 即可启用两个符号工具。已有自己的化简结果时，用 `expression_equivalence` 判等。找到反例时，工具会给出输入和两边的计算结果。返回 `unknown` 表示尚未判定。

### 定宽表达式等价性与化简（按需启用）

为服务设置环境变量 `MATH_MCP_TOOLSETS=default,symbolic` 并重新连接。使用 npm 时可直接运行 `npx -y bitmath-mcp@0.11.2`。工具比较的是指定位宽下回绕运算的最终数值，不比较中间溢出、CPU 标志位或 C 语言未定义行为。

`expression_equivalence` 对两个表达式进行检查，所有变量都取声明类型的完整范围。

```json
{
  "width": 32, "signed": false, "overflow": "wrap",
  "left": "(x ^ y) + 2 * (x & y)", "right": "x + y"
}
```

这组恒等式检查 97 组输入即可证明。对独立位运算的常系数线性组合，检查全零和各位上的输入组合即可覆盖完整语义，也允许位运算中出现掩码。无符号表达式还可以用定宽代数规则将差式化为零。无法应用这些方法时，默认按输入组合穷举。例如在 8 位无符号语义下比较 `x & (x - 1)` 和 `0`，设置 `maxCases: 3` 会得到 `unknown`，增加到 4 就能找到反例 `x = 3`。

| 状态 | 含义 |
| --- | --- |
| `verified` | 所有输入的最终结果一致 |
| `counterexample` | 已找到反例，可用返回的变量值复算 |
| `unknown` | 超出预算，等价性未确定 |
| `unsupported` | 含有当前不支持的运算 |

`expression_simplify` 使用相同的位宽和符号设置，将 `left`、`right` 换成一个 `expression`。工具会折叠常量、重建含掩码的线性组合，并化简重复子表达式。对无符号整数，还能抵消循环移位后的异或项，或将 `t*x + t*y - 2*t*(x&y)` 提取公因式化简为 `t*(x^y)`。下例可以得到 `3 * x + 3 * y + 7 * z + 2`。

```json
{ "width": 16, "signed": false, "overflow": "wrap", "expression": "3*(x^y)+6*(x&y)+7*z+2" }
```

支持整数字面量、变量、括号、`+ - * & | ^ ~` 和移位次数为字面量的移位。`>>` 按声明的符号右移，`>>>` 始终逻辑右移。必须指定 `width`、`signed`、`overflow: "wrap"`。内置验证默认上限为 16,384 组输入，最高可设为 65,536 组，另有节点预算。半线性重建在预算内最多考虑 12 个变量。`unchanged` 不代表原式已经最简。

**直接传入 C 函数** · 按返回类型选择 `syntax: "c_uint32"` 或 `"c_uint64"`。把源码文本放入 `expression` 即可，无需编译。工具不读取文件路径，结果会列出化简后消失的变量。

```json
{
  "syntax": "c_uint32", "width": 32, "signed": false, "overflow": "wrap",
  "solver": "native",
  "expression": "uint32_t f(uint32_t x) { return ((x >> 3) << 3) + (x & 7u); }"
}
```

上例返回 `x`。只有一条 return 时，参数与返回类型须统一为所选位宽的无符号类型。移位次数须为小于左操作数位宽的非负整数字面量。32 位模式允许十进制和十六进制常量带 U 后缀，不支持强制类型转换。

使用 `"syntax": "c_uint64", "width": 64, "signed": false` 时，参数为 `uint64_t`，支持 U、LL、ULL 后缀及 `int32_t`、`uint32_t`、`int64_t`、`uint64_t` 强转。例如 `(uint64_t)(int32_t)x` 将低 32 位符号扩展到 64 位。返回的 `cAssumptions` 列出所用假设，包括 32 位 int、64 位 long long、补码截断和有符号算术右移。拒绝有符号二元算术和有符号左移。工具在这些假设下验证转换后的定宽表达式与化简结果是否等价。

符号工具的输入和转换后的表达式分别限制为 16,384 个字符、8,192 个词法单元。普通 `evaluate` 仍限制为 4,096 个字符、256 个词法单元。

对单个表达式，`solver: "native"` 会将化简结果与转换后的原式整体判等。工具沿运算符拆分大型无符号表达式，复用重复子表达式，并在移位异或链中跟踪被置位或取反的比特。可选字段 `blocks` 表示处理的块数，`projections` 表示局部判定图证明的常量或变量替换次数。

**局部变量** · 使用 `native` 时可传入最多 128 条顺序执行的语句，包括带初值的无符号局部变量声明、重新赋值和末尾的 return。可处理带掩码的循环移位、可证明精确的常量除法、特定的 32 位并行置位计数辅助函数和部分 32 位扩宽乘法。不支持分支、循环、任意函数调用、指针和有符号局部变量。

`verificationMethod: "c_statements"` 表示按赋值顺序替换，组合局部恒等式和有界验证结果，未额外运行独立的整函数求解器。可查看 `rules` 和 `parameterWidths`。复制回 C 时应使用 `cExpression`，例如两个 32 位参数做 64 位乘法时需写成 `(uint64_t)x * (uint64_t)y`，以免乘积提前截断。

**验证范围** · 两个符号工具都支持 `output: "compact"`。精简模式省去语法树细节和未改动的原公式，保留警告、验证限制和反例。查看被否决的公式请用标准模式。先看 `status` 和 `scope`，证明只覆盖最终定宽值（`word_value`）或返回位（`return_value`）。`source` 由调用方声明，工具不核实来源。

**Hex-Rays 伪代码** · 向 `expression_simplify` 传入 `syntax: "hexrays"` 和 `signed: false` 表示检查返回位模式。请从汇编确认返回位宽和回绕语义。即使反编译器把 EAX 返回值标成 `__int64`，工具也以调用方提供的位宽为准。

**移位与赋值** · 请对照指令核实每处 `>>`。左操作数经整数提升后，有符号类型做算术右移，无符号类型做逻辑右移。若 `int x` 的位模式为 `0x80000000`，则 `x >> 1` 得到 `0xc0000000`，`(unsigned int)x >> 1` 得到 `0x40000000`。0.11.0 版统一按逻辑右移处理。新版 Hex-Rays 入口还支持对已初始化的标量和支持的局部字段使用 `+= -= *= &= |= ^= <<= >>=`。普通 `evaluate` 公式仍不允许赋值。

```json
{
  "syntax": "hexrays", "width": 32, "signed": false, "overflow": "wrap", "solver": "native",
  "expression": "__int64 __fastcall f(int x, int y) { int v2; dword_401000 = 1; v2 = x ^ y; return v2 + 2 * (x & y); }"
}
```

结果为 `x + y`。**只验证返回值**。请核对原型中的 `declaredReturnWidth` 和调用时的 `width`。还原完整函数时仍需保留 `excludedWrites` 中列出的写入。工具会检查简单的 `__usercall`、`__userpurge` 寄存器标注与所选位宽是否一致，并返回寄存器名称。

读写 `BYTE1(x)` 等按内存顺序编号的字段时，须提供 `"endianness": "little"` 或 `"big"`。对于 32 位变量，`HIBYTE(x)` 始终取第 31 至 24 位。还支持无符号拼接 `__PAIR16__`、`__PAIR32__`、`__PAIR64__` 和不超过当前位宽的 1、2、4、8 字节常量旋转 `__ROLn__` / `__RORn__`。结果必须与无法确定的字节提升、变量旋转及部分余数无关。不支持分支、指针、全局读取或任意函数调用。

**指定验证方式** · 在 `expression_equivalence` 中用 `solver` 选择判等方式。使用 `expression_simplify` 化简单个表达式时，指定该参数会对化简结果再做一次检查，无法确认时保留原式。

| 选项 | 行为 |
| --- | --- |
| `native` | 先用内置代数规则、按位验证或穷举，仍无法确定时尝试判定图。全程无需外部进程。 |
| `bdd` | 直接用约简有序二叉判定图逐位比较，发现反例后本地复算。上限为 60,000 个节点、500,000 次逻辑门调用和 384 层递归。大规模乘法可能触及上限并返回 `unknown`。 |
| `z3` | 可选外部检查，需设置 `BITMATH_Z3_PATH` 指向可信 Z3 可执行文件的绝对路径。同步运行，求解超时为 2 秒。 |

本项目用 TypeScript 独立实现，子表达式替换参考 [GAMBA](https://doi.org/10.1109/EuroSPW59978.2023.00053)，按位处理掩码参考 [Skees 的半线性 MBA 论文](https://arxiv.org/abs/2406.10016)。

## 一次完成多步计算

移位次数和回绕幂运算的指数按独立整数求值。例如在 3 位无符号回绕运算中，`1 >> (4 + 4)` 会右移 8 位。引用前一步时使用该步已计算出的值，包括已经发生的回绕。

**混合位宽** · 用 `evaluate` 计算具体数值。只在输入和转换步骤声明 `width`、`signed`。运算沿用左侧步骤的类型，右侧引用的步骤也必须同类型。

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

符号扩展得到 −1，零扩展得到 255。精简模式在 `details` 中保留各步类型。`reinterpret` 保持位模式，`truncate` 只保留低位，`value` 按算术溢出策略转换。用 `return` 筛选结果仍会保留信息丢失警告。公式步骤需单独调用。

使用 `evaluate` 的 `steps` 引用前面的结果。大整数和精确小数用字符串传入，避免客户端提前舍入。

```json
{
  "domain": "rational",
  "steps": [
    { "name": "share", "expression": "1 / 3" },
    { "name": "total", "expression": "share * 3" }
  ],
  "return": ["total"]
}
```

分数在中间步骤保持精确，最终结果为 `1`。重复套用同一个公式时可以用 `forEach`，每次支持一个迭代变量，最多 256 项。

更多示例见英文版的[表达式](https://github.com/ji1337/bitmath-mcp/blob/main/README.md#expressions)、[工具分组](https://github.com/ji1337/bitmath-mcp/blob/main/README.md#toolsets)和[开发说明](https://github.com/ji1337/bitmath-mcp/blob/main/README.md#development)。

---

本项目基于 [EthanHenrickson/math-mcp](https://github.com/EthanHenrickson/math-mcp)。`int_convert` 改编自 [IDA Pro MCP](https://github.com/mrexodia/ida-pro-mcp)。采用 [MIT 许可证](https://github.com/ji1337/bitmath-mcp/blob/main/LICENSE)。
