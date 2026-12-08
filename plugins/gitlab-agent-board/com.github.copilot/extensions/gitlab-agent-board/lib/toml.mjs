// A small TOML parser for the configuration block of docs/agents/board.md.
// It reads the subset that block uses: [tables] and [dotted.tables], bare, quoted and dotted keys,
// basic and literal strings, integers, floats, booleans, arrays (over several lines) and inline tables.
// Anything else (multi-line strings, dates, arrays of tables) is reported as an error, never guessed.

/** @typedef {string | number | boolean | TomlValue[] | TomlTable} TomlValue */
/** @typedef {{ [key: string]: TomlValue }} TomlTable */

export class TomlError extends Error {}

const BARE_KEY = /[A-Za-z0-9_-]/;
const ESCAPES = /** @type {Record<string, string>} */ ({ b: "\b", t: "\t", n: "\n", f: "\f", r: "\r", '"': '"', "\\": "\\" });

/**
 * Parse a TOML document of the supported subset.
 * @param {string} text
 * @returns {TomlTable}
 */
export function parseToml(text) {
    return new Parser(text).document();
}

class Parser {
    /** @param {string} text */
    constructor(text) {
        this.text = text;
        this.pos = 0;
    }

    /** @param {string} message */
    fail(message) {
        const line = this.text.slice(0, this.pos).split("\n").length;
        return new TomlError(`line ${line}: ${message}`);
    }

    peek() {
        return this.text[this.pos];
    }

    /** Skip spaces and tabs, and a comment up to the end of the line. */
    skipInline() {
        while (this.pos < this.text.length) {
            const c = this.peek();
            if (c === " " || c === "\t") this.pos += 1;
            else if (c === "#") {
                while (this.pos < this.text.length && this.peek() !== "\n") this.pos += 1;
            } else break;
        }
    }

    /** Skip whitespace, newlines and comments. */
    skipAll() {
        for (;;) {
            this.skipInline();
            const c = this.peek();
            if (c === "\n" || c === "\r") this.pos += 1;
            else return;
        }
    }

    endOfLine() {
        this.skipInline();
        const c = this.peek();
        if (c === undefined) return;
        if (c === "\r" && this.text[this.pos + 1] === "\n") this.pos += 2;
        else if (c === "\n") this.pos += 1;
        else throw this.fail(`unexpected '${c}' at the end of the line`);
    }

    /** @returns {TomlTable} */
    document() {
        /** @type {TomlTable} */
        const root = Object.create(null);
        let current = root;
        const defined = new Set();
        for (;;) {
            this.skipAll();
            if (this.pos >= this.text.length) return root;
            if (this.peek() === "[") {
                this.pos += 1;
                if (this.peek() === "[") throw this.fail("arrays of tables are not supported");
                this.skipInline();
                const path = this.keyPath();
                this.skipInline();
                if (this.peek() !== "]") throw this.fail("expected ']' after the table name");
                this.pos += 1;
                const name = path.join(".");
                if (defined.has(name)) throw this.fail(`table [${name}] is defined twice`);
                defined.add(name);
                current = this.descend(root, path);
                this.endOfLine();
            } else {
                this.keyValue(current);
                this.endOfLine();
            }
        }
    }

    /**
     * @param {TomlTable} table
     * @param {string[]} path
     * @returns {TomlTable}
     */
    descend(table, path) {
        let node = table;
        for (const key of path) {
            if (!Object.hasOwn(node, key)) node[key] = Object.create(null);
            const next = node[key];
            if (typeof next !== "object" || Array.isArray(next)) throw this.fail(`'${key}' is not a table`);
            node = next;
        }
        return node;
    }

    /** @returns {string[]} */
    keyPath() {
        const parts = [this.key()];
        for (;;) {
            this.skipInline();
            if (this.peek() !== ".") return parts;
            this.pos += 1;
            this.skipInline();
            parts.push(this.key());
        }
    }

    key() {
        const c = this.peek();
        if (c === '"') return this.basicString();
        if (c === "'") return this.literalString();
        const start = this.pos;
        while (this.pos < this.text.length && BARE_KEY.test(this.peek())) this.pos += 1;
        if (start === this.pos) throw this.fail("expected a key");
        return this.text.slice(start, this.pos);
    }

    /** @param {TomlTable} table */
    keyValue(table) {
        const path = this.keyPath();
        this.skipInline();
        if (this.peek() !== "=") throw this.fail("expected '=' after the key");
        this.pos += 1;
        this.skipInline();
        const value = this.value();
        const target = this.descend(table, path.slice(0, -1));
        const last = path[path.length - 1];
        if (Object.hasOwn(target, last)) throw this.fail(`key '${path.join(".")}' is defined twice`);
        target[last] = value;
    }

    /** @returns {TomlValue} */
    value() {
        const c = this.peek();
        if (c === '"') {
            if (this.text.startsWith('"""', this.pos)) throw this.fail("multi-line strings are not supported");
            return this.basicString();
        }
        if (c === "'") {
            if (this.text.startsWith("'''", this.pos)) throw this.fail("multi-line strings are not supported");
            return this.literalString();
        }
        if (c === "[") return this.array();
        if (c === "{") return this.inlineTable();
        if (this.text.startsWith("true", this.pos)) {
            this.pos += 4;
            return true;
        }
        if (this.text.startsWith("false", this.pos)) {
            this.pos += 5;
            return false;
        }
        return this.number();
    }

    basicString() {
        this.pos += 1;
        let out = "";
        for (;;) {
            const c = this.peek();
            if (c === undefined || c === "\n") throw this.fail("unterminated string");
            this.pos += 1;
            if (c === '"') return out;
            if (c !== "\\") {
                out += c;
                continue;
            }
            const e = this.peek();
            this.pos += 1;
            if (e === "u" || e === "U") {
                const size = e === "u" ? 4 : 8;
                const hex = this.text.slice(this.pos, this.pos + size);
                if (!/^[0-9A-Fa-f]+$/.test(hex) || hex.length !== size) throw this.fail("invalid unicode escape");
                out += String.fromCodePoint(parseInt(hex, 16));
                this.pos += size;
            } else if (Object.hasOwn(ESCAPES, e)) out += ESCAPES[e];
            else throw this.fail(`invalid escape '\\${e}'`);
        }
    }

    literalString() {
        this.pos += 1;
        const end = this.text.indexOf("'", this.pos);
        const newline = this.text.indexOf("\n", this.pos);
        if (end < 0 || (newline >= 0 && newline < end)) throw this.fail("unterminated string");
        const out = this.text.slice(this.pos, end);
        this.pos = end + 1;
        return out;
    }

    number() {
        const match = /^[+-]?(?:\d[\d_]*)(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?/.exec(this.text.slice(this.pos));
        if (!match) throw this.fail(`unsupported value starting with '${this.peek() ?? "end of file"}'`);
        this.pos += match[0].length;
        const value = Number(match[0].replaceAll("_", ""));
        if (!Number.isFinite(value)) throw this.fail(`invalid number '${match[0]}'`);
        return value;
    }

    /** @returns {TomlValue[]} */
    array() {
        this.pos += 1;
        /** @type {TomlValue[]} */
        const items = [];
        for (;;) {
            this.skipAll();
            if (this.peek() === "]") {
                this.pos += 1;
                return items;
            }
            items.push(this.value());
            this.skipAll();
            if (this.peek() === ",") this.pos += 1;
            else if (this.peek() !== "]") throw this.fail("expected ',' or ']' in an array");
        }
    }

    /** @returns {TomlTable} */
    inlineTable() {
        this.pos += 1;
        /** @type {TomlTable} */
        const table = Object.create(null);
        this.skipInline();
        if (this.peek() === "}") {
            this.pos += 1;
            return table;
        }
        for (;;) {
            this.skipInline();
            this.keyValue(table);
            this.skipInline();
            if (this.peek() === ",") this.pos += 1;
            else if (this.peek() === "}") {
                this.pos += 1;
                return table;
            } else throw this.fail("expected ',' or '}' in an inline table");
        }
    }
}
