// scripts/rust-coverage.mjs: which Rust lines are production code, and how
// llvm-cov's lcov adds up over them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { maskCode, testModules, parseLcov, rustFiles, rustProblems, main } from "../scripts/rust-coverage.mjs";

const NOT_COMPILED = "CI's coverage build (Linux, debug) doesn't compile this code, so its lines are never measured; code like this needs a coverage job that compiles it";

/** Source from lines, so tests can name lines by number (1-based). */
const rust = (...lines) => lines.join("\n");
const testLines = (source) => [...testModules(source).lines].sort((a, b) => a - b);

test("comments, strings and character literals are blanked, and every index and line kept", () => {
  const source = rust(
    `let a = "{ \\" }"; // {`,
    `let b = r#"}"#; let c = br"{"; /* { /* } */ } */`,
    `let d = '{'; let e = '\\''; fn f<'a>(x: &'a str) {}`,
  );
  const masked = maskCode(source);
  assert.equal(masked.length, source.length);
  assert.deepEqual(masked.split("\n").map((l) => l.length), source.split("\n").map((l) => l.length));
  // Only the function's own braces are left; the lifetimes are code.
  assert.equal(masked.replace(/[^{}]/g, ""), "{}");
  assert.match(masked, /fn f<'a>\(x: &'a str\)/);
});

test("an inline #[cfg(test)] module is test code from its attribute to its closing brace", () => {
  const source = rust(
    "fn shipped() {}", //    1
    "#[cfg(test)]", //       2
    "mod tests {", //        3
    "    #[test]", //        4
    "    fn it() {}", //     5
    "}", //                  6
    "fn after() {}", //      7
  );
  assert.deepEqual(testLines(source), [2, 3, 4, 5, 6]);
});

test("a nested test module ends at its own brace, not the file's next closing one", () => {
  const source = rust(
    "mod outer {", //            1
    "    fn shipped() {}", //    2
    "    #[cfg(test)]", //       3
    "    mod tests {", //        4
    "        fn it() {}", //     5
    "    }", //                  6
    "    fn also_shipped() {}", // 7
    "}", //                      8
    "#[cfg(test)]", //           9
    "mod more {", //            10
    "    #[cfg(test)]", //      11
    "    mod inner {}", //      12
    "}", //                     13
  );
  assert.deepEqual(testLines(source), [3, 4, 5, 6, 9, 10, 11, 12, 13]);
});

test("#[cfg(test)] on a function, a statement or a block leaves it counted", () => {
  const source = rust(
    "#[cfg(test)]", //                 1
    "fn download() -> String {", //    2
    "    String::new()", //            3
    "}", //                            4
    "fn bin() -> u8 {", //             5
    "    #[cfg(test)]", //             6
    "    return 1;", //                7
    "    #[cfg(test)]", //             8
    "    {", //                        9
    "        let _module = 0;", //    10
    "    }", //                       11
    "    2", //                       12
    "}", //                           13
  );
  assert.deepEqual(testLines(source), []);
});

test("braces in a test module's strings, characters and comments don't end it early", () => {
  const source = rust(
    `const OPEN: &str = "{";`, //        1
    "#[cfg(test)]", //                   2
    "mod tests {", //                    3
    `    const A: &str = "}";`, //       4
    `    const B: &str = r#"}"#;`, //    5
    "    const C: char = '}';", //       6
    "    // }", //                       7
    "    /* } */", //                    8
    "}", //                              9
    "fn shipped() {}", //               10
  );
  assert.deepEqual(testLines(source), [2, 3, 4, 5, 6, 7, 8, 9]);
});

test("other attributes, a visibility and doc comments may stand between #[cfg(test)] and mod", () => {
  const source = rust(
    "#[cfg(test)]", //                  1
    "#[allow(dead_code)]", //           2
    "/// The answers the tests give.", // 3
    "pub(crate) mod answers {", //      4
    "}", //                             5
    "#[cfg(test)]", //                  6
    "pub mod fake;", //                 7
  );
  const { lines, files } = testModules(source);
  assert.deepEqual([...lines], [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(files, ["fake"]);
});

test("lcov's lines are read for the crate's files only, by their path under src-tauri/src", () => {
  const lcov = rust(
    "SF:/home/runner/work/sheepy/sheepy/src-tauri/src/lib.rs",
    "DA:1,3",
    "DA:2,0",
    "end_of_record",
    "SF:/root/.cargo/registry/src/dep/src/lib.rs",
    "DA:1,1",
    "end_of_record",
    "SF:/work/src-tauri/src/hc/fake.rs",
    "DA:4,0",
    "end_of_record",
    "SF:/home/runner/work/sheepy/sheepy/src-tauri/src/lib.rs",
    "DA:2,5",
    "end_of_record",
  );
  const files = parseLcov(lcov);
  assert.deepEqual([...files.keys()], ["lib.rs", "hc/fake.rs"]);
  assert.deepEqual([...files.get("lib.rs")], [[1, 3], [2, 5]]);
});

test("each file counts its production lines only, and test-only files are left out", () => {
  const sources = {
    "lib.rs": rust(
      "fn shipped() {", //  1
      "}", //               2
      "#[cfg(test)]", //    3
      "mod helpers;", //    4
      "#[cfg(test)]", //    5
      "mod tests {", //     6
      "    fn it() {}", //  7
      "}", //               8
    ),
    "hc.rs": rust("#[cfg(test)]", "pub mod fake;", "fn call() {}"),
    "hc/fake.rs": "fn stand_in() {}",
    "helpers.rs": "fn helper() {}",
    "helpers/deep.rs": "fn deeper() {}",
  };
  const record = (file, ...counts) => [`SF:/r/src-tauri/src/${file}`, ...counts.map(([line, n]) => `DA:${line},${n}`), "end_of_record"];
  const lcov = rust(
    ...record("lib.rs", [1, 1], [2, 0], [7, 9]),
    ...record("hc.rs", [3, 0]),
    ...record("hc/fake.rs", [1, 0]),
    ...record("helpers.rs", [1, 1]),
    ...record("helpers/deep.rs", [1, 1]),
  );
  assert.deepEqual(rustFiles(lcov, sources), [
    { file: "lib.rs", tested: 1, total: 2 },
    { file: "hc.rs", tested: 0, total: 1 },
  ]);
});

/** An lcov naming each file under src-tauri/src, every line of it run once. */
const lcovOf = (sources) =>
  Object.entries(sources)
    .flatMap(([file, source]) => [`SF:/r/src-tauri/src/${file}`, ...source.split("\n").map((_, i) => `DA:${i + 1},1`), "end_of_record"])
    .join("\n");

test("production code under a cfg that CI's Linux debug build doesn't compile fails, naming its file and line", () => {
  const source = rust(
    '#[cfg(target_os = "macos")]', //            1
    "mod dock_badge;", //                        2
    "#[cfg(not(debug_assertions))]", //          3
    "fn release_only() {}", //                   4
    "fn shipped() {", //                         5
    "    #[cfg(windows)]", //                    6
    "    let _x = 1;", //                        7
    '    if cfg!(target_os = "macos") {}', //    8: an expression; both branches compile
    "}", //                                      9
    "#[cfg(any(", //                            10
    '    target_os = "macos",', //              11
    "    windows", //                           12
    "))]", //                                   13
    "fn spread() {}", //                        14
    "#[cfg_attr(not(debug_assertions), cfg(not(unix)))]", // 15
    "fn inner_cfg() {}", //                     16
  );
  assert.deepEqual(rustProblems(lcovOf({ "lib.rs": source }), { "lib.rs": source }), [
    `src-tauri/src/lib.rs:1: #[cfg(target_os = "macos")]: ${NOT_COMPILED}`,
    `src-tauri/src/lib.rs:3: #[cfg(not(debug_assertions))]: ${NOT_COMPILED}`,
    `src-tauri/src/lib.rs:6: #[cfg(windows)]: ${NOT_COMPILED}`,
    `src-tauri/src/lib.rs:10: #[cfg(any( target_os = "macos", windows ))]: ${NOT_COMPILED}`,
    `src-tauri/src/lib.rs:15: #[cfg(not(unix))]: ${NOT_COMPILED}`,
  ]);
});

test("a cfg passes when CI's build compiles its code, in its test build or the other; one it may not compile fails", () => {
  const compiled = ["unix", 'target_os = "linux"', "test", "not(test)", "debug_assertions", "any(test, debug_assertions)", "all(test, unix)",
    'not(target_os = "macos")', "not(windows)", 'target_family = "unix"', 'any(windows, target_os = "linux")'];
  const notCompiled = ['not(target_os = "linux")', 'target_os = "macos"', 'feature = "dock"', "coverage", "not(coverage)", "not(unix)",
    "not(debug_assertions)", 'all(test, target_os = "macos")', 'any(windows, target_os = "macos")', "all(test, not(test))", "$meta", "not(test, unix)"];
  const source = rust(...[...compiled, ...notCompiled].map((predicate) => `#[cfg(${predicate})] fn f() {}`));
  assert.deepEqual(
    rustProblems(lcovOf({ "lib.rs": source }), { "lib.rs": source }),
    notCompiled.map((predicate, i) => `src-tauri/src/lib.rs:${compiled.length + i + 1}: #[cfg(${predicate})]: ${NOT_COMPILED}`),
  );
});

test("the cfgs CI's coverage build compiles pass: test, not(test), debug_assertions, and any cfg in test code or comments", () => {
  const source = rust(
    "#![cfg_attr(not(debug_assertions), windows_subsystem = \"windows\")]",
    "#[cfg(test)]",
    "fn test_double() {}",
    "#[cfg( not( test ) )]",
    "fn real() {}",
    "#[cfg(debug_assertions)]",
    "fn dev_only() {}",
    "// #[cfg(target_os = \"macos\")] in a comment",
    'const S: &str = "#[cfg(windows)]";',
    "#[cfg(test)]",
    "mod tests {",
    "    #[cfg(not(debug_assertions))]",
    "    fn release_test() {}",
    "}",
  );
  assert.deepEqual(rustProblems(lcovOf({ "lib.rs": source }), { "lib.rs": source }), []);
});

test("coverage(off) in production code fails, as an attribute or under cfg_attr; in a test module it doesn't", () => {
  const source = rust(
    "#[coverage(off)]", //                                     1
    "fn hidden() {}", //                                       2
    "#[cfg_attr(coverage_nightly, coverage( off ))]", //      3
    "fn also_hidden() {}", //                                  4
    "#[cfg(test)]", //                                         5
    "mod tests {", //                                          6
    "    #[coverage(off)]", //                                 7
    "    fn helper() {}", //                                   8
    "}", //                                                    9
  );
  const why = "coverage(off) leaves this code out of the measurement";
  assert.deepEqual(rustProblems(lcovOf({ "lib.rs": source }), { "lib.rs": source }), [
    `src-tauri/src/lib.rs:1: ${why}`,
    `src-tauri/src/lib.rs:3: ${why}`,
  ]);
});

test("a path attribute fails anywhere in the crate, also under cfg_attr, so a production file can't take a test-only module's name", () => {
  // The review's case: shared.rs is compiled into the app through prod_shared,
  // but `#[cfg(test)] mod shared;` makes it test-only to this script.
  const sources = {
    "lib.rs": rust(
      "#[cfg(test)]", //                                              1
      "mod shared;", //                                               2
      '#[path = "shared.rs"]', //                                     3
      "mod prod_shared;", //                                          4
      "#[cfg(test)]", //                                              5
      '#[path = "fake_impl.rs"]', //                                  6
      "mod fake;", //                                                 7
      '#[cfg_attr(target_os = "macos", path = "plat_mac.rs")]', //    8
      "mod plat;", //                                                 9
    ),
    "shared.rs": "fn shipped() {}",
    "plat.rs": "fn stub() {}",
  };
  const why = "a path attribute isn't allowed: this script finds a test-only module's file by the module's name, so a moved file could be dropped from the count";
  assert.deepEqual(rustProblems(lcovOf(sources), sources), [
    `src-tauri/src/lib.rs:3: ${why}`,
    `src-tauri/src/lib.rs:6: ${why}`,
    `src-tauri/src/lib.rs:8: ${why}`,
  ]);
});

test("a file is test-only when its parent declares it under #[cfg(test)], inside inline modules too; a production file of the same name still counts", () => {
  const lib = rust(
    "#[cfg(test)]", //          1
    "mod tests {", //           2
    "    mod support;", //      3: tests/support.rs, test-only
    "}", //                     4
    "mod outer {", //           5
    "    #[cfg(test)]", //      6
    "    mod helpers;", //      7: outer/helpers.rs, test-only
    "    pub mod real;", //     8: outer/real.rs
    "}", //                     9
    "mod helpers;", //         10: helpers.rs, production
  );
  const sources = { "lib.rs": lib, "tests/support.rs": "fn s() {}", "outer/helpers.rs": "fn h() {}", "outer/real.rs": "fn r() {}", "helpers.rs": "fn p() {}" };
  assert.deepEqual(testModules(lib).files, ["tests/support", "outer/helpers"]);
  assert.deepEqual(rustFiles(lcovOf(sources), sources), [
    { file: "lib.rs", tested: 4, total: 4 },
    { file: "outer/real.rs", tested: 1, total: 1 },
    { file: "helpers.rs", tested: 1, total: 1 },
  ]);
  assert.deepEqual(rustProblems(lcovOf(sources), sources), []);
});

/** Runs the check on a crate of `sources` ({ path: text }) with an lcov of `measured` (paths), its console output kept. */
function check(t, sources, measured) {
  const crate = mkdtempSync(join(tmpdir(), "sheepy-rust-coverage-"));
  t.after(() => rmSync(crate, { recursive: true, force: true }));
  for (const [file, source] of Object.entries(sources)) {
    mkdirSync(dirname(join(crate, file)), { recursive: true });
    writeFileSync(join(crate, file), source);
  }
  const lcov = join(crate, "rust.lcov");
  writeFileSync(lcov, lcovOf(Object.fromEntries(measured.map((file) => [file, sources[file]]))));
  const errors = t.mock.method(console, "error", () => {});
  const logs = t.mock.method(console, "log", () => {});
  const exitCode = main(lcov, crate);
  const out = { exitCode, errors: errors.mock.calls.map((c) => c.arguments[0]), logs: logs.mock.calls.map((c) => c.arguments[0]) };
  errors.mock.restore();
  logs.mock.restore();
  return out;
}
const unmeasured = (file, lines) => `src-tauri/src/${file}: not in llvm-cov's report (CI's build didn't compile it, or it has no functions), so it counts as 0 of its ${lines} lines`;

test("the check exits 1 and names the problem when production code isn't measured, even above the floor", (t) => {
  const lib = rust("fn shipped() {}", '#[cfg(target_os = "macos")]', "mod mac;");
  const failing = check(t, { "lib.rs": lib }, ["lib.rs"]);
  assert.equal(failing.exitCode, 1);
  assert.deepEqual(failing.errors, [`src-tauri/src/lib.rs:2: #[cfg(target_os = "macos")]: ${NOT_COMPILED}`]);
  assert.equal(failing.logs.at(-1), "rust lines tested: 100.00% (3 of 3); the floor is 90%.");

  const passing = check(t, { "lib.rs": rust("fn shipped() {}", "fn more() {}", "fn last() {}") }, ["lib.rs"]);
  assert.equal(passing.exitCode, 0);
  assert.deepEqual(passing.errors, []);
});

test("a file with an inner #![cfg] CI doesn't compile isn't in the lcov, so it counts as 0 of its lines of code, named", (t) => {
  const lib = rust(...Array.from({ length: 40 }, (_, i) => `fn shipped_${i}() {}`), "pub mod dock;");
  const dock = rust(
    '#![cfg(target_os = "macos")]', // code
    "", //                              blank
    "/// The Dock's badge.", //          comment
    "pub fn badge() -> u32 {", //        code
    "    // seven", //                   comment
    "    7", //                          code
    "}", //                              code
  );
  const out = check(t, { "lib.rs": lib, "dock.rs": dock }, ["lib.rs"]);
  assert.deepEqual(out.errors, [unmeasured("dock.rs", 4)]);
  assert.ok(out.logs.some((line) => /^\s+0\.0%\s+0\/4\s+\S*dock\.rs$/.test(line)), out.logs.join("\n"));
  assert.equal(out.logs.at(-1), "rust lines tested: 91.11% (41 of 45); the floor is 90%.");
  assert.equal(out.exitCode, 0);
});

test("Mac-only module files a facade with no functions declares, or a cfg_attr path picks, count as 0, named", (t) => {
  const sources = {
    "lib.rs": rust("pub mod platform;", '#[cfg_attr(target_os = "macos", path = "plat_mac.rs")]', "mod plat;", "fn shipped() {}"),
    "platform.rs": rust('#[cfg(target_os = "macos")]', "pub mod mac;", 'pub const NAME: &str = "x";'),
    "platform/mac.rs": rust("pub fn mac() -> u32 {", "    1", "}"),
    "plat.rs": "fn stub() {}",
    "plat_mac.rs": rust("fn real() {", "    let _a = 1;", "}"),
  };
  const out = check(t, sources, ["lib.rs", "plat.rs"]);
  assert.deepEqual(out.errors, [
    unmeasured("plat_mac.rs", 3),
    unmeasured("platform.rs", 3),
    unmeasured("platform/mac.rs", 3),
    "src-tauri/src/lib.rs:2: a path attribute isn't allowed: this script finds a test-only module's file by the module's name, so a moved file could be dropped from the count",
  ]);
  assert.equal(out.logs.at(-1), "rust lines tested: 35.71% (5 of 14); the floor is 90%.");
  assert.equal(out.exitCode, 1);
});
