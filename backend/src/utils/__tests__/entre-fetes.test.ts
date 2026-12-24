/**
 * Offre entre les fêtes — dates et exclusions.
 * Exécuter : cd backend && npx tsx src/utils/__tests__/entre-fetes.test.ts
 */

import {
  currentEntreFetesWindow,
  ENTRE_FETES_WINDOWS,
  entreFetesSaleDate,
  isEntreFetesEligible,
} from "../entre-fetes"
let failed = 0
function assert(label: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  console.log(`  ${ok ? "✅" : "❌"} ${label}${ok ? "" : ` : ${JSON.stringify(actual)}`}`)
  if (!ok) failed++
}

// Heures écrites en heure belge (+01:00).
const cases: Array<[string, string | null]> = [
  ["2026-12-24T23:59:59+01:00", null],
  ["2026-12-25T00:00:00+01:00", "ENTRE_FETES_10"],
  ["2026-12-27T12:00:00+01:00", "ENTRE_FETES_10"],
  ["2026-12-28T23:59:59+01:00", "ENTRE_FETES_10"],
  ["2026-12-29T00:00:00+01:00", null],
  ["2026-12-30T12:00:00+01:00", null],
  ["2026-12-31T23:59:59+01:00", null],
  ["2027-01-01T00:00:00+01:00", "NOUVEL_AN_10"],
  ["2027-01-01T23:59:59+01:00", "NOUVEL_AN_10"],
  ["2027-01-02T00:00:00+01:00", null],
]
for (const [iso, code] of cases) {
  const now = new Date(iso)
  assert(`${iso} panier`, currentEntreFetesWindow(now)?.code ?? null, code)
}

assert("veste → éligible", isEntreFetesEligible(["vestes", "cavalier"], false), true)
assert("complément → exclu", isEntreFetesEligible(["x", "complements-alimentaires"], false), false)
assert("tondeuse → exclue", isEntreFetesEligible(["tondeuses-et-peignes"], false), false)
assert("outlet → exclu", isEntreFetesEligible(["vestes"], true), false)
assert("dates du flux Google", entreFetesSaleDate(ENTRE_FETES_WINDOWS[0], "+00:00"),
  "2026-12-24T23:00+00:00/2026-12-28T22:59+00:00")

if (failed > 0) process.exit(1)
