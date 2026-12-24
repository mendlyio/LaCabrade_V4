/**
 * Offre « entre les fêtes » — −10 % sur le site les 25, 26, 27, 28 décembre 2026
 * et le 1er janvier 2027. Aucune remise du 29 au 31 décembre.
 *
 * Demande d'Elena (22 déc.) : hors tondeuses et compléments alimentaires.
 * Outlet (déjà −50 % dans unit_price) et bons cadeau exclus, comme en novembre.
 * Retirée si un code promo manuel est présent.
 *
 * Deux promotions Medusa, chacune avec sa campagne datée : la pause est tenue
 * par les dates des campagnes ET par le hook panier (bloc B-nov).
 *
 * Heure belge (CET = UTC+1) :
 *   25 déc 00:00 = 24 déc 23:00 UTC  →  28 déc 23:59:59 = 28 déc 22:59:59 UTC
 *   1er jan 00:00 = 31 déc 23:00 UTC →  1er jan 23:59:59 = 1er jan 22:59:59 UTC
 *
 * Dates à garder alignées avec storefront/src/lib/config/active-promo.ts.
 */

import { isFermetureNovEligible } from "./fermeture-novembre"

export type EntreFetesWindow = {
  code: string
  campaignIdentifier: string
  campaignName: string
  start: Date
  end: Date
}

export const ENTRE_FETES_PERCENT = 10

export const ENTRE_FETES_WINDOWS: EntreFetesWindow[] = [
  {
    code: "ENTRE_FETES_10",
    campaignIdentifier: "ENTRE_FETES_2026",
    campaignName: "Offre entre les fêtes · 25–28 décembre 2026",
    start: new Date("2026-12-24T23:00:00.000Z"),
    end: new Date("2026-12-28T22:59:59.999Z"),
  },
  {
    code: "NOUVEL_AN_10",
    campaignIdentifier: "NOUVEL_AN_2027",
    campaignName: "Offre entre les fêtes · 1er janvier 2027",
    start: new Date("2026-12-31T23:00:00.000Z"),
    end: new Date("2027-01-01T22:59:59.999Z"),
  },
]

export const ENTRE_FETES_CODES = new Set(ENTRE_FETES_WINDOWS.map((w) => w.code))

/** Période en cours, ou null (avant, pendant la pause, après). */
export function currentEntreFetesWindow(now = new Date()): EntreFetesWindow | null {
  return ENTRE_FETES_WINDOWS.find((w) => now >= w.start && now <= w.end) ?? null
}

/** Mêmes exclusions qu'en novembre : tondeuses, compléments alimentaires, outlet. */
export const isEntreFetesEligible = isFermetureNovEligible

/** Intervalle de validité pour les flux Google (+00:00) et Meta (+0000). */
export function entreFetesSaleDate(w: EntreFetesWindow, offset: "+00:00" | "+0000"): string {
  const format = (date: Date) => date.toISOString().slice(0, 16) + offset
  return `${format(w.start)}/${format(w.end)}`
}
