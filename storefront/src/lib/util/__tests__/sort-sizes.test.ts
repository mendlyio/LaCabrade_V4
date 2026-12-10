/**
 * Tests du tri des tailles.
 * Exécuter : cd storefront && npx tsx src/lib/util/__tests__/sort-sizes.test.ts
 */
import { sortSizeValues } from "../sort-sizes"

let passed = 0
let failed = 0

function assert(label: string, actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) {
    passed++
  } else {
    console.log(`  ❌ ${label}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`)
    failed++
  }
}

assert("cas signalé", sortSizeValues(["M", "L", "XL", "S", "XXL"]), ["S", "M", "L", "XL", "XXL"])
assert("XS et XXXL", sortSizeValues(["XXXL", "XS", "M"]), ["XS", "M", "XXXL"])
assert("minuscules", sortSizeValues(["xl", "s", "m"]), ["s", "m", "xl"])
assert("2XL / 3XL", sortSizeValues(["3XL", "L", "2XL"]), ["L", "2XL", "3XL"])
assert("tailles doubles", sortSizeValues(["L/XL", "S/M"]), ["S/M", "L/XL"])
assert("pointures", sortSizeValues(["42", "38", "40.5", "36"]), ["36", "38", "40.5", "42"])
assert("âges enfant", sortSizeValues(["10 ans", "4 ans", "6 ans"]), ["4 ans", "6 ans", "10 ans"])
assert("couleurs inchangées", sortSizeValues(["Rouge", "Bleu", "Vert"]), ["Rouge", "Bleu", "Vert"])
assert("mélange inconnu inchangé", sortSizeValues(["M", "Unique", "S"]), ["M", "Unique", "S"])
assert(
  "objets avec label",
  sortSizeValues([{ value: "L" }, { value: "S" }], (o) => o.value),
  [{ value: "S" }, { value: "L" }]
)

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
