import {
  getNetShippingEuros,
  getOrderInsuranceEuros,
} from "../utils/order-shipping-amounts"

describe("getNetShippingEuros", () => {
  it("livraison sans promo : montant brut", () => {
    expect(getNetShippingEuros([{ amount: 6.9, adjustments: [] }])).toBe(6.9)
  })

  it("FREE_SHIPPING_75 stocké en TTC (commande #292, Pays-Bas) → 0", () => {
    expect(
      getNetShippingEuros([{ amount: 9.9, adjustments: [{ amount: 9.9 }] }])
    ).toBe(0)
  })

  it("FREE_SHIPPING_75 stocké en HT (Belgique) → 0", () => {
    expect(
      getNetShippingEuros([{ amount: 6.9, adjustments: [{ amount: 5.7 }] }])
    ).toBe(0)
  })

  it("pas de méthode de livraison → 0", () => {
    expect(getNetShippingEuros(undefined)).toBe(0)
  })
})

describe("getOrderInsuranceEuros", () => {
  it("assurance active", () => {
    expect(getOrderInsuranceEuros({ insurance: { enabled: true, amount: 2 } })).toBe(2)
  })

  it("sans assurance", () => {
    expect(getOrderInsuranceEuros({ insurance: null })).toBe(0)
    expect(getOrderInsuranceEuros(undefined)).toBe(0)
  })
})

describe("commande #292 : ce qu'Odoo doit recevoir = ce que Stripe a encaissé", () => {
  it("259 € −20 % (pro NL exonéré) + assurance 2 € = 173,24 €", () => {
    const shipping = getNetShippingEuros([{ amount: 9.9, adjustments: [{ amount: 9.9 }] }])
    const insurance = getOrderInsuranceEuros({ insurance: { enabled: true, amount: 2 } })
    const discountTtc = Math.round(42.81 * 1.21 * 100) / 100 // ligne remise Odoo
    const ttc = 259 + shipping - discountTtc
    const ht = Math.round((ttc / 1.21) * 100) / 100
    expect(shipping).toBe(0)
    expect(discountTtc).toBe(51.8)
    expect(Math.round((ht + insurance) * 100) / 100).toBe(173.24)
  })
})
