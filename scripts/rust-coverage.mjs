// How much of the Rust side's production code the tests run, by line, and
// the floor CI holds it to. CI's rust job runs the tests once under
// `cargo llvm-cov --lcov`, then this on the lcov file it writes.
//
// Every .rs file under src-tauri/src counts, except test-only ones: a file
// whose parent declares it under `#[cfg(test)]` (such as `#[cfg(test)] mod
// fake;`, or `mod support;` inside an inline `#[cfg(test)] mod tests { }`).
// A file missing from the lcov file (CI's build didn't compile it, or it has
// no functions) counts as 0 of its lines of code, and is named.
//
// Only production lines count: those outside inline `#[cfg(test)]` modules.
// llvm-cov's own total (and --fail-under-lines) counts the tests' lines too,
// and nearly all of those run, which raises the share.
//
// It also fails, naming file:line, inside the files CI compiles, on a cfg
// whose code CI's build doesn't compile, on coverage(off), and on a `path`
// attribute, which would break finding test-only files by name.
//
// Usage: node scripts/rust-coverage.mjs <lcov file>
import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { filesUnder, print, summary } from "./coverage.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
/** The crate's sources, under the repository and inside lcov's file paths. */
const RUST_SRC = "src-tauri/src/";
/** Files whose modules live in their own folder, not in one named after them. */
const ROOT_MODULE_FILES = new Set(["lib.rs", "main.rs", "mod.rs"]);

/** A cfg(...) predicate's opening, also inside cfg_attr; not cfg!(...), whose branches all compile. */
const CFG = /(?<![\w.:])cfg\s*\(/g;
const COVERAGE_OFF = /coverage\s*\(\s*off\s*\)/g;
/** An attribute that sets a module's file: `#[path = ...]`, also inside cfg_attr. */
const PATH_ATTRIBUTE = /#!?\[[^\]]*\bpath\s*=/g;
/** A module's head, after any attributes (group 1): its name (2), then `;` (its own file) or `{` (inline). */
const MODULE = /((?:#\[[^\]]*\]\s*)*)(?:pub(?:\([^)]*\))?\s+)?\bmod\s+([A-Za-z_][A-Za-z0-9_]*)\s*([;{])/g;
const CFG_TEST = /#\[\s*cfg\s*\(\s*test\s*\)\s*\]/;
const NOT_COMPILED = "CI's coverage build (Linux, debug) doesn't compile this code, so its lines are never measured; code like this needs a coverage job that compiles it";
const HIDDEN = "coverage(off) leaves this code out of the measurement";
const PATH_REFUSED = "a path attribute isn't allowed: this script finds a test-only module's file by the module's name, so a moved file could be dropped from the count";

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
 * and line stays where it was. With `commentsOnly`, strings stay.
 */
export function maskCode(source, { commentsOnly = false } = {}) {
  const out = source.split("");
  for (let i = 0; i < source.length; ) {
    const end = literalEnd(source, i);
    if (end === null) {
      i++;
      continue;
    }
    const isComment = source.startsWith("//", i) || source.startsWith("/*", i);
    if (isComment || !commentsOnly) for (let k = i; k < end; k++) if (out[k] !== "\n") out[k] = " ";
    i = end;
  }
  return out.join("");
}

const CLOSING = { "{": "}", "(": ")" };

/** The index just past the `{ ... }` or `( ... )` whose opening bracket is at `open`, in masked code. */
function bracketEnd(masked, open) {
  const [opening, closing] = [masked[open], CLOSING[masked[open]]];
  let depth = 0;
  for (let k = open; k < masked.length; k++) {
    if (masked[k] === opening) depth++;
    else if (masked[k] === closing && --depth === 0) return k + 1;
  }
  return masked.length;
}

/** The 1-based line of `index` in `text`. */
const lineAt = (text, index) => text.slice(0, index).split("\n").length;

/**
 * A Rust file's test code: `lines`, the 1-based lines of its inline
 * `#[cfg(test)]` modules (attributes to closing brace), and `files`, the
 * modules in a file of their own it declares under `#[cfg(test)]`, as paths
 * from its module folder ("fake" for `#[cfg(test)] mod fake;`,
 * "tests/support" for `mod support;` inside `#[cfg(test)] mod tests { }`).
 * `#[cfg(test)]` on anything else (a function, a statement, a block) leaves
 * it counted.
 */
export function testModules(source) {
  const masked = maskCode(source);
  const lines = new Set();
  const files = [];
  // The inline modules the current declaration is inside, outermost first.
  const enclosing = [];
  for (const match of masked.matchAll(MODULE)) {
    const [whole, attributes, name, opener] = match;
    while (enclosing.length && enclosing.at(-1).end <= match.index) enclosing.pop();
    const isTest = CFG_TEST.test(attributes) || enclosing.some((module) => module.isTest);
    if (opener === "{") {
      const end = bracketEnd(masked, match.index + whole.length - 1);
      enclosing.push({ name, end, isTest });
      if (isTest) for (let line = lineAt(masked, match.index); line <= lineAt(masked, end - 1); line++) lines.add(line);
    } else if (isTest) {
      files.push([...enclosing.map((module) => module.name), name].join("/"));
      for (let line = lineAt(masked, match.index); line <= lineAt(masked, match.index + whole.length - 1); line++) lines.add(line);
    }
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
 * The crate's production files, each as { file, source, hits, testLines }:
 * every file in `sources` ({ path under src-tauri/src: its text }, all the
 * crate's .rs files) that isn't test-only. `hits` is its lcov line counts,
 * or null when the lcov file doesn't have it.
 */
function productionFiles(lcov, sources) {
  const hits = parseLcov(lcov);
  const unknown = [...hits.keys()].filter((file) => !(file in sources));
  if (unknown.length) throw new Error(`the lcov file has files that aren't in ${RUST_SRC}: ${unknown.join(", ")}`);
  const modules = new Map(Object.entries(sources).map(([file, source]) => [file, testModules(source)]));
  const testOnly = [...modules].flatMap(([file, { files }]) => files.map((path) => posix.join(moduleFolder(file), path)));
  const isTestOnly = (file) => testOnly.some((module) => file === `${module}.rs` || file.startsWith(`${module}/`));
  return Object.entries(sources)
    .filter(([file]) => !isTestOnly(file))
    .map(([file, source]) => ({ file, source, hits: hits.get(file) ?? null, testLines: modules.get(file).lines }));
}

/** How many of a file's production lines hold code (neither blank nor only comments), for one the lcov file doesn't have. */
function unmeasuredLines(source, testLines) {
  return maskCode(source, { commentsOnly: true })
    .split("\n")
    .filter((line, i) => line.trim() !== "" && !testLines.has(i + 1)).length;
}

/**
 * Each of the crate's production files as { file, tested, total } lines:
 * the lcov's, less its test modules'; for a file the lcov doesn't have, 0
 * of its lines of code.
 */
export function rustFiles(lcov, sources) {
  return productionFiles(lcov, sources).map(({ file, source, hits, testLines }) => {
    if (!hits) return { file, tested: 0, total: unmeasuredLines(source, testLines) };
    const counted = [...hits].filter(([line]) => !testLines.has(line));
    return { file, tested: counted.filter(([, count]) => count > 0).length, total: counted.length };
  });
}

/** "src-tauri/src/<file>: ..." for each production file the lcov file doesn't have. */
export function unmeasuredFiles(lcov, sources) {
  return productionFiles(lcov, sources)
    .filter(({ hits }) => !hits)
    .map(({ file, source, testLines }) => `${RUST_SRC}${file}: not in llvm-cov's report (CI's build didn't compile it, or it has no functions), so it counts as 0 of its ${unmeasuredLines(source, testLines)} lines`);
}

/**
 * A cfg atom's value in CI's measured build, a Linux debug build that
 * cargo llvm-cov compiles both with and without cfg(test): true, false,
 * or null when it isn't known there (such as feature = "x" or coverage).
 */
function atomValue(name, value, isTestBuild) {
  if (name === "test" && value === null) return isTestBuild;
  if (name === "unix" && value === null) return true;
  if (name === "windows" && value === null) return false;
  if (name === "debug_assertions" && value === null) return true;
  if (name === "target_os" && value !== null) return value === "linux";
  if (name === "target_family" && value !== null) return value === "unix";
  return null;
}

/** A cfg predicate's value (true, false or null for not known) in one of CI's two builds. */
export function cfgValue(predicate, isTestBuild) {
  const tokens = [...predicate.matchAll(/[A-Za-z_]\w*|"(?:[^"\\]|\\.)*"|\S/g)].map((match) => match[0]);
  let at = 0;
  const parse = () => {
    const name = tokens[at++];
    if (tokens[at] === "=") {
      at++;
      const literal = tokens[at++] ?? "";
      return atomValue(name, literal.startsWith('"') ? JSON.parse(literal) : literal, isTestBuild);
    }
    if (tokens[at] !== "(") return atomValue(name, null, isTestBuild);
    at++;
    const values = [];
    while (at < tokens.length && tokens[at] !== ")") {
      values.push(parse());
      if (tokens[at] === ",") at++;
    }
    at++;
    if (name === "not" && values.length === 1) return values[0] === null ? null : !values[0];
    if (name === "any") return values.includes(true) ? true : values.includes(null) ? null : false;
    if (name === "all") return values.includes(false) ? false : values.includes(null) ? null : true;
    return null;
  };
  try {
    const value = parse();
    return at === tokens.length ? value : null;
  } catch {
    return null;
  }
}

/** Whether CI's coverage build compiles the code under this cfg predicate: true in its test build or the other. */
const isMeasured = (predicate) => cfgValue(predicate, true) === true || cfgValue(predicate, false) === true;

/** The cfg(...) predicates in production lines CI's build doesn't compile: [{ index, predicate }]. */
function unmeasuredCfgs(source, masked, isProduction) {
  return [...masked.matchAll(CFG)]
    .map((match) => {
      const open = match.index + match[0].length - 1;
      // From the source, not the masked code, which blanks a predicate's strings.
      return { index: match.index, predicate: source.slice(open + 1, bracketEnd(masked, open) - 1) };
    })
    .filter(({ index, predicate }) => isProduction(index) && !isMeasured(predicate));
}

/** One file's problems, as [{ line, why }]; the cfg and coverage(off) ones only when CI compiles the file. */
function problemsIn({ source, hits, testLines }) {
  const masked = maskCode(source);
  const isProduction = (index) => !testLines.has(lineAt(masked, index));
  const indexes = (pattern) => [...masked.matchAll(pattern)].map((match) => match.index);
  const compiled = hits
    ? [
        ...unmeasuredCfgs(source, masked, isProduction).map(({ index, predicate }) => ({ index, why: `#[cfg(${predicate.replace(/\s+/g, " ")})]: ${NOT_COMPILED}` })),
        ...indexes(COVERAGE_OFF).filter(isProduction).map((index) => ({ index, why: HIDDEN })),
      ]
    : [];
  // In test code too: there a moved file could still take a production file's name.
  const paths = indexes(PATH_ATTRIBUTE).map((index) => ({ index, why: PATH_REFUSED }));
  return [...compiled, ...paths].map(({ index, why }) => ({ line: lineAt(masked, index), why }));
}

/**
 * Production code the measurement can't see or would misplace, as
 * "src-tauri/src/<file>:<line>: <why>", in file and line order.
 */
export function rustProblems(lcov, sources) {
  return productionFiles(lcov, sources).flatMap((production) =>
    problemsIn(production)
      .sort((a, b) => a.line - b.line)
      .map(({ line, why }) => `${RUST_SRC}${production.file}:${line}: ${why}`),
  );
}

/** The crate's .rs files under `src`: { path under it: its text }, in path order. */
function crateSources(src) {
  const files = filesUnder(src).filter((file) => file.endsWith(".rs")).sort();
  return Object.fromEntries(files.map((file) => [posix.relative(src, file), readFileSync(file, "utf8")]));
}

/**
 * Prints the crate's lines against the floor, the files the lcov file
 * doesn't have, then its problems: 0 when the floor and the problems pass,
 * else 1. `src` holds the crate's sources.
 */
export function main(lcovPath, src = join(ROOT, RUST_SRC)) {
  if (!lcovPath) throw new Error("usage: node scripts/rust-coverage.mjs <lcov file>");
  const lcov = readFileSync(lcovPath, "utf8");
  // An lcov of nothing here would pass every file at 0, with no sign the path was wrong.
  if (parseLcov(lcov).size === 0) throw new Error(`${lcovPath} has no files under ${RUST_SRC}`);
  const sources = crateSources(src);
  const files = rustFiles(lcov, sources);
  const passes = print("rust", summary(files.map((f) => ({ ...f, file: join(src, f.file) }))));
  for (const note of unmeasuredFiles(lcov, sources)) console.error(note);
  const problems = rustProblems(lcov, sources);
  for (const problem of problems) console.error(problem);
  return passes && problems.length === 0 ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv[2]);
