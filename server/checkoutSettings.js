/**
 * Settings shared by every Stripe Checkout: cards only, USD with no currency
 * conversion, invoices for one-time payments, and Stripe Tax added on top.
 */

/** Website Advertising. The other option is Advertising Services, txcd_20060002. */
export const TAX_CODE = process.env.STRIPE_TAX_CODE || "txcd_10701000";

const CACHE_MS = 5 * 60 * 1000;
let cached = null;

/** Tax starts by itself once Stripe Tax setup is finished in the Stripe dashboard. */
export async function getTaxStatus(stripe) {
    if (cached && Date.now() - cached.at < CACHE_MS) return cached.value;
    const settings = await stripe.tax.settings.retrieve();
    const registrations = settings.status === "active"
        ? (await stripe.tax.registrations.list({ status: "active", limit: 100 })).data
        : [];
    const value = {
        enabled: settings.status === "active",
        status: settings.status,
        missing: settings.status_details?.pending?.missing_fields || [],
        registrations: registrations.map((item) => {
            const province = item.country_options?.ca?.province_standard?.province;
            return province ? `${item.country}-${province}` : item.country;
        }),
        taxCode: TAX_CODE,
    };
    cached = { at: Date.now(), value };
    return value;
}

/** Prices need this so tax is added to the listed price instead of taken out of it. */
export function taxedPrice(priceData) {
    return {
        ...priceData,
        tax_behavior: "exclusive",
        ...(priceData.product_data ? { product_data: { ...priceData.product_data, tax_code: TAX_CODE } } : {}),
    };
}

export async function createCheckoutSession(stripe, params) {
    const tax = await getTaxStatus(stripe);
    const session = {
        ...params,
        line_items: params.line_items.map((item) => (item.price_data ? { ...item, price_data: taxedPrice(item.price_data) } : item)),
        payment_method_types: ["card"],
        adaptive_pricing: { enabled: false },
        tax_id_collection: { enabled: true },
        // Renewals are taxed from this address, so it has to be complete from the start.
        billing_address_collection: "required",
        automatic_tax: { enabled: tax.enabled },
    };
    if (session.customer) {
        session.customer_update = { ...(session.customer_update || {}), name: "auto", address: "auto" };
    }
    if (session.mode === "payment") session.invoice_creation = { enabled: true };
    return stripe.checkout.sessions.create(session);
}

export function checkoutTaxFields(session) {
    return {
        subtotal: (session.amount_subtotal ?? session.amount_total ?? 0) / 100,
        taxAmount: (session.total_details?.amount_tax || 0) / 100,
    };
}

export function invoiceTaxFields(invoice) {
    const total = invoice.total ?? invoice.amount_due ?? 0;
    const beforeTax = invoice.total_excluding_tax ?? invoice.subtotal ?? total;
    return { subtotal: beforeTax / 100, taxAmount: Math.max(0, total - beforeTax) / 100 };
}
