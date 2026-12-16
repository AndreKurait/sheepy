import { test } from "node:test";
import assert from "node:assert/strict";
import { randomName, CHEESES, ANIMALS } from "../src/lib/names.js";

test("a name is a cheese and an animal", () => {
  const name = randomName([], () => 0);
  assert.equal(name, `${CHEESES[0]} ${ANIMALS[0]}`);
  const [cheese, animal] = randomName().split(" ");
  assert.ok(CHEESES.includes(cheese) && ANIMALS.includes(animal));
});

test("never a name in use (any case), even when the pick keeps repeating", () => {
  let n = 0;
  const seq = [0, 0, 0, 0, 0.99, 0.99];
  const rand = () => seq[n++ % seq.length];
  const taken = [`${CHEESES[0]} ${ANIMALS[0]}`.toUpperCase()];
  const got = randomName(taken, rand);
  assert.notEqual(got.toLowerCase(), taken[0].toLowerCase());
});

const all = CHEESES.flatMap((c) => ANIMALS.map((a) => `${c} ${a}`));

test("most pairs taken: a free one is still found", () => {
  const free = all[1234];
  assert.equal(randomName(all.filter((n) => n !== free)), free);
});

test("every pair taken: a number makes it new", () => {
  assert.equal(randomName([...all, `${all[0]} 2`], () => 0), `${all[0]} 3`);
});

test("plenty of names, each list without repeats", () => {
  assert.equal(new Set(CHEESES).size, CHEESES.length);
  assert.equal(new Set(ANIMALS).size, ANIMALS.length);
  assert.ok(CHEESES.length * ANIMALS.length >= 3000);
  for (const w of [...CHEESES, ...ANIMALS]) assert.match(w, /^[A-Z][a-z]+$/, `${w}: one plain word`);
});

import { forkName } from "../src/lib/names.js";
test("a fork's name: the session's, numbered among its forks, never cut past its mark", () => {
  assert.equal(forkName("Manchego Axolotl"), "Manchego Axolotl (fork 1)");
  assert.equal(forkName("  Fix   checkout "), "Fix checkout (fork 1)");
  assert.equal(forkName(""), "Session (fork 1)");
  assert.equal(forkName(null), "Session (fork 1)");
  const long = forkName("x".repeat(100));
  assert.equal(long.length, 60);
  assert.ok(long.endsWith("… (fork 1)"));
  assert.ok(forkName("x".repeat(100), [long]).endsWith("… (fork 2)"), "a number that's taken, cut the same way");
});

test("forks of forks read as such; numbers already taken are skipped", () => {
  const taken = ["Fontina Gecko", "Fontina Gecko (fork 1)", "fontina gecko (FORK 2)"];
  assert.equal(forkName("Fontina Gecko", taken), "Fontina Gecko (fork 3)");
  assert.equal(forkName("Fontina Gecko (fork 1)", taken), "Fontina Gecko (fork 1.1)");
  assert.equal(forkName("Fontina Gecko (fork 1.1)", [...taken, "Fontina Gecko (fork 1.1.1)"]), "Fontina Gecko (fork 1.1.2)");
  assert.equal(forkName("Fontina Gecko (fork)"), "Fontina Gecko (fork 1)", "an older name counts as its session's");
  assert.equal(forkName("A (fork) (fork)", ["A (fork 1)"]), "A (fork 2)");
  assert.equal(forkName(" (fork)"), "Session (fork 1)");
  assert.equal(forkName("Notes (forked copy)"), "Notes (forked copy) (fork 1)", "only Sheepy's mark is read as one");
});
