import { type Ast, evaluateWord, show } from "./Expression.js";
import { formatBits, parseInteger, rawBits } from "./Numeric.js";

type Gate = "&" | "|" | "^";
type Decision = { rank: number; low: number; high: number };
const limit = Symbol("decision diagram budget");

// Reduced ordered binary decision diagrams. Each call owns its unique table:
// two bit functions have equal roots iff they agree on every assignment.
class Diagram {
    readonly nodes: Decision[] = [];
    private readonly unique = new Map<string, number>();
    private readonly memo = new Map<string, number>();
    constructor(private remaining = 500_000, private readonly maxNodes = 60_000) {}

    branch(rank: number, low: number, high: number) {
        if (low === high) return low;
        const key = `${rank}:${low}:${high}`;
        const known = this.unique.get(key);
        if (known !== undefined) return known;
        if (this.nodes.length >= this.maxNodes) throw limit;
        // IDs 0 and 1 are the terminal values.
        const id = this.nodes.push({ rank, low, high }) + 1;
        this.unique.set(key, id);
        return id;
    }

    gate(op: Gate, a: number, b: number, depth = 0): number {
        if (--this.remaining < 0 || depth > 384) throw limit;
        if (a > b) [a, b] = [b, a];
        if (a === b) return op === "^" ? 0 : a;
        if (a === 0) return op === "&" ? 0 : b;
        if (a === 1 && op !== "^") return op === "|" ? 1 : b;
        const key = `${a}${op}${b}`;
        const known = this.memo.get(key);
        if (known !== undefined) return known;
        const x = this.nodes[a - 2], y = this.nodes[b - 2];
        const rank = Math.min(x?.rank ?? Infinity, y.rank);
        const low = this.gate(op, x?.rank === rank ? x.low : a, y.rank === rank ? y.low : b, depth + 1);
        const high = this.gate(op, x?.rank === rank ? x.high : a, y.rank === rank ? y.high : b, depth + 1);
        const result = this.branch(rank, low, high);
        this.memo.set(key, result);
        return result;
    }
}

// Lower the parsed operators independently of the algebraic simplifier.
// Each word is stored least-significant bit first. Variable order interleaves
// operands at each position, starting with the most significant position.
function emitter(diagram: Diagram, names: string[], width: number, signed: boolean) {
    const memo = new Map<string, number[]>();
    const bits = (f: (i: number) => number) => Array.from({ length: width }, (_, i) => f(i));
    const gate = (op: Gate, a: number, b: number) => diagram.gate(op, a, b);
    function add(x: number[], y: number[], carry = 0) {
        return bits(i => {
            const p = gate("^", x[i], y[i]);
            const sum = gate("^", p, carry);
            carry = gate("|", gate("&", x[i], y[i]), gate("&", p, carry));
            return sum;
        });
    }
    const invert = (x: number[]) => x.map(b => gate("^", 1, b));
    function emit(node: Ast): number[] {
        const key = show(node);
        const hit = memo.get(key);
        if (hit) return hit;
        const word = lower(node);
        memo.set(key, word);
        return word;
    }
    function lower(node: Ast): number[] {
        if (node.type === "literal") {
            const n = parseInteger(node.text);
            return bits(i => Number((n >> BigInt(i)) & 1n));
        }
        if (node.type === "variable") {
            const index = names.indexOf(node.text);
            return bits(i => diagram.branch((width - 1 - i) * names.length + index, 0, 1));
        }
        if (node.type === "unary") {
            const x = emit(node.child);
            if (node.op === "+") return x;
            if (node.op === "~") return invert(x);
            if (node.op === "-") return add(invert(x), bits(() => 0), 1);
        }
        if (node.type !== "binary") throw limit;
        const x = emit(node.left);
        if (node.op === "<<" || node.op === ">>" || node.op === ">>>") {
            if (node.right.type !== "literal") throw limit;
            const count = Number(parseInteger(node.right.text));
            const fill = signed && node.op === ">>" ? x[width - 1] : 0;
            return bits(i => node.op === "<<" ? x[i - count] ?? 0 : x[i + count] ?? fill);
        }
        const y = emit(node.right);
        const op = node.op;
        if (op === "&" || op === "|" || op === "^") return bits(i => gate(op, x[i], y[i]));
        if (op === "+") return add(x, y);
        if (op === "-") return add(x, invert(y), 1);
        if (op === "*") {
            let product = bits(() => 0);
            for (let j = 0; j < width; j++) {
                if (!y[j]) continue;
                product = add(product, bits(i => i < j ? 0 : gate("&", x[i-j], y[j])));
            }
            return product;
        }
        throw limit;
    }
    return emit;
}

// Compare all output wires to terminals and input wires in one small graph.
// Failure to build it simply leaves this subtree intact.
export function simpleWord(node: Ast, width: number, names: string[]): Ast | undefined {
    const emit = emitter(new Diagram(40_000, 4096), names, width, false);
    try {
        const output = emit(node);
        if (output.every(id => id < 2)) {
            const value = output.reduceRight((n, bit) => (n << 1n) | BigInt(bit), 0n);
            return { type: "literal", text: String(value) };
        }
        for (const text of names) {
            const word: Ast = { type: "variable", text };
            const input = emit(word);
            if (output.every((id, i) => id === input[i])) return word;
        }
    } catch (error) {
        if (error !== limit) throw error;
    }
}

export function proveWithDiagram(left: Ast, right: Ast, names: string[], { width, signed }: {width: number; signed: boolean}) {
    const diagram = new Diagram(), emit = emitter(diagram, names, width, signed);
    const unknown = (reason: string) => ({ equivalent: null, status: "unknown", verified: false, reason,
        decisionNodes: diagram.nodes.length } as const);
    try {
        const a = emit(left), b = emit(right);
        const bit = a.findIndex((id, i) => id !== b[i]);
        const decisionNodes = diagram.nodes.length;
        if (bit < 0) return { status: "verified", verified: true, equivalent: true, decisionNodes } as const;

        // Walk unequal cofactors to distinct terminals. Unvisited bits can be zero.
        const values = names.map(() => 0n);
        let p = a[bit], q = b[bit];
        while (p >= 2 || q >= 2) {
            const x = diagram.nodes[p - 2], y = diagram.nodes[q - 2];
            const rank = Math.min(x?.rank ?? Infinity, y?.rank ?? Infinity);
            const lowX = x?.rank === rank ? x.low : p, lowY = y?.rank === rank ? y.low : q;
            if (lowX !== lowY) { p = lowX; q = lowY; }
            else {
                values[rank % names.length] |= 1n << BigInt(width - 1 - Math.floor(rank / names.length));
                p = x?.rank === rank ? x.high : p;
                q = y?.rank === rank ? y.high : q;
            }
        }
        const variables = Object.fromEntries(names.map((name, i) =>
            [name, String(signed ? BigInt.asIntN(width, values[i]) : values[i])]));
        const x = evaluateWord(left, width, signed, variables).value;
        const y = evaluateWord(right, width, signed, variables).value;
        if (x === y) return unknown("Counterexample did not reproduce");
        const word = (n: bigint) => ({ decimal: String(n), ...formatBits(rawBits(n, width), width) });
        return { status: "counterexample", verified: false, equivalent: false, decisionNodes,
            counterexample: { variables, left: word(x), right: word(y) } } as const;
    } catch (error) {
        if (error !== limit) throw error;
        return unknown("Decision diagram budget exhausted");
    }
}
