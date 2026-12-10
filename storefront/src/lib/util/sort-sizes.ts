/**
 * Tri des tailles dans l'ordre logique (XS, S, M, L, XL, XXL…).
 *
 * Les valeurs d'options arrivent d'Odoo dans l'ordre de création des
 * variantes, d'où des fiches produit en « M, L, XL, S, XXL ». On ne trie
 * que si TOUTES les valeurs sont reconnues comme des tailles (lettres ou
 * nombres : 36, 38, 4 ans…). Sinon (couleurs, parfums, etc.) l'ordre
 * d'origine est conservé tel quel.
 */

const LETTER_SIZE_RANK: Record<string, number> = {
  XXXXS: 0,
  XXXS: 1,
  XXS: 2,
  XS: 3,
  S: 4,
  M: 5,
  L: 6,
  XL: 7,
  XXL: 8,
  XXXL: 9,
  XXXXL: 10,
  XXXXXL: 11,
}

/** "2XL" → "XXL", "3XS" → "XXXS" */
function expandNumericX(token: string): string {
  const m = token.match(/^(\d)X([SL])$/)
  if (!m) return token
  return "X".repeat(Number(m[1])) + m[2]
}

/** Rang d'une taille lettre (« S », « XL », « S/M », « Taille L »), sinon null. */
function letterRank(value: string): number | null {
  const cleaned = value
    .toUpperCase()
    .replace(/^TAILLE\s+/, "")
    .trim()
  // "S/M", "S-M", "S M" → on se base sur la première taille
  const first = cleaned.split(/[\s/\-–]+/)[0]
  if (!first) return null
  const token = expandNumericX(first)
  return token in LETTER_SIZE_RANK ? LETTER_SIZE_RANK[token] : null
}

/** Valeur numérique d'une taille chiffrée (« 38 », « 42.5 », « 4 ans », « T2 »), sinon null. */
function numericValue(value: string): number | null {
  const m = value
    .trim()
    .replace(",", ".")
    .match(/^(?:T\s*)?(\d+(?:\.\d+)?)(?:\s*(?:ans?|mois|cm|eu|fr))?(?:\s*[/\-–]\s*\d+(?:\.\d+)?(?:\s*(?:ans?|mois|cm))?)?$/i)
  return m ? parseFloat(m[1]) : null
}

export function sortSizeValues<T>(values: T[], getLabel: (v: T) => string = (v) => String(v ?? "")): T[] {
  if (!values || values.length < 2) return values

  const labels = values.map(getLabel)

  if (labels.every((l) => letterRank(l) !== null)) {
    return values
      .map((v, i) => ({ v, i, r: letterRank(labels[i]) as number }))
      .sort((a, b) => a.r - b.r || a.i - b.i)
      .map((x) => x.v)
  }

  if (labels.every((l) => numericValue(l) !== null)) {
    return values
      .map((v, i) => ({ v, i, r: numericValue(labels[i]) as number }))
      .sort((a, b) => a.r - b.r || a.i - b.i)
      .map((x) => x.v)
  }

  return values
}
