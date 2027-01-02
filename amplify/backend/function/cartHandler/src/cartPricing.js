/**
 * P3.11: the cart at the buyer's own prices, worked out when it is read, exactly as checkout will charge them: the
 * price resolver at their organisation's price profile version in force, with quantity breaks on each variant's total
 * quantity in the cart, otherwise the tenant's missing-price setting (D-23).
 *
 * The price stored on a cart item (whatever the app sent when it was added) is never trusted: each item gets
 * `price` (the unit price now, or null), `available`, and `buyer_price` { price, breaks, moq, break_min_qty }.
 */
const { loadBuyerPricing, resolveProfilePrices } = require("/opt/nodejs/utils/pricing");

const schema = () => process.env.ENVIRONMENT;

async function priceCart(db, cart, { tenantId, buyerOrgId }) {
  const items = cart?.items || [];
  if (items.length === 0) return cart;

  const quantities = {};
  for (const item of items) {
    const id = Number(item.variant_id);
    if (Number.isInteger(id) && id > 0) quantities[id] = (quantities[id] || 0) + Number(item.quantity || 0);
  }
  const buyer = await loadBuyerPricing(db, { schema: schema(), tenantId, buyerOrgId });
  const prices = await resolveProfilePrices(db, {
    schema: schema(),
    tenantId,
    profileId: buyer.profileId,
    variantIds: Object.keys(quantities).map(Number),
    quantities,
    missing: buyer.missing,
  });
  const byId = new Map(prices.map((p) => [p.variantId, p]));

  return {
    ...cart,
    items: items.map((item) => {
      const p = byId.get(Number(item.variant_id));
      if (!p?.available) return { ...item, price: null, available: false, buyer_price: null };
      return {
        ...item,
        price: p.price,
        available: true,
        buyer_price: {
          price: p.price,
          cents: p.cents,
          break_min_qty: p.breakMinQty,
          breaks: p.breaks.map((b) => ({ min_qty: b.minQty, price: b.price, cents: b.cents })),
          moq: p.moq,
        },
      };
    }),
  };
}

module.exports = { priceCart };
