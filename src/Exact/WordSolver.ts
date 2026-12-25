import { spawnSync } from "node:child_process";
import { isAbsolute } from "node:path";
import { type Ast, evaluateWord } from "./Expression.js";
import { formatBits, NumericError, parseInteger, rawBits } from "./Numeric.js";

type Word = { width: number; signed: boolean };
const timeoutMs = 2000;

// Only validated word ASTs reach the solver. Never include input text, variable
// names, user-provided commands or options in the SMT-LIB stream.
function encode(node: Ast, names: string[], word: Word): string {
    const { width, signed } = word;
    const bv = (value: bigint) => `(_ bv${rawBits(value, width)} ${width})`;
    const binary: Record<string, string> = {
        "+": "bvadd", "-": "bvsub", "*": "bvmul", "&": "bvand", "|": "bvor", "^": "bvxor",
        "<<": "bvshl", ">>": signed ? "bvashr" : "bvlshr", ">>>": "bvlshr"
    };
    function emit(n: Ast): string {
        if (n.type === "literal") return bv(parseInteger(n.text));
        if (n.type === "variable") return "a" + names.indexOf(n.text);
        if (n.type === "unary") {
            if (n.op === "+") return emit(n.child);
            if (n.op === "-" || n.op === "~") return `(${n.op === "-" ? "bvneg" : "bvnot"} ${emit(n.child)})`;
        }
        if (n.type === "binary" && Object.hasOwn(binary, n.op)) {
            let right = emit(n.right);
            if (["<<", ">>", ">>>"].includes(n.op)) {
                if (n.right.type !== "literal") throw new NumericError("UNSUPPORTED", "Expected a literal shift count");
                // Counts are parameters in evaluate, not truncated word operands.
                const count = parseInteger(n.right.text);
                right = bv(count >= BigInt(width) ? BigInt(width) : count);
            }
            return `(${binary[n.op]} ${emit(n.left)} ${right})`;
        }
        throw new NumericError("UNSUPPORTED", "Unsupported solver operation");
    }
    return emit(node);
}

export function proveWithZ3(left: Ast, right: Ast, names: string[], word: Word) {
    const executable = process.env.BITMATH_Z3_PATH;
    if (!executable || !isAbsolute(executable)) {
        throw new NumericError("SOLVER_UNAVAILABLE", "Set BITMATH_Z3_PATH to the absolute path of a local Z3 executable");
    }
    const { width, signed } = word;
    const program = [
        "(set-logic QF_BV)", `(set-option :timeout ${timeoutMs})`,
        ...names.map((_, i) => `(declare-fun a${i} () (_ BitVec ${width}))`),
        `(assert (distinct ${encode(left, names, word)} ${encode(right, names, word)}))`,
        "(check-sat)"
    ].join("\n");
    const result = spawnSync(executable, ["-in", "-smt2", "-model"], {
        input: program, encoding: "utf8", windowsHide: true, timeout: timeoutMs + 500, maxBuffer: 256 * 1024
    });
    const unknown = (reason: string) => ({ status: "unknown", equivalent: null, verified: false, reason } as const);
    if (result.error) {
        if ("code" in result.error && result.error.code === "ETIMEDOUT") return unknown("Z3 timed out");
        throw new NumericError("SOLVER_UNAVAILABLE", "Unable to run the configured Z3 executable");
    }
    const output = result.stdout.trim();
    if (result.status !== 0 || result.stderr.trim()) return unknown("Z3 execution failed");
    if (output === "unsat") return { status: "verified", equivalent: true, verified: true } as const;
    if (!/^sat\s/.test(output) && output !== "sat") return unknown("Z3 did not decide within its limits");
    const variables: Record<string, string> = Object.create(null);
    for (const [i, name] of names.entries()) {
        const match = output.match(new RegExp(`\\(define-fun a${i}\\s+\\(\\)\\s+\\(_ BitVec ${width}\\)\\s+(#[xb][0-9a-fA-F]+)\\s*\\)`));
        // Unconstrained variables may be absent from a model. Replay below
        // ensures that only an actual witness is ever returned.
        const raw = match ? BigInt("0" + match[1].slice(1)) : 0n;
        variables[name] = String(signed ? BigInt.asIntN(width, raw) : raw);
    }
    const x = evaluateWord(left, width, signed, variables).value;
    const y = evaluateWord(right, width, signed, variables).value;
    if (x === y) return unknown("Could not reproduce Z3's counterexample");
    const describe = (value: bigint) => ({ decimal: String(value), ...formatBits(rawBits(value, width), width) });
    return { status: "counterexample", equivalent: false, verified: false,
        counterexample: { variables: { ...variables }, left: describe(x), right: describe(y) } } as const;
}
