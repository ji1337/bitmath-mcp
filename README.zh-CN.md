<h1 align="center">
  <img src="https://raw.githubusercontent.com/ji1337/bitmath-mcp/v0.4.0/.github/bitmath-mcp.png" width="100%" alt="bitmath-mcp · 面向二进制分析的精确计算">
</h1>

<p align="center">
  <a href="https://github.com/ji1337/bitmath-mcp/actions/workflows/ci.yml"><img src="https://github.com/ji1337/bitmath-mcp/actions/workflows/ci.yml/badge.svg?branch=main" alt="main 分支构建状态"></a>
  <a href="https://www.npmjs.com/package/bitmath-mcp"><img src="https://img.shields.io/npm/v/bitmath-mcp?color=cb3837" alt="npm"></a>
  &nbsp; <a href="https://github.com/ji1337/bitmath-mcp/blob/main/README.md">English</a> · <strong>简体中文</strong>
</p>

**bitmath-mcp** 是一个在本地运行的 MCP 服务。它在 [Math MCP](https://github.com/EthanHenrickson/math-mcp) 的基础上增加了定宽整数运算、字节序检查、地址换算和结构体布局验证，让 AI Agent 能对照原始数据检查自己的推断。

**内存里的 `12 34` 和反编译窗口里的 16 位整数 `0x1234`，在小端机器上能对上吗？** 把两份数据一起交给 `integer_view`。

```json
{ "bits": "0x1234", "width": 16, "expected": { "bytes": "12 34", "endianness": "little" } }
```

| 检查项 | 结果 |
| --- | --- |
| 字节数 | 通过，长度为两个字节 |
| 字节序 | 未通过，`0x1234` 按小端存储应为 `34 12` |

返回的 `ok: true` 表示工具执行成功，`valid: false` 表示两份数据互相矛盾。此时应回到原始数据，确认读取位置和字节序。

## 快速开始

安装带 npm 的 [Node.js LTS](https://nodejs.org/)。用下面的命令从 [npm](https://www.npmjs.com/package/bitmath-mcp) 启动最新版。首次启动需要联网下载程序和依赖。

```sh
npx -y bitmath-mcp
```

服务启动后会等待标准输入中的 MCP 消息。日常使用时，由客户端按下面的配置自动启动即可。示例固定使用 `0.4.0`，升级时请更新版本号。

### Codex

在 [`~/.codex/config.toml`](https://developers.openai.com/codex/mcp/#configure-with-configtoml) 中加入以下配置后重新连接。

```toml
[mcp_servers.bitmath-mcp]
command = "npx"
args = ["-y", "bitmath-mcp@0.4.0"]
startup_timeout_sec = 60
# env = { MATH_MCP_TOOLSETS = "integer,address,expression" }
```

**主要做逆向分析时，建议取消最后一行的注释**，只加载整数、地址和表达式工具。需要统计、矩阵或数值求根时，保留注释即可使用全部默认工具。

<details>
<summary>使用 mcpServers 的客户端</summary>

```json
{
  "mcpServers": {
    "bitmath-mcp": {
      "command": "npx",
      "args": ["-y", "bitmath-mcp@0.4.0"]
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
| 区分虚拟地址、RVA 和文件偏移 | `rva_va`、`file_rva` | 文件偏移换算需要对应节的原始数据范围 |
| 求相对跳转目标 | `relative_target` | 使用下一条指令的地址，分别声明地址宽度和位移宽度 |
| 检查结构体字段是否越界 | `field_extent` | 传入结构体大小并设置 `validate: true`，检查 `bounds` |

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

## 一次完成多步计算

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
