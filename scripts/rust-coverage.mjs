// How much of the Rust side's production code the tests run, by line, and
// the floor CI holds it to. CI's rust job runs the tests once under
// `cargo llvm-cov --lcov`, then this on the lcov file it writes.
//
// Only production lines count: those outside `#[cfg(test)]` modules (an
// inline `mod tests { ... }`, or a whole file such as `#[cfg(test)] mod fake;`).
// llvm-cov's own total (and --fail-under-lines) counts the tests' lines too,
// and nearly all of those run, which raises the share.
//
// Usage: node scripts/rust-coverage.mjs <lcov file>
import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { print, summary } from "./coverage.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
/** The crate's sources, under the repository and inside lcov's file paths. */
const RUST_SRC = "src-tauri/src/";
/** Files whose modules live in their own folder, not in one named after them. */
const ROOT_MODULE_FILES = new Set(["lib.rs", "main.rs", "mod.rs"]);

/** A raw string's start (`r"`, `r#"`, `br##"`...), with its #s; not the end of a name. */
const RAW_STRING = /(?<![A-Za-z0-9_])[bc]?r(#*)"/y;
/** A character literal ('{', '\'', '\u{7d}'); a lifetime ('a) doesn't match. */
const CHAR_LITERAL = /'(?:\\(?:x[0-9a-fA-F]{2}|u\{[0-9a-fA-F]{1,6}\}|.)|[^\\'\n])'/uy;

/** The index just past the block comment at `open`: they nest in Rust. */
function blockCommentEnd(source, open) {
  let depth = 0;
  for (let k = open; k < source.length; k++) {
    if (source.startsWith("/*", k)) {
      depth++;
      k++;
    } else if (source.startsWith("*/", k)) {
      k++;
      if (--depth === 0) return k + 1;
    }
  }
  return source.length;
}

/** The index just past the plain string whose `"` is at `open`. */
function stringEnd(source, open) {
  for (let k = open + 1; k < source.length; k++) {
    if (source[k] === "\\") k++;
    else if (source[k] === '"') return k + 1;
  }
  return source.length;
}

/** The index just past the comment, string or character literal at `at`, or null for code. */
function literalEnd(source, at) {
  if (source.startsWith("//", at)) {
    const newline = source.indexOf("\n", at);
    return newline < 0 ? source.length : newline;
  }
  if (source.startsWith("/*", at)) return blockCommentEnd(source, at);
  RAW_STRING.lastIndex = at;
  const raw = RAW_STRING.exec(source);
  if (raw) {
    const close = source.indexOf(`"${raw[1]}`, RAW_STRING.lastIndex);
    return close < 0 ? source.length : close + 1 + raw[1].length;
  }
  if (source[at] === '"') return stringEnd(source, at);
  CHAR_LITERAL.lastIndex = at;
  if (source[at] === "'" && CHAR_LITERAL.test(source)) return CHAR_LITERAL.lastIndex;
  return null;
}

/**
 * The source with comments, strings and character literals blanked out
 * (newlines kept), so the braces left are the code's own and every index
 * and line stays where it was.
 */
export function maskCode(source) {
  const out = source.split("");
  for (let i = 0; i < source.length; ) {
    const end = literalEnd(source, i);
    if (end === null) {
      i++;
      continue;
    }
    for (let k = i; k < end; k++) if (out[k] !== "\n") out[k] = " ";
    i = end;
  }
  return out.join("");
}

/** The index just past the `{ ... }` block whose `{` is at `open`, in masked code. */
function blockEnd(masked, open) {
  let depth = 0;
  for (let k = open; k < masked.length; k++) {
    if (masked[k] === "{") depth++;
    else if (masked[k] === "}" && --depth === 0) return k + 1;
  }
  return masked.length;
}

/**
 * A Rust file's `#[cfg(test)]` modules: `lines`, the 1-based lines of those
 * written inline (attribute to closing brace), and `files`, the names of
 * those in a file of their own (`#[cfg(test)] mod fake;`). `#[cfg(test)]` on
 * anything else (a function, a statement, a block) leaves it counted.
 */
export function testModules(source) {
  const masked = maskCode(source);
  const lineAt = (index) => masked.slice(0, index).split("\n").length;
  // The attribute, any others after it, then the module's head.
  const head = /#\[cfg\(test\)\](?:\s*#\[[^\]]*\])*\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_][A-Za-z0-9_]*)\s*([;{])/g;
  const lines = new Set();
  const files = [];
  for (const match of masked.matchAll(head)) {
    const [whole, name, opener] = match;
    const end = opener === "{" ? blockEnd(masked, match.index + whole.length - 1) : match.index + whole.length;
    for (let line = lineAt(match.index); line <= lineAt(end - 1); line++) lines.add(line);
    if (opener === ";") files.push(name);
  }
  return { lines, files };
}

/** lcov's line counts for the crate's files: Map(path under src-tauri/src → Map(line → hits)). */
export function parseLcov(text) {
  const files = new Map();
  let hits = null;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("SF:")) {
      const path = `/${line.slice(3)}`;
      const at = path.lastIndexOf(`/${RUST_SRC}`);
      const file = at < 0 ? null : path.slice(at + RUST_SRC.length + 1);
      hits = file === null ? null : files.get(file) ?? new Map();
      if (hits) files.set(file, hits);
    } else if (line.startsWith("DA:") && hits) {
      const [number, count] = line.slice(3).split(",");
      hits.set(Number(number), (hits.get(Number(number)) ?? 0) + Number(count));
    } else if (line === "end_of_record") {
      hits = null;
    }
  }
  return files;
}

/** The folder, under src-tauri/src, that the modules a file declares live in. */
function moduleFolder(file) {
  const name = posix.basename(file);
  return ROOT_MODULE_FILES.has(name) ? posix.dirname(file) : file.slice(0, -".rs".length);
}

/**
 * Each of the crate's files as { file, tested, total } production lines:
 * the lcov's lines less those in `#[cfg(test)]` modules, and no files that
 * are such a module (or inside one). `readSource(file)` reads a file under
 * src-tauri/src.
 */
export function rustFiles(lcov, readSource) {
  const hits = parseLcov(lcov);
  const modules = new Map([...hits.keys()].map((file) => [file, testModules(readSource(file))]));
  const testOnly = [...modules].flatMap(([file, { files }]) => files.map((name) => posix.join(moduleFolder(file), name)));
  const isTestOnly = (file) => testOnly.some((module) => file === `${module}.rs` || file.startsWith(`${module}/`));
  return [...hits]
    .filter(([file]) => !isTestOnly(file))
    .map(([file, lines]) => {
      const counted = [...lines].filter(([line]) => !modules.get(file).lines.has(line));
      return { file, tested: counted.filter(([, count]) => count > 0).length, total: counted.length };
    });
}

function main() {
  const [lcovPath] = process.argv.slice(2);
  if (!lcovPath) throw new Error("usage: node scripts/rust-coverage.mjs <lcov file>");
  const src = join(ROOT, RUST_SRC);
  const files = rustFiles(readFileSync(lcovPath, "utf8"), (file) => readFileSync(join(src, file), "utf8"));
  // An lcov of nothing here would pass as 100%.
  if (files.length === 0) throw new Error(`${lcovPath} has no files under ${RUST_SRC}`);
  if (!print("rust", summary(files.map((f) => ({ ...f, file: join(src, f.file) }))))) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
