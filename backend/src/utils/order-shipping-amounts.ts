/**
 * Montants livraison et assurance d'une commande, en euros TTC.
 *
 * Partagés par l'email de confirmation et la synchro Odoo, pour qu'Odoo
 * reçoive ce que le client a réellement payé :
 *   - la livraison nette des promos (FREE_SHIPPING_75 la ramène à 0) ;
 *   - l'assurance colis, frais distinct hors TVA (order.metadata.insurance).
 */

const VAT_RATE = 0.21

type ShippingMethodLike = {
  amount?: number | string | null
  adjustments?: Array<{ amount?: number | string | null }> | null
}

function num(value: number | string | null | undefined): number {
  const v = typeof value === "string" ? Number(value) : (value ?? 0)
  return Number.isFinite(v) ? v : 0
}

/**
 * Livraison effective = montant brut (TTC) moins les ajustements livraison.
 * Les ajustements sont stockés en valeur absolue, en HT (Belgique) ou en TTC
 * (pays où la TVA n'est pas appliquée côté vendeur) : on retient la conversion
 * la plus proche du brut, puisque FREE_SHIPPING_75 ramène toujours à 0.
 */
export function getNetShippingEuros(
  methods: ShippingMethodLike[] | null | undefined
): number {
  const total = (methods ?? []).reduce((acc, method) => {
    const rawTtc = num(method.amount)
    const adjSum = (method.adjustments ?? []).reduce(
      (sum, adj) => sum + Math.abs(num(adj.amount)),
      0
    )
    if (adjSum === 0) return acc + rawTtc
    const adjTtc = adjSum * (1 + VAT_RATE)
    const resolved =
      Math.abs(adjTtc - rawTtc) <= Math.abs(adjSum - rawTtc) ? adjTtc : adjSum
    return acc + Math.max(0, rawTtc - resolved)
  }, 0)
  return Math.round(total * 100) / 100
}

/** Assurance colis payée par le client (euros), depuis order.metadata.insurance. */
export function getOrderInsuranceEuros(
  metadata: Record<string, unknown> | null | undefined
): number {
  const insurance = (metadata as any)?.insurance as
    | { amount?: number | string; enabled?: boolean }
    | undefined
  if (!insurance || insurance.enabled === false) return 0
  const amount = num(insurance.amount)
  return amount > 0 ? Math.round(amount * 100) / 100 : 0
}
