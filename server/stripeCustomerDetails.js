/**
 * Copies a partner's profile onto their Stripe customer: business name, contact,
 * billing email, phone, address, country and business number.
 */
const COUNTRY_ALIASES = {
    "trinidad and tobago": "TT",
    "bosnia": "BA",
    "czech republic": "CZ",
    "slovak republic": "SK",
    "uk": "GB",
    "usa": "US",
    "hong kong": "HK",
    "korea": "KR",
    "myanmar": "MM",
    "palestine": "PS",
    "turkey": "TR",
    "uae": "AE",
    "congo": "CG",
    "ivory coast": "CI",
    "sao tome and principe": "ST",
};

const COUNTRY_CODES = (() => {
    const names = new Intl.DisplayNames(["en"], { type: "region" });
    const codes = {};
    for (let a = 65; a <= 90; a += 1) {
        for (let b = 65; b <= 90; b += 1) {
            const code = String.fromCharCode(a, b);
            // Retired codes share a name with the current one (for example SU and RU).
            if (Intl.getCanonicalLocales(`und-${code}`)[0] !== `und-${code}`) continue;
            const name = names.of(code);
            if (name && name !== code) codes[name.toLowerCase()] = code;
        }
    }
    return { ...codes, ...COUNTRY_ALIASES };
})();

const EU_VAT_PREFIXES = {
    AT: "AT", BE: "BE", BG: "BG", CY: "CY", CZ: "CZ", DE: "DE", DK: "DK", EE: "EE", ES: "ES",
    FI: "FI", FR: "FR", GR: "EL", HR: "HR", HU: "HU", IE: "IE", IT: "IT", LT: "LT", LU: "LU",
    LV: "LV", MT: "MT", NL: "NL", PL: "PL", PT: "PT", RO: "RO", SE: "SE", SI: "SI", SK: "SK",
};

const CA_PROVINCES = {
    "alberta": "AB", "british columbia": "BC", "manitoba": "MB", "new brunswick": "NB",
    "newfoundland and labrador": "NL", "nova scotia": "NS", "northwest territories": "NT",
    "nunavut": "NU", "ontario": "ON", "prince edward island": "PE", "quebec": "QC",
    "québec": "QC", "saskatchewan": "SK", "yukon": "YT",
};
const US_STATES = "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split(" ");

const clean = (value) => String(value || "").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();

export function countryCode(name) {
    const text = clean(name).toLowerCase();
    if (!text) return null;
    return COUNTRY_CODES[text] || (/^[a-z]{2}$/.test(text) ? text.toUpperCase() : null);
}

/**
 * True for anything that could be a US Social Security number, including the masked
 * form this site stores. A bare 9-digit number counts unless the country rules it out.
 */
export function looksLikeSsn(value, country) {
    const text = String(value || "").trim();
    if (/[*xX•]{2,}/.test(text) && /\d{4}\s*$/.test(text)) return true;
    if (/(^|\D)\d{3}[-\s.]\d{2}[-\s.]\d{4}(\D|$)/.test(text)) return true;
    return (!country || country === "US") && /^\d{9}$/.test(text.replace(/\s/g, ""));
}

/** The Stripe tax ID for a business number, or null when no supported format matches. */
export function toStripeTaxId(value, country) {
    const raw = String(value || "").trim().toUpperCase();
    if (!raw || !country || looksLikeSsn(raw, country)) return null;
    const compact = raw.replace(/[\s.-]/g, "");
    if (country === "CA") {
        if (/^\d{9}$/.test(compact)) return { type: "ca_bn", value: compact };
        if (/^\d{9}RT\d{4}$/.test(compact)) return { type: "ca_gst_hst", value: compact };
        if (/^\d{10}TQ\d{4}$/.test(compact)) return { type: "ca_qst", value: compact };
        return null;
    }
    if (country === "US") return /^\d{2}-\d{7}$/.test(raw) ? { type: "us_ein", value: raw } : null;
    if (country === "AU") return /^\d{11}$/.test(compact) ? { type: "au_abn", value: compact } : null;
    if (country === "GB") {
        const digits = compact.replace(/^GB/, "");
        return /^(\d{9}|\d{12})$/.test(digits) ? { type: "gb_vat", value: `GB${digits}` } : null;
    }
    if (country === "NO") return /^\d{9}MVA$/.test(compact) ? { type: "no_vat", value: compact } : null;
    if (country === "IN") return /^\d{2}[A-Z0-9]{13}$/.test(compact) ? { type: "in_gst", value: compact } : null;
    if (country === "NZ") return /^\d{8,9}$/.test(compact) ? { type: "nz_gst", value: compact } : null;
    const prefix = EU_VAT_PREFIXES[country];
    if (prefix && compact.startsWith(prefix) && /^[A-Z]{2}[A-Z0-9]{7,12}$/.test(compact)) {
        return { type: "eu_vat", value: compact };
    }
    return null;
}

/**
 * Turn the one-box profile address into Stripe's fields. `complete` is false when a
 * Canadian or US address has no postal code, because tax cannot be worked out from it.
 */
export function parseAddress(text, country) {
    const full = clean(text);
    if (!country) return null;
    const address = { country, ...(full ? { line1: full.slice(0, 200) } : {}) };
    if (country === "CA") {
        const postal = full.match(/\b([ABCEGHJ-NPRSTVXY]\d[A-Z])\s?(\d[A-Z]\d)\b/i);
        if (postal) address.postal_code = `${postal[1]} ${postal[2]}`.toUpperCase();
        const code = full.match(/\b(AB|BC|MB|NB|NL|NS|NT|NU|ON|PE|QC|SK|YT)\b/);
        const named = Object.keys(CA_PROVINCES).find((name) => full.toLowerCase().includes(name));
        if (code || named) address.state = code ? code[1] : CA_PROVINCES[named];
    } else if (country === "US") {
        const zip = full.match(/\b(\d{5})(-\d{4})?\s*$/) || full.match(/\b[A-Z]{2}[,\s]+(\d{5})(-\d{4})?\b/);
        if (zip) address.postal_code = `${zip[1]}${zip[2] || ""}`;
        const state = [...full.matchAll(/\b([A-Z]{2})\b/g)].map((m) => m[1]).filter((s) => US_STATES.includes(s)).pop();
        if (state) address.state = state;
    }
    const complete = Boolean(full) && (!["CA", "US"].includes(country) || Boolean(address.postal_code));
    return { address, complete };
}

export function buildCustomerDetails(partnerId, partner = {}) {
    const country = countryCode(partner.businessCountry);
    const fullAddress = clean(partner.businessAddress || partner.addressHtml);
    const contact = clean(partner.primaryName || [partner.firstName, partner.lastName].filter(Boolean).join(" "));
    const businessNumber = String(partner.VAT_ABN_EIN_businessId || partner.businessId || "").trim();
    const blocked = looksLikeSsn(businessNumber, country);
    const taxId = blocked ? null : toStripeTaxId(businessNumber, country);
    return {
        name: clean(partner.businessName || partner.companyName).slice(0, 256),
        email: clean(partner.billingEmailAddress) || clean(partner.primaryEmail || partner.email),
        phone: clean(partner.businessPhoneNumber || partner.businessPhone || partner.phoneNumber || partner.phone).slice(0, 20),
        parsedAddress: parseAddress(fullAddress, country),
        taxId,
        metadata: {
            partnerId,
            contact_name: contact.slice(0, 500),
            profile_address: [fullAddress, clean(partner.businessCountry)].filter(Boolean).join(", ").slice(0, 500),
            // Only used when Stripe has no matching tax ID type. An empty value clears an old note.
            business_number: blocked || taxId ? "" : businessNumber.slice(0, 500),
        },
    };
}

async function syncTaxId(stripe, customer, taxId) {
    const previousId = customer.metadata?.profile_tax_id || "";
    const existing = (await stripe.customers.listTaxIds(customer.id, { limit: 100 })).data;
    const match = taxId && existing.find((item) => item.type === taxId.type && item.value.replace(/[\s.-]/g, "") === taxId.value.replace(/[\s.-]/g, ""));
    const removePrevious = async () => {
        // Only ever remove the one that came from the profile, not one entered at checkout.
        if (previousId && previousId !== match?.id && existing.some((item) => item.id === previousId)) {
            await stripe.customers.deleteTaxId(customer.id, previousId);
        }
    };
    if (!taxId) {
        await removePrevious();
        return previousId ? { profile_tax_id: "" } : {};
    }
    if (match) {
        await removePrevious();
        return {};
    }
    try {
        const created = await stripe.customers.createTaxId(customer.id, taxId);
        await removePrevious();
        return { profile_tax_id: created.id, business_number: "" };
    } catch (err) {
        if (err?.type !== "StripeInvalidRequestError") throw err;
        await removePrevious();
        return { profile_tax_id: "", business_number: taxId.value };
    }
}

/** Update one Stripe customer from the partner profile. Refuses another partner's customer. */
export async function syncCustomerDetails({ stripe, customerId, partnerId, partner }) {
    const customer = await stripe.customers.retrieve(customerId);
    if (customer.deleted) return { synced: false, reason: "deleted" };
    const owner = customer.metadata?.partnerId;
    if (owner && owner !== partnerId) return { synced: false, reason: "other_partner" };

    const details = buildCustomerDetails(partnerId, partner);
    const params = {
        ...(details.name ? { name: details.name } : {}),
        ...(details.email ? { email: details.email } : {}),
        ...(details.phone ? { phone: details.phone } : {}),
        metadata: details.metadata,
    };
    // An address entered at checkout is more precise than the one-box profile address, so
    // it is only replaced when the partner has since changed the profile to a usable one.
    const profileChanged = (customer.metadata?.profile_address || "") !== details.metadata.profile_address;
    const parsed = details.parsedAddress;
    if (parsed && (!customer.address?.country || (parsed.complete && profileChanged && customer.metadata?.profile_address))) {
        params.address = parsed.address;
    }
    Object.assign(params.metadata, await syncTaxId(stripe, customer, details.taxId));

    try {
        await stripe.customers.update(customerId, params);
    } catch (err) {
        // One badly formatted field (usually email or country) should not lose the rest.
        if (err?.type !== "StripeInvalidRequestError") throw err;
        console.warn(`   ⚠ Stripe rejected ${err.param || "a field"} for ${customerId}; saving the rest.`);
        const field = String(err.param || "").split("[")[0];
        if (!field || field === "metadata" || !(field in params)) throw err;
        delete params[field];
        await stripe.customers.update(customerId, params);
    }
    return { synced: true, taxIdType: details.taxId?.type || null };
}
