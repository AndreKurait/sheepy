// scripts/rust-coverage.mjs: which Rust lines are production code, and how
// llvm-cov's lcov adds up over them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { maskCode, testModules, parseLcov, rustFiles } from "../scripts/rust-coverage.mjs";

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
  assert.deepEqual(rustFiles(lcov, (file) => sources[file]), [
    { file: "lib.rs", tested: 1, total: 2 },
    { file: "hc.rs", tested: 0, total: 1 },
  ]);
});
