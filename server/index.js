import express from "express";
import cors from "cors";
import Stripe from "stripe";
import { readFileSync, existsSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import admin from "firebase-admin";
import { cleanupExpiredSpotlights } from "./cleanupExpiredSpotlights.js";
import { cleanupExpiredListings } from "./cleanupExpiredListings.js";
import { createPaymentRecovery, isInPaymentGrace } from "./paymentRecovery.js";
import {
    checkoutTaxFields,
    createCheckoutSession,
    getTaxStatus,
    invoiceTaxFields,
    taxedPrice,
} from "./checkoutSettings.js";
import { syncCustomerDetails } from "./stripeCustomerDetails.js";

//Load .env if present
const __dirname = dirname(fileURLToPath(import.meta.url));
try {
    const envPath = resolve(__dirname, ".env");
    const envContent = readFileSync(envPath, "utf-8");
    for (const line of envContent.split("\n")) {
        const trimmed = line.trim();
        if (trimmed && !trimmed.startsWith("#")) {
            const [key, ...rest] = trimmed.split("=");
            process.env[key.trim()] = rest.join("=").trim();
        }
    }
} catch { /* no .env file, use defaults */ }

//stripe Test Keys
const STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY;

const stripe = new Stripe(STRIPE_SECRET_KEY);
const STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET || "";

const STRIPE_IS_TEST = Boolean(STRIPE_SECRET_KEY?.startsWith("sk_test_"));
const STRIPE_TEST_BILLING_DAYS = Math.max(
    1,
    parseInt(process.env.STRIPE_TEST_BILLING_DAYS || "4", 10) || 4,
);
const STRIPE_TEST_CLOCKS_ENABLED =
    STRIPE_IS_TEST && String(process.env.STRIPE_TEST_CLOCKS || "true").toLowerCase() !== "false";

if (STRIPE_IS_TEST && STRIPE_TEST_BILLING_DAYS > 0) {
    console.log(
        `Stripe test mode: subscriptions bill every ${STRIPE_TEST_BILLING_DAYS} day(s); test clocks ${STRIPE_TEST_CLOCKS_ENABLED ? "enabled" : "disabled"}.`,
    );
}

function getStripeSubscriptionRecurring(catalogInterval = "month") {
    if (STRIPE_IS_TEST && STRIPE_TEST_BILLING_DAYS > 0) {
        return { interval: "day", interval_count: STRIPE_TEST_BILLING_DAYS };
    }
    return { interval: catalogInterval || "month" };
}

function stripeRecurringMatchesCatalog(recurring, catalogInterval) {
    if (!recurring?.interval) return false;
    if (STRIPE_IS_TEST && STRIPE_TEST_BILLING_DAYS > 0) {
        return (
            recurring.interval === "day" &&
            Number(recurring.interval_count || 1) === STRIPE_TEST_BILLING_DAYS
        );
    }
    return recurring.interval === catalogInterval;
}

function addBillingPeriodFallback(startDate, planId) {
    const fallback = new Date(startDate);
    if (STRIPE_IS_TEST && STRIPE_TEST_BILLING_DAYS > 0) {
        fallback.setUTCDate(fallback.getUTCDate() + STRIPE_TEST_BILLING_DAYS);
        return fallback;
    }
    const isYearly = String(planId || "").includes("_yr");
    if (isYearly) fallback.setUTCFullYear(fallback.getUTCFullYear() + 1);
    else fallback.setUTCMonth(fallback.getUTCMonth() + 1);
    return fallback;
}

function stripeResourceMissing(err) {
    const message = String(err?.message || err || "");
    return err?.code === "resource_missing" || /No such (billingclock|customer|test_clock)/i.test(message);
}

async function testClockExists(testClockId) {
    if (!testClockId) return false;
    try {
        await stripe.testHelpers.testClocks.retrieve(testClockId);
        return true;
    } catch (err) {
        if (stripeResourceMissing(err)) return false;
        throw err;
    }
}

async function clearStoredTestClock(partnerRef) {
    await partnerRef.set(
        { stripeTestClockId: admin.firestore.FieldValue.delete() },
        { merge: true },
    );
}

async function getOrCreatePartnerStripeTestCustomer(partnerId, partnerEmail) {
    const partnerRef = db.collection("partnersCollection").doc(partnerId);
    const snap = await partnerRef.get();
    const data = snap.exists ? snap.data() || {} : {};

    let testClockId = data.stripeTestClockId || null;
    let customerId = toStripeCustomerId(data.stripeCustomerId);

    if (testClockId && !(await testClockExists(testClockId))) {
        console.warn(`   ⚠ Stored test clock ${testClockId} is gone for ${partnerId}; creating a new one.`);
        testClockId = null;
        await clearStoredTestClock(partnerRef);
    }

    if (customerId) {
        try {
            const customer = await stripe.customers.retrieve(customerId);
            const owner = customer.metadata?.partnerId;
            if (customer.deleted || (owner && owner !== partnerId)) {
                // Partners can edit their own profile record, so never trust an ID that belongs to someone else.
                customerId = null;
                if (owner && owner !== partnerId) testClockId = null;
            } else if (customer.test_clock) {
                const customerClock =
                    typeof customer.test_clock === "string"
                        ? customer.test_clock
                        : customer.test_clock?.id || null;
                if (customerClock && !(await testClockExists(customerClock))) {
                    // A customer cannot leave a deleted test clock. Start a new customer for future checkouts.
                    customerId = null;
                    testClockId = null;
                } else {
                    testClockId = customerClock || testClockId;
                    return { customerId, testClockId };
                }
            } else if (!STRIPE_TEST_CLOCKS_ENABLED) {
                return { customerId, testClockId: null };
            } else {
                customerId = null;
            }
        } catch (err) {
            if (!stripeResourceMissing(err)) throw err;
            customerId = null;
        }
    }

    if (!testClockId && STRIPE_TEST_CLOCKS_ENABLED) {
        const clock = await stripe.testHelpers.testClocks.create({
            frozen_time: Math.floor(Date.now() / 1000),
            name: `pharmasocii-${String(partnerId).slice(0, 12)}`,
        });
        testClockId = clock.id;
        await partnerRef.set({ stripeTestClockId: testClockId }, { merge: true });
    }

    if (!customerId) {
        const customerParams = {
            email: partnerEmail || undefined,
            metadata: { partnerId },
        };
        if (testClockId) {
            customerParams.test_clock = testClockId;
        }
        const customer = await stripe.customers.create(customerParams);
        customerId = customer.id;
        const updateData = { stripeCustomerId: customerId };
        if (testClockId) {
            updateData.stripeTestClockId = testClockId;
        }
        await partnerRef.set(updateData, { merge: true });
    }

    return { customerId, testClockId };
}

async function applyTestCheckoutCustomer(sessionParams, partnerId, partnerEmail) {
    if (!partnerId) return sessionParams;
    const { customerId } = await getOrCreatePartnerStripeTestCustomer(partnerId, partnerEmail);
    delete sessionParams.customer_email;
    sessionParams.customer = customerId;
    await pushPartnerDetailsToStripe(partnerId, customerId);
    return sessionParams;
}

/** Copy the partner profile onto their Stripe customer. Never blocks a checkout or payment. */
async function pushPartnerDetailsToStripe(partnerId, customerId = null) {
    try {
        const snap = await db.collection("partnersCollection").doc(partnerId).get();
        if (!snap.exists) return { synced: false, reason: "no_partner" };
        const partner = snap.data() || {};
        const id = customerId || toStripeCustomerId(partner.stripeCustomerId);
        if (!id) return { synced: false, reason: "no_customer" };
        return await syncCustomerDetails({ stripe, customerId: id, partnerId, partner });
    } catch (err) {
        console.warn(`   ⚠ Could not update Stripe customer details for ${partnerId}:`, err?.message || err);
        return { synced: false, reason: "error" };
    }
}

async function resolvePartnerTestClockIdFromData(data = {}, customerId = null) {
    let testClockId = data.stripeTestClockId || null;
    const resolvedCustomerId = customerId || toStripeCustomerId(data.stripeCustomerId);
    if (!testClockId && resolvedCustomerId) {
        try {
            const customer = await stripe.customers.retrieve(resolvedCustomerId);
            testClockId =
                typeof customer.test_clock === "string"
                    ? customer.test_clock
                    : customer.test_clock?.id || null;
        } catch {
            testClockId = null;
        }
    }
    return testClockId;
}

async function getTestClockShortestIntervalSeconds(testClockId) {
    try {
        const subs = await stripe.subscriptions.list({
            test_clock: testClockId,
            status: "all",
            limit: 20,
        });
        let shortest = Math.max(1, STRIPE_TEST_BILLING_DAYS) * 86400;
        for (const sub of subs.data || []) {
            const rec = sub.items?.data?.[0]?.price?.recurring;
            if (!rec) continue;
            const count = Math.max(1, Number(rec.interval_count) || 1);
            let seconds = count * 86400;
            if (rec.interval === "week") seconds = count * 7 * 86400;
            else if (rec.interval === "month") seconds = count * 30 * 86400;
            else if (rec.interval === "year") seconds = count * 365 * 86400;
            else if (rec.interval === "day") seconds = count * 86400;
            if (seconds > 0 && seconds < shortest) shortest = seconds;
        }
        return shortest;
    } catch {
        return Math.max(1, STRIPE_TEST_BILLING_DAYS) * 86400;
    }
}

/**
 * Advance a partner's Stripe test clock, then sync Firestore billing.
 * Options:
 * - advanceDays: days to move forward (default STRIPE_TEST_BILLING_DAYS)
 * - catchUpToNow: keep advancing (max 2 intervals per Stripe step) until >= wall clock + 1 period
 */
async function advancePartnerTestClock(partnerId, advanceDays = STRIPE_TEST_BILLING_DAYS, options = {}) {
    if (!STRIPE_IS_TEST) {
        return { error: "Test clocks are only available with Stripe test keys." };
    }
    const partnerSnap = await db.collection("partnersCollection").doc(partnerId).get();
    if (!partnerSnap.exists) {
        return { error: "Partner not found." };
    }
    const data = partnerSnap.data() || {};
    const customerId = toStripeCustomerId(data.stripeCustomerId);
    const testClockId = await resolvePartnerTestClockIdFromData(data, customerId);

    if (!testClockId) {
        return { error: "No Stripe test clock found for this partner. Create a new subscription first." };
    }

    const catchUpToNow = Boolean(options.catchUpToNow);
    const intervalSeconds = await getTestClockShortestIntervalSeconds(testClockId);
    const maxStepSeconds = 2 * intervalSeconds; // Stripe hard limit
    const nowSeconds = Math.floor(Date.now() / 1000);
    // Catch up to wall clock only — do not add an extra billing period (that made renewal end dates look a day late).
    const catchUpTarget = nowSeconds;

    let clock;
    try {
        clock = await stripe.testHelpers.testClocks.retrieve(testClockId);
    } catch (err) {
        if (!stripeResourceMissing(err)) throw err;
        await clearStoredTestClock(db.collection("partnersCollection").doc(partnerId));
        return { error: `Stripe test clock ${testClockId} no longer exists. It was cleared; start a new checkout to create another.` };
    }
    let currentFrozen = Number(clock.frozen_time || Math.floor(Date.now() / 1000));
    const previousFrozenTime = new Date(currentFrozen * 1000).toISOString();
    let steps = 0;
    let lastAdvanced = null;

    if (catchUpToNow && currentFrozen >= catchUpTarget) {
        const billingSync = await syncPartnerPlansFromStripe(partnerId, { waitForClock: false });
        const invoiceSync = await processPartnerPaidSubscriptionInvoices(partnerId);
        return {
            ok: true,
            skipped: "already_current",
            testClockId,
            previousFrozenTime,
            newFrozenTime: previousFrozenTime,
            status: clock.status,
            billingSync,
            invoiceSync,
            warnings: await collectPartnerSubscriptionIntervalWarnings(partnerId),
        };
    }

    const maxSteps = catchUpToNow ? 60 : 1;
    while (steps < maxSteps) {
        let targetFrozen;
        if (catchUpToNow) {
            targetFrozen = Math.min(currentFrozen + maxStepSeconds, catchUpTarget);
            if (targetFrozen <= currentFrozen) break;
        } else {
            const requestedSeconds = Math.max(1, Number(advanceDays) || STRIPE_TEST_BILLING_DAYS) * 86400;
            targetFrozen = currentFrozen + Math.min(requestedSeconds, maxStepSeconds);
        }

        lastAdvanced = await stripe.testHelpers.testClocks.advance(testClockId, {
            frozen_time: targetFrozen,
        });
        const readyClock = await waitForTestClockReady(testClockId);
        clock = readyClock || lastAdvanced;
        currentFrozen = Number(clock.frozen_time || targetFrozen);
        steps += 1;

        await syncPartnerPlansFromStripe(partnerId, { waitForClock: false });
        await processPartnerPaidSubscriptionInvoices(partnerId);

        if (!catchUpToNow) break;
        if (currentFrozen >= catchUpTarget) break;
    }

    // Final pass: invoices first, then subscription sync so period ends match Stripe (not older invoices).
    const intervalWarnings = await collectPartnerSubscriptionIntervalWarnings(partnerId);
    const invoiceSync = await processPartnerPaidSubscriptionInvoices(partnerId);
    const billingSync = await syncPartnerPlansFromStripe(partnerId, { waitForClock: false });

    return {
        ok: true,
        testClockId,
        previousFrozenTime,
        newFrozenTime: new Date(currentFrozen * 1000).toISOString(),
        status: clock?.status || lastAdvanced?.status || null,
        advanceDays: Math.ceil((currentFrozen - Math.floor(new Date(previousFrozenTime).getTime() / 1000)) / 86400),
        steps,
        catchUpToNow,
        intervalSeconds,
        billingSync,
        invoiceSync,
        warnings: intervalWarnings,
    };
}

/** Advance every partner test clock that has fallen behind wall clock (test renewals). */
async function runAdvanceAllStaleTestClocks(options = {}) {
    if (!STRIPE_IS_TEST) {
        return { error: "Only available with Stripe test keys (sk_test_)." };
    }
    const partnersSnap = await db.collection("partnersCollection").get();
    const results = [];
    let advanced = 0;
    let skipped = 0;
    let errors = 0;
    for (const partnerDoc of partnersSnap.docs) {
        const data = partnerDoc.data() || {};
        if (!data.stripeTestClockId && !data.stripeCustomerId) continue;
        const testClockId = await resolvePartnerTestClockIdFromData(data);
        if (!testClockId) continue;
        try {
            let clock;
            try {
                clock = await stripe.testHelpers.testClocks.retrieve(testClockId);
            } catch (err) {
                if (!stripeResourceMissing(err)) throw err;
                await clearStoredTestClock(partnerDoc.ref);
                errors += 1;
                results.push({ partnerId: partnerDoc.id, error: `Cleared missing test clock ${testClockId}` });
                continue;
            }
            const currentFrozen = Number(clock.frozen_time || 0);
            const nowSeconds = Math.floor(Date.now() / 1000);
            // Only catch up clocks that are behind (or about to leave plans as "Past").
            if (currentFrozen >= nowSeconds && !options.force) {
                skipped += 1;
                results.push({ partnerId: partnerDoc.id, skipped: "already_current", frozenTime: new Date(currentFrozen * 1000).toISOString() });
                continue;
            }
            const result = await advancePartnerTestClock(partnerDoc.id, STRIPE_TEST_BILLING_DAYS, {
                catchUpToNow: true,
            });
            if (result.error) {
                errors += 1;
                results.push({ partnerId: partnerDoc.id, error: result.error });
            } else if (result.skipped) {
                skipped += 1;
                results.push({ partnerId: partnerDoc.id, ...result });
            } else {
                advanced += 1;
                results.push({ partnerId: partnerDoc.id, ...result });
            }
        } catch (err) {
            errors += 1;
            results.push({ partnerId: partnerDoc.id, error: err?.message || String(err) });
        }
    }
    return { ok: true, advanced, skipped, errors, partners: results };
}

async function resolvePartnerTestClockId(partnerId) {
    const partnerSnap = await db.collection("partnersCollection").doc(partnerId).get();
    if (!partnerSnap.exists) return null;
    return resolvePartnerTestClockIdFromData(partnerSnap.data() || {});
}

async function waitForTestClockReady(testClockId, maxWaitMs = 180000) {
    const started = Date.now();
    let clock = await stripe.testHelpers.testClocks.retrieve(testClockId);
    while (clock.status === "advancing" && Date.now() - started < maxWaitMs) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        clock = await stripe.testHelpers.testClocks.retrieve(testClockId);
    }
    if (clock.status === "internal_failure") {
        throw new Error(`Stripe test clock ${testClockId} failed while advancing.`);
    }
    if (clock.status === "advancing") {
        throw new Error(`Stripe test clock ${testClockId} is still advancing after ${maxWaitMs}ms.`);
    }
    return clock;
}

async function ensurePartnerTestClockReady(partnerId) {
    if (!STRIPE_IS_TEST) return { ready: true, skipped: true };
    const testClockId = await resolvePartnerTestClockId(partnerId);
    if (!testClockId) return { ready: true, skipped: true };
    let clock;
    try {
        clock = await stripe.testHelpers.testClocks.retrieve(testClockId);
    } catch (err) {
        if (!stripeResourceMissing(err)) throw err;
        await clearStoredTestClock(db.collection("partnersCollection").doc(partnerId));
        return { ready: true, skipped: true, missingClock: testClockId };
    }
    if (clock.status === "advancing") {
        const readyClock = await waitForTestClockReady(testClockId);
        return { ready: true, testClockId, status: readyClock.status, waited: true };
    }
    return { ready: true, testClockId, status: clock.status, waited: false };
}

function describeStripeRecurring(recurring) {
    if (!recurring?.interval) return "unknown";
    const count = Number(recurring.interval_count || 1);
    return count === 1 ? recurring.interval : `${count} ${recurring.interval}s`;
}

async function collectPartnerSubscriptionIntervalWarnings(partnerId) {
    if (!STRIPE_IS_TEST || STRIPE_TEST_BILLING_DAYS <= 0) return [];
    const planSnap = await db.collection("partnersCollection")
        .doc(partnerId)
        .collection("planCollection")
        .get();
    const subIds = new Set();
    for (const planDoc of planSnap.docs) {
        const subId = toStripeSubscriptionId(planDoc.data()?.stripeSubscriptionId);
        if (subId) subIds.add(subId);
    }

    const warnings = [];
    for (const subId of subIds) {
        try {
            const sub = await stripe.subscriptions.retrieve(subId);
            const recurring = sub.items?.data?.[0]?.price?.recurring;
            if (!stripeRecurringMatchesCatalog(recurring, "month")) {
                warnings.push(
                    `Subscription ${subId} bills every ${describeStripeRecurring(recurring)}, not every ${STRIPE_TEST_BILLING_DAYS} day(s). Advancing ${STRIPE_TEST_BILLING_DAYS} day(s) may not trigger renewal — recreate the subscription in test mode or advance further.`,
                );
            }
        } catch (err) {
            warnings.push(`Could not inspect subscription ${subId}: ${err?.message || err}`);
        }
    }
    return warnings;
}

async function resolveMigratableProductId(sourceProductId, productCache) {
    if (productCache.has(sourceProductId)) return productCache.get(sourceProductId);

    const sourceProduct = await stripe.products.retrieve(sourceProductId);
    if (sourceProduct.active) {
        productCache.set(sourceProductId, sourceProductId);
        return sourceProductId;
    }

    // Stripe automatically-created products cannot be reactivated. Reuse or
    // create a normal active replacement so the subscription can accept the
    // new 4-day price.
    const activeProducts = await stripe.products
        .list({ active: true, limit: 100 })
        .autoPagingToArray({ limit: 1000 });
    let replacement = activeProducts.find(
        (product) => product.metadata?.pharmasociiSourceProductId === sourceProductId,
    );
    if (!replacement) {
        replacement = await stripe.products.create({
            name: sourceProduct.name || "Pharma Socii test subscription",
            ...(sourceProduct.description ? { description: sourceProduct.description } : {}),
            metadata: {
                pharmasociiSourceProductId: sourceProductId,
                pharmasociiTestBillingDays: String(STRIPE_TEST_BILLING_DAYS),
            },
        });
    }
    productCache.set(sourceProductId, replacement.id);
    return replacement.id;
}

async function getOrCreateTestIntervalPrice(sourcePrice, cache, productCache) {
    const cacheKey = sourcePrice.id;
    if (cache.has(cacheKey)) return cache.get(cacheKey);

    const sourceProductId =
        typeof sourcePrice.product === "string" ? sourcePrice.product : sourcePrice.product?.id;
    if (!sourceProductId || sourcePrice.unit_amount == null) {
        throw new Error(`Price ${sourcePrice.id} cannot be migrated (missing product or unit amount).`);
    }
    const productId = await resolveMigratableProductId(sourceProductId, productCache);

    // Reuse a prior migration price when rerunning after a partial failure.
    const prices = await stripe.prices.list({ product: productId, active: true, limit: 100 });
    const existing = prices.data.find(
        (price) =>
            price.metadata?.pharmasociiSourcePriceId === sourcePrice.id &&
            Number(price.metadata?.pharmasociiTestBillingDays) === STRIPE_TEST_BILLING_DAYS &&
            price.recurring?.interval === "day" &&
            Number(price.recurring?.interval_count || 1) === STRIPE_TEST_BILLING_DAYS,
    );
    if (existing) {
        cache.set(cacheKey, existing);
        return existing;
    }

    const recurring = {
        interval: "day",
        interval_count: STRIPE_TEST_BILLING_DAYS,
        usage_type: sourcePrice.recurring?.usage_type || "licensed",
    };
    if (sourcePrice.recurring?.usage_type === "metered" && sourcePrice.recurring?.aggregate_usage) {
        recurring.aggregate_usage = sourcePrice.recurring.aggregate_usage;
    }

    const created = await stripe.prices.create({
        product: productId,
        currency: sourcePrice.currency,
        unit_amount: sourcePrice.unit_amount,
        recurring,
        ...(sourcePrice.tax_behavior && sourcePrice.tax_behavior !== "unspecified"
            ? { tax_behavior: sourcePrice.tax_behavior }
            : {}),
        metadata: {
            pharmasociiSourcePriceId: sourcePrice.id,
            pharmasociiTestBillingDays: String(STRIPE_TEST_BILLING_DAYS),
        },
    });
    cache.set(cacheKey, created);
    return created;
}

/**
 * Move every live subscription attached to a Pharma Socii test clock onto the
 * configured day interval. This changes existing subscriptions; changing the
 * server default alone only affects newly-created prices.
 */
async function migrateAllTestSubscriptionsToConfiguredInterval() {
    if (!STRIPE_IS_TEST) {
        return { error: "Only available with Stripe test keys (sk_test_)." };
    }

    const partnersSnap = await db.collection("partnersCollection").get();
    const seenClockIds = new Set();
    const seenSubscriptionIds = new Set();
    const priceCache = new Map();
    const productCache = new Map();
    const results = [];
    let migrated = 0;
    let alreadyConfigured = 0;
    let skipped = 0;
    let errors = 0;

    for (const partnerDoc of partnersSnap.docs) {
        const partnerData = partnerDoc.data() || {};
        const testClockId = await resolvePartnerTestClockIdFromData(partnerData);
        if (!testClockId || seenClockIds.has(testClockId)) continue;
        seenClockIds.add(testClockId);

        let subscriptions;
        try {
            subscriptions = await stripe.subscriptions.list({
                test_clock: testClockId,
                status: "all",
                limit: 100,
            });
        } catch (err) {
            errors += 1;
            results.push({
                partnerId: partnerDoc.id,
                testClockId,
                error: err?.message || String(err),
            });
            continue;
        }

        for (const subscription of subscriptions.data || []) {
            if (seenSubscriptionIds.has(subscription.id)) continue;
            seenSubscriptionIds.add(subscription.id);

            if (!["active", "trialing", "past_due", "unpaid"].includes(subscription.status)) {
                skipped += 1;
                results.push({
                    partnerId: partnerDoc.id,
                    subscriptionId: subscription.id,
                    skipped: `status_${subscription.status}`,
                });
                continue;
            }

            try {
                const itemUpdates = [];
                let mismatched = false;
                for (const item of subscription.items?.data || []) {
                    const recurring = item.price?.recurring;
                    if (
                        recurring?.interval === "day" &&
                        Number(recurring.interval_count || 1) === STRIPE_TEST_BILLING_DAYS
                    ) {
                        continue;
                    }
                    mismatched = true;
                    const replacement = await getOrCreateTestIntervalPrice(
                        item.price,
                        priceCache,
                        productCache,
                    );
                    itemUpdates.push({
                        id: item.id,
                        price: replacement.id,
                        quantity: item.quantity || 1,
                    });
                }

                if (!mismatched) {
                    alreadyConfigured += 1;
                    results.push({
                        partnerId: partnerDoc.id,
                        subscriptionId: subscription.id,
                        alreadyConfigured: true,
                    });
                    continue;
                }

                if (itemUpdates.length === 0) {
                    skipped += 1;
                    results.push({
                        partnerId: partnerDoc.id,
                        subscriptionId: subscription.id,
                        skipped: "no_migratable_items",
                    });
                    continue;
                }

                const updated = await stripe.subscriptions.update(subscription.id, {
                    items: itemUpdates,
                    proration_behavior: "none",
                    metadata: {
                        ...subscription.metadata,
                        pharmasociiTestBillingDays: String(STRIPE_TEST_BILLING_DAYS),
                    },
                });
                migrated += 1;
                results.push({
                    partnerId: partnerDoc.id,
                    subscriptionId: subscription.id,
                    migrated: true,
                    status: updated.status,
                    currentPeriodEnd: updated.current_period_end
                        ? new Date(updated.current_period_end * 1000).toISOString()
                        : null,
                });
            } catch (err) {
                errors += 1;
                results.push({
                    partnerId: partnerDoc.id,
                    subscriptionId: subscription.id,
                    error: err?.message || String(err),
                });
            }
        }
    }

    // Apply any immediate Stripe period changes and invoices to Firestore.
    const sync = await runSyncAllTestBilling();
    return {
        ok: errors === 0,
        testBillingDays: STRIPE_TEST_BILLING_DAYS,
        clocks: seenClockIds.size,
        subscriptions: seenSubscriptionIds.size,
        migrated,
        alreadyConfigured,
        skipped,
        errors,
        results,
        sync,
    };
}

async function processPartnerPaidSubscriptionInvoices(partnerId) {
    const planSnap = await db.collection("partnersCollection")
        .doc(partnerId)
        .collection("planCollection")
        .get();
    const subIds = new Set();
    for (const planDoc of planSnap.docs) {
        const planData = planDoc.data() || {};
        const subId = toStripeSubscriptionId(planData.stripeSubscriptionId);
        if (subId) subIds.add(subId);
        if (planData.listingId && planData.collectionName) {
            try {
                const listingRef = await resolveListingDocRef(partnerId, planData.collectionName, planData.listingId);
                const listingSnap = listingRef ? await listingRef.get() : null;
                const featureSubId = toStripeSubscriptionId(
                    listingSnap?.exists ? listingSnap.data()?.featureSpotlightStripeSubscriptionId : null,
                );
                if (featureSubId && featureSubId !== subId) subIds.add(featureSubId);
            } catch (listingErr) {
                console.warn("processPartnerPaidSubscriptionInvoices listing spotlight:", listingErr?.message || listingErr);
            }
        }
    }

    const featSnap = await db.collection("partnersCollection")
        .doc(partnerId)
        .collection("featuresCollection")
        .get()
        .catch(() => ({ docs: [] }));
    for (const featDoc of featSnap.docs || []) {
        const subId = toStripeSubscriptionId(featDoc.data()?.stripeSubscriptionId);
        if (subId) subIds.add(subId);
    }

    let processed = 0;
    let inserted = 0;
    let alreadyPresent = 0;
    let failedRenewals = 0;
    const invoiceIds = [];
    const errors = [];
    for (const subId of subIds) {
        try {
            const invoices = await stripe.invoices.list({ subscription: subId, limit: 24 });
            // Stripe sends no webhooks to this server in the sandbox, so a declined renewal
            // has to be picked up here or the listing waits on a renewal that never comes.
            const failedRenewal = invoices.data.find((inv) =>
                inv.status === "open" &&
                inv.billing_reason === "subscription_cycle" &&
                Number(inv.attempt_count || 0) >= 1,
            );
            if (failedRenewal) {
                const sub = await stripe.subscriptions.retrieve(subId).catch(() => null);
                if (["past_due", "unpaid"].includes(String(sub?.status || "").toLowerCase())) {
                    const recovery = await paymentRecovery.start(failedRenewal);
                    if (recovery.created) await logAudit({
                        partnerId,
                        action: "PAYMENT_FAILED",
                        details: "N/A",
                        category: "billing",
                        performedBy: "stripe",
                        metadata: {
                            invoiceId: failedRenewal.id,
                            amountDue: (failedRenewal.amount_due || 0) / 100,
                            subscriptionId: subId,
                            billingReason: failedRenewal.billing_reason,
                            paymentStatus: "Payment Failed",
                        },
                    });
                    failedRenewals += 1;
                    continue;
                }
            }
            await paymentRecovery.refresh(subId);
            for (const invoice of invoices.data) {
                if (invoice.status !== "paid") continue;
                if (invoice.billing_reason !== "subscription_cycle") continue;
                const existing = await db.collection("transactionsCollection")
                    .where("invoiceId", "==", invoice.id).limit(1).get();
                const wasMissing = existing.empty;
                await processSubscriptionInvoicePaid(invoice, { partnerId });
                processed += 1;
                invoiceIds.push(invoice.id);
                if (wasMissing) inserted += 1;
                else alreadyPresent += 1;
            }
        } catch (err) {
            const message = err?.message || String(err);
            console.warn(`processPartnerPaidSubscriptionInvoices ${subId}:`, message);
            errors.push({ subscriptionId: subId, error: message });
        }
    }
    return { processed, inserted, alreadyPresent, failedRenewals, invoiceIds, errors };
}

// ─── Firebase Admin ───
// Recommended: export GOOGLE_APPLICATION_CREDENTIALS="path/to/serviceAccountKey.json"
// Or place serviceAccountKey.json in server/ and we'll try to load it.
try {
    const serviceAccountPath = resolve(__dirname, "pharmasocii_admin.json");
    if (existsSync(serviceAccountPath)) {
        const serviceAccount = JSON.parse(readFileSync(serviceAccountPath, "utf8"));
        admin.initializeApp({
            credential: admin.credential.cert(serviceAccount),
            projectId: "pharmasocii"
        });
        console.log("Firebase Admin initialized with local service account key.");
    } else {
        admin.initializeApp({
            credential: admin.credential.applicationDefault(),
            projectId: "pharmasocii"
        });
        console.log("Firebase Admin initialized with applicationDefault.");
    }
} catch (e) {
    console.error("❌ Firebase Admin failed to initialize. Webhooks will not work.", e.message);
}
const db = admin.firestore();

function getListingDocRef(partnerId, collectionName, listingId) {
    if (!collectionName || !listingId) return null;
    const isPartnerEmbeddedCollection = collectionName === "businessOfferingsCollection";
    if (isPartnerEmbeddedCollection) {
        if (!partnerId) return null;
        return db.collection("partnersCollection").doc(partnerId).collection(collectionName).doc(listingId);
    }
    return db.collection(collectionName).doc(listingId);
}

async function resolveListingDocRef(partnerId, collectionName, listingId) {
    const canonicalRef = getListingDocRef(partnerId, collectionName, listingId);
    if (!canonicalRef) return null;

    const canonicalSnap = await canonicalRef.get();
    if (canonicalSnap.exists) return canonicalRef;

    // Transitional fallback: some historical non-business records were embedded under partnersCollection.
    if (partnerId && collectionName && collectionName !== "businessOfferingsCollection") {
        const legacyEmbeddedRef = db
            .collection("partnersCollection")
            .doc(partnerId)
            .collection(collectionName)
            .doc(listingId);
        const legacySnap = await legacyEmbeddedRef.get();
        if (legacySnap.exists) return legacyEmbeddedRef;
    }

    return canonicalRef;
}

/** Write listing patch to every known doc location (global + partner-embedded). */
async function applyListingPatchEverywhere(partnerId, collectionName, listingId, patch) {
    const refs = [];
    if (partnerId && collectionName) {
        refs.push(db.collection("partnersCollection").doc(partnerId).collection(collectionName).doc(listingId));
    }
    if (collectionName) {
        refs.push(db.collection(collectionName).doc(listingId));
    }

    const uniqueRefs = [...new Map(refs.map((r) => [r.path, r])).values()];
    const snaps = await Promise.all(uniqueRefs.map((r) => r.get()));
    let updated = 0;
    for (let i = 0; i < uniqueRefs.length; i++) {
        if (!snaps[i].exists) continue;
        await uniqueRefs[i].set(patch, { merge: true });
        updated += 1;
    }
    return { updated, refs: uniqueRefs.filter((_, i) => snaps[i].exists) };
}

async function resolveStandaloneSpotlightForCancel(partnerRef, listingId, collectionName, listingData) {
    let linkedFeatureId = String(listingData?.selectedAddon || listingData?.featuredPlacement || "").trim() || null;
    let featureSubId = toStripeSubscriptionId(listingData?.featureSpotlightStripeSubscriptionId);

    const featuresRef = partnerRef.collection("featuresCollection");
    let featureDocs = [];
    if (listingId) {
        const byListing = await featuresRef
            .where("listingId", "==", listingId)
            .where("active", "==", true)
            .limit(20)
            .get();
        featureDocs = byListing.docs.filter((d) => {
            const fd = d.data() || {};
            if (fd.source === "included_plan") return false;
            if (collectionName && fd.collectionName && fd.collectionName !== collectionName) return false;
            return fd.source === "spotlight_addon" || Boolean(fd.stripeSubscriptionId);
        });
    }

    if (featureDocs.length === 0 && linkedFeatureId) {
        const byFeatureId = await featuresRef
            .where("featureId", "==", linkedFeatureId)
            .where("active", "==", true)
            .limit(10)
            .get();
        featureDocs = byFeatureId.docs;
    }

    const primaryFeatureDoc = featureDocs.find((d) => (d.data() || {}).source === "spotlight_addon") || featureDocs[0];
    if (primaryFeatureDoc) {
        const fd = primaryFeatureDoc.data() || {};
        if (!linkedFeatureId && fd.featureId) linkedFeatureId = fd.featureId;
        if (!featureSubId) featureSubId = toStripeSubscriptionId(fd.stripeSubscriptionId);
    }

    const hasPaidStandalone =
        Boolean(featureSubId) ||
        Boolean(listingData?.lastFeaturePaymentReceivedAt) ||
        Boolean(toDateValue(listingData?.featureSpotlightPaidThrough));

    return { linkedFeatureId, featureSubId, featureDocs, hasPaidStandalone };
}

/** Multi-day event dates from basic→standard+ upgrade; applied only after billing succeeds. */
function buildPendingEventDatesPatch(startDate, endDate) {
    const start = typeof startDate === "string" ? startDate.trim() : "";
    const end = typeof endDate === "string" ? endDate.trim() : "";
    if (!start || !end || end < start || end === start) return null;
    return { startDate: start, endDate: end };
}

function buildPendingEventDatesFromMetadata(metadata) {
    if (!metadata) return null;
    return buildPendingEventDatesPatch(
        metadata.pendingEventStartDate,
        metadata.pendingEventEndDate
    );
}

/** Stripe metadata first; fall back to listing.pendingUpgradeEventDates from pre-checkout save. */
async function resolveEventDatesAfterPlanUpgrade({ metadata, listingRef, newPlanId }) {
    const fromMeta = buildPendingEventDatesFromMetadata(metadata);
    if (fromMeta) return fromMeta;
    if (!listingRef || !newPlanId || newPlanId === "basic_event") return null;
    try {
        const snap = await listingRef.get();
        if (!snap.exists) return null;
        const pending = snap.data()?.pendingUpgradeEventDates;
        if (!pending) return null;
        if (pending.targetPlanId && pending.targetPlanId !== newPlanId) return null;
        return buildPendingEventDatesPatch(pending.startDate, pending.endDate);
    } catch (err) {
        console.warn("   Could not read pendingUpgradeEventDates from listing:", err?.message || err);
        return null;
    }
}

async function persistPendingUpgradeEventDatesOnListing(listingRef, newPlanId, pendingEventDates) {
    if (!listingRef || !pendingEventDates || !newPlanId || newPlanId === "basic_event") return;
    await listingRef.set(
        {
            pendingUpgradeEventDates: {
                startDate: pendingEventDates.startDate,
                endDate: pendingEventDates.endDate,
                targetPlanId: newPlanId,
            },
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
    );
}

function getInvoiceSubscriptionId(invoice) {
    // Newer Stripe API versions moved this under "parent".
    const subscription = invoice?.subscription || invoice?.parent?.subscription_details?.subscription;
    if (!subscription) return null;
    return typeof subscription === "string" ? subscription : subscription.id || null;
}

function getInvoiceCustomerId(invoice) {
    if (!invoice?.customer) return null;
    return typeof invoice.customer === "string" ? invoice.customer : invoice.customer.id || null;
}

/** Checkout Session / webhooks may expose subscription or customer as an id string or an expanded object. */
function toStripeSubscriptionId(value) {
    if (value == null || value === "") return null;
    if (typeof value === "string") {
        const s = value.trim();
        return s || null;
    }
    if (typeof value === "object" && value !== null && typeof value.id === "string") {
        const s = value.id.trim();
        return s || null;
    }
    return null;
}

function toStripeCustomerId(value) {
    if (value == null || value === "") return null;
    if (typeof value === "string") {
        const s = value.trim();
        return s || null;
    }
    if (typeof value === "object" && value !== null && typeof value.id === "string") {
        const s = value.id.trim();
        return s || null;
    }
    return null;
}

/**
 * Line for the cycle this invoice actually charges.
 * The first line is often a proration credit for the previous cycle.
 */
function pickInvoiceServiceLine(invoice) {
    const lines = Array.isArray(invoice?.lines?.data) ? invoice.lines.data : [];
    const withPeriod = lines.filter((line) => line?.period?.end);
    if (withPeriod.length === 0) return null;
    const positive = withPeriod.filter((line) => Number(line.amount ?? 0) > 0);
    const pool = positive.length > 0 ? positive : withPeriod;
    const nonProration = pool.filter((line) => line.proration !== true);
    const candidates = nonProration.length > 0 ? nonProration : pool;
    return candidates.reduce((best, line) => {
        if (!best) return line;
        return (line.period.end || 0) >= (best.period.end || 0) ? line : best;
    }, null);
}

function getInvoicePeriodEndDate(invoice) {
    const line = pickInvoiceServiceLine(invoice);
    const periodEndSeconds = line?.period?.end || null;
    if (!periodEndSeconds) return null;
    return new Date(periodEndSeconds * 1000);
}

function getInvoicePeriodStartDate(invoice) {
    const line = pickInvoiceServiceLine(invoice);
    const periodStartSeconds = line?.period?.start || null;
    if (!periodStartSeconds) return null;
    return new Date(periodStartSeconds * 1000);
}

const PERIOD_BOUNDARY_SLACK_MS = 2 * 60 * 60 * 1000;

function utcCalendarDaySpan(earlier, later) {
    const startUtc = Date.UTC(earlier.getUTCFullYear(), earlier.getUTCMonth(), earlier.getUTCDate());
    const endUtc = Date.UTC(later.getUTCFullYear(), later.getUTCMonth(), later.getUTCDate());
    return Math.round((endUtc - startUtc) / 86400000);
}

function shiftUtcCalendarDays(date, days) {
    const next = new Date(date.getTime());
    next.setUTCDate(next.getUTCDate() + days);
    return next;
}

function periodsClose(a, b) {
    return Boolean(a && b && Math.abs(a.getTime() - b.getTime()) <= PERIOD_BOUNDARY_SLACK_MS);
}

/** True when next is a first write or is not an older cycle than the date already stored. */
function billingInstantApplies(existing, next) {
    if (!next) return false;
    if (!existing) return true;
    return next.getTime() + 60 * 1000 >= existing.getTime();
}

/**
 * A failed renewal invoice covers the cycle that was not paid.
 * Keep the previous cycle on the plan. The failed cycle is recorded as a start
 * only — its end date is not shown, because features can stop on different days.
 */
function paidWindowAfterFailedRenewal(plan, unpaidStart, unpaidEnd) {
    const storedStart = toDateValue(plan?.billingPeriodStart);
    const storedEnd = toDateValue(plan?.billingPeriodEnd);
    if (!unpaidStart) {
        return {
            billingPeriodStart: null,
            billingPeriodEnd: null,
            failedRenewalPeriodStart: null,
        };
    }

    const spanDays = unpaidEnd && unpaidEnd.getTime() > unpaidStart.getTime()
        ? utcCalendarDaySpan(unpaidStart, unpaidEnd)
        : (storedStart && storedEnd ? utcCalendarDaySpan(storedStart, storedEnd) : 0);
    const storedIsFailedCycle = periodsClose(storedStart, unpaidStart)
        || (unpaidEnd && periodsClose(storedEnd, unpaidEnd));

    if (!storedIsFailedCycle && storedEnd && storedEnd.getTime() <= unpaidStart.getTime() + PERIOD_BOUNDARY_SLACK_MS) {
        return {
            billingPeriodStart: storedStart,
            billingPeriodEnd: storedEnd,
            failedRenewalPeriodStart: unpaidStart,
        };
    }

    if (spanDays > 0) {
        return {
            billingPeriodStart: shiftUtcCalendarDays(unpaidStart, -spanDays),
            billingPeriodEnd: unpaidStart,
            failedRenewalPeriodStart: unpaidStart,
        };
    }

    return {
        billingPeriodStart: storedStart,
        billingPeriodEnd: storedEnd,
        failedRenewalPeriodStart: unpaidStart,
    };
}

/**
 * Resolve the billing period end for an invoice.
 * Prefer the invoice line item period (immutable, exact cycle) over
 * subscription.current_period_end (which reflects the live state and may
 * have already advanced by the time a delayed payment is processed).
 */
async function resolveBillingPeriodEndFromStripe(stripeClient, invoice, subscriptionId) {
    const fromInvoice = getInvoicePeriodEndDate(invoice);
    if (fromInvoice) return fromInvoice;
    const subId = toStripeSubscriptionId(subscriptionId);
    if (subId && stripeClient) {
        try {
            const sub = await stripeClient.subscriptions.retrieve(subId);
            if (sub?.current_period_end) return new Date(sub.current_period_end * 1000);
        } catch (err) {
            console.error("resolveBillingPeriodEndFromStripe:", err?.message || err);
        }
    }
    return null;
}

/**
 * Resolve the billing period start for an invoice.
 * Same preference order as resolveBillingPeriodEndFromStripe.
 */
async function resolveBillingPeriodStartFromStripe(stripeClient, invoice, subscriptionId) {
    const fromInvoice = getInvoicePeriodStartDate(invoice);
    if (fromInvoice) return fromInvoice;
    const subId = toStripeSubscriptionId(subscriptionId);
    if (subId && stripeClient) {
        try {
            const sub = await stripeClient.subscriptions.retrieve(subId);
            if (sub?.current_period_start) return new Date(sub.current_period_start * 1000);
        } catch (err) {
            console.error("resolveBillingPeriodStartFromStripe:", err?.message || err);
        }
    }
    return null;
}

/** Live subscription period. May already be the next cycle if this invoice is processed late. */
function resolveBillingPeriodFromSubscription(subscription) {
    if (!subscription?.current_period_start || !subscription?.current_period_end) {
        return { billingPeriodStart: null, billingPeriodEnd: null };
    }
    return {
        billingPeriodStart: new Date(subscription.current_period_start * 1000),
        billingPeriodEnd: new Date(subscription.current_period_end * 1000),
    };
}

async function resolveBillingPeriodFromStripe(stripeClient, invoice, subscriptionId, subscription = null) {
    let billingPeriodStart = await resolveBillingPeriodStartFromStripe(stripeClient, invoice, subscriptionId);
    let billingPeriodEnd = await resolveBillingPeriodEndFromStripe(stripeClient, invoice, subscriptionId);

    let sub = subscription;
    if (!sub?.current_period_end) {
        const subId = toStripeSubscriptionId(subscriptionId);
        if (subId && stripeClient) {
            try {
                sub = await stripeClient.subscriptions.retrieve(subId);
            } catch (_) {
                sub = null;
            }
        }
    }
    const live = resolveBillingPeriodFromSubscription(sub);
    // Live current_period moves as soon as the next invoice is created, before that
    // invoice is paid. If it starts at this invoice's end, it is the following cycle.
    const liveIsNextCycle = Boolean(
        billingPeriodEnd &&
        live.billingPeriodStart &&
        live.billingPeriodStart.getTime() >= billingPeriodEnd.getTime() - 60 * 1000,
    );
    if (!liveIsNextCycle) {
        if (live.billingPeriodStart) billingPeriodStart = live.billingPeriodStart;
        if (live.billingPeriodEnd) billingPeriodEnd = live.billingPeriodEnd;
    }
    return { billingPeriodStart, billingPeriodEnd, subscription: sub };
}

/** Prefer Stripe subscription period end on initial checkout (handles month-end anchors). */
async function resolvePlanBillingPeriodEndFromCheckout(session, planId, startDate = new Date()) {
    const rawSub = session?.subscription;
    if (rawSub && typeof rawSub === "object" && rawSub.current_period_end) {
        return new Date(rawSub.current_period_end * 1000);
    }
    const subId = toStripeSubscriptionId(rawSub);
    if (subId) {
        const fromStripe = await resolveBillingPeriodEndFromStripe(stripe, null, subId);
        if (fromStripe) return fromStripe;
    }
    const isYearly = String(planId || "").includes("_yr");
    const fallback = addBillingPeriodFallback(startDate, planId);
    console.warn(
        "resolvePlanBillingPeriodEndFromCheckout: Stripe period end unavailable; using fallback",
        { planId, fallback: fallback.toISOString(), testBillingDays: STRIPE_IS_TEST ? STRIPE_TEST_BILLING_DAYS : null },
    );
    return fallback;
}

function isSpotlightCancelPending(listingData) {
    if (!listingData?.featureSpotlightCancelPending) return false;
    const end =
        toDateValue(listingData.featureSpotlightAccessEnd) ||
        toDateValue(listingData.featureSpotlightPaidThrough);
    if (!end) return true;
    return end.getTime() > Date.now();
}

/** Firestore payload that clears standalone spotlight residue on a listing. */
function listingSpotlightClearPatch() {
    const fv = admin.firestore.FieldValue;
    return {
        isFeatured: false,
        featureSpotlightCancelPending: fv.delete(),
        featureSpotlightCancelScope: fv.delete(),
        featureSpotlightAccessEnd: fv.delete(),
        featureSpotlightPaidThrough: fv.delete(),
        featureSpotlightBillingPeriodStart: fv.delete(),
        lastFeaturePaymentReceivedAt: fv.delete(),
        featureSpotlightStripeSubscriptionId: fv.delete(),
        featureSpotlightSubscriptionItemId: fv.delete(),
        updatedAt: fv.serverTimestamp(),
    };
}

/** Listing payload when a renewal was not paid. Public pages hide Cancelled listings. */
function listingEndedForNonpaymentPatch() {
    const fv = admin.firestore.FieldValue;
    return {
        ...listingSpotlightClearPatch(),
        active: false,
        status: "Cancelled",
        endedForNonpayment: true,
        stripeSubscriptionId: fv.delete(),
    };
}

/**
 * Stop Stripe from retrying a failed renewal. A later successful retry would
 * mark the invoice paid and the sync would turn the listing back on.
 */
async function voidOpenCycleInvoicesAndCancelSubscription(subscriptionId) {
    const subId = toStripeSubscriptionId(subscriptionId);
    if (!subId) return;
    try {
        const openInvoices = await stripe.invoices.list({
            subscription: subId,
            status: "open",
            limit: 10,
        });
        for (const inv of openInvoices.data || []) {
            if (inv.billing_reason !== "subscription_cycle") continue;
            try {
                await stripe.invoices.voidInvoice(inv.id);
            } catch (err) {
                console.warn("void renewal invoice:", inv.id, err?.message || err);
            }
        }
    } catch (err) {
        console.warn("list open renewal invoices:", err?.message || err);
    }
    try {
        const sub = await stripe.subscriptions.retrieve(subId);
        const status = String(sub?.status || "").toLowerCase();
        if (!["canceled", "incomplete_expired"].includes(status)) {
            await stripe.subscriptions.cancel(subId);
            console.log(`   ✓ Cancelled subscription ${subId} after failed renewal`);
        }
    } catch (err) {
        if (!stripeResourceMissing(err)) {
            console.warn("cancel failed renewal subscription:", err?.message || err);
        }
    }
}

async function listingHasAnotherLivePlan(partnerId, listingId, collectionName, exceptPlanId) {
    if (!partnerId || !listingId) return false;
    const snap = await db.collection("partnersCollection")
        .doc(partnerId)
        .collection("planCollection")
        .where("listingId", "==", listingId)
        .get();
    return snap.docs.some((sibling) => {
        if (exceptPlanId && sibling.id === exceptPlanId) return false;
        const siblingPlan = sibling.data() || {};
        if (collectionName && siblingPlan.collectionName && siblingPlan.collectionName !== collectionName) return false;
        return isFirestorePlanBillingLive(siblingPlan);
    });
}

async function clearFailedPlanAccess(subscriptionId, unpaidPeriod = null) {
    const subId = toStripeSubscriptionId(subscriptionId);
    if (!subId) return;
    const planSnap = await db.collectionGroup("planCollection")
        .where("stripeSubscriptionId", "==", subId)
        .get();
    const seenListings = new Set();
    for (const planDoc of planSnap.docs) {
        const plan = planDoc.data() || {};
        const partnerId = partnerIdFromPartnersPlanRef(planDoc.ref);
        const anchor = paidWindowAfterFailedRenewal(
            plan,
            unpaidPeriod?.start || null,
            unpaidPeriod?.end || null,
        );
        const paidCap = anchor.billingPeriodEnd || anchor.failedRenewalPeriodStart || null;
        await planDoc.ref.set({
            active: false,
            cancelAtPeriodEnd: true,
            expiredAt: admin.firestore.FieldValue.serverTimestamp(),
            stripeSubscriptionStatus: "canceled",
            endedForNonpayment: true,
            ...(anchor.billingPeriodStart ? { billingPeriodStart: anchor.billingPeriodStart } : {}),
            ...(anchor.billingPeriodEnd ? { billingPeriodEnd: anchor.billingPeriodEnd } : {}),
            ...(anchor.failedRenewalPeriodStart ? { failedRenewalPeriodStart: anchor.failedRenewalPeriodStart } : {}),
        }, { merge: true });
        if (!partnerId || !plan.listingId || !plan.collectionName) continue;
        const listingKey = `${partnerId}:${plan.collectionName}:${plan.listingId}`;
        if (seenListings.has(listingKey)) continue;
        seenListings.add(listingKey);
        if (await listingHasAnotherLivePlan(partnerId, plan.listingId, plan.collectionName, planDoc.id)) {
            continue;
        }
        let listingFeatureSubId = null;
        try {
            const listingRef = await resolveListingDocRef(partnerId, plan.collectionName, plan.listingId);
            const listingSnap = listingRef ? await listingRef.get() : null;
            listingFeatureSubId = toStripeSubscriptionId(
                listingSnap?.exists ? listingSnap.data()?.featureSpotlightStripeSubscriptionId : null,
            );
        } catch (readErr) {
            console.warn("clearFailedPlanAccess listing read:", readErr?.message || readErr);
        }
        await applyListingPatchEverywhere(
            partnerId,
            plan.collectionName,
            plan.listingId,
            listingEndedForNonpaymentPatch(),
        );
        if (listingFeatureSubId && listingFeatureSubId !== subId) {
            try {
                const featureSub = await stripe.subscriptions.retrieve(listingFeatureSubId);
                const featureStatus = String(featureSub?.status || "").toLowerCase();
                if (["active", "trialing", "past_due", "unpaid"].includes(featureStatus)) {
                    await stripe.subscriptions.cancel(listingFeatureSubId);
                }
            } catch (featureCancelErr) {
                console.warn(
                    "clearFailedPlanAccess spotlight cancel:",
                    featureCancelErr?.message || featureCancelErr,
                );
            }
        }
        await deactivateIncludedPlanFeaturesForListing(partnerId, plan.listingId, plan.collectionName);
        const featSnap = await db.collection("partnersCollection")
            .doc(partnerId)
            .collection("featuresCollection")
            .where("listingId", "==", plan.listingId)
            .get();
        for (const fDoc of featSnap.docs) {
            const fd = fDoc.data() || {};
            if (plan.collectionName && fd.collectionName && fd.collectionName !== plan.collectionName) continue;
            if (fd.active === false && !paidCap) continue;
            const accessThrough = toDateValue(fd.accessThrough);
            const featurePatch = {
                active: false,
                cancelPending: false,
                deactivatedAt: admin.firestore.FieldValue.serverTimestamp(),
            };
            // An end inside the unpaid cycle is the failed renewal, not a day the feature was paid.
            if (paidCap && accessThrough && accessThrough.getTime() > paidCap.getTime() + 60 * 1000) {
                featurePatch.accessThrough = paidCap;
            }
            await fDoc.ref.set(featurePatch, { merge: true });
        }
    }
}

async function clearFailedSpotlightAccess(subscriptionId, subscription = null) {
    const subId = toStripeSubscriptionId(subscriptionId);
    if (!subId) return;
    const featureDocs = await findSpotlightAddonFeatureDocs(subId);
    const seen = new Set();
    const targets = [];
    for (const fDoc of featureDocs) {
        const fd = fDoc.data() || {};
        await fDoc.ref.set(
            {
                active: false,
                endedForNonpayment: true,
                status: "Incomplete Payment",
                deactivatedAt: admin.firestore.FieldValue.serverTimestamp(),
            },
            { merge: true },
        );
        const partnerId = partnerIdFromPartnersPlanRef(fDoc.ref);
        if (!partnerId || !fd.listingId || !fd.collectionName) continue;
        const key = `${partnerId}:${fd.collectionName}:${fd.listingId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        targets.push({ partnerId, listingId: fd.listingId, collectionName: fd.collectionName });
    }
    const meta = subscription?.metadata || {};
    if (meta.partnerId && meta.listingId && meta.collectionName) {
        const key = `${meta.partnerId}:${meta.collectionName}:${meta.listingId}`;
        if (!seen.has(key)) {
            targets.push({
                partnerId: meta.partnerId,
                listingId: meta.listingId,
                collectionName: meta.collectionName,
            });
        }
    }
    for (const target of targets) {
        await applyListingAfterSpotlightAddonSubscriptionDeleted(
            target.partnerId,
            target.listingId,
            target.collectionName,
            subId,
        );
    }
}

/**
 * Hide the listing and cancel in Stripe so retries cannot restore it.
 * Runs at the end of the 7-day grace period, see paymentRecovery.js.
 */
async function endFailedRenewalAccess(subscriptionId, invoice = null) {
    const subId = toStripeSubscriptionId(subscriptionId);
    if (!subId) return { ended: false };
    let subscription = null;
    try {
        subscription = await stripe.subscriptions.retrieve(subId);
    } catch (err) {
        console.warn("endFailedRenewalAccess retrieve:", err?.message || err);
    }
    const unpaidPeriod = {
        start: getInvoicePeriodStartDate(invoice),
        end: getInvoicePeriodEndDate(invoice),
    };
    const status = String(subscription?.status || "").toLowerCase();
    if (!["canceled", "incomplete_expired"].includes(status)) {
        await voidOpenCycleInvoicesAndCancelSubscription(subId);
    }
    const spotlight = Boolean(
        (subscription && isSpotlightAddonSubscription(subscription))
        || await isKnownSpotlightAddonSubscriptionId(subId, subscription),
    );
    if (spotlight) {
        await clearFailedSpotlightAccess(subId, subscription);
    } else {
        await clearFailedPlanAccess(subId, unpaidPeriod);
    }
    return { ended: true, spotlight };
}

/**
 * Clear leftover spotlight fields when the Stripe add-on is gone / paid window ended,
 * so a new plan on the same listing can purchase a feature again.
 * Keeps fields if a distinct spotlight subscription is still live.
 */
async function reconcileStaleSpotlightOnListing({
    partnerId,
    collectionName,
    listingId,
    listingData,
    keepIncludedSpotlight = null,
}) {
    if (!partnerId || !collectionName || !listingId || !listingData) {
        return { cleared: false, listingData };
    }

    const featureSubId = toStripeSubscriptionId(listingData.featureSpotlightStripeSubscriptionId);
    const paidEnd =
        toDateValue(listingData.featureSpotlightAccessEnd) ||
        toDateValue(listingData.featureSpotlightPaidThrough);
    const windowOver = Boolean(paidEnd && paidEnd.getTime() <= Date.now());

    let featureSubLive = false;
    let featureSubStatus = "";
    let featureSubPeriodEnd = null;
    if (featureSubId) {
        try {
            const sub = await stripe.subscriptions.retrieve(featureSubId);
            featureSubStatus = String(sub?.status || "").toLowerCase();
            featureSubLive = ["active", "trialing", "past_due", "unpaid"].includes(featureSubStatus);
            if (sub?.current_period_end) featureSubPeriodEnd = new Date(sub.current_period_end * 1000);
        } catch (_) {
            featureSubLive = false;
        }
    }

    const currentAddon = String(listingData.selectedAddon || listingData.featuredPlacement || "").trim();
    if (keepIncludedSpotlight && currentAddon === keepIncludedSpotlight && !featureSubId) {
        return { cleared: false, listingData, reason: "included_spotlight" };
    }

    const hasResidue = Boolean(
        currentAddon ||
        listingData.featureSpotlightCancelPending ||
        featureSubId ||
        listingData.featureSpotlightSubscriptionItemId ||
        listingData.featureSpotlightPaidThrough ||
        listingData.lastFeaturePaymentReceivedAt,
    );
    if (!hasResidue) return { cleared: false, listingData, reason: "clean" };

    const stripeWindowOpen = Boolean(featureSubPeriodEnd && featureSubPeriodEnd.getTime() > Date.now());
    const stripeWindowClosed = Boolean(featureSubPeriodEnd && featureSubPeriodEnd.getTime() <= Date.now());
    // Stripe is still inside a paid period — leave the add-on alone (do not clear on wall-clock lag).
    if (featureSubLive && (stripeWindowOpen || !stripeWindowClosed)) {
        return { cleared: false, listingData, reason: "feature_live" };
    }

    // Cancel still pending inside paid window — leave alone (UI shows scheduled to end).
    if (isSpotlightCancelPending(listingData) && !windowOver && featureSubLive && !stripeWindowClosed) {
        return { cleared: false, listingData, reason: "cancel_pending_live" };
    }

    // Active/trialing with a period end already behind wall clock is a renewal, a test
    // clock, or a webhook delay. Cancelling here is what made a live feature look ended.
    if (featureSubLive && featureSubId && stripeWindowClosed && ["active", "trialing"].includes(featureSubStatus)) {
        return { cleared: false, listingData, reason: "renewal_pending" };
    }

    // Paid window is over in Stripe as well. Stop the leftover subscription so it cannot bill again,
    // then clear the listing so a new spotlight can be purchased.
    if (featureSubLive && featureSubId && stripeWindowClosed) {
        try {
            await stripe.subscriptions.cancel(featureSubId);
            console.log(`   ✓ Cancelled expired spotlight subscription ${featureSubId}`);
        } catch (cancelErr) {
            console.warn("   ⚠ Could not cancel expired spotlight subscription:", cancelErr?.message || cancelErr);
        }
        featureSubLive = false;
    }

    // Stale residue (ended sub, past paid window, or orphaned fields after plan repurchase).
    if (windowOver || !featureSubLive) {
        await applyListingPatchEverywhere(partnerId, collectionName, listingId, listingSpotlightClearPatch());
        try {
            const partnerRef = db.collection("partnersCollection").doc(partnerId);
            const featSnap = await partnerRef
                .collection("featuresCollection")
                .where("listingId", "==", listingId)
                .limit(20)
                .get();
            for (const fDoc of featSnap.docs) {
                const fd = fDoc.data() || {};
                if (fd.source === "included_plan") continue;
                if (fd.active === false) continue;
                await fDoc.ref.set(
                    {
                        active: false,
                        cancelPending: admin.firestore.FieldValue.delete(),
                        deactivatedAt: admin.firestore.FieldValue.serverTimestamp(),
                    },
                    { merge: true },
                );
            }
        } catch (featErr) {
            console.warn("   ⚠ Could not deactivate stale feature docs:", featErr?.message || featErr);
        }
        const cleared = { ...listingData };
        delete cleared.selectedAddon;
        delete cleared.featuredPlacement;
        delete cleared.featureSpotlightCancelPending;
        delete cleared.featureSpotlightAccessEnd;
        delete cleared.featureSpotlightPaidThrough;
        delete cleared.featureSpotlightBillingPeriodStart;
        delete cleared.lastFeaturePaymentReceivedAt;
        delete cleared.featureSpotlightStripeSubscriptionId;
        delete cleared.featureSpotlightSubscriptionItemId;
        cleared.isFeatured = false;
        console.log(`   ✓ Cleared stale spotlight fields on listing ${listingId}`);
        return { cleared: true, listingData: cleared };
    }

    return { cleared: false, listingData };
}

function isFeatureDocCancelPending(featureData) {
    if (!featureData?.cancelPending) return false;
    const end = toDateValue(featureData.accessThrough);
    if (!end) return true;
    return end.getTime() > Date.now();
}

async function isStandaloneSpotlightCancelPending(partnerRef, listingId, collectionName, listingData) {
    if (isSpotlightCancelPending(listingData)) return true;
    const spotlightCtx = await resolveStandaloneSpotlightForCancel(
        partnerRef,
        listingId,
        collectionName,
        listingData,
    );
    return spotlightCtx.featureDocs.some((doc) => isFeatureDocCancelPending(doc.data() || {}));
}

async function resolveSpotlightAddonAccessEndDate(listingData, plan) {
    const featureSubId = toStripeSubscriptionId(listingData?.featureSpotlightStripeSubscriptionId);
    if (featureSubId) {
        try {
            const sub = await stripe.subscriptions.retrieve(featureSubId);
            if (sub?.current_period_end) {
                return new Date(sub.current_period_end * 1000);
            }
        } catch (err) {
            console.warn("resolveSpotlightAddonAccessEndDate:", err?.message || err);
        }
    }
    const paidThrough = toDateValue(listingData?.featureSpotlightPaidThrough);
    if (paidThrough) return paidThrough;

    let end = toDateValue(plan?.billingPeriodEnd) || toDateValue(plan?.cancelAt);
    if (!end && plan?.stripeSubscriptionId) {
        try {
            const planSubId = toStripeSubscriptionId(plan.stripeSubscriptionId);
            if (planSubId) {
                const sub = await stripe.subscriptions.retrieve(planSubId);
                if (sub?.current_period_end) {
                    end = new Date(sub.current_period_end * 1000);
                }
            }
        } catch (err) {
            console.warn("resolveSpotlightAddonAccessEndDate plan sub:", err?.message || err);
        }
    }
    if (!end) end = addDays(new Date(), 30);
    return end;
}

function earlierDate(a, b) {
    if (!a) return b || null;
    if (!b) return a;
    return a.getTime() <= b.getTime() ? a : b;
}

/**
 * When a plan is cancelled, stop a linked spotlight from renewing.
 * The feature end date is the earlier of its own renewal and the plan end.
 * A later plan date must not extend the feature (annual plans would keep billing it).
 * An earlier plan date shortens the feature to the plan end without rewriting its duration.
 */
async function scheduleSpotlightEndWithPlanCancel(partnerRef, partnerId, plan, planAccessEnd) {
    if (!partnerId || !plan?.listingId || !plan?.collectionName || !planAccessEnd) {
        return { cancelledFeature: false };
    }

    const listingRef = await resolveListingDocRef(partnerId, plan.collectionName, plan.listingId);
    if (!listingRef) return { cancelledFeature: false };

    const listingSnap = await listingRef.get();
    if (!listingSnap.exists) return { cancelledFeature: false };
    const listingData = listingSnap.data() || {};

    const existingAccessEnd =
        toDateValue(listingData.featureSpotlightAccessEnd) ||
        toDateValue(listingData.featureSpotlightPaidThrough);
    const featureNaturalEnd = await resolveSpotlightAddonAccessEndDate(listingData, plan);
    // Never move the feature past its own renewal. Only an earlier plan end can shorten it.
    const featureStop = earlierDate(featureNaturalEnd, planAccessEnd) || planAccessEnd;
    const alreadyAligned =
        listingData.featureSpotlightCancelPending &&
        existingAccessEnd &&
        Math.abs(existingAccessEnd.getTime() - featureStop.getTime()) < 60 * 1000;
    if (alreadyAligned) {
        return { cancelledFeature: false, alreadyScheduled: true, featureStop };
    }

    const includedSpotlight = PLANS_WITH_INCLUDED_SPOTLIGHT[plan.planId] || null;
    const isIncluded = Boolean(includedSpotlight) || isEventOrJobCollection(plan.collectionName);

    if (isIncluded) {
        const listingPatch = {
            featureSpotlightCancelPending: true,
            featureSpotlightCancelScope: "plan",
            featureSpotlightAccessEnd: featureStop,
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        };
        await applyListingPatchEverywhere(partnerId, plan.collectionName, plan.listingId, listingPatch);

        const featSnap = await partnerRef
            .collection("featuresCollection")
            .where("listingId", "==", plan.listingId)
            .where("active", "==", true)
            .limit(20)
            .get();
        for (const fDoc of featSnap.docs) {
            const fd = fDoc.data() || {};
            if (fd.collectionName && fd.collectionName !== plan.collectionName) continue;
            if (fd.source !== "included_plan" && fd.source !== "admin_granted") continue;
            await fDoc.ref.set(
                {
                    cancelPending: true,
                    accessThrough: featureStop,
                    cancelScope: "plan",
                },
                { merge: true },
            );
        }
        return { cancelledFeature: true, included: true, featureStop };
    }

    const spotlightCtx = await resolveStandaloneSpotlightForCancel(
        partnerRef,
        plan.listingId,
        plan.collectionName,
        listingData,
    );
    if (!spotlightCtx.hasPaidStandalone || !spotlightCtx.linkedFeatureId) {
        // No standalone add-on — still clear included-style fields if any cancel was pending longer.
        if (listingData.featureSpotlightCancelPending || listingData.selectedAddon || listingData.featuredPlacement) {
            await applyListingPatchEverywhere(partnerId, plan.collectionName, plan.listingId, {
                featureSpotlightCancelPending: true,
                featureSpotlightCancelScope: "plan",
                featureSpotlightAccessEnd: featureStop,
                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            });
            return { cancelledFeature: true, shortenedOnly: true, featureStop };
        }
        return { cancelledFeature: false };
    }

    const planSubId = toStripeSubscriptionId(plan.stripeSubscriptionId);
    const listingPlanSubId = toStripeSubscriptionId(listingData.stripeSubscriptionId);
    const distinctFeatureSubId = await resolveDistinctSpotlightSubscriptionId({
        candidateSubId: spotlightCtx.featureSubId || toStripeSubscriptionId(listingData.featureSpotlightStripeSubscriptionId),
        planSubId,
        listingPlanSubId,
        featureDocs: spotlightCtx.featureDocs,
        stripeCustomerId:
            toStripeCustomerId(listingData.stripeCustomerId) ||
            toStripeCustomerId(plan.stripeCustomerId),
    });

    if (distinctFeatureSubId) {
        try {
            const featurePeriodEnd = featureNaturalEnd;
            const planEndsFirst = Boolean(
                featurePeriodEnd && planAccessEnd.getTime() + 60 * 1000 < featurePeriodEnd.getTime(),
            );
            if (planEndsFirst) {
                // Feature renewal is after the plan. Stop it on the plan date. Do not open a new period.
                const cancelAtUnix = Math.floor(planAccessEnd.getTime() / 1000);
                const nowUnix = Math.floor(Date.now() / 1000);
                if (cancelAtUnix > nowUnix + 60) {
                    await stripe.subscriptions.update(distinctFeatureSubId, {
                        cancel_at: cancelAtUnix,
                        cancel_at_period_end: false,
                    });
                } else {
                    await stripe.subscriptions.update(distinctFeatureSubId, { cancel_at_period_end: true });
                }
            } else if (featurePeriodEnd) {
                // Feature renewal is on or before the plan. Pin cancel_at to that date so a
                // previously later cancel_at (the plan end) cannot keep the feature billing.
                const naturalUnix = Math.floor(featurePeriodEnd.getTime() / 1000);
                const nowUnix = Math.floor(Date.now() / 1000);
                if (naturalUnix > nowUnix + 60) {
                    await stripe.subscriptions.update(distinctFeatureSubId, {
                        cancel_at: naturalUnix,
                        cancel_at_period_end: false,
                    });
                } else {
                    await stripe.subscriptions.update(distinctFeatureSubId, { cancel_at_period_end: true });
                }
            } else {
                await stripe.subscriptions.update(distinctFeatureSubId, { cancel_at_period_end: true });
            }
            if (distinctFeatureSubId !== listingData.featureSpotlightStripeSubscriptionId) {
                await applyListingPatchEverywhere(partnerId, plan.collectionName, plan.listingId, {
                    featureSpotlightStripeSubscriptionId: distinctFeatureSubId,
                });
            }
        } catch (stripeErr) {
            console.warn("   ⚠ Could not set Stripe spotlight cancel on plan cancel:", stripeErr?.message || stripeErr);
            try {
                await stripe.subscriptions.update(distinctFeatureSubId, { cancel_at_period_end: true });
            } catch (_) {
                /* best effort */
            }
        }
    }

    const listingPatch = {
        featureSpotlightCancelPending: true,
        featureSpotlightCancelScope: "plan",
        featureSpotlightAccessEnd: featureStop,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    };
    const storedPaidThrough = toDateValue(listingData.featureSpotlightPaidThrough);
    if (storedPaidThrough && featureStop.getTime() + 60 * 1000 < storedPaidThrough.getTime()) {
        // A previous cancel wrote the plan date onto a feature that renews sooner. Put the paid window back.
        listingPatch.featureSpotlightPaidThrough = featureNaturalEnd && featureNaturalEnd.getTime() <= storedPaidThrough.getTime()
            ? featureNaturalEnd
            : featureStop;
    }
    await applyListingPatchEverywhere(partnerId, plan.collectionName, plan.listingId, listingPatch);

    for (const fDoc of spotlightCtx.featureDocs) {
        const fd = fDoc.data() || {};
        const docEnd = toDateValue(fd.accessThrough);
        const nextThrough = docEnd && docEnd.getTime() + 60 * 1000 < featureStop.getTime() ? docEnd : featureStop;
        await fDoc.ref.set(
            {
                cancelPending: true,
                accessThrough: nextThrough,
                cancelScope: "plan",
            },
            { merge: true },
        );
    }

    return { cancelledFeature: true, linkedFeatureId: spotlightCtx.linkedFeatureId, featureStop };
}

function partnerIdFromPartnersPlanRef(ref) {
    const parts = ref?.path?.split("/") || [];
    return parts[0] === "partnersCollection" && parts[1] ? parts[1] : "";
}

/**
 * Log action to auditLogs collection
 */
async function logAudit({ partnerId, action, details, category, performedBy = "system", metadata = {} }) {
    try {
        let partnerName = "Unknown Partner";
        if (partnerId) {
            const partnerDoc = await db.collection("partnersCollection").doc(partnerId).get();
            if (partnerDoc.exists) {
                partnerName = partnerDoc.data().businessName || "Unnamed Business";
            }
        }

        await db.collection("auditLogs").add({
            partnerId,
            partnerName,
            action,
            details,
            category,
            performedBy,
            metadata: { performedBy, ...metadata },
            timestamp: admin.firestore.FieldValue.serverTimestamp()
        });
        console.log(`[Audit] ${action} logged for ${partnerName} by ${performedBy}`);
    } catch (err) {
        console.error("Error logging audit:", err.message);
    }
}

async function createUpgradeTransactionIfMissing({
    session,
    partnerId,
    newPlanId,
    listingId,
    collectionName,
    group,
}) {
    const partnerKey =
        (partnerId && String(partnerId).trim()) ||
        (session?.client_reference_id && String(session.client_reference_id).trim()) ||
        null;
    if (!session?.id || !partnerKey) return { created: false, reason: "missing-context" };

    const existingUpgradeTxn = await db.collection("transactionsCollection")
        .where("sessionId", "==", session.id)
        .limit(1)
        .get();
    if (!existingUpgradeTxn.empty) {
        // Another path may have saved this checkout as a plain payment; mark it as the upgrade it was.
        const existingDoc = existingUpgradeTxn.docs[0];
        const existing = existingDoc.data() || {};
        if (existing.isUpgrade !== true) {
            const fromId = session.metadata?.previousPlanId || session.metadata?.fromPlanId || session.metadata?.currentPlanId || null;
            const toId = newPlanId || session.metadata?.newPlanId || existing.planId || null;
            const label = (id) => String(id || "plan").replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
            await existingDoc.ref.set({
                isUpgrade: true,
                eventType: "upgrade",
                ...(fromId ? { previousPlanId: fromId } : {}),
                ...(toId ? { planId: toId } : {}),
                description: fromId ? `Plan upgrade: ${label(fromId)} → ${label(toId)} (prorated)` : `Plan upgrade: ${label(toId)} (prorated)`,
            }, { merge: true });
            return { created: false, reason: "marked-existing-as-upgrade" };
        }
        return { created: false, reason: "exists" };
    }

    let detailSource = null;
    if (listingId && collectionName) {
        const listingRef = await resolveListingDocRef(partnerKey, collectionName, listingId);
        if (listingRef) {
            const listingSnap = await listingRef.get();
            if (listingSnap.exists) detailSource = listingSnap.data();
        }
    }
    if (!detailSource && partnerKey) {
        const partnerSnap = await db.collection("partnersCollection").doc(partnerKey).get();
        if (partnerSnap.exists) detailSource = partnerSnap.data();
    }

    await db.collection("transactionsCollection").add({
        partnerId: partnerKey,
        amount: (session.amount_total || 0) / 100,
        ...checkoutTaxFields(session),
        currency: session.currency || "usd",
        status: "succeeded",
        type: "listing",
        planId: newPlanId || session.metadata?.newPlanId || null,
        previousPlanId: session.metadata?.previousPlanId || session.metadata?.fromPlanId || null,
        isUpgrade: true,
        description: (() => {
            const toId = newPlanId || session.metadata?.newPlanId || "";
            const fromId = session.metadata?.previousPlanId || session.metadata?.fromPlanId || "";
            const toLabel = String(toId || "plan").replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
            if (fromId) {
                const fromLabel = String(fromId).replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
                return `Plan upgrade: ${fromLabel} → ${toLabel} (prorated)`;
            }
            return `Plan upgrade: ${toLabel} (prorated)`;
        })(),
        featureId: null,
        group: group || session.metadata?.group || null,
        listingId: listingId || session.metadata?.listingId || null,
        collectionName: collectionName || session.metadata?.collectionName || null,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        sessionId: session.id,
        customerEmail: session.customer_details?.email || "",
        selectedCategories: detailSource?.selectedCategories || [],
        selectedSubcategories: detailSource?.selectedSubcategories || [],
        serviceCountries: detailSource?.serviceCountries || [],
        serviceRegions: detailSource?.serviceRegions || [],
        businessName: detailSource?.businessName || "",
        companyRepresentatives: detailSource?.companyRepresentatives || [],
    });

    return { created: true, reason: "inserted" };
}

/**
 * When a plan upgrade is applied without Checkout (e.g. $0 proration remainder), there is no session — still record billing history.
 */
async function recordPlanUpgradeWithoutCheckoutIfMissing({
    partnerId,
    newPlanId,
    listingId,
    collectionName,
    group,
    amount,
    stripeSubscriptionId,
    subscriptionPeriodEndSec,
}) {
    const partnerKey = partnerId && String(partnerId).trim();
    if (!partnerKey || !newPlanId) return { created: false, reason: "missing-context" };

    const upgradeDedupeKey = [
        "inline_plan_upgrade",
        partnerKey,
        listingId || "",
        collectionName || "",
        newPlanId,
        stripeSubscriptionId || "",
        String(subscriptionPeriodEndSec || 0),
    ].join(":");

    const existing = await db.collection("transactionsCollection")
        .where("upgradeDedupeKey", "==", upgradeDedupeKey)
        .limit(1)
        .get();
    if (!existing.empty) return { created: false, reason: "exists" };

    let detailSource = null;
    if (listingId && collectionName) {
        const listingRef = await resolveListingDocRef(partnerKey, collectionName, listingId);
        if (listingRef) {
            const listingSnap = await listingRef.get();
            if (listingSnap.exists) detailSource = listingSnap.data();
        }
    }
    if (!detailSource) {
        const partnerSnap = await db.collection("partnersCollection").doc(partnerKey).get();
        if (partnerSnap.exists) detailSource = partnerSnap.data();
    }

    await db.collection("transactionsCollection").add({
        partnerId: partnerKey,
        amount: typeof amount === "number" && Number.isFinite(amount) ? amount : 0,
        currency: "usd",
        status: "succeeded",
        type: "listing",
        planId: newPlanId,
        featureId: null,
        group: group || null,
        listingId: listingId || null,
        collectionName: collectionName || null,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        sessionId: null,
        upgradeDedupeKey,
        upgradeSource: "subscription_update_no_checkout",
        stripeSubscriptionId: stripeSubscriptionId || null,
        customerEmail: "",
        selectedCategories: detailSource?.selectedCategories || [],
        selectedSubcategories: detailSource?.selectedSubcategories || [],
        serviceCountries: detailSource?.serviceCountries || [],
        serviceRegions: detailSource?.serviceRegions || [],
        businessName: detailSource?.businessName || "",
        companyRepresentatives: detailSource?.companyRepresentatives || [],
    });

    await notifyPartnerAfterPaidChange({
        partnerId: partnerKey,
        sessionId: upgradeDedupeKey,
        kind: "plan",
    });

    return { created: true, reason: "inserted" };
}

/**
 * Queue a partner transactional email for Cloud Functions (SMTP) to send.
 * Types: partner_welcome | partner_plan_changed | partner_account_updated
 */
async function enqueuePartnerEmail({ type, partnerId, dedupeKey = null, payload = {} }) {
    const pid = partnerId && String(partnerId).trim();
    const emailType = type && String(type).trim();
    if (!pid || !emailType) return { queued: false, reason: "missing_context" };

    if (dedupeKey) {
        const existing = await db.collection("partnerEmailQueue")
            .where("dedupeKey", "==", String(dedupeKey))
            .limit(1)
            .get();
        if (!existing.empty) return { queued: false, reason: "duplicate" };
    }

    await db.collection("partnerEmailQueue").add({
        type: emailType,
        partnerId: pid,
        dedupeKey: dedupeKey ? String(dedupeKey) : null,
        payload: payload || {},
        status: "pending",
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    return { queued: true };
}

/**
 * After a paid listing goes live: welcome once (first time), else plan-changed.
 * Upgrades / feature purchases always use plan-changed.
 * Uses a per-session lock so webhook + /api/verify-payment do not send both welcome
 * and plan-changed for the same checkout.
 */
async function notifyPartnerAfterPaidChange({
    partnerId,
    sessionId = null,
    kind = "plan", // "listing" | "plan"
}) {
    const pid = partnerId && String(partnerId).trim();
    if (!pid) return { queued: false, reason: "missing_partner" };

    try {
        const sessionKey = sessionId ? String(sessionId).trim() : "";
        if (sessionKey) {
            const lockRef = db.collection("partnerEmailQueue").doc(`session_lock_${sessionKey}`);
            try {
                await lockRef.create({
                    type: "session_lock",
                    partnerId: pid,
                    kind,
                    status: "claimed",
                    createdAt: admin.firestore.FieldValue.serverTimestamp(),
                });
            } catch (lockErr) {
                const code = lockErr?.code;
                const msg = String(lockErr?.message || lockErr || "");
                if (code === 6 || code === "already-exists" || /already exists/i.test(msg)) {
                    console.log(`   ✉ Partner email skipped (session already notified): ${sessionKey}`);
                    return { queued: false, reason: "duplicate_session" };
                }
                throw lockErr;
            }
        }

        let type = "partner_plan_changed";
        if (kind === "listing") {
            const partnerRef = db.collection("partnersCollection").doc(pid);
            const claimedWelcome = await db.runTransaction(async (tx) => {
                const snap = await tx.get(partnerRef);
                if (!snap.exists) return false;
                if (snap.data()?.partnerWelcomeEmailSentAt) return false;
                tx.set(
                    partnerRef,
                    { partnerWelcomeEmailSentAt: admin.firestore.FieldValue.serverTimestamp() },
                    { merge: true },
                );
                return true;
            });
            if (claimedWelcome) type = "partner_welcome";
        }

        const dedupeKey = sessionKey
            ? `${type}:${sessionKey}`
            : `${type}:${pid}:${kind}:${Date.now()}`;
        const result = await enqueuePartnerEmail({ type, partnerId: pid, dedupeKey });
        console.log(`   ✉ Partner email queued (${type}): ${result.queued ? "yes" : result.reason}`);
        return { ...result, type };
    } catch (err) {
        console.error(`   ✉ Partner email queue failed for ${pid}:`, err?.message || err);
        return { queued: false, reason: "error", error: err?.message || String(err) };
    }
}

/** Record a failed renewal once, for failures the webhook did not report. */
async function ensureFailedInvoiceTransaction(invoice, { partnerId = null, subscriptionId = null } = {}) {
    const txns = db.collection("transactionsCollection");
    const existing = await txns.where("invoiceId", "==", invoice.id).limit(1).get();
    if (!existing.empty || !partnerId) return { created: false };
    const partnerRef = db.collection("partnersCollection").doc(partnerId);
    const find = async (col) => (await partnerRef.collection(col).where("stripeSubscriptionId", "==", subscriptionId).limit(1).get()).docs[0]?.data();
    const plan = await find("planCollection");
    const feature = plan ? null : await find("featuresCollection");
    const ctx = plan || feature || {};
    const listingRef = ctx.listingId && ctx.collectionName ? await resolveListingDocRef(partnerId, ctx.collectionName, ctx.listingId) : null;
    const detail = (listingRef && (await listingRef.get()).data()) || (await partnerRef.get()).data() || {};
    await txns.add({
        partnerId,
        amount: (invoice.amount_due || 0) / 100,
        ...invoiceTaxFields(invoice),
        currency: invoice.currency || "usd",
        status: "incomplete_payment",
        type: feature?.featureId ? "feature" : "listing",
        planId: plan?.planId || null,
        featureId: feature?.featureId || null,
        group: ctx.group || null,
        listingId: ctx.listingId || null,
        collectionName: ctx.collectionName || null,
        listingTitle: detail.eventName || detail.jobTitle || detail.title || detail.businessName || null,
        businessName: detail.businessName || "",
        customerEmail: invoice.customer_email || detail.primaryEmail || "",
        eventType: "renewal",
        billingReason: invoice.billing_reason || null,
        invoiceId: invoice.id,
        stripeInvoiceId: invoice.id,
        stripeSubscriptionId: subscriptionId,
        stripeCustomerId: getInvoiceCustomerId(invoice) || null,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    return { created: true };
}

const paymentRecovery = createPaymentRecovery({
    db,
    admin,
    stripe,
    isTest: STRIPE_IS_TEST,
    getInvoiceSubscriptionId,
    isSpotlightSubscription: isKnownSpotlightAddonSubscriptionId,
    partnerIdFromRef: partnerIdFromPartnersPlanRef,
    applyListingPatchEverywhere,
    processSubscriptionInvoicePaid,
    ensureFailedInvoiceTransaction,
    endFailedRenewalAccess,
    logAudit,
});

const app = express();
// Only our own front-ends may call the API from a browser.
// Override with CORS_ORIGINS="https://a.com,https://b.com" on Render.
const CORS_ORIGINS = (process.env.CORS_ORIGINS ||
    "https://pharmasocii.com,https://www.pharmasocii.com,https://orange-bear-967180.hostingersite.com,http://localhost:5173,http://127.0.0.1:5173")
    .split(",").map((o) => o.trim()).filter(Boolean);
app.use(cors({
    origin(origin, cb) {
        // No Origin header = server-to-server (Stripe webhook, Cloud Scheduler, curl): allowed;
        // those routes are protected by signatures / secrets / ID tokens instead.
        if (!origin || CORS_ORIGINS.includes(origin)) return cb(null, true);
        return cb(null, false);
    },
}));

// Stripe webhook requires raw body

/**
 * Swap a subscription to the upgraded price after the partner paid the upgrade checkout.
 * Idempotent (webhook + verify-payment can both call it).
 *
 * When the billing interval changes (monthly → annual) Stripe resets the cycle and
 * immediately invoices the FULL new price, even with proration_behavior "none". The
 * partner already paid for that via the upgrade checkout (annual price minus unused
 * monthly credit), so we first credit the customer's Stripe balance with the new price.
 * Stripe's immediate invoice is then paid from that credit instead of charging the card again.
 */
async function applyPaidUpgradeToSubscription({ subscriptionId, subscriptionItemId, newPriceId, metadata, sessionId }) {
    const current = await stripe.subscriptions.retrieve(subscriptionId);
    const item = current.items?.data?.find((i) => i.id === subscriptionItemId) || current.items?.data?.[0];
    if (!item) throw new Error("Subscription has no items to upgrade.");
    if (item.price?.id === newPriceId) return current; // already applied

    const newPrice = await stripe.prices.retrieve(newPriceId);
    const fromInterval = item.price?.recurring?.interval || null;
    const toInterval = newPrice.recurring?.interval || null;
    if (fromInterval && toInterval && fromInterval !== toInterval && newPrice.unit_amount > 0) {
        const customerId = typeof current.customer === "string" ? current.customer : current.customer?.id;
        await stripe.customers.createBalanceTransaction(
            customerId,
            {
                amount: -newPrice.unit_amount,
                currency: newPrice.currency || "usd",
                description: `Upgrade to ${toInterval}ly plan already paid at checkout${sessionId ? ` (${sessionId})` : ""}`,
                metadata: { upgradeSessionId: sessionId || "", subscriptionId },
            },
            { idempotencyKey: `upgrade-interval-credit-${sessionId || subscriptionId}-${newPriceId}` },
        );
        console.log(`   ✓ Credited ${newPrice.unit_amount} to ${customerId} for interval change ${fromInterval}→${toInterval}`);
    }

    return stripe.subscriptions.update(subscriptionId, {
        items: [{ id: item.id, price: newPriceId }],
        proration_behavior: "none",
        metadata,
    });
}

app.post("/api/webhook", express.raw({ type: "application/json" }), async (req, res) => {
    console.log("🔔 Webhook endpoint hit!");
    console.log("   Headers:", JSON.stringify(req.headers["stripe-signature"]?.substring(0, 50) + "..."));

    const sig = req.headers["stripe-signature"];
    let event;

    try {
        event = stripe.webhooks.constructEvent(req.body, sig, STRIPE_WEBHOOK_SECRET);
        console.log("✓ Webhook signature verified, event type:", event.type);
    } catch (err) {
        console.error(`❌ Webhook Error: ${err.message}`);
        return res.status(400).send(`Webhook Error: ${err.message}`);
    }

    // Handle the event
    switch (event.type) {
        case "checkout.session.completed": {
            const session = event.data.object;
            const meta = session.metadata || {};
            const partnerId =
                (meta.partnerId && String(meta.partnerId).trim()) ||
                (session.client_reference_id && String(session.client_reference_id).trim()) ||
                null;
            const { planId, group, listingId, collectionName, featureId } = meta;
            const partnerRef = partnerId ? db.collection("partnersCollection").doc(partnerId) : null;

            console.log(`💰 Payment succeeded for session: ${session.id}`);
            console.log(`   Metadata: partnerId=${partnerId}, planId=${planId}, group=${group}, listingId=${listingId}, collectionName=${collectionName}, featureId=${featureId}`);

            // Determine the correct collection name
            const resolvedCollectionName = collectionName ||
                (group === "business_offerings" ? "businessOfferingsCollection" :
                    group === "consulting" ? "consultingServicesCollection" :
                        group === "events" ? "eventsCollection" :
                            group === "jobs" ? "jobsCollection" : null);

            console.log(`   Resolved collection: ${resolvedCollectionName}`);

            let listingData = null;
            let detailSource = null;

            if (session.metadata?.jobListingPlanUpgrade === "true") {
                const upgradeListingId = session.metadata?.listingId || listingId;
                const upgradeCollectionName = session.metadata?.collectionName || resolvedCollectionName;
                const fromPlanId = session.metadata?.fromPlanId || "";
                const toPlanId = session.metadata?.toPlanId || session.metadata?.planId || "";
                if (!partnerRef || !partnerId || !upgradeListingId || !upgradeCollectionName || !toPlanId) {
                    console.log("   ⚠ Job listing upgrade checkout missing metadata; skipping.");
                    break;
                }
                await finalizeJobListingPlanUpgradeWrites({
                    session,
                    partnerId,
                    partnerRef,
                    listingId: upgradeListingId,
                    collectionName: upgradeCollectionName,
                    fromPlanId,
                    toPlanId,
                    group: session.metadata?.group || "jobs",
                });
                await notifyPartnerAfterPaidChange({
                    partnerId,
                    sessionId: session.id,
                    kind: "plan",
                });
                break;
            }

            if (session.metadata?.upgradeFlow === "true") {
                const {
                    subscriptionId,
                    subscriptionItemId,
                    newPriceId,
                    newPlanId,
                    listingId: upgradeListingId,
                    collectionName: upgradeCollectionName,
                } = session.metadata;

                const subId = toStripeSubscriptionId(subscriptionId);
                if (!subId || !subscriptionItemId || !newPriceId || !newPlanId || !partnerId) {
                    console.log("   ⚠ Upgrade checkout missing metadata; skipping upgrade completion.");
                    break;
                }

                const upgradedSubscription = await applyPaidUpgradeToSubscription({
                    subscriptionId: subId,
                    subscriptionItemId,
                    newPriceId,
                    sessionId: session.id,
                    metadata: {
                        partnerId,
                        planId: newPlanId,
                        listingId: upgradeListingId || "",
                        collectionName: upgradeCollectionName || "",
                    },
                });

                if (upgradeListingId && upgradeCollectionName) {
                    const listingRef = await resolveListingDocRef(partnerId, upgradeCollectionName, upgradeListingId);
                    if (listingRef) {
                        const listingSnap = await listingRef.get();
                        const listingData = listingSnap.exists ? listingSnap.data() || {} : {};
                        const pendingEventDates = await resolveEventDatesAfterPlanUpgrade({
                            metadata: session.metadata,
                            listingRef,
                            newPlanId,
                        });
                        const accessThrough = upgradedSubscription.current_period_end
                            ? new Date(upgradedSubscription.current_period_end * 1000)
                            : null;
                        const listingUpgradePatch = {
                            selectedPlan: newPlanId,
                            stripeSubscriptionId: upgradedSubscription.id,
                            stripeCustomerId: toStripeCustomerId(upgradedSubscription.customer),
                            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                            pendingUpgradeEventDates: admin.firestore.FieldValue.delete(),
                            ...(pendingEventDates || {}),
                        };
                        const spotlightPatch = await applyListingSpotlightAfterPlanUpgrade({
                            listingRef,
                            listingData,
                            partnerRef,
                            listingId: upgradeListingId,
                            collectionName: upgradeCollectionName,
                            newPlanId,
                            sessionId: session.id,
                            accessThrough,
                        });
                        Object.assign(listingUpgradePatch, spotlightPatch);
                        if (partnerId && upgradeListingId && upgradeCollectionName) {
                            await applyListingPatchEverywhere(
                                partnerId,
                                upgradeCollectionName,
                                upgradeListingId,
                                listingUpgradePatch
                            );
                        } else {
                            await listingRef.set(listingUpgradePatch, { merge: true });
                        }
                    }
                }

                const planSnap = await db.collection("partnersCollection")
                    .doc(partnerId)
                    .collection("planCollection")
                    .where("listingId", "==", (upgradeListingId || null))
                    .limit(1)
                    .get();
                const previousPlanIdFromDoc = !planSnap.empty
                    ? (planSnap.docs[0].data()?.planId || session.metadata?.fromPlanId || null)
                    : (session.metadata?.fromPlanId || null);
                if (!planSnap.empty) {
                    await planSnap.docs[0].ref.set({
                        planId: newPlanId,
                        planName: newPlanId.replace(/_/g, " "),
                        billingPeriodStart: upgradedSubscription.current_period_start
                            ? new Date(upgradedSubscription.current_period_start * 1000)
                            : admin.firestore.FieldValue.delete(),
                        billingPeriodEnd: upgradedSubscription.current_period_end
                            ? new Date(upgradedSubscription.current_period_end * 1000)
                            : admin.firestore.FieldValue.delete(),
                        upgradedAt: new Date(),
                        stripeSubscriptionId: upgradedSubscription.id,
                        stripeCustomerId: toStripeCustomerId(upgradedSubscription.customer),
                        cancelAtPeriodEnd: false,
                        cancelAt: admin.firestore.FieldValue.delete(),
                    }, { merge: true });
                }

                await logAudit({
                    partnerId,
                    action: "PLAN_UPGRADED",
                    details: `Plan upgraded to ${newPlanId.replace(/_/g, " ")} after Stripe payment.`,
                    category: "billing",
                    performedBy: "partner",
                    metadata: {
                        subscriptionId: upgradedSubscription.id,
                        sessionId: session.id,
                        planId: newPlanId,
                        fromPlanId: previousPlanIdFromDoc,
                        listingId: upgradeListingId || null,
                        collectionName: upgradeCollectionName || null,
                        group: group || null,
                        paymentStatus: "Complete",
                    },
                });
                const upgradeTxnResult = await createUpgradeTransactionIfMissing({
                    session,
                    partnerId,
                    newPlanId,
                    listingId: upgradeListingId,
                    collectionName: upgradeCollectionName,
                    group: group || null,
                });
                if (upgradeTxnResult.created) {
                    console.log(`   ✓ Upgrade transaction record created for session ${session.id}`);
                } else {
                    console.log(`   ℹ Upgrade transaction skipped for session ${session.id}: ${upgradeTxnResult.reason}`);
                }

                await notifyPartnerAfterPaidChange({
                    partnerId,
                    sessionId: session.id,
                    kind: "plan",
                });
                break;
            }

            if (session.metadata?.featureUpgradeFlow === "true") {
                const upgradeFeatureId = session.metadata?.featureId || featureId;
                const upgradeListingId = session.metadata?.listingId || listingId;
                const upgradeCollectionName = session.metadata?.collectionName || resolvedCollectionName;
                if (!partnerId || !upgradeFeatureId || !upgradeListingId || !upgradeCollectionName) {
                    console.log("   ⚠ Feature upgrade checkout missing metadata; skipping.");
                    break;
                }
                await finalizeFeatureUpgradeAfterPayment({
                    session,
                    partnerId,
                    partnerRef,
                    featureId: upgradeFeatureId,
                    listingId: upgradeListingId,
                    collectionName: upgradeCollectionName,
                    group: session.metadata?.group || group || null,
                });
                await logAudit({
                    partnerId,
                    action: "FEATURE_UPGRADED",
                    details: `Spotlight upgraded to ${upgradeFeatureId.replace(/_/g, " ")} after Stripe payment.`,
                    category: "listing",
                    performedBy: "partner",
                    metadata: {
                        featureId: upgradeFeatureId,
                        previousFeatureId: session.metadata?.previousFeatureId || null,
                        listingId: upgradeListingId || null,
                        collectionName: upgradeCollectionName || null,
                        group: session.metadata?.group || group || null,
                        sessionId: session.id,
                        paymentStatus: "Complete",
                    },
                });
                const existingFeatureUpgradeTxn = await db.collection("transactionsCollection")
                    .where("sessionId", "==", session.id)
                    .limit(1)
                    .get();
                if (existingFeatureUpgradeTxn.empty) {
                    let detailSource = null;
                    const listingRef = await resolveListingDocRef(partnerId, upgradeCollectionName, upgradeListingId);
                    if (listingRef) {
                        const listingSnap = await listingRef.get();
                        if (listingSnap.exists) detailSource = listingSnap.data();
                    }
                    const previousFeatureId = session.metadata?.previousFeatureId || null;
                    await db.collection("transactionsCollection").add({
                        partnerId,
                        amount: (session.amount_total || 0) / 100,
                        ...checkoutTaxFields(session),
                        currency: session.currency || "usd",
                        status: "succeeded",
                        type: "feature",
                        planId: null,
                        featureId: upgradeFeatureId,
                        previousFeatureId,
                        isUpgrade: true,
                        description: buildFeatureTransactionDescription({
                            featureId: upgradeFeatureId,
                            previousFeatureId,
                            isUpgrade: true,
                        }),
                        group: session.metadata?.group || group || null,
                        listingId: upgradeListingId,
                        collectionName: upgradeCollectionName,
                        createdAt: admin.firestore.FieldValue.serverTimestamp(),
                        sessionId: session.id,
                        customerEmail: session.customer_details?.email || "",
                        businessName: detailSource?.businessName || detailSource?.eventName || "",
                    });
                }
                await notifyPartnerAfterPaidChange({
                    partnerId,
                    sessionId: session.id,
                    kind: "plan",
                });
                break;
            }

            if (featureId) {
                await finalizeSpotlightAddonPurchaseWrites({
                    session,
                    partnerId,
                    partnerRef,
                    featureId,
                    listingId,
                    resolvedCollectionName,
                    group: group || null,
                });
                if (listingId && resolvedCollectionName) {
                    const listingRef = await resolveListingDocRef(partnerId, resolvedCollectionName, listingId);
                    if (listingRef) {
                        const listingSnap = await listingRef.get();
                        if (listingSnap.exists) {
                            listingData = listingSnap.data();
                            detailSource = listingData;
                        }
                    }
                }
                console.log(`   ✓ Spotlight add-on subscription linked for ${featureId}`);

                await logAudit({
                    partnerId,
                    action: session.metadata?.featureUpgrade === "true" ? "FEATURE_UPGRADED" : "FEATURE_ADDED",
                    details:
                        session.metadata?.featureUpgrade === "true"
                            ? `Spotlight upgraded to ${featureId.replace(/_/g, " ")}.`
                            : `New feature added: ${featureId.replace(/_/g, " ")}.`,
                    category: "listing",
                    performedBy: "partner",
                    metadata: {
                        featureId,
                        previousFeatureId: session.metadata?.previousFeatureId || null,
                        listingId: listingId || null,
                        listingName: detailSource?.eventName || detailSource?.jobTitle || detailSource?.businessName || null,
                        collectionName: resolvedCollectionName || null,
                        group: group || null,
                        sessionId: session.id,
                        paymentStatus: "Complete",
                    },
                });
            } else if (listingId && resolvedCollectionName) {
                // Core listing payment - update the listing status
                const listingRef = await resolveListingDocRef(partnerId, resolvedCollectionName, listingId);
                if (!listingRef) {
                    console.log(`   ⚠ Listing could not be resolved for payment: ${listingId}`);
                } else {
                    // Get the listing data for the transaction record
                    const listingSnap = await listingRef.get();
                    if (listingSnap.exists) {
                        listingData = listingSnap.data();
                        detailSource = listingData;
                        console.log(`   ✓ Found listing data: categories=${listingData.selectedCategories?.length || 0}, countries=${listingData.serviceCountries?.length || 0}`);
                    }

                    const startDate = new Date();
                    const isYearly = planId?.includes("_yr");
                    const billingPeriodEnd = await resolvePlanBillingPeriodEndFromCheckout(session, planId, startDate);

                    const includedSpotlight = PLANS_WITH_INCLUDED_SPOTLIGHT[planId] || null;
                    const spotlightPaidThrough = billingPeriodEnd;
                    const listingPaymentUpdate = {
                        status: "Approved",
                        active: true,
                        lastPaymentReceivedAt: admin.firestore.FieldValue.serverTimestamp(),
                        stripeSubscriptionId: toStripeSubscriptionId(session.subscription),
                        stripeCustomerId: toStripeCustomerId(session.customer),
                    };
                    if (includedSpotlight) {
                        listingPaymentUpdate.selectedAddon = includedSpotlight;
                        listingPaymentUpdate.featuredPlacement = includedSpotlight;
                        listingPaymentUpdate.isFeatured = true;
                        listingPaymentUpdate.lastFeaturePaymentReceivedAt = admin.firestore.FieldValue.serverTimestamp();
                        listingPaymentUpdate.featureSpotlightPaidThrough = spotlightPaidThrough;
                    }
                    await listingRef.update(listingPaymentUpdate);
                    if (!includedSpotlight && listingData) {
                        await reconcileStaleSpotlightOnListing({
                            partnerId,
                            collectionName: resolvedCollectionName,
                            listingId,
                            listingData: {
                                ...listingData,
                                stripeSubscriptionId: listingPaymentUpdate.stripeSubscriptionId,
                            },
                        });
                    }
                    if (includedSpotlight) {
                        await upsertIncludedPlanFeature(partnerRef, {
                            featureId: includedSpotlight,
                            listingId,
                            collectionName: resolvedCollectionName,
                            planId,
                            sessionId: session.id,
                            accessThrough: spotlightPaidThrough,
                        });
                        await deactivateSupersededPartnerFeatures(partnerRef, listingId, includedSpotlight);
                    }
                    console.log(`   ✓ Listing ${listingId} updated to status: Approved`);

                    // Also add to partner's plans with more details (idempotent by session)
                    const existingPlan = await db.collection("partnersCollection").doc(partnerId)
                        .collection("planCollection").where("sessionId", "==", session.id).limit(1).get();
                    if (existingPlan.empty) {
                        await db.collection("partnersCollection").doc(partnerId).collection("planCollection").add({
                            planId,
                            planName: planId.replace(/_/g, " "),
                            startDate: startDate,
                            billingPeriodStart: startDate,
                            billingPeriodEnd: billingPeriodEnd,
                            billingInterval: isYearly ? "year" : "month",
                            active: true,
                            lastPaymentReceivedAt: startDate,
                            listingId,
                            collectionName: resolvedCollectionName,
                            stripeSubscriptionId: toStripeSubscriptionId(session.subscription),
                            stripeCustomerId: toStripeCustomerId(session.customer),
                            sessionId: session.id,
                            companyRepresentatives: listingData?.companyRepresentatives || []
                        });
                        console.log(`   ✓ Plan record created with billing period end: ${billingPeriodEnd.toISOString()}`);
                    } else {
                        console.log(`   ℹ Plan record already exists for session ${session.id}`);
                    }
                }
            } else {
                console.log(`   ℹ No listingId (${listingId}) or collectionName (${resolvedCollectionName}) - creating account-level plan record`);
                if (partnerId && planId) {
                    const partnerSnap = await partnerRef.get();
                    const partnerData = partnerSnap.exists ? partnerSnap.data() : {};
                    detailSource = partnerData || null;

                    const existingPlan = await partnerRef.collection("planCollection").where("sessionId", "==", session.id).get();
                    if (existingPlan.empty) {
                        const startDate = new Date();
                        const isYearly = planId?.includes('_yr');
                        const billingPeriodEnd = await resolvePlanBillingPeriodEndFromCheckout(session, planId, startDate);

                        await partnerRef.collection("planCollection").add({
                            planId,
                            planName: planId.replace(/_/g, " "),
                            startDate: startDate,
                            billingPeriodStart: startDate,
                            billingPeriodEnd: billingPeriodEnd,
                            billingInterval: isYearly ? "year" : "month",
                            active: true,
                            lastPaymentReceivedAt: startDate,
                            listingId: null,
                            collectionName: null,
                            group: group || null,
                            stripeSubscriptionId: toStripeSubscriptionId(session.subscription),
                            stripeCustomerId: toStripeCustomerId(session.customer),
                            sessionId: session.id,
                            companyRepresentatives: partnerData?.companyRepresentatives || []
                        });
                    }
                }
            }

            if (partnerRef && !featureId) {
                await partnerRef.set({
                    partnerStatus: "Approved",
                    lastPaymentReceivedAt: admin.firestore.FieldValue.serverTimestamp(),
                    stripeSubscriptionId: toStripeSubscriptionId(session.subscription),
                    stripeCustomerId: toStripeCustomerId(session.customer),
                }, { merge: true });
                console.log(`   ✓ Partner ${partnerId} marked as Approved`);
            } else if (partnerRef && featureId) {
                await partnerRef.set({
                    lastPaymentReceivedAt: admin.firestore.FieldValue.serverTimestamp(),
                    lastFeaturePaymentReceivedAt: admin.firestore.FieldValue.serverTimestamp(),
                    stripeCustomerId: toStripeCustomerId(session.customer),
                }, { merge: true });
            }

            // Create global transaction record with listing details
            const transactionData = {
                partnerId,
                amount: session.amount_total / 100,
                currency: session.currency,
                status: "succeeded",
                type: featureId ? "feature" : "listing",
                planId: planId || null,
                featureId: featureId || null,
                group: group || null,
                listingId: listingId || null,
                collectionName: resolvedCollectionName || null,
                createdAt: admin.firestore.FieldValue.serverTimestamp(),
                sessionId: session.id,
                customerEmail: session.customer_details?.email || "",
                ...checkoutTaxFields(session),
                taxId: session.customer_details?.tax_ids?.[0]?.value || session.metadata?.taxId || detailSource?.VAT_ABN_EIN_businessId || null,
                // Include listing details for richer transaction display
                selectedCategories: detailSource?.selectedCategories || [],
                selectedSubcategories: detailSource?.selectedSubcategories || [],
                serviceCountries: detailSource?.serviceCountries || [],
                serviceRegions: detailSource?.serviceRegions || [],
                businessName: detailSource?.businessName || "",
                companyRepresentatives: detailSource?.companyRepresentatives || []
            };

            const existingTransaction = await db.collection("transactionsCollection")
                .where("sessionId", "==", session.id).limit(1).get();
            if (existingTransaction.empty) {
                await db.collection("transactionsCollection").add(transactionData);
                console.log(`   ✓ Transaction record created`);
            } else {
                console.log(`   ℹ Transaction already exists for session ${session.id}`);
            }

            if (!featureId) {
                await logAudit({
                    partnerId,
                    action: "SUBSCRIPTION_PURCHASED",
                    details: "Initial Listing",
                    category: "billing",
                    performedBy: "partner",
                    metadata: {
                        sessionId: session.id,
                        subscriptionId: toStripeSubscriptionId(session.subscription) || null,
                        type: transactionData.type,
                        planId: transactionData.planId,
                        group: group || null,
                        listingId: listingId || null,
                        listingName: detailSource?.eventName || detailSource?.jobTitle || detailSource?.businessName || null,
                        collectionName: resolvedCollectionName || null,
                        paymentStatus: "Complete",
                    }
                });
            }

            if (partnerId) {
                const paidKind =
                    listingId && resolvedCollectionName && !featureId ? "listing" : "plan";
                await notifyPartnerAfterPaidChange({
                    partnerId,
                    sessionId: session.id,
                    kind: paidKind,
                });
            }

            break;
        }

        case "invoice.paid": {
            const invoice = event.data.object;
            try {
                await processSubscriptionInvoicePaid(invoice);
            } catch (invoiceErr) {
                console.error("invoice.paid handler failed:", invoiceErr?.message || invoiceErr);
            }
            break;
        }

        case "customer.subscription.updated": {
            const subscription = event.data.object;
            const updatedStatus = String(subscription.status || "").toLowerCase();
            console.log(`🔄 Subscription updated: ${subscription.id} (status: ${subscription.status})`);
            // Do not cancel on past_due here. Test clocks and Stripe retries flip to past_due
            // before a renewal invoice is paid. Sync leaves that state alone. A real failed
            // charge starts the 7-day grace period in paymentRecovery.js.
            if (isSpotlightAddonSubscription(subscription) || await isKnownSpotlightAddonSubscriptionId(subscription.id, subscription)) {
                console.log(`   ℹ Spotlight add-on subscription updated: ${subscription.id}`);
                if (["active", "trialing"].includes(updatedStatus)) {
                    try {
                        await syncSpotlightRenewalPeriodFromStripeSubscription(subscription);
                    } catch (spotlightSyncErr) {
                        console.warn("   ⚠ Spotlight renewal sync failed:", spotlightSyncErr?.message || spotlightSyncErr);
                    }
                }
                if (!["past_due", "unpaid"].includes(updatedStatus)) {
                    try {
                        await syncSpotlightCancelFromStripeSubscription(subscription);
                    } catch (spotlightSyncErr) {
                        console.warn("   ⚠ Spotlight cancel sync failed:", spotlightSyncErr?.message || spotlightSyncErr);
                    }
                }
                break;
            }
            await syncPlansAndListingsFromStripeSubscription(subscription, { reason: "subscription_updated" });
            break;
        }

        case "customer.subscription.deleted": {
            const subscription = event.data.object;
            console.log(`❌ Subscription deleted: ${subscription.id}`);
            const deletedIsSpotlightAddon =
                isSpotlightAddonSubscription(subscription) ||
                await isKnownSpotlightAddonSubscriptionId(subscription.id, subscription);
            const listingUpdateOnEndFull = {
                active: false,
                status: "Cancelled",
                isFeatured: false,
                featureSpotlightCancelPending: admin.firestore.FieldValue.delete(),
                featureSpotlightCancelScope: admin.firestore.FieldValue.delete(),
                featureSpotlightAccessEnd: admin.firestore.FieldValue.delete(),
                featureSpotlightPaidThrough: admin.firestore.FieldValue.delete(),
                lastFeaturePaymentReceivedAt: admin.firestore.FieldValue.delete(),
                featureSpotlightStripeSubscriptionId: admin.firestore.FieldValue.delete(),
                featureSpotlightSubscriptionItemId: admin.firestore.FieldValue.delete(),
                stripeSubscriptionId: admin.firestore.FieldValue.delete(),
                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            };

            async function applyPlanSubscriptionDeletedToListing(listingRef, partnerIdForListing, listingId, collectionName) {
                const listingSnap = await listingRef.get();
                const listingData = listingSnap.exists ? listingSnap.data() || {} : {};
                if (partnerIdForListing) {
                    const endingPlans = await db.collection("partnersCollection")
                        .doc(partnerIdForListing)
                        .collection("planCollection")
                        .where("stripeSubscriptionId", "==", subscription.id)
                        .get();
                    for (const endingPlan of endingPlans.docs) {
                        const endingData = endingPlan.data() || {};
                        await endingPlan.ref.set({
                            active: false,
                            // Keep an explicit cancel so the dashboard still says Cancelled, not a silent end.
                            ...(endingData.cancelAtPeriodEnd ? { cancelAtPeriodEnd: true } : {}),
                            expiredAt: admin.firestore.FieldValue.serverTimestamp(),
                        }, { merge: true });
                    }
                }
                const featureSubId = toStripeSubscriptionId(listingData.featureSpotlightStripeSubscriptionId);
                const endedPlanSubId = toStripeSubscriptionId(subscription.id);
                // A plan ending always ends its spotlight. Do not leave a still-live add-on on the public site.
                if (featureSubId && featureSubId !== endedPlanSubId) {
                    try {
                        const featureSub = await stripe.subscriptions.retrieve(featureSubId);
                        const featureStatus = String(featureSub?.status || "").toLowerCase();
                        if (["active", "trialing", "past_due", "unpaid"].includes(featureStatus)) {
                            await stripe.subscriptions.cancel(featureSubId);
                        }
                    } catch (featureCancelErr) {
                        console.warn(
                            "   ⚠ Could not cancel leftover spotlight subscription after plan end:",
                            featureCancelErr?.message || featureCancelErr,
                        );
                    }
                }
                if (partnerIdForListing) {
                    await applyListingPatchEverywhere(
                        partnerIdForListing,
                        collectionName,
                        listingId,
                        listingUpdateOnEndFull,
                    );
                } else {
                    await listingRef.set(listingUpdateOnEndFull, { merge: true });
                }
                await deactivateIncludedPlanFeaturesForListing(partnerIdForListing || null, listingId, collectionName);
                if (partnerIdForListing && listingId) {
                    const featSnap = await db.collection("partnersCollection")
                        .doc(partnerIdForListing)
                        .collection("featuresCollection")
                        .where("listingId", "==", listingId)
                        .get();
                    for (const fDoc of featSnap.docs) {
                        const fd = fDoc.data() || {};
                        if (collectionName && fd.collectionName && fd.collectionName !== collectionName) continue;
                        if (fd.active === false) continue;
                        await fDoc.ref.set({
                            active: false,
                            cancelPending: false,
                            deactivatedAt: admin.firestore.FieldValue.serverTimestamp(),
                        }, { merge: true });
                    }
                }
            }

            const topLevelCollections = ["eventsCollection", "jobsCollection", "consultingServicesCollection", "consultingCollection"];
            for (const col of topLevelCollections) {
                const addonSnap = await db.collection(col)
                    .where("featureSpotlightStripeSubscriptionId", "==", subscription.id)
                    .get();
                for (const lDoc of addonSnap.docs) {
                    const d = lDoc.data() || {};
                    const pid = d.partnerId;
                    if (pid) {
                        await applyListingAfterSpotlightAddonSubscriptionDeleted(pid, lDoc.id, col, subscription.id);
                    }
                }
            }

            // Checking every partner takes longer than Stripe waits for a reply, so use the owner when known.
            const deletedOwnerId = String(subscription.metadata?.partnerId || "").trim();
            const ownerSnap = deletedOwnerId ? await db.collection("partnersCollection").doc(deletedOwnerId).get() : null;
            const partners = ownerSnap?.exists
                ? { docs: [ownerSnap] }
                : await db.collection("partnersCollection").get();
            for (const pDoc of partners.docs) {
                const embeddedCols = ["businessOfferingsCollection", "consultingServicesCollection", "consultingCollection", "eventsCollection", "jobsCollection"];
                for (const col of embeddedCols) {
                    const addonSnap = await pDoc.ref.collection(col)
                        .where("featureSpotlightStripeSubscriptionId", "==", subscription.id)
                        .get();
                    for (const lDoc of addonSnap.docs) {
                        await applyListingAfterSpotlightAddonSubscriptionDeleted(pDoc.id, lDoc.id, col, subscription.id);
                    }
                }
            }

            if (deletedIsSpotlightAddon) {
                console.log(`   ℹ Spotlight add-on subscription ${subscription.id} ended; leaving listing plans untouched.`);
                break;
            }

            for (const col of topLevelCollections) {
                const snap = await db.collection(col).where("stripeSubscriptionId", "==", subscription.id).get();
                for (const lDoc of snap.docs) {
                    const listingData = lDoc.data() || {};
                    await applyPlanSubscriptionDeletedToListing(
                        lDoc.ref,
                        listingData.partnerId || null,
                        lDoc.id,
                        col,
                    );
                }
            }

            for (const pDoc of partners.docs) {
                const embeddedCols = ["businessOfferingsCollection", "consultingServicesCollection", "consultingCollection", "eventsCollection", "jobsCollection"];
                for (const col of embeddedCols) {
                    const snap = await pDoc.ref.collection(col).where("stripeSubscriptionId", "==", subscription.id).get();
                    for (const lDoc of snap.docs) {
                        await applyPlanSubscriptionDeletedToListing(lDoc.ref, pDoc.id, lDoc.id, col);
                    }
                }
                const pSnap = await pDoc.ref.collection("planCollection").where("stripeSubscriptionId", "==", subscription.id).get();
                let hadUnscheduledPlanEnd = false;
                let endedPlanContext = null;
                for (const pPlan of pSnap.docs) {
                    const pData = pPlan.data() || {};
                    if (!pData.cancelAtPeriodEnd) {
                        hadUnscheduledPlanEnd = true;
                    }
                    endedPlanContext = endedPlanContext || pData;
                    await pPlan.ref.update({
                        active: false,
                        ...(pData.cancelAtPeriodEnd ? { cancelAtPeriodEnd: true } : { cancelAtPeriodEnd: false }),
                        expiredAt: admin.firestore.FieldValue.serverTimestamp(),
                    });
                }

                if (!pSnap.empty && hadUnscheduledPlanEnd) {
                    await logAudit({
                        partnerId: pDoc.id,
                        action: "PLAN_CANCELLED",
                        details: "N/A",
                        category: "billing",
                        performedBy: "partner",
                        metadata: {
                            subscriptionId: subscription.id,
                            planId: endedPlanContext?.planId || null,
                            listingId: endedPlanContext?.listingId || null,
                            collectionName: endedPlanContext?.collectionName || null,
                            group: endedPlanContext?.group || null,
                            paymentStatus: "N/A",
                        }
                    });
                }
            }
            break;
        }

        // Stripe could not work out tax from the customer's address, so nothing was charged.
        case "invoice.finalization_failed":
        case "invoice.payment_failed": {
            const invoice = event.data.object;
            const customerId = getInvoiceCustomerId(invoice);
            const subscriptionId = getInvoiceSubscriptionId(invoice);
            console.log(`❌ Invoice payment failed for customer: ${customerId || "unknown"}`);

            const partnerIds = new Set();
            if (customerId) {
                const partnerSnap = await db.collection("partnersCollection").where("stripeCustomerId", "==", customerId).get();
                partnerSnap.docs.forEach((p) => partnerIds.add(p.id));
            }

            let failedSubContext = {};
            if (subscriptionId) {
                const planSnap = await db.collectionGroup("planCollection")
                    .where("stripeSubscriptionId", "==", subscriptionId)
                    .get()
                    .catch(() => ({ docs: [] }));
                planSnap.docs.forEach((p) => {
                    const partnerId = partnerIdFromPartnersPlanRef(p.ref);
                    if (partnerId) partnerIds.add(partnerId);
                    const d = p.data() || {};
                    failedSubContext = {
                        planId: d.planId || failedSubContext.planId || null,
                        listingId: d.listingId || failedSubContext.listingId || null,
                        collectionName: d.collectionName || failedSubContext.collectionName || null,
                        group: d.group || failedSubContext.group || null,
                    };
                });
                const featSnap = await db.collectionGroup("featuresCollection")
                    .where("stripeSubscriptionId", "==", subscriptionId)
                    .get()
                    .catch((err) => {
                        console.warn("invoice.payment_failed featuresCollection query:", err?.message || err);
                        return { docs: [] };
                    });
                featSnap.docs.forEach((p) => {
                    const partnerId = partnerIdFromPartnersPlanRef(p.ref);
                    if (partnerId) partnerIds.add(partnerId);
                    const d = p.data() || {};
                    failedSubContext = {
                        ...failedSubContext,
                        featureId: d.featureId || failedSubContext.featureId || null,
                        listingId: d.listingId || failedSubContext.listingId || null,
                        collectionName: d.collectionName || failedSubContext.collectionName || null,
                        group: d.group || failedSubContext.group || null,
                    };
                });
            }

            for (const partnerId of partnerIds) {
                await logAudit({
                    partnerId,
                    action: "PAYMENT_FAILED",
                    details: "N/A",
                    category: "billing",
                    performedBy: "stripe",
                    metadata: {
                        invoiceId: invoice.id,
                        amountDue: (invoice.amount_due || 0) / 100,
                        subscriptionId: subscriptionId || null,
                        billingReason: invoice.billing_reason || null,
                        paymentStatus: "Payment Failed",
                        ...failedSubContext,
                    }
                });
            }

            try {
                const existingFailedTxn = await db.collection("transactionsCollection")
                    .where("invoiceId", "==", invoice.id).limit(1).get();
                if (existingFailedTxn.empty) {
                    const primaryPartnerId = Array.from(partnerIds)[0] || null;
                    let detailSource = null;
                    if (primaryPartnerId && failedSubContext.listingId && failedSubContext.collectionName) {
                        const listingRef = await resolveListingDocRef(
                            primaryPartnerId,
                            failedSubContext.collectionName,
                            failedSubContext.listingId
                        );
                        if (listingRef) {
                            const lSnap = await listingRef.get();
                            if (lSnap.exists) detailSource = lSnap.data();
                        }
                    }
                    if (!detailSource && primaryPartnerId) {
                        const pSnap = await db.collection("partnersCollection").doc(primaryPartnerId).get();
                        if (pSnap.exists) detailSource = pSnap.data();
                    }
                    await db.collection("transactionsCollection").add({
                        partnerId: primaryPartnerId,
                        amount: (invoice.amount_due || 0) / 100,
                        ...invoiceTaxFields(invoice),
                        currency: invoice.currency || "usd",
                        status: "incomplete_payment",
                        type: failedSubContext.featureId ? "feature" : "listing",
                        planId: failedSubContext.planId || null,
                        featureId: failedSubContext.featureId || null,
                        group: failedSubContext.group || null,
                        listingId: failedSubContext.listingId || null,
                        collectionName: failedSubContext.collectionName || null,
                        listingTitle: detailSource?.eventName || detailSource?.jobTitle || detailSource?.title || detailSource?.businessName || null,
                        businessName: detailSource?.businessName || "",
                        customerEmail: invoice.customer_email || detailSource?.primaryEmail || "",
                        eventType: invoice.billing_reason === "subscription_cycle" ? "renewal" : invoice.billing_reason === "subscription_update" ? "upgrade" : "initial",
                        billingReason: invoice.billing_reason || null,
                        invoiceId: invoice.id,
                        stripeInvoiceId: invoice.id,
                        stripeSubscriptionId: subscriptionId || null,
                        stripeCustomerId: customerId || null,
                        createdAt: admin.firestore.FieldValue.serverTimestamp(),
                    });
                }
            } catch (failedTxnErr) {
                console.warn("invoice.payment_failed transaction write:", failedTxnErr?.message || failedTxnErr);
            }

            break;
        }

        case "checkout.session.async_payment_failed":
        case "checkout.session.expired": {
            const session = event.data.object;
            const meta = session.metadata || {};
            const partnerId = session.client_reference_id || meta.partnerId || null;
            try {
                const existingTxn = await db.collection("transactionsCollection")
                    .where("sessionId", "==", session.id).limit(1).get();
                // An abandoned checkout for a listing that was paid through another checkout since
                // is not a payment problem: don't log it as one.
                let paidSinceSession = false;
                if (meta.listingId) {
                    const sessionCreatedMs = (session.created || 0) * 1000;
                    const paidSnap = await db.collection("transactionsCollection")
                        .where("listingId", "==", meta.listingId).get().catch(() => ({ docs: [] }));
                    paidSinceSession = paidSnap.docs.some((d) => {
                        const x = d.data() || {};
                        if (String(x.status || "").toLowerCase() !== "succeeded") return false;
                        if (Boolean(x.featureId) !== Boolean(meta.featureId)) return false;
                        const ms = x.createdAt && typeof x.createdAt.toMillis === "function" ? x.createdAt.toMillis() : 0;
                        return !sessionCreatedMs || ms >= sessionCreatedMs - 10 * 60 * 1000;
                    });
                }
                if (existingTxn.empty && !paidSinceSession) {
                    let detailSource = null;
                    if (partnerId && meta.listingId && meta.collectionName) {
                        const lRef = await resolveListingDocRef(partnerId, meta.collectionName, meta.listingId);
                        if (lRef) {
                            const lSnap = await lRef.get();
                            if (lSnap.exists) detailSource = lSnap.data();
                        }
                    }
                    if (!detailSource && partnerId) {
                        const pSnap = await db.collection("partnersCollection").doc(partnerId).get();
                        if (pSnap.exists) detailSource = pSnap.data();
                    }
                    await db.collection("transactionsCollection").add({
                        partnerId,
                        amount: (session.amount_total || 0) / 100,
                        currency: session.currency || "usd",
                        status: "incomplete_payment",
                        type: meta.featureId ? "feature" : "listing",
                        planId: meta.planId || null,
                        featureId: meta.featureId || null,
                        group: meta.group || null,
                        listingId: meta.listingId || null,
                        collectionName: meta.collectionName || null,
                        listingTitle: detailSource?.eventName || detailSource?.jobTitle || detailSource?.title || detailSource?.businessName || null,
                        businessName: detailSource?.businessName || "",
                        customerEmail: session.customer_details?.email || session.customer_email || detailSource?.primaryEmail || "",
                        eventType: (meta.featureUpgrade === "true" || meta.isUpgrade === "true") ? "upgrade" : "initial",
                        sessionId: session.id,
                        stripeCustomerId: toStripeCustomerId(session.customer),
                        stripeSubscriptionId: toStripeSubscriptionId(session.subscription),
                        createdAt: admin.firestore.FieldValue.serverTimestamp(),
                    });
                }
            } catch (expiredTxnErr) {
                console.warn(`${event.type} transaction write:`, expiredTxnErr?.message || expiredTxnErr);
            }
            break;
        }

        default:
            console.log(`Unhandled event type ${event.type}`);
    }

    try {
        await paymentRecovery.handleWebhookEvent(event);
        if (event.type === "checkout.session.completed") {
            // Checkout saves the name typed there, so put the business name back.
            const session = event.data.object;
            const partnerId = String(session.metadata?.partnerId || session.client_reference_id || "").trim();
            const customerId = toStripeCustomerId(session.customer);
            if (partnerId && customerId) await pushPartnerDetailsToStripe(partnerId, customerId);
        }
    } catch (err) {
        // Stripe sends the event again after an error response.
        console.error(`payment recovery (${event.type}):`, err?.message || err);
        return res.status(500).json({ error: "Payment recovery failed" });
    }

    res.json({ received: true });
});

app.use(express.json());

// ─── Auth ───
// Every partner-facing billing endpoint requires a Firebase ID token
// (Authorization: Bearer <token>) and may only act on the caller's own partner account.
async function resolveAuthUser(req) {
    const header = String(req.headers.authorization || "");
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!token) return null;
    try {
        const decoded = await admin.auth().verifyIdToken(token);
        const adminDoc = await db.collection("adminCollection").doc(decoded.uid).get();
        return { uid: decoded.uid, email: decoded.email || "", isAdmin: adminDoc.exists };
    } catch (e) {
        console.warn("[auth] invalid ID token:", e.message);
        return null;
    }
}

function requireAuth(req, res, next) {
    resolveAuthUser(req).then((user) => {
        if (!user) return res.status(401).json({ error: "Please sign in again." });
        req.authUser = user;
        next();
    }).catch(next);
}

function requireAdmin(req, res, next) {
    resolveAuthUser(req).then((user) => {
        if (!user) return res.status(401).json({ error: "Unauthorized" });
        if (!user.isAdmin) return res.status(403).json({ error: "Admins only" });
        req.authUser = user;
        next();
    }).catch(next);
}

/** Admin endpoints that cron jobs may also call with x-cron-secret. */
function requireAdminOrCron(req, res, next) {
    const expected = process.env.CRON_SECRET;
    if (expected && req.headers["x-cron-secret"] === expected) return next();
    return requireAdmin(req, res, next);
}

/** body.partnerId (if present) must be the caller, unless the caller is an admin. */
function requireSelfPartner(req, res, next) {
    const partnerId = String(req.body?.partnerId || "").trim();
    if (req.authUser?.isAdmin) return next();
    if (partnerId && partnerId !== req.authUser?.uid) {
        return res.status(403).json({ error: "You can only manage your own account." });
    }
    if (!partnerId && req.body && typeof req.body === "object") req.body.partnerId = req.authUser.uid;
    next();
}

/** body.subscriptionId (if present) must belong to the caller's Stripe customer. */
async function requireOwnSubscription(req, res, next) {
    try {
        if (req.authUser?.isAdmin) return next();
        const subId = toStripeSubscriptionId(req.body?.subscriptionId);
        if (!subId) return next();
        const sub = await stripe.subscriptions.retrieve(subId);
        const partnerSnap = await db.collection("partnersCollection").doc(req.authUser.uid).get();
        const customerId = toStripeCustomerId(partnerSnap.data()?.stripeCustomerId);
        const subCustomer = typeof sub.customer === "string" ? sub.customer : sub.customer?.id;
        if (sub.metadata?.partnerId === req.authUser.uid || (customerId && subCustomer === customerId)) return next();
        return res.status(403).json({ error: "That subscription is not on your account." });
    } catch (e) {
        console.warn("[auth] subscription ownership check failed:", e.message);
        return res.status(400).json({ error: "Could not verify that subscription." });
    }
}

const partnerBillingAuth = [requireAuth, requireSelfPartner];
app.use(
    ["/api/create-checkout-session", "/api/create-feature-checkout", "/api/cancel-plan", "/api/sync-partner-billing"],
    partnerBillingAuth,
);
app.use(["/api/upgrade-subscription", "/api/cancel-subscription"], [...partnerBillingAuth, requireOwnSubscription]);
app.use(
    ["/api/advance-test-billing", "/api/sync-all-test-billing", "/api/backfill-upgrade-transactions"],
    requireAdminOrCron,
);
app.use(["/api/admin/contact-config"], requireAdmin);

// ─── Plan → price in cents ───
let PLAN_PRICES = {
    // Initial fallback data (will be immediately overwritten by Firestore)
    basic_mo: { amount: 10000, name: "Basic (Monthly)", interval: "month" },
    standard_mo: { amount: 20000, name: "Standard (Monthly)", interval: "month" },
    premium_mo: { amount: 40000, name: "Premium (Monthly)", interval: "month" },
    premium_plus_mo: { amount: 100000, name: "Premium Plus (Monthly)", interval: "month" },
    basic_yr: { amount: 108000, name: "Basic (Annual)", interval: "year" },
    standard_yr: { amount: 218400, name: "Standard (Annual)", interval: "year" },
    premium_yr: { amount: 432000, name: "Premium (Annual)", interval: "year" },
    premium_plus_yr: { amount: 1080000, name: "Premium Plus (Annual)", interval: "year" },
    basic_event: { amount: 50000, name: "Basic Event", interval: "month" },
    standard_event: { amount: 85000, name: "Standard Event", interval: "month" },
    premium_event: { amount: 125000, name: "Premium Event", interval: "month" },
    premium_plus_event: { amount: 145000, name: "Premium Plus Event", interval: "month" },
    standard_job: { amount: 40000, name: "Standard Job Listing", interval: "month" },
    premium_job: { amount: 80000, name: "Premium Job Listing", interval: "month" },
    premium_plus_job: { amount: 100000, name: "Premium Plus Job Listing", interval: "month" },
};

/** Tier rank for upgrade rules (higher = higher tier). Same rank for mo/yr of same product level. */
let PLAN_TIER_RANK = {
    basic_mo: 1, standard_mo: 2, premium_mo: 3, premium_plus_mo: 4,
    basic_yr: 1, standard_yr: 2, premium_yr: 3, premium_plus_yr: 4,
    basic_event: 1, standard_event: 2, premium_event: 3, premium_plus_event: 4,
    standard_job: 1, premium_job: 2, premium_plus_job: 3,
};

// Start real-time sync with dynamic config
try {
    db.collection("config").doc("plansConfig").onSnapshot((snap) => {
        try {
            const data = snap.exists ? snap.data() : { groups: [] };
            // Start from catalog fallbacks so event/job monthly plans are never dropped.
            const newPrices = { ...PLAN_PRICES };
            const newTiers = { ...PLAN_TIER_RANK };
            for (const group of data.groups || []) {
                const hasAnnual = group.hasAnnualToggle === true;
                const isEventOrJobGroup = group.id === "events" || group.id === "jobs";
                for (const plan of group.plans || []) {
                    if (plan.stripeMonthlyId) {
                        newPrices[plan.stripeMonthlyId] = {
                            amount: Math.round(Number(plan.monthlyPrice) * 100),
                            name: hasAnnual ? `${plan.badge} (Monthly)` : String(plan.badge || plan.stripeMonthlyId),
                            interval: "month",
                        };
                        newTiers[plan.stripeMonthlyId] = plan.tierRank || 1;
                    }
                    // Events/jobs are monthly-only. Never register yearly amounts under the same IDs
                    // (seed data historically set stripeYearlyId === stripeMonthlyId with yearlyTotalPrice).
                    if (
                        plan.stripeYearlyId &&
                        hasAnnual &&
                        !isEventOrJobGroup &&
                        plan.stripeYearlyId !== plan.stripeMonthlyId
                    ) {
                        newPrices[plan.stripeYearlyId] = {
                            amount: Math.round(Number(plan.yearlyTotalPrice) * 100),
                            name: `${plan.badge} (Annual)`,
                            interval: "year",
                        };
                        newTiers[plan.stripeYearlyId] = plan.tierRank || 1;
                    }
                }
            }
            if (Object.keys(newPrices).length > 0) {
                PLAN_PRICES = newPrices;
                PLAN_TIER_RANK = newTiers;
                console.log("Dynamically loaded PLAN_PRICES from Firestore.");
            }
        } catch (e) {
            console.error("Error parsing dynamic PLAN_PRICES:", e);
        }
    });
} catch (e) {
    console.error("Could not start onSnapshot for plansConfig:", e);
}

const SECONDS_PER_YEAR = 31557600; // 365.25 * 24 * 3600

const LEGACY_PLAN_ID_ALIASES = {
    basic: { month: "basic_mo", year: "basic_yr" },
    standard: { month: "standard_mo", year: "standard_yr" },
    premium: { month: "premium_mo", year: "premium_yr" },
    premium_plus: { month: "premium_plus_mo", year: "premium_plus_yr" },
    premiumplus: { month: "premium_plus_mo", year: "premium_plus_yr" },
};

function normalizePlanId(planId, interval = null) {
    if (!planId || typeof planId !== "string") return null;
    if (PLAN_PRICES[planId]) return planId;

    const normalized = planId.trim().toLowerCase().replace(/[\s-]+/g, "_");
    const alias = LEGACY_PLAN_ID_ALIASES[normalized];
    if (!alias) return null;
    if (interval === "year" && alias.year) return alias.year;
    if (interval === "month" && alias.month) return alias.month;
    return alias.month || alias.year || null;
}

function resolveTierRank({ planId = null, amount = null, interval = null }) {
    const normalizedPlanId = normalizePlanId(planId, interval) || planId;
    const tierFromId = PLAN_TIER_RANK[normalizedPlanId];
    if (tierFromId) return tierFromId;

    if (amount != null) {
        for (const [pid, p] of Object.entries(PLAN_PRICES)) {
            if (p.amount !== amount) continue;
            if (STRIPE_IS_TEST && STRIPE_TEST_BILLING_DAYS > 0) return PLAN_TIER_RANK[pid] || 0;
            if (p.interval === interval) return PLAN_TIER_RANK[pid] || 0;
        }
    }

    return 0;
}

function inferCurrentPlanIdFromSubscription(subscription, subscriptionItem, options = {}) {
    const metaId = subscription?.metadata?.planId;
    const recurringInterval = subscriptionItem?.price?.recurring?.interval || null;
    const recurringIntervalCount = subscriptionItem?.price?.recurring?.interval_count || null;
    const ua = subscriptionItem?.price?.unit_amount;
    const iv = recurringInterval;
    const familyHint =
        planCatalogFamily(options.preferredPlanId) ||
        planCatalogFamily(metaId) ||
        null;

    // Prefer explicit Stripe subscription metadata (e.g. standard_job vs premium_mo both $400/mo).
    if (metaId && PLAN_PRICES[metaId]) {
        const planFromMeta = PLAN_PRICES[metaId];
        if (
            !iv ||
            stripeRecurringMatchesCatalog(
                { interval: iv, interval_count: recurringIntervalCount },
                planFromMeta.interval,
            )
        ) {
            return metaId;
        }
    }

    const normalizedMetaId = normalizePlanId(metaId, recurringInterval);
    if (normalizedMetaId && PLAN_PRICES[normalizedMetaId]) {
        const normalizedMetaPlan = PLAN_PRICES[normalizedMetaId];
        if (
            !iv ||
            stripeRecurringMatchesCatalog(
                { interval: iv, interval_count: recurringIntervalCount },
                normalizedMetaPlan.interval,
            )
        ) {
            return normalizedMetaId;
        }
    }

    // Never treat a spotlight add-on subscription as a listing plan.
    if (isSpotlightAddonSubscription(subscription)) {
        return null;
    }

    const preferredFamily = familyHint || planCatalogFamily(normalizedMetaId);

    if (ua != null) {
        const amountMatches = Object.entries(PLAN_PRICES).filter(([, p]) => p.amount === ua);
        const familyMatches = preferredFamily
            ? amountMatches.filter(([pid]) => planCatalogFamily(pid) === preferredFamily)
            : amountMatches;
        const pool = familyMatches.length
            ? familyMatches
            : amountMatches.filter(([pid]) => planCatalogFamily(pid) === "business");
        for (const [pid, p] of pool) {
            if (STRIPE_IS_TEST && STRIPE_TEST_BILLING_DAYS > 0) return pid;
            if (p.interval === iv) return pid;
        }
    }

    return null;
}

function isAllowedSubscriptionUpgrade({
    currentPlanId,
    newPlanId,
    currentAmount,
    currentInterval,
}) {
    const normalizedCurrentPlanId = normalizePlanId(currentPlanId, currentInterval) || currentPlanId;
    const normalizedNewPlanId = normalizePlanId(newPlanId, PLAN_PRICES[newPlanId]?.interval) || newPlanId;
    if (!normalizedCurrentPlanId || !normalizedNewPlanId || normalizedCurrentPlanId === normalizedNewPlanId) return false;

    const curTier = resolveTierRank({
        planId: normalizedCurrentPlanId,
        amount: currentAmount,
        interval: currentInterval || PLAN_PRICES[normalizedCurrentPlanId]?.interval || null,
    });
    const newTier = resolveTierRank({
        planId: normalizedNewPlanId,
        amount: PLAN_PRICES[normalizedNewPlanId]?.amount ?? null,
        interval: PLAN_PRICES[normalizedNewPlanId]?.interval ?? null,
    });
    if (!curTier || !newTier) return false;

    if (normalizedCurrentPlanId.includes("_event")) {
        return normalizedNewPlanId.includes("_event") && newTier > curTier;
    }
    if (normalizedCurrentPlanId.includes("_job")) {
        return normalizedNewPlanId.includes("_job") && newTier > curTier;
    }
    if (normalizedNewPlanId.includes("_event") || normalizedNewPlanId.includes("_job")) return false;

    if (STRIPE_IS_TEST && STRIPE_TEST_BILLING_DAYS > 0) {
        const curMo = normalizedCurrentPlanId.includes("_mo");
        const curYr = normalizedCurrentPlanId.includes("_yr");
        const newMo = normalizedNewPlanId.includes("_mo");
        const newYr = normalizedNewPlanId.includes("_yr");
        if (curMo && newMo) return newTier > curTier;
        if (curMo && newYr) return newTier >= curTier;
        if (curYr && newYr) return newTier > curTier;
        return false;
    }

    const normalizedCurrentInterval = currentInterval || PLAN_PRICES[normalizedCurrentPlanId]?.interval || null;
    const normalizedNewInterval = PLAN_PRICES[normalizedNewPlanId]?.interval || null;

    const curMo = normalizedCurrentInterval === "month" || (!normalizedCurrentInterval && normalizedCurrentPlanId.includes("_mo"));
    const curYr = normalizedCurrentInterval === "year" || (!normalizedCurrentInterval && normalizedCurrentPlanId.includes("_yr"));
    const newMo = normalizedNewInterval === "month" || (!normalizedNewInterval && normalizedNewPlanId.includes("_mo"));
    const newYr = normalizedNewInterval === "year" || (!normalizedNewInterval && normalizedNewPlanId.includes("_yr"));
    if (curMo && newMo) return newTier > curTier;
    if (curMo && newYr) return newTier >= curTier;
    if (curYr && newYr) return newTier > curTier;
    return false;
}

// ─── Feature plan add-ons ───
let FEATURE_PRICES = {
    landing_page: { amount: 70000, name: "Landing Page Spotlight", interval: "month" },
    home_page: { amount: 100000, name: "Home Page Spotlight", interval: "month" },
    both: { amount: 150000, name: "Landing + Home Page Spotlight", interval: "month" },
};

try {
    db.collection("config").doc("featuredPlansConfig").onSnapshot(
        (snap) => {
            if (snap.exists) {
                const data = snap.data() || {};
                const groups = data.groups || [];
                for (const grp of groups) {
                    for (const opt of (grp.options || [])) {
                        if (opt && opt.id) {
                            FEATURE_PRICES[opt.id] = {
                                amount: Math.round(Number(opt.price || 0) * 100),
                                name: opt.label || opt.title || FEATURE_PRICES[opt.id]?.name || "Feature Plan",
                                interval: "month",
                            };
                        }
                    }
                }
            }
        },
        (err) => {
            console.warn("Notice: Real-time featuredPlansConfig listener error:", err.message);
        }
    );
} catch (e) {
    console.warn("Notice: Initial setup of featuredPlansConfig listener skipped:", e.message);
}

const FEATURE_SPOTLIGHT_TIER = {
    landing_page: 1,
    home_page: 2,
    both: 3,
};

/** Plans that include a spotlight tier on the listing (set at payment time). */
const PLANS_WITH_INCLUDED_SPOTLIGHT = {
    premium_event: "landing_page",
    premium_job: "landing_page",
    premium_plus_event: "home_page",
    premium_plus_job: "home_page",
};

function spotlightTierFromId(featureId) {
    return FEATURE_SPOTLIGHT_TIER[String(featureId || "").trim()] || 0;
}

function spotlightIdFromTier(tier) {
    if (tier >= 3) return "both";
    if (tier >= 2) return "home_page";
    if (tier >= 1) return "landing_page";
    return null;
}

/** Map Stripe unit amount (cents) to spotlight tier — used when metadata is missing/stale. */
function spotlightFeatureIdFromUnitAmount(unitAmount) {
    const amount = Number(unitAmount) || 0;
    if (amount >= 95000) return "both"; // $1000 both (tolerate minor variance)
    if (amount >= 60000) return "home_page"; // $800
    if (amount >= 20000) return "landing_page"; // $400
    return null;
}

function normalizeSpotlightFeatureId(value) {
    const id = String(value || "").trim().toLowerCase();
    if (id === "landing_page" || id === "home_page" || id === "both") return id;
    return null;
}

/**
 * Canonical spotlight tier for an add-on subscription.
 * Prefer Stripe metadata + charged amount over stale Firestore docs so renewals
 * never "upgrade" home_page → both (or similar) from leftover history.
 */
async function resolveCanonicalSpotlightFeatureId({
    subscriptionId,
    featureDocs = [],
    listingData = null,
}) {
    let metaId = null;
    let amountId = null;
    const subId = toStripeSubscriptionId(subscriptionId);
    if (subId) {
        try {
            const sub = await stripe.subscriptions.retrieve(subId);
            metaId = normalizeSpotlightFeatureId(sub?.metadata?.featureId);
            const unitAmount = sub?.items?.data?.[0]?.price?.unit_amount;
            amountId = spotlightFeatureIdFromUnitAmount(unitAmount);
        } catch (err) {
            console.warn("resolveCanonicalSpotlightFeatureId retrieve:", err?.message || err);
        }
    }

    const listingId = normalizeSpotlightFeatureId(
        listingData?.selectedAddon || listingData?.featuredPlacement,
    );
    const docIds = featureDocs
        .map((d) => {
            const raw = typeof d?.data === "function" ? d.data() : d;
            return normalizeSpotlightFeatureId((raw || {}).featureId);
        })
        .filter(Boolean);

    // Prefer amount (what Stripe is actually charging) when it disagrees with a higher stale tier.
    if (amountId && metaId && amountId !== metaId) {
        console.warn(
            `   ⚠ Spotlight sub ${subId}: metadata=${metaId} but price maps to ${amountId}; using amount.`,
        );
        return amountId;
    }
    if (amountId && listingId && amountId !== listingId) {
        // e.g. listing still says both but subscription is $800 home
        console.warn(
            `   ⚠ Spotlight sub ${subId}: listing=${listingId} but price maps to ${amountId}; using amount.`,
        );
        return amountId;
    }
    if (amountId) return amountId;
    if (metaId) return metaId;
    if (listingId) return listingId;
    return docIds[0] || null;
}

function resolveEffectiveSpotlightTier(listingData, includedSpotlight) {
    const current = String(listingData?.selectedAddon || listingData?.featuredPlacement || "").trim();
    return Math.max(spotlightTierFromId(current), spotlightTierFromId(includedSpotlight));
}

function isEventOrJobPlanId(planId) {
    const id = String(planId || "");
    return id.includes("_event") || id.includes("_job");
}

function isEventOrJobCollection(collectionName) {
    return collectionName === "eventsCollection" || collectionName === "jobsCollection";
}

function planCatalogFamily(planId) {
    const id = String(planId || "");
    if (id.includes("_event")) return "event";
    if (id.includes("_job")) return "job";
    if (id.includes("_mo") || id.includes("_yr")) return "business";
    return null;
}

function familyFromCollectionName(collectionName) {
    const name = String(collectionName || "");
    if (name === "eventsCollection") return "event";
    if (name === "jobsCollection") return "job";
    if (
        name === "businessOfferingsCollection" ||
        name === "consultingServicesCollection" ||
        name === "consultingCollection"
    ) {
        return "business";
    }
    return null;
}

function isSpotlightAddonSubscription(subscription) {
    const meta = subscription?.metadata || {};
    if (String(meta.purchaseType || "") === "spotlight_addon") return true;
    if (meta.featureId && !meta.planId && !meta.upgradeFlow) return true;
    return false;
}

async function findSpotlightAddonFeatureDocs(subscriptionId, partnerId = null) {
    if (!subscriptionId) return [];
    try {
        // Prefer partner-scoped query — no collection-group index required.
        if (partnerId) {
            const featSnap = await db.collection("partnersCollection")
                .doc(partnerId)
                .collection("featuresCollection")
                .where("stripeSubscriptionId", "==", subscriptionId)
                .get();
            return featSnap.docs.filter((d) => (d.data() || {}).source === "spotlight_addon");
        }
        const featSnap = await db.collectionGroup("featuresCollection")
            .where("stripeSubscriptionId", "==", subscriptionId)
            .get();
        return featSnap.docs.filter((d) => (d.data() || {}).source === "spotlight_addon");
    } catch (err) {
        // Missing COLLECTION_GROUP index must never break upgrades / dashboard sync.
        console.warn("findSpotlightAddonFeatureDocs:", err?.message || err);
        return [];
    }
}

async function isKnownSpotlightAddonSubscriptionId(subscriptionId, subscription = null, partnerId = null) {
    if (!subscriptionId) return false;
    if (subscription && isSpotlightAddonSubscription(subscription)) return true;
    const docs = await findSpotlightAddonFeatureDocs(subscriptionId, partnerId);
    return docs.length > 0;
}

/**
 * Write Stripe's current period onto a spotlight that is still billing.
 * Test clocks and a missed invoice.paid leave Firestore dates in the past while
 * the subscription is active. That used to look like the feature was cancelled.
 */
async function syncSpotlightRenewalPeriodFromStripeSubscription(subscription) {
    if (!subscription?.id || !subscription.current_period_end) return;
    const status = String(subscription.status || "").toLowerCase();
    if (!["active", "trialing"].includes(status)) return;
    if (subscription.cancel_at_period_end || subscription.cancel_at) return;

    const periodEnd = new Date(subscription.current_period_end * 1000);
    const periodStart = subscription.current_period_start
        ? new Date(subscription.current_period_start * 1000)
        : null;
    const featureDocs = await findSpotlightAddonFeatureDocs(subscription.id);
    for (const fDoc of featureDocs) {
        const fd = fDoc.data() || {};
        const partnerId = partnerIdFromPartnersPlanRef(fDoc.ref);
        const applyFeaturePeriod = billingInstantApplies(toDateValue(fd.accessThrough), periodEnd);
        await fDoc.ref.set(
            {
                active: true,
                ...(applyFeaturePeriod ? { accessThrough: periodEnd } : {}),
                ...(applyFeaturePeriod && periodStart ? { billingPeriodStart: periodStart } : {}),
                ...(applyFeaturePeriod ? { cancelPending: admin.firestore.FieldValue.delete() } : {}),
            },
            { merge: true },
        );
        if (!partnerId || !fd.listingId || !fd.collectionName || !fd.featureId) continue;
        const listingRef = await resolveListingDocRef(partnerId, fd.collectionName, fd.listingId);
        const listingSnap = listingRef ? await listingRef.get() : null;
        const listingData = listingSnap?.exists ? listingSnap.data() || {} : {};
        const currentFeatureSubId = toStripeSubscriptionId(listingData.featureSpotlightStripeSubscriptionId);
        if (currentFeatureSubId && currentFeatureSubId !== subscription.id) continue;
        const listingStatus = String(listingData.status || "").trim().toLowerCase();
        if (listingData.active === false || ["cancelled", "canceled", "expired", "inactive"].includes(listingStatus)) {
            continue;
        }
        const existingListingEnd = toDateValue(listingData.featureSpotlightPaidThrough)
            || toDateValue(listingData.featureSpotlightAccessEnd);
        const applyListingPeriod = billingInstantApplies(existingListingEnd, periodEnd);
        await applyListingPatchEverywhere(partnerId, fd.collectionName, fd.listingId, {
            selectedAddon: fd.featureId,
            featuredPlacement: fd.featureId,
            isFeatured: true,
            ...(applyListingPeriod ? { featureSpotlightPaidThrough: periodEnd } : {}),
            ...(applyListingPeriod
                ? { featureSpotlightBillingPeriodStart: periodStart || admin.firestore.FieldValue.delete() }
                : {}),
            ...(applyListingPeriod ? {
                featureSpotlightAccessEnd: admin.firestore.FieldValue.delete(),
                featureSpotlightCancelPending: admin.firestore.FieldValue.delete(),
                featureSpotlightCancelScope: admin.firestore.FieldValue.delete(),
            } : {}),
            featureSpotlightStripeSubscriptionId: subscription.id,
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
    }
}

/**
 * Mirror a Stripe spotlight subscription that is set to cancel onto the listing.
 * Never extends an end date that was already shortened (for example by a plan cancel).
 */
async function syncSpotlightCancelFromStripeSubscription(subscription) {
    if (!subscription?.id) return;
    const cancelling = Boolean(subscription.cancel_at_period_end || subscription.cancel_at);
    if (!cancelling) return;

    const stripeEnd = subscription.cancel_at
        ? new Date(subscription.cancel_at * 1000)
        : subscription.current_period_end
            ? new Date(subscription.current_period_end * 1000)
            : null;
    if (!stripeEnd) return;

    const featureDocs = await findSpotlightAddonFeatureDocs(subscription.id);
    for (const fDoc of featureDocs) {
        const fd = fDoc.data() || {};
        const partnerId = partnerIdFromPartnersPlanRef(fDoc.ref);
        const existingEnd = toDateValue(fd.accessThrough);
        const nextEnd = existingEnd && existingEnd.getTime() < stripeEnd.getTime() ? existingEnd : stripeEnd;
        const cancelScope = fd.cancelScope === "plan" ? "plan" : "feature";
        await fDoc.ref.set(
            {
                cancelPending: true,
                accessThrough: nextEnd,
                cancelScope,
            },
            { merge: true },
        );
        if (!partnerId || !fd.listingId || !fd.collectionName) continue;
        const listingRef = await resolveListingDocRef(partnerId, fd.collectionName, fd.listingId);
        const listingSnap = listingRef ? await listingRef.get() : null;
        const currentFeatureSubId = toStripeSubscriptionId(
            listingSnap?.exists ? listingSnap.data()?.featureSpotlightStripeSubscriptionId : null,
        );
        if (currentFeatureSubId && currentFeatureSubId !== subscription.id) {
            // This cancelled add-on was replaced. Do not write its tier or dates back onto the listing.
            continue;
        }
        await applyListingPatchEverywhere(partnerId, fd.collectionName, fd.listingId, {
            featureSpotlightCancelPending: true,
            featureSpotlightCancelScope: cancelScope,
            featureSpotlightAccessEnd: nextEnd,
            featureSpotlightStripeSubscriptionId: subscription.id,
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
    }
}

async function resolveDistinctSpotlightSubscriptionId({
    candidateSubId,
    planSubId,
    listingPlanSubId,
    featureDocs = [],
    stripeCustomerId = null,
}) {
    const blocked = new Set([planSubId, listingPlanSubId].filter(Boolean));
    const candidates = [
        candidateSubId,
        ...featureDocs.map((d) => toStripeSubscriptionId((d.data() || {}).stripeSubscriptionId)),
    ].filter(Boolean);

    for (const id of candidates) {
        if (!blocked.has(id)) return id;
    }

    if (!stripeCustomerId) return null;
    try {
        const subs = await stripe.subscriptions.list({
            customer: stripeCustomerId,
            status: "all",
            limit: 30,
        });
        for (const sub of subs.data || []) {
            if (!isSpotlightAddonSubscription(sub)) continue;
            if (blocked.has(sub.id)) continue;
            const status = String(sub.status || "").toLowerCase();
            if (["active", "trialing", "past_due", "unpaid"].includes(status) || sub.cancel_at_period_end) {
                return sub.id;
            }
        }
    } catch (err) {
        console.warn("resolveDistinctSpotlightSubscriptionId:", err?.message || err);
    }
    return null;
}

function shouldCancelStandaloneSpotlightAfterPlanUpgrade({
    standaloneSubId,
    currentDisplay,
    includedSpotlight,
}) {
    if (!standaloneSubId) return false;
    const standaloneTier = spotlightTierFromId(currentDisplay);
    if (standaloneTier <= 0) return false;
    const includedTier = spotlightTierFromId(includedSpotlight);
    if (includedTier > 0 && standaloneTier <= includedTier) return true;
    if (currentDisplay === "both" && includedSpotlight === "home_page") return true;
    return false;
}

async function scheduleStandaloneSpotlightAddonCancellation({
    listingRef,
    listingData,
    partnerRef,
    listingId,
    accessEnd,
}) {
    const subId = toStripeSubscriptionId(listingData?.featureSpotlightStripeSubscriptionId);
    if (subId) {
        try {
            await stripe.subscriptions.update(subId, { cancel_at_period_end: true });
        } catch (err) {
            console.warn("scheduleStandaloneSpotlightAddonCancellation:", err?.message || err);
        }
    }

    await listingRef.set(
        {
            featureSpotlightCancelPending: true,
            featureSpotlightAccessEnd: accessEnd,
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
    );

    if (!partnerRef || !listingId) return;

    const featuresRef = partnerRef.collection("featuresCollection");
    const byListing = await featuresRef.where("listingId", "==", listingId).where("active", "==", true).get();
    for (const fDoc of byListing.docs) {
        const d = fDoc.data() || {};
        if (d.source !== "spotlight_addon") continue;
        await fDoc.ref.set(
            {
                cancelPending: true,
                accessThrough: accessEnd,
                cancelScope: "feature",
            },
            { merge: true }
        );
    }
}

/**
 * Preserve paid add-on spotlights on plan upgrade; for events/jobs, replace with the plan-included feature.
 */
async function applyListingSpotlightAfterPlanUpgrade({
    listingRef,
    listingData,
    partnerRef,
    listingId,
    collectionName,
    newPlanId,
    sessionId,
    accessThrough,
}) {
    const includedSpotlight = PLANS_WITH_INCLUDED_SPOTLIGHT[newPlanId] || null;
    const standaloneSubId = toStripeSubscriptionId(listingData?.featureSpotlightStripeSubscriptionId);
    const currentDisplay = String(listingData?.selectedAddon || listingData?.featuredPlacement || "").trim();

    // Events / Jobs: feature comes with the plan — always replace with the included tier.
    if (includedSpotlight && (isEventOrJobPlanId(newPlanId) || isEventOrJobCollection(collectionName))) {
        const patch = {
            selectedAddon: includedSpotlight,
            featuredPlacement: includedSpotlight,
            isFeatured: true,
            featureSpotlightCancelPending: admin.firestore.FieldValue.delete(),
            featureSpotlightAccessEnd: admin.firestore.FieldValue.delete(),
            lastFeaturePaymentReceivedAt: admin.firestore.FieldValue.serverTimestamp(),
        };
        if (accessThrough) {
            patch.featureSpotlightPaidThrough = accessThrough;
        }

        if (standaloneSubId) {
            await scheduleStandaloneSpotlightAddonCancellation({
                listingRef,
                listingData,
                partnerRef,
                listingId,
                accessEnd: accessThrough || addDays(new Date(), 1),
            });
        }

        await upsertIncludedPlanFeature(partnerRef, {
            featureId: includedSpotlight,
            listingId,
            collectionName,
            planId: newPlanId,
            sessionId: sessionId || "",
            accessThrough: accessThrough || null,
        });
        await deactivateSupersededPartnerFeatures(partnerRef, listingId, includedSpotlight);
        return patch;
    }

    const effectiveTier = resolveEffectiveSpotlightTier(listingData, includedSpotlight);
    const effectiveSpotlight = spotlightIdFromTier(effectiveTier);

    const patch = {};
    if (effectiveSpotlight) {
        patch.selectedAddon = effectiveSpotlight;
        patch.featuredPlacement = effectiveSpotlight;
        patch.isFeatured = true;
    }

    const shouldCancelStandalone = shouldCancelStandaloneSpotlightAfterPlanUpgrade({
        standaloneSubId,
        currentDisplay,
        includedSpotlight,
    });

    if (shouldCancelStandalone && accessThrough) {
        await scheduleStandaloneSpotlightAddonCancellation({
            listingRef,
            listingData,
            partnerRef,
            listingId,
            accessEnd: accessThrough,
        });
    }

    if (includedSpotlight) {
        if (!shouldCancelStandalone) {
            patch.lastFeaturePaymentReceivedAt = admin.firestore.FieldValue.serverTimestamp();
            if (accessThrough) {
                patch.featureSpotlightPaidThrough = accessThrough;
            }
        }
        await upsertIncludedPlanFeature(partnerRef, {
            featureId: includedSpotlight,
            listingId,
            collectionName,
            planId: newPlanId,
            sessionId: sessionId || "",
            accessThrough: accessThrough || null,
        });
    }

    if (effectiveSpotlight && !standaloneSubId) {
        await deactivateSupersededPartnerFeatures(partnerRef, listingId, effectiveSpotlight);
    }

    return patch;
}

function addDays(date, days) {
    const d = new Date(date.getTime());
    d.setDate(d.getDate() + days);
    return d;
}

function formatSpotlightFeatureLabel(featureId) {
    const id = String(featureId || "").trim().toLowerCase();
    if (id === "landing_page") return "Landing Page";
    if (id === "home_page") return "Home Page";
    if (id === "both") return "Both (Module & Home Page)";
    if (!id) return "Spotlight";
    return id.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function buildFeatureTransactionDescription({ featureId, previousFeatureId, isUpgrade }) {
    const nextLabel = formatSpotlightFeatureLabel(featureId);
    const prev = String(previousFeatureId || "").trim();
    if (isUpgrade || prev) {
        const prevLabel = formatSpotlightFeatureLabel(prev || "previous");
        return `Spotlight upgrade: ${prevLabel} → ${nextLabel} (prorated)`;
    }
    return `Spotlight: ${nextLabel}`;
}

async function resolveSpotlightAddonPeriodEndFromSession(session) {
    const subId = typeof session.subscription === "string"
        ? session.subscription
        : session.subscription?.id || null;
    if (subId) {
        try {
            const sub = await stripe.subscriptions.retrieve(subId);
            if (sub?.current_period_end) return new Date(sub.current_period_end * 1000);
        } catch (err) {
            console.error("resolveSpotlightAddonPeriodEndFromSession:", err?.message || err);
        }
    }
    return addDays(new Date(), 30);
}

async function resolveSpotlightAddonPeriodBoundsFromSub(subId) {
    if (!subId) return { periodStart: null, periodEnd: null };
    try {
        const sub = await stripe.subscriptions.retrieve(subId);
        return {
            periodStart: sub?.current_period_start ? new Date(sub.current_period_start * 1000) : null,
            periodEnd: sub?.current_period_end ? new Date(sub.current_period_end * 1000) : null,
            subscriptionItemId: sub?.items?.data?.[0]?.id || null,
            customerId: toStripeCustomerId(sub?.customer),
            subscription: sub,
        };
    } catch (err) {
        console.error("resolveSpotlightAddonPeriodBoundsFromSub:", err?.message || err);
        return { periodStart: null, periodEnd: null };
    }
}

/**
 * After Checkout completes for a spotlight add-on (subscription mode), persist Stripe + Firestore links for renewals.
 */
async function finalizeSpotlightAddonPurchaseWrites({
    session,
    partnerId,
    partnerRef,
    featureId,
    listingId,
    resolvedCollectionName,
    group,
}) {
    if (!partnerRef || !featureId) return;
    const paidThrough = await resolveSpotlightAddonPeriodEndFromSession(session);
    const subId = typeof session.subscription === "string"
        ? session.subscription
        : session.subscription?.id || null;
    const custId = typeof session.customer === "string"
        ? session.customer
        : session.customer?.id || null;
    let subscriptionItemId = null;
    let periodStart = null;
    if (subId) {
        try {
            const sub = await stripe.subscriptions.retrieve(subId);
            subscriptionItemId = sub.items?.data?.[0]?.id || null;
            if (sub?.current_period_start) {
                periodStart = new Date(sub.current_period_start * 1000);
            }
        } catch (err) {
            console.error("finalizeSpotlightAddonPurchaseWrites retrieve sub:", err?.message || err);
        }
    }
    if (!periodStart) periodStart = new Date();

    // An older initial checkout must not overwrite a newer upgrade (L→H, L→Both, H→Both).
    if (listingId && resolvedCollectionName) {
        const currentListingRef = await resolveListingDocRef(partnerId, resolvedCollectionName, listingId);
        const currentListingSnap = currentListingRef ? await currentListingRef.get() : null;
        if (currentListingSnap?.exists) {
            const currentListing = currentListingSnap.data() || {};
            const currentTier = spotlightTierFromId(currentListing.selectedAddon || currentListing.featuredPlacement);
            const incomingTier = spotlightTierFromId(featureId);
            const lastPay = toDateValue(currentListing.lastFeaturePaymentReceivedAt);
            const sessionCreated = session?.created ? new Date(session.created * 1000) : null;
            const newerThanThisCheckout = Boolean(
                lastPay && (!sessionCreated || lastPay.getTime() > sessionCreated.getTime() + 1000),
            );
            if (currentTier > incomingTier && newerThanThisCheckout) {
                console.log(
                    `   ℹ Skipping stale spotlight checkout ${session?.id || ""}; listing is already on a higher tier.`,
                );
                return;
            }
        }
    }

    const existingFeature = await partnerRef
        .collection("featuresCollection")
        .where("sessionId", "==", session.id)
        .limit(1)
        .get();
    let targetFeatureDoc = !existingFeature.empty ? existingFeature.docs[0] : null;
    if (!targetFeatureDoc && listingId) {
        const byListing = await partnerRef
            .collection("featuresCollection")
            .where("listingId", "==", listingId)
            .limit(10)
            .get();
        targetFeatureDoc =
            byListing.docs.find((d) => (d.data() || {}).source === "spotlight_addon") ||
            byListing.docs[0] ||
            null;
    }
    const featPayload = {
        featureId,
        featureName: featureId.replace(/_/g, " "),
        listingId: listingId || null,
        collectionName: resolvedCollectionName || null,
        group: group || null,
        lastPaymentReceived: new Date(),
        active: true,
        sessionId: session.id,
        source: "spotlight_addon",
        stripeSubscriptionId: subId || null,
        stripeCustomerId: custId || null,
        subscriptionItemId: subscriptionItemId || null,
        accessThrough: paidThrough,
        billingPeriodStart: periodStart,
        cancelPending: false,
        cancelScope: admin.firestore.FieldValue.delete(),
        supersededBy: admin.firestore.FieldValue.delete(),
        supersededAt: admin.firestore.FieldValue.delete(),
        endedForNonpayment: admin.firestore.FieldValue.delete(),
    };
    if (!targetFeatureDoc) {
        const {
            cancelScope: _omitCancelScope,
            supersededBy: _omitSupersededBy,
            supersededAt: _omitSupersededAt,
            endedForNonpayment: _omitEndedForNonpayment,
            ...createPayload
        } = featPayload;
        await partnerRef.collection("featuresCollection").add(createPayload);
    } else {
        await targetFeatureDoc.ref.set(featPayload, { merge: true });
    }

    if (listingId && resolvedCollectionName) {
        await applyListingPatchEverywhere(partnerId, resolvedCollectionName, listingId, {
            selectedAddon: featureId,
            featuredPlacement: featureId,
            isFeatured: true,
            active: true,
            status: "Approved",
            lastPaymentReceivedAt: admin.firestore.FieldValue.serverTimestamp(),
            lastFeaturePaymentReceivedAt: admin.firestore.FieldValue.serverTimestamp(),
            featureSpotlightBillingPeriodStart: periodStart,
            featureSpotlightPaidThrough: paidThrough,
            featureSpotlightStripeSubscriptionId: subId || null,
            featureSpotlightSubscriptionItemId: subscriptionItemId || null,
            featureSpotlightCancelPending: admin.firestore.FieldValue.delete(),
            featureSpotlightCancelScope: admin.firestore.FieldValue.delete(),
            featureSpotlightAccessEnd: admin.firestore.FieldValue.delete(),
        });
        await retireReplacedSpotlightAddonDocs(partnerRef, listingId, subId);
        await deactivateSupersededPartnerFeatures(partnerRef, listingId, featureId);
        if (subId && custId) {
            await cancelSupersededSpotlightSubscriptions(custId, listingId, subId);
        }
    }

    await partnerRef.set({
        selectedAddon: featureId,
        lastPaymentReceivedAt: admin.firestore.FieldValue.serverTimestamp(),
        ...(custId ? { stripeCustomerId: custId } : {}),
    }, { merge: true });
}

function resolveFeatureCheckoutAmount(
    targetFeatureId,
    listingAddonRaw,
    featuredPlacementRaw,
    listingData = null,
    options = {}
) {
    const target = FEATURE_PRICES[targetFeatureId];
    if (!target) {
        return { error: `Unknown feature: ${targetFeatureId}` };
    }

    if (listingData && isSpotlightCancelPending(listingData)) {
        return {
            error:
                "This spotlight add-on is already scheduled to end. You can purchase again after the current paid period ends.",
        };
    }

    const { planId = null, planIncludedSpotlight = null, collectionName = null } = options;
    const isEventOrJob =
        isEventOrJobCollection(collectionName) || isEventOrJobPlanId(planId);

    const included = String(planIncludedSpotlight || "").trim();
    const paidEnd = listingData
        ? (toDateValue(listingData.featureSpotlightAccessEnd) || toDateValue(listingData.featureSpotlightPaidThrough))
        : null;
    const addonWindowEnded = Boolean(paidEnd && paidEnd.getTime() <= Date.now());
    const curDisplay = addonWindowEnded ? "" : String(listingAddonRaw || featuredPlacementRaw || "").trim();
    const effectiveTier = Math.max(spotlightTierFromId(curDisplay), spotlightTierFromId(included));
    const effectiveFeatureId = spotlightIdFromTier(effectiveTier);
    const newTier = spotlightTierFromId(targetFeatureId);

    if (effectiveTier >= newTier && effectiveTier > 0) {
        return { error: "You already have this spotlight tier." };
    }

    if (isEventOrJob) {
        return {
            error:
                "Spotlight add-ons and upgrades are not available for event and job listings. Upgrade your plan for higher spotlight visibility.",
        };
    }

    if (!effectiveFeatureId || effectiveTier <= 0) {
        return { unitAmount: target.amount, previousFeatureId: "", isUpgrade: false };
    }

    if (effectiveFeatureId === targetFeatureId) {
        return { error: "You already have this spotlight tier." };
    }

    if (!newTier || newTier <= effectiveTier) {
        return { error: "That is not a valid upgrade from your current spotlight tier." };
    }

    const diff = target.amount - FEATURE_PRICES[effectiveFeatureId].amount;
    if (diff <= 0) {
        return { error: "Invalid upgrade pricing." };
    }

    let unitAmount = diff;
    if (listingData) {
        const paidAt =
            toDateValue(listingData.lastFeaturePaymentReceivedAt) ||
            toDateValue(listingData.lastPaymentReceivedAt);
        if (paidAt) {
            const windowEnd = addDays(paidAt, 30);
            const now = new Date();
            const totalMs = Math.max(windowEnd.getTime() - paidAt.getTime(), 1);
            const remainingMs = Math.max(windowEnd.getTime() - now.getTime(), 0);
            const ratio = Math.min(Math.max(remainingMs / totalMs, 0), 1);
            unitAmount = Math.max(Math.round(diff * ratio), 50);
        }
    }
    return { unitAmount, previousFeatureId: effectiveFeatureId, isUpgrade: true };
}

/** Apply spotlight tier after prorated upgrade Checkout payment (subscription update or listing-only). */
async function finalizeFeatureUpgradeAfterPayment({
    session,
    partnerId,
    partnerRef,
    featureId,
    listingId,
    collectionName,
    group,
}) {
    const meta = session?.metadata || {};
    const upgradeSubId = toStripeSubscriptionId(meta.subscriptionId);
    const subscriptionItemId = meta.subscriptionItemId || null;
    const newPriceId = meta.newPriceId || null;
    const noSeparateSub = meta.featureUpgradeNoSub === "true";

    const listingRef =
        partnerId && listingId && collectionName
            ? await resolveListingDocRef(partnerId, collectionName, listingId)
            : null;
    let listingData = null;
    if (listingRef) {
        const listingSnap = await listingRef.get();
        if (listingSnap.exists) listingData = listingSnap.data() || {};
    }

    let paidThrough = addDays(new Date(), 30);
    let periodStart = toDateValue(listingData?.featureSpotlightBillingPeriodStart) || null;
    let subId = upgradeSubId || toStripeSubscriptionId(listingData?.featureSpotlightStripeSubscriptionId);
    let newItemId = subscriptionItemId || listingData?.featureSpotlightSubscriptionItemId || null;
    let custId = null;

    if (!noSeparateSub && subId && newItemId && newPriceId) {
        const currentSub = await stripe.subscriptions.retrieve(subId);
        // Keep the original billing cycle — same as plan upgrades with proration_behavior: none.
        if (!periodStart && currentSub.current_period_start) {
            periodStart = new Date(currentSub.current_period_start * 1000);
        }
        const currentPriceId = currentSub.items?.data?.[0]?.price?.id;
        const updatedSub =
            currentPriceId === newPriceId
                ? currentSub
                : await stripe.subscriptions.update(subId, {
                      items: [{ id: newItemId, price: newPriceId }],
                      proration_behavior: "none",
                      metadata: {
                          purchaseType: "spotlight_addon",
                          partnerId: partnerId || "",
                          featureId: featureId || "",
                          listingId: listingId || "",
                          collectionName: collectionName || "",
                          group: group || "",
                      },
                  });
        paidThrough = updatedSub.current_period_end
            ? new Date(updatedSub.current_period_end * 1000)
            : paidThrough;
        if (!periodStart && updatedSub.current_period_start) {
            periodStart = new Date(updatedSub.current_period_start * 1000);
        }
        newItemId = updatedSub.items?.data?.[0]?.id || newItemId;
        custId = toStripeCustomerId(updatedSub.customer);
        subId = updatedSub.id;
    }

    if (!periodStart) {
        periodStart =
            toDateValue(listingData?.lastFeaturePaymentReceivedAt) ||
            null;
    }
    // Never use "now" for upgrade period start — derive from paid-through window if needed.
    if (!periodStart && paidThrough) {
        const fallbackDays =
            STRIPE_IS_TEST && STRIPE_TEST_BILLING_DAYS > 0 ? STRIPE_TEST_BILLING_DAYS : 30;
        periodStart = addDays(paidThrough, -fallbackDays);
    }
    if (!periodStart) {
        periodStart = toDateValue(listingData?.featureSpotlightPaidThrough)
            ? addDays(toDateValue(listingData.featureSpotlightPaidThrough), -(STRIPE_IS_TEST && STRIPE_TEST_BILLING_DAYS > 0 ? STRIPE_TEST_BILLING_DAYS : 30))
            : null;
    }

    if (listingRef) {
        const listingPatch = {
            selectedAddon: featureId,
            featuredPlacement: featureId,
            isFeatured: true,
            featureSpotlightPaidThrough: paidThrough,
            // Track payment time separately; do not use this as the period start in the UI.
            lastFeaturePaymentReceivedAt: admin.firestore.FieldValue.serverTimestamp(),
            featureSpotlightBillingPeriodStart: periodStart,
            featureSpotlightCancelPending: admin.firestore.FieldValue.delete(),
            featureSpotlightCancelScope: admin.firestore.FieldValue.delete(),
            featureSpotlightAccessEnd: admin.firestore.FieldValue.delete(),
        };
        if (subId) {
            listingPatch.featureSpotlightStripeSubscriptionId = subId;
            listingPatch.featureSpotlightSubscriptionItemId = newItemId;
        }
        if (partnerId && collectionName && listingId) {
            await applyListingPatchEverywhere(partnerId, collectionName, listingId, listingPatch);
        } else {
            await listingRef.set(listingPatch, { merge: true });
        }
        if (partnerRef) {
            await retireReplacedSpotlightAddonDocs(partnerRef, listingId, subId);
            await deactivateSupersededPartnerFeatures(partnerRef, listingId, featureId);
        }
    }

    if (partnerRef) {
        let fcDoc = null;
        if (subId) {
            const fcSnap = await partnerRef
                .collection("featuresCollection")
                .where("stripeSubscriptionId", "==", subId)
                .limit(10)
                .get();
            fcDoc = fcSnap.docs.find((d) => (d.data() || {}).source === "spotlight_addon") || fcSnap.docs[0] || null;
        }
        if (!fcDoc && listingId) {
            const fcSnap = await partnerRef
                .collection("featuresCollection")
                .where("listingId", "==", listingId)
                .limit(10)
                .get();
            fcDoc = fcSnap.docs.find((d) => (d.data() || {}).source === "spotlight_addon") || fcSnap.docs[0] || null;
        }
        const featPatch = {
            featureId,
            featureName: featureId.replace(/_/g, " "),
            listingId: listingId || null,
            collectionName: collectionName || null,
            group: group || null,
            lastPaymentReceived: new Date(),
            active: true,
            source: "spotlight_addon",
            ...(subId ? { stripeSubscriptionId: subId } : {}),
            ...(custId ? { stripeCustomerId: custId } : {}),
            ...(newItemId ? { subscriptionItemId: newItemId } : {}),
            accessThrough: paidThrough,
            billingPeriodStart: periodStart,
            sessionId: session?.id || "",
            cancelPending: false,
            cancelScope: admin.firestore.FieldValue.delete(),
            supersededBy: admin.firestore.FieldValue.delete(),
            supersededAt: admin.firestore.FieldValue.delete(),
        };
        if (fcDoc) {
            // Preserve an earlier billingPeriodStart if already stored on the feature doc.
            const existingStart = toDateValue((fcDoc.data() || {}).billingPeriodStart);
            if (existingStart && (!periodStart || existingStart.getTime() < periodStart.getTime())) {
                featPatch.billingPeriodStart = existingStart;
                if (listingRef) {
                    await listingRef.set({ featureSpotlightBillingPeriodStart: existingStart }, { merge: true });
                }
            }
            await fcDoc.ref.set(featPatch, { merge: true });
        } else {
            const { cancelScope: _omitCancelScope, ...createPayload } = featPatch;
            await partnerRef.collection("featuresCollection").add(createPayload);
        }
        await deactivateSupersededPartnerFeatures(partnerRef, listingId, featureId);
    }

    if (partnerRef) {
        await partnerRef.set({
            selectedAddon: featureId,
            lastPaymentReceivedAt: admin.firestore.FieldValue.serverTimestamp(),
            ...(custId ? { stripeCustomerId: custId } : {}),
        }, { merge: true });
    }
}

/** A replacement spotlight must not leave the cancelled add-on active, or the dashboard and webhooks put it back. */
async function retireReplacedSpotlightAddonDocs(partnerRef, listingId, keepSubscriptionId) {
    if (!partnerRef || !listingId) return;
    const snap = await partnerRef.collection("featuresCollection").where("listingId", "==", listingId).get();
    const keepSubId = toStripeSubscriptionId(keepSubscriptionId);
    for (const doc of snap.docs) {
        const data = doc.data() || {};
        if (data.source === "included_plan") continue;
        if (data.source !== "spotlight_addon" && !data.stripeSubscriptionId) continue;
        const docSubId = toStripeSubscriptionId(data.stripeSubscriptionId);
        if (keepSubId && docSubId === keepSubId) continue;
        if (data.active === false && !data.cancelPending) continue;
        await doc.ref.set(
            {
                active: false,
                cancelPending: false,
                supersededAt: admin.firestore.FieldValue.serverTimestamp(),
            },
            { merge: true },
        );
    }
}

async function deactivateSupersededPartnerFeatures(partnerRef, listingId, newFeatureId) {
    if (!partnerRef || !listingId || !newFeatureId) return;
    const snap = await partnerRef.collection("featuresCollection").where("listingId", "==", listingId).get();
    const newTier = spotlightTierFromId(newFeatureId);
    for (const doc of snap.docs) {
        const d = doc.data() || {};
        const existingTier = spotlightTierFromId(d.featureId);
        if (d.active && d.featureId && d.featureId !== newFeatureId && existingTier <= newTier) {
            await doc.ref.set(
                {
                    active: false,
                    supersededBy: newFeatureId,
                    supersededAt: admin.firestore.FieldValue.serverTimestamp(),
                },
                { merge: true }
            );
        }
    }
}

async function upsertIncludedPlanFeature(partnerRef, {
    featureId,
    listingId,
    collectionName,
    planId,
    sessionId,
    accessThrough = null,
}) {
    if (!partnerRef || !featureId || !listingId || !collectionName) return;
    const featuresRef = partnerRef.collection("featuresCollection");
    // Keep this query index-light to avoid blocking webhook flow.
    const byListing = await featuresRef
        .where("listingId", "==", listingId)
        .get();
    const existingDoc = byListing.docs.find((doc) => {
        const d = doc.data() || {};
        return d.collectionName === collectionName &&
            d.source === "included_plan";
    }) || byListing.docs.find((doc) => {
        const d = doc.data() || {};
        return d.source === "included_plan";
    }) || null;

    const basePayload = {
        featureId,
        featureName: featureId.replace(/_/g, " "),
        listingId,
        collectionName,
        source: "included_plan",
        planId: planId || "",
        active: true,
        cancelPending: false,
        lastPaymentReceived: new Date(),
        sessionId: sessionId || "",
    };

    if (!existingDoc) {
        const createPayload = {
            ...basePayload,
            ...(accessThrough ? { accessThrough } : {}),
        };
        await featuresRef.add(createPayload);
    } else {
        const existing = existingDoc.data() || {};
        const existingEnd = toDateValue(existing.accessThrough);
        const nextEnd = toDateValue(accessThrough);
        const keepCancel = Boolean(existing.cancelPending);
        const updatePayload = {
            ...basePayload,
            deactivatedAt: admin.firestore.FieldValue.delete(),
        };
        if (keepCancel) {
            updatePayload.cancelPending = true;
            updatePayload.cancelScope = existing.cancelScope || "plan";
            if (existingEnd && (!nextEnd || existingEnd.getTime() <= nextEnd.getTime())) {
                updatePayload.accessThrough = existingEnd;
            } else if (nextEnd) {
                updatePayload.accessThrough = nextEnd;
            }
        } else {
            updatePayload.cancelPending = false;
            updatePayload.cancelScope = admin.firestore.FieldValue.delete();
            updatePayload.accessThrough = accessThrough || admin.firestore.FieldValue.delete();
        }
        await existingDoc.ref.set(updatePayload, { merge: true });
    }
}

/**
 * Recurring spotlight add-on (separate Stripe subscription from listing plan).
 */
async function tryProcessSpotlightAddonInvoicePaid({
    invoice,
    subscriptionId,
    customerId,
    billingReason,
    billingPeriodEnd,
    partnerId = null,
}) {
    let addonDocs = [];
    if (partnerId) {
        const featSnap = await db.collection("partnersCollection")
            .doc(partnerId)
            .collection("featuresCollection")
            .where("stripeSubscriptionId", "==", subscriptionId)
            .get()
            .catch((err) => {
                console.warn("tryProcessSpotlightAddonInvoicePaid featuresCollection query:", err?.message || err);
                return { docs: [] };
            });
        addonDocs = featSnap.docs.filter((d) => (d.data() || {}).source === "spotlight_addon");
    } else {
        const featSnap = await db.collectionGroup("featuresCollection")
            .where("stripeSubscriptionId", "==", subscriptionId)
            .get()
            .catch((err) => {
                console.warn("tryProcessSpotlightAddonInvoicePaid featuresCollection query:", err?.message || err);
                return { docs: [] };
            });
        addonDocs = featSnap.docs.filter((d) => (d.data() || {}).source === "spotlight_addon");
    }
    const {
        billingPeriodStart: periodStart,
        billingPeriodEnd: resolvedPeriodEnd,
        subscription: spotlightSubscription,
    } = await resolveBillingPeriodFromStripe(stripe, invoice, subscriptionId);
    const spotlightStatus = String(spotlightSubscription?.status || "").toLowerCase();
    if (spotlightStatus && !["active", "trialing"].includes(spotlightStatus)) {
        console.log(`   ℹ Not applying spotlight invoice ${invoice.id}; subscription ${subscriptionId} is ${spotlightStatus}.`);
        return;
    }
    const periodEnd = resolvedPeriodEnd || billingPeriodEnd;

    // Resolve canonical tier from Stripe price/metadata so renewals keep home_page
    // (or landing) instead of drifting to "both" from stale feature docs.
    let listingHint = null;
    if (addonDocs.length > 0) {
        const fd0 = addonDocs[0].data() || {};
        if (fd0.listingId && fd0.collectionName) {
            const pid = partnerId || partnerIdFromPartnersPlanRef(addonDocs[0].ref);
            if (pid) {
                const lref = await resolveListingDocRef(pid, fd0.collectionName, fd0.listingId);
                if (lref) {
                    const lsnap = await lref.get();
                    if (lsnap.exists) listingHint = lsnap.data() || null;
                }
            }
        }
    }
    const canonicalFeatureId = await resolveCanonicalSpotlightFeatureId({
        subscriptionId,
        featureDocs: addonDocs,
        listingData: listingHint,
    });

    let featureSub = null;
    try {
        featureSub = await stripe.subscriptions.retrieve(subscriptionId);
    } catch (subErr) {
        console.warn("tryProcessSpotlightAddonInvoicePaid retrieve:", subErr?.message || subErr);
    }
    const spotlightCancelling = Boolean(
        featureSub?.cancel_at_period_end ||
        featureSub?.cancel_at ||
        addonDocs.some((d) => (d.data() || {}).cancelPending) ||
        listingHint?.featureSpotlightCancelPending,
    );
    const spotlightCancelCap = featureSub?.cancel_at
        ? new Date(featureSub.cancel_at * 1000)
        : (featureSub?.cancel_at_period_end && featureSub?.current_period_end
            ? new Date(featureSub.current_period_end * 1000)
            : (toDateValue(listingHint?.featureSpotlightAccessEnd) || null));
    if (
        billingReason === "subscription_cycle" &&
        spotlightCancelling &&
        spotlightCancelCap &&
        periodEnd &&
        periodEnd.getTime() > spotlightCancelCap.getTime() + 60 * 1000
    ) {
        console.log(`   ℹ Skipping spotlight renewal for ${subscriptionId}; it would extend past the scheduled end.`);
        return;
    }

    // A cancelled or ended listing plan must not keep billing its spotlight add-on.
    if (billingReason === "subscription_cycle" && addonDocs.length > 0) {
        const fd0 = addonDocs[0].data() || {};
        const planPartnerId = partnerId || partnerIdFromPartnersPlanRef(addonDocs[0].ref);
        if (planPartnerId && fd0.listingId && fd0.collectionName) {
            let livePlan = null;
            try {
                livePlan = await findLivePlanDocForListing(planPartnerId, fd0.listingId, fd0.collectionName);
            } catch (planErr) {
                console.warn("   ⚠ Could not check listing plan before spotlight renewal:", planErr?.message || planErr);
            }
            const planData = livePlan ? livePlan.data() || {} : null;
            const planLive = Boolean(planData && isFirestorePlanBillingLive(planData));
            if (!planLive) {
                console.log(`   ℹ Spotlight renewal ${subscriptionId} skipped; the listing plan is not live.`);
                try {
                    await stripe.subscriptions.cancel(subscriptionId);
                } catch (cancelErr) {
                    console.warn("   ⚠ Could not cancel spotlight after plan end:", cancelErr?.message || cancelErr);
                }
                return;
            }
            if (isFirestorePlanLockedForChanges(planData)) {
                const planEnd = toDateValue(planData.billingPeriodEnd) || toDateValue(planData.cancelAt);
                if (planEnd && periodEnd && periodEnd.getTime() > planEnd.getTime() + 60 * 1000) {
                    console.log(`   ℹ Spotlight renewal ${subscriptionId} skipped; it would bill past the cancelled plan.`);
                    try {
                        const cancelAtUnix = Math.floor(planEnd.getTime() / 1000);
                        if (cancelAtUnix > Math.floor(Date.now() / 1000) + 60) {
                            await stripe.subscriptions.update(subscriptionId, {
                                cancel_at: cancelAtUnix,
                                cancel_at_period_end: false,
                            });
                        } else {
                            await stripe.subscriptions.cancel(subscriptionId);
                        }
                    } catch (cancelErr) {
                        console.warn("   ⚠ Could not stop spotlight at plan end:", cancelErr?.message || cancelErr);
                    }
                    return;
                }
            }
        }
    }

    if (addonDocs.length === 0) {
        console.warn(`   ⚠ No featuresCollection doc for spotlight subscription ${subscriptionId}; trying listing fallback.`);
        const listingCollections = ["eventsCollection", "jobsCollection", "consultingServicesCollection", "consultingCollection"];
        let fallbackFound = false;
        for (const col of listingCollections) {
            const snap = await db.collection(col)
                .where("featureSpotlightStripeSubscriptionId", "==", subscriptionId)
                .get();
            for (const lDoc of snap.docs) {
                fallbackFound = true;
                const existing = lDoc.data() || {};
                const existingEnd = toDateValue(existing.featureSpotlightPaidThrough) || toDateValue(existing.featureSpotlightAccessEnd);
                const applyPeriod = billingInstantApplies(existingEnd, periodEnd);
                const patch = {
                    lastFeaturePaymentReceivedAt: admin.firestore.FieldValue.serverTimestamp(),
                    isFeatured: true,
                    active: true,
                    status: "Approved",
                    ...(applyPeriod && periodEnd ? { featureSpotlightPaidThrough: periodEnd } : {}),
                    ...(applyPeriod && periodStart ? { featureSpotlightBillingPeriodStart: periodStart } : {}),
                    ...(customerId ? { stripeCustomerId: customerId } : {}),
                };
                await lDoc.ref.set(patch, { merge: true });
                console.log(`   ✓ Spotlight renewal applied via listing fallback: ${col}/${lDoc.id}`);
            }
        }
        const partners = await db.collection("partnersCollection").get();
        for (const pDoc of partners.docs) {
            const embeddedCols = ["businessOfferingsCollection", "consultingServicesCollection", "consultingCollection", "eventsCollection", "jobsCollection"];
            for (const col of embeddedCols) {
                const snap = await pDoc.ref.collection(col)
                    .where("featureSpotlightStripeSubscriptionId", "==", subscriptionId)
                    .get();
                for (const lDoc of snap.docs) {
                    fallbackFound = true;
                    const existing = lDoc.data() || {};
                    const existingEnd = toDateValue(existing.featureSpotlightPaidThrough) || toDateValue(existing.featureSpotlightAccessEnd);
                    const applyPeriod = billingInstantApplies(existingEnd, periodEnd);
                    const patch = {
                        lastFeaturePaymentReceivedAt: admin.firestore.FieldValue.serverTimestamp(),
                        isFeatured: true,
                        active: true,
                        status: "Approved",
                        ...(applyPeriod && periodEnd ? { featureSpotlightPaidThrough: periodEnd } : {}),
                        ...(applyPeriod && periodStart ? { featureSpotlightBillingPeriodStart: periodStart } : {}),
                        ...(customerId ? { stripeCustomerId: customerId } : {}),
                    };
                    await lDoc.ref.set(patch, { merge: true });
                    console.log(`   ✓ Spotlight renewal applied via embedded listing fallback: ${pDoc.id}/${col}/${lDoc.id}`);
                }
            }
        }
        if (!fallbackFound) {
            console.warn(`   ⚠ No spotlight add-on feature record or listing found for subscription ${subscriptionId}`);
        }
        return;
    }

    const partnerIds = new Set();
    let primaryCtx = null;

    for (const fDoc of addonDocs) {
        const fd = fDoc.data() || {};
        const partnerId = partnerIdFromPartnersPlanRef(fDoc.ref);
        if (!partnerId) continue;

        const resolvedFeatureId = canonicalFeatureId || normalizeSpotlightFeatureId(fd.featureId) || fd.featureId || null;

        if (fd.listingId && fd.collectionName) {
            const listingRef = await resolveListingDocRef(partnerId, fd.collectionName, fd.listingId);
            const listingSnap = listingRef ? await listingRef.get() : null;
            const currentFeatureSubId = toStripeSubscriptionId(
                listingSnap?.exists ? listingSnap.data()?.featureSpotlightStripeSubscriptionId : null,
            );
            if (currentFeatureSubId && currentFeatureSubId !== subscriptionId) {
                await fDoc.ref.set(
                    {
                        active: false,
                        cancelPending: false,
                        supersededAt: admin.firestore.FieldValue.serverTimestamp(),
                    },
                    { merge: true },
                );
                console.log(`   ℹ Skipping spotlight invoice ${subscriptionId}; listing is on ${currentFeatureSubId}.`);
                continue;
            }
        }

        partnerIds.add(partnerId);

        const existingFeatureEnd = toDateValue(fd.accessThrough);
        const applyFeaturePeriod = billingInstantApplies(existingFeatureEnd, periodEnd);
        await fDoc.ref.set({
            lastPaymentReceived: new Date(),
            active: true,
            ...(resolvedFeatureId
                ? {
                    featureId: resolvedFeatureId,
                    featureName: String(resolvedFeatureId).replace(/_/g, " "),
                }
                : {}),
            ...(applyFeaturePeriod ? { accessThrough: periodEnd } : {}),
            ...(applyFeaturePeriod && periodStart ? { billingPeriodStart: periodStart } : {}),
            ...(customerId ? { stripeCustomerId: customerId } : {}),
        }, { merge: true });

        if (!primaryCtx && fd.listingId && fd.collectionName) {
            primaryCtx = {
                partnerId,
                listingId: fd.listingId,
                collectionName: fd.collectionName,
                featureId: resolvedFeatureId,
                group: fd.group || null,
            };
        }

        if (fd.listingId && fd.collectionName && resolvedFeatureId && periodEnd) {
            const listingRef = await resolveListingDocRef(partnerId, fd.collectionName, fd.listingId);
            const listingSnap = listingRef ? await listingRef.get() : null;
            const currentData = listingSnap?.exists ? listingSnap.data() || {} : {};
            const currentTier = spotlightTierFromId(currentData.selectedAddon || currentData.featuredPlacement);
            const resolvedTier = spotlightTierFromId(resolvedFeatureId);
            if (currentTier <= resolvedTier) {
                const existingListingEnd = toDateValue(currentData.featureSpotlightPaidThrough)
                    || toDateValue(currentData.featureSpotlightAccessEnd);
                const applyListingPeriod = billingInstantApplies(existingListingEnd, periodEnd);
                await applyListingPatchEverywhere(partnerId, fd.collectionName, fd.listingId, {
                    selectedAddon: resolvedFeatureId,
                    featuredPlacement: resolvedFeatureId,
                    isFeatured: true,
                    active: true,
                    status: "Approved",
                    lastFeaturePaymentReceivedAt: admin.firestore.FieldValue.serverTimestamp(),
                    ...(applyListingPeriod ? { featureSpotlightPaidThrough: periodEnd } : {}),
                    ...(applyListingPeriod && periodStart ? { featureSpotlightBillingPeriodStart: periodStart } : {}),
                    ...(customerId ? { stripeCustomerId: customerId } : {}),
                });
            }
        }
    }

    for (const partnerId of partnerIds) {
        await db.collection("partnersCollection").doc(partnerId).set({
            lastPaymentReceivedAt: admin.firestore.FieldValue.serverTimestamp(),
            lastFeaturePaymentReceivedAt: admin.firestore.FieldValue.serverTimestamp(),
            ...(customerId ? { stripeCustomerId: customerId } : {}),
        }, { merge: true });
    }

    if (billingReason === "subscription_create") {
        console.log(`   ℹ Initial spotlight subscription invoice ${invoice.id} already covered by checkout.`);
        return;
    }

    const existingInvoiceTxn = await db.collection("transactionsCollection")
        .where("invoiceId", "==", invoice.id).limit(1).get();
    if (!existingInvoiceTxn.empty) {
        const existingDoc = existingInvoiceTxn.docs[0];
        if (String(existingDoc.data()?.status || "").toLowerCase() === "succeeded") {
            console.log(`   ℹ Transaction already exists for invoice ${invoice.id}`);
            return;
        }
        await existingDoc.ref.set({
            status: "succeeded",
            amount: (invoice.amount_paid || invoice.amount_due || 0) / 100,
            ...invoiceTaxFields(invoice),
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        }, { merge: true });
        console.log(`   ✓ Updated incomplete transaction to succeeded for invoice ${invoice.id}`);
        return;
    }

    let detailSource = null;
    if (primaryCtx?.listingId && primaryCtx?.collectionName) {
        const listingRef = await resolveListingDocRef(
            primaryCtx.partnerId,
            primaryCtx.collectionName,
            primaryCtx.listingId
        );
        if (listingRef) {
            const listingSnap = await listingRef.get();
            if (listingSnap.exists) detailSource = listingSnap.data();
        }
    }
    if (!detailSource && primaryCtx?.partnerId) {
        const partnerSnap = await db.collection("partnersCollection").doc(primaryCtx.partnerId).get();
        if (partnerSnap.exists) detailSource = partnerSnap.data();
    }

    const primaryPartnerId = primaryCtx?.partnerId
        || partnerIdFromPartnersPlanRef(addonDocs[0].ref);

    const renewalTransaction = {
        partnerId: primaryPartnerId || null,
        amount: (invoice.amount_paid || invoice.amount_due || 0) / 100,
        ...invoiceTaxFields(invoice),
        currency: invoice.currency || "usd",
        status: "succeeded",
        type: "feature",
        planId: null,
        featureId: primaryCtx?.featureId || null,
        group: primaryCtx?.group || null,
        listingId: primaryCtx?.listingId || null,
        collectionName: primaryCtx?.collectionName || null,
        description: "Spotlight renewal",
        billingReason,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        invoiceId: invoice.id,
        stripeInvoiceId: invoice.id,
        stripeSubscriptionId: subscriptionId,
        stripeCustomerId: customerId || null,
        customerEmail: invoice.customer_email || "",
        selectedCategories: detailSource?.selectedCategories || [],
        selectedSubcategories: detailSource?.selectedSubcategories || [],
        serviceCountries: detailSource?.serviceCountries || [],
        serviceRegions: detailSource?.serviceRegions || [],
        businessName: detailSource?.businessName || "",
        companyRepresentatives: detailSource?.companyRepresentatives || []
    };

    await db.collection("transactionsCollection").add(renewalTransaction);
    console.log(`   ✓ Spotlight renewal transaction recorded for invoice ${invoice.id}`);

    for (const partnerId of partnerIds) {
        await logAudit({
            partnerId,
            action: "FEATURE_RENEWED",
            details: "Feature renewals",
            category: "billing",
            performedBy: "system",
            metadata: {
                invoiceId: invoice.id,
                subscriptionId,
                billingReason,
                featureId: primaryCtx?.featureId || null,
                listingId: primaryCtx?.listingId || null,
                listingName: detailSource?.eventName || detailSource?.jobTitle || detailSource?.businessName || null,
                collectionName: primaryCtx?.collectionName || null,
                group: primaryCtx?.group || null,
                paymentStatus: "Complete",
            }
        });
    }
}

const STRIPE_LIVE_SUBSCRIPTION_STATUSES = new Set(["active", "trialing"]);
// past_due and unpaid are a renewal still being charged. paymentRecovery.js ends access after 7 days.
const STRIPE_ENDED_SUBSCRIPTION_STATUSES = new Set(["canceled", "incomplete_expired"]);

function isStripeSubscriptionBillingLive(status) {
    return STRIPE_LIVE_SUBSCRIPTION_STATUSES.has(String(status || "").toLowerCase());
}

/**
 * Keep Firestore plan + listing dates aligned with Stripe subscription auto-renewal.
 * Used by webhooks, cron, and dashboard refresh when invoice.paid is missed.
 */
/**
 * Plans whose Stripe subscription is gone: keep access until the paid period ends,
 * then end the plan and turn its listing off (unless another live plan covers it).
 */
async function endPlansForMissingSubscription(subId) {
    const now = Date.now();
    const planSnap = await db.collectionGroup("planCollection").where("stripeSubscriptionId", "==", subId).get();
    let updatedPlans = 0;
    let updatedListings = 0;
    for (const planDoc of planSnap.docs) {
        const plan = planDoc.data() || {};
        if (plan.active === false) continue;
        const endRaw = plan.billingPeriodEnd;
        const endMs = endRaw?.toMillis ? endRaw.toMillis() : (endRaw?.seconds ? endRaw.seconds * 1000 : (endRaw ? new Date(endRaw).getTime() : 0));
        if (endMs && endMs > now) {
            await planDoc.ref.set({ cancelAtPeriodEnd: true, stripeSubscriptionStatus: "missing" }, { merge: true });
            updatedPlans += 1;
            continue;
        }
        await planDoc.ref.set({
            active: false,
            status: "Ended",
            cancelAtPeriodEnd: true,
            stripeSubscriptionStatus: "missing",
            expiredAt: admin.firestore.FieldValue.serverTimestamp(),
        }, { merge: true });
        updatedPlans += 1;
        const partnerId = partnerIdFromPartnersPlanRef(planDoc.ref);
        if (!partnerId || !plan.listingId || !plan.collectionName) continue;
        if (await listingHasAnotherLivePlan(partnerId, plan.listingId, plan.collectionName, planDoc.id)) continue;
        await applyListingPatchEverywhere(partnerId, plan.collectionName, plan.listingId, {
            ...listingSpotlightClearPatch(),
            active: false,
            status: "Expired",
        });
        updatedListings += 1;
    }
    console.log(`   ⚠ Stripe subscription ${subId} missing: ${updatedPlans} plan(s), ${updatedListings} listing(s) updated.`);
    return { updatedPlans, updatedListings, subscriptionId: subId, status: "missing" };
}

async function syncPlansAndListingsFromStripeSubscription(subscriptionInput, options = {}) {
    const subId = toStripeSubscriptionId(subscriptionInput?.id || subscriptionInput);
    if (!subId) return { updatedPlans: 0, updatedListings: 0, subscriptionId: null };

    if (await isKnownSpotlightAddonSubscriptionId(subId, subscriptionInput, options.partnerId || null)) {
        let spotlightSub = subscriptionInput;
        if (!spotlightSub?.current_period_end || typeof spotlightSub?.status !== "string") {
            try {
                spotlightSub = await stripe.subscriptions.retrieve(subId);
            } catch (err) {
                console.warn("sync spotlight retrieve:", err?.message || err);
                return { updatedPlans: 0, updatedListings: 0, subscriptionId: subId, error: err?.message || "retrieve failed" };
            }
        }
        const spotlightStatus = String(spotlightSub?.status || "").toLowerCase();
        if (["active", "trialing"].includes(spotlightStatus)) {
            try {
                await syncSpotlightRenewalPeriodFromStripeSubscription(spotlightSub);
            } catch (err) {
                console.warn("sync spotlight renewal period:", err?.message || err);
            }
        }
        return { updatedPlans: 0, updatedListings: 0, subscriptionId: subId, skipped: "spotlight_addon" };
    }

    let subscription = subscriptionInput;
    if (!subscription?.current_period_end || typeof subscription?.status !== "string") {
        try {
            subscription = await stripe.subscriptions.retrieve(subId);
        } catch (err) {
            if (stripeResourceMissing(err) || /No such subscription/i.test(String(err?.message || ""))) {
                // Subscription no longer exists in Stripe (deleted, or its test clock was auto-deleted
                // after 30 days). It can never renew, so stop showing the plan as live.
                return endPlansForMissingSubscription(subId);
            }
            console.warn("syncPlansAndListingsFromStripeSubscription:", err?.message || err);
            return { updatedPlans: 0, updatedListings: 0, subscriptionId: subId, error: err?.message || "retrieve failed" };
        }
    }

    const status = String(subscription.status || "").toLowerCase();
    const isLive = isStripeSubscriptionBillingLive(status);
    const isEnded = STRIPE_ENDED_SUBSCRIPTION_STATUSES.has(status);
    // Test clocks and Stripe retries sit on past_due until the renewal charge finishes.
    // Canceling here took down listings whose payment then completed. paymentRecovery.js
    // ends access when the 7-day grace period runs out.
    if (["past_due", "unpaid"].includes(status)) {
        return {
            updatedPlans: 0,
            updatedListings: 0,
            subscriptionId: subId,
            status,
            skipped: "awaiting_payment",
        };
    }
    const billingPeriodEnd = subscription.current_period_end
        ? new Date(subscription.current_period_end * 1000)
        : null;
    const billingPeriodStart = subscription.current_period_start
        ? new Date(subscription.current_period_start * 1000)
        : null;
    const customerId = toStripeCustomerId(subscription.customer);

    const planSnap = options.partnerId
        ? await db.collection("partnersCollection")
            .doc(options.partnerId)
            .collection("planCollection")
            .where("stripeSubscriptionId", "==", subId)
            .get()
        : await db.collectionGroup("planCollection")
            .where("stripeSubscriptionId", "==", subId)
            .get();

    if (planSnap.empty) {
        return { updatedPlans: 0, updatedListings: 0, subscriptionId: subId, status };
    }

    const partnerIds = new Set();
    let updatedPlans = 0;
    let updatedListings = 0;

    for (const planDoc of planSnap.docs) {
        const planData = planDoc.data() || {};
        const partnerId = partnerIdFromPartnersPlanRef(planDoc.ref);
        if (partnerId) partnerIds.add(partnerId);

        const planUpdate = {
            stripeSubscriptionId: subId,
            stripeSubscriptionStatus: status,
            ...(customerId ? { stripeCustomerId: customerId } : {}),
        };
        const existingPeriodEnd = toDateValue(planData.billingPeriodEnd);
        // An active Stripe period is the paid cycle. Apply it when it is newer, and never
        // replace a newer stored cycle with an older one.
        const applyStripePeriod = billingInstantApplies(existingPeriodEnd, billingPeriodEnd);

        if (isLive) {
            planUpdate.active = true;
            planUpdate.expiredAt = admin.firestore.FieldValue.delete();
            planUpdate.endedForNonpayment = admin.firestore.FieldValue.delete();
            planUpdate.failedRenewalPeriodStart = admin.firestore.FieldValue.delete();
            if (applyStripePeriod) {
                if (billingPeriodStart) planUpdate.billingPeriodStart = billingPeriodStart;
                planUpdate.billingPeriodEnd = billingPeriodEnd;
            }
            planUpdate.lastPaymentReceivedAt = admin.firestore.FieldValue.serverTimestamp();
            if (subscription.cancel_at_period_end || subscription.cancel_at) {
                planUpdate.cancelAtPeriodEnd = true;
                const stripeCancelEnd = subscription.cancel_at
                    ? new Date(subscription.cancel_at * 1000)
                    : billingPeriodEnd;
                planUpdate.cancelAt = earlierDate(existingPeriodEnd, stripeCancelEnd)
                    || existingPeriodEnd
                    || stripeCancelEnd;
            } else {
                planUpdate.cancelAtPeriodEnd = false;
                planUpdate.cancelAt = admin.firestore.FieldValue.delete();
            }
        } else if (isEnded) {
            planUpdate.active = false;
            planUpdate.cancelAtPeriodEnd = true;
            // Keep a payment-failed flag written by invoice.payment_failed. Never clear it from here.
            if (planData.endedForNonpayment === true) planUpdate.endedForNonpayment = true;
            planUpdate.expiredAt = admin.firestore.FieldValue.serverTimestamp();
        }

        await planDoc.ref.set(planUpdate, { merge: true });
        updatedPlans += 1;

        if (isEnded && partnerId && planData.listingId && planData.collectionName) {
            if (await listingHasAnotherLivePlan(partnerId, planData.listingId, planData.collectionName, planDoc.id)) {
                continue;
            }
            await applyListingPatchEverywhere(
                partnerId,
                planData.collectionName,
                planData.listingId,
                listingEndedForNonpaymentPatch(),
            );
            await deactivateIncludedPlanFeaturesForListing(partnerId, planData.listingId, planData.collectionName);
            updatedListings += 1;
            continue;
        }

        if (!isLive || !partnerId || !planData.listingId || !planData.collectionName) continue;

        const listingRef = await resolveListingDocRef(partnerId, planData.collectionName, planData.listingId);
        if (!listingRef) continue;

        const includedSpotlight = PLANS_WITH_INCLUDED_SPOTLIGHT[planData.planId] || null;
        const listingUpdate = {
            active: true,
            status: "Approved",
            stripeSubscriptionId: subId,
            lastPaymentReceivedAt: admin.firestore.FieldValue.serverTimestamp(),
            ...(planData.planId ? { selectedPlan: planData.planId } : {}),
            ...(customerId ? { stripeCustomerId: customerId } : {}),
        };
        if (includedSpotlight) {
            const currentListingSnap = await listingRef.get();
            const currentListingData = currentListingSnap.exists ? currentListingSnap.data() || {} : {};
            const currentTier = spotlightTierFromId(currentListingData.selectedAddon || currentListingData.featuredPlacement);
            const includedTier = spotlightTierFromId(includedSpotlight);
            const hasActiveStandaloneSub = Boolean(currentListingData.featureSpotlightStripeSubscriptionId);

            if (!hasActiveStandaloneSub && currentTier <= includedTier) {
                const spotlightEnd = (applyStripePeriod ? billingPeriodEnd : existingPeriodEnd)
                    || toDateValue(planData.billingPeriodEnd)
                    || addBillingPeriodFallback(new Date(), planData.planId);
                listingUpdate.selectedAddon = includedSpotlight;
                listingUpdate.featuredPlacement = includedSpotlight;
                listingUpdate.isFeatured = true;
                listingUpdate.lastFeaturePaymentReceivedAt = admin.firestore.FieldValue.serverTimestamp();
                listingUpdate.featureSpotlightPaidThrough = spotlightEnd;
                if (billingPeriodStart && applyStripePeriod) {
                    listingUpdate.featureSpotlightBillingPeriodStart = billingPeriodStart;
                }
                if (!billingPeriodEnd) {
                    console.warn(`   ⚠ billingPeriodEnd null for included spotlight sync ${includedSpotlight}; used fallback ${spotlightEnd.toISOString()}`);
                }
            }
        }

        await listingRef.set(listingUpdate, { merge: true });
        updatedListings += 1;

        if (includedSpotlight) {
            const spotlightEnd = (applyStripePeriod ? billingPeriodEnd : existingPeriodEnd)
                || toDateValue(planData.billingPeriodEnd)
                || addBillingPeriodFallback(new Date(), planData.planId);
            const partnerRef = db.collection("partnersCollection").doc(partnerId);
            await upsertIncludedPlanFeature(partnerRef, {
                featureId: includedSpotlight,
                listingId: planData.listingId,
                collectionName: planData.collectionName,
                planId: planData.planId,
                sessionId: planData.sessionId || options.reason || "subscription_sync",
                accessThrough: spotlightEnd,
            });
        }

        const planIsCancelling = Boolean(subscription.cancel_at_period_end || subscription.cancel_at);
        if (planIsCancelling) {
            const storedPlanEnd = toDateValue(planData.billingPeriodEnd);
            const stripeCancelEnd = subscription.cancel_at
                ? new Date(subscription.cancel_at * 1000)
                : billingPeriodEnd;
            const planAccessEnd = earlierDate(storedPlanEnd, stripeCancelEnd) || stripeCancelEnd || storedPlanEnd;
            if (planAccessEnd) {
                try {
                    const cascade = await scheduleSpotlightEndWithPlanCancel(
                        db.collection("partnersCollection").doc(partnerId),
                        partnerId,
                        { ...planData, stripeSubscriptionId: subId },
                        planAccessEnd,
                    );
                    if (cascade?.cancelledFeature || cascade?.alreadyScheduled) {
                        await planDoc.ref.set({ spotlightEndsWithPlan: true }, { merge: true });
                    }
                } catch (cascadeErr) {
                    console.warn("   ⚠ Could not align spotlight end with plan cancel:", cascadeErr?.message || cascadeErr);
                }
            }
        }
    }

    if (isLive) {
        for (const partnerId of partnerIds) {
            await db.collection("partnersCollection").doc(partnerId).set({
                partnerStatus: "Approved",
                lastPaymentReceivedAt: admin.firestore.FieldValue.serverTimestamp(),
                stripeSubscriptionId: subId,
                ...(customerId ? { stripeCustomerId: customerId } : {}),
            }, { merge: true });
        }
    }

    if (options.log !== false) {
        console.log(
            `   ✓ Synced subscription ${subId} (${status}) → ${updatedPlans} plan(s), ${updatedListings} listing(s)`,
        );
    }

    return { updatedPlans, updatedListings, subscriptionId: subId, status };
}

async function healPartnerPlanCatalogFamilies(partnerId) {
    if (!partnerId) return { healed: 0 };
    const planSnap = await db.collection("partnersCollection")
        .doc(partnerId)
        .collection("planCollection")
        .get();

    let healed = 0;
    const partnerSnap = await db.collection("partnersCollection").doc(partnerId).get();
    const customerId = toStripeCustomerId(partnerSnap.data()?.stripeCustomerId);
    let customerSubs = null;

    const loadCustomerSubs = async () => {
        if (customerSubs || !customerId) return customerSubs;
        customerSubs = await stripe.subscriptions.list({
            customer: customerId,
            status: "all",
            limit: 100,
        });
        return customerSubs;
    };

    for (const planDoc of planSnap.docs) {
        const planData = planDoc.data() || {};
        if (planData.active === false) continue;
        const collectionName = planData.collectionName || null;
        const listingId = planData.listingId || null;
        const collectionFamily = familyFromCollectionName(collectionName);
        if (!collectionFamily || !listingId) continue;

        let subId = toStripeSubscriptionId(planData.stripeSubscriptionId);
        let subscription = null;

        if (subId) {
            try {
                subscription = await stripe.subscriptions.retrieve(subId);
            } catch (_) {
                subscription = null;
            }
        }

        const subIsSpotlight =
            (subscription && isSpotlightAddonSubscription(subscription)) ||
            (subId && (await isKnownSpotlightAddonSubscriptionId(subId, subscription, partnerId)));

        if (!subscription || subIsSpotlight) {
            const list = await loadCustomerSubs();
            const liveStatuses = new Set(["active", "trialing", "past_due", "unpaid"]);
            const match = (list?.data || []).find((sub) => {
                if (!liveStatuses.has(sub.status)) return false;
                if (isSpotlightAddonSubscription(sub)) return false;
                const metaPlanId = sub.metadata?.planId || "";
                if (!metaPlanId || !PLAN_PRICES[metaPlanId]) return false;
                if (planCatalogFamily(metaPlanId) !== collectionFamily) return false;
                const metaListingId = sub.metadata?.listingId || "";
                if (metaListingId && metaListingId !== listingId) return false;
                return Boolean(sub.items?.data?.[0]?.price?.recurring?.interval);
            });
            if (match) {
                subscription = match;
                subId = match.id;
            }
        }

        if (!subscription || !subId) continue;

        const item = subscription.items?.data?.[0];
        const metaPlanId =
            subscription.metadata?.planId && PLAN_PRICES[subscription.metadata.planId]
                ? subscription.metadata.planId
                : null;
        const preferredForInfer =
            (metaPlanId && planCatalogFamily(metaPlanId) === collectionFamily ? metaPlanId : null) ||
            (planCatalogFamily(planData.planId) === collectionFamily ? planData.planId : null) ||
            null;
        const inferred = inferCurrentPlanIdFromSubscription(subscription, item, {
            preferredPlanId: preferredForInfer,
        });
        const healedPlanId =
            (metaPlanId && planCatalogFamily(metaPlanId) === collectionFamily ? metaPlanId : null) ||
            (inferred && planCatalogFamily(inferred) === collectionFamily ? inferred : null);

        const planIdFamily = planCatalogFamily(planData.planId);
        const needsPlanIdHeal = Boolean(
            healedPlanId &&
            planIdFamily &&
            planIdFamily !== collectionFamily
        );
        const needsSubHeal = toStripeSubscriptionId(planData.stripeSubscriptionId) !== subId;

        if (!needsPlanIdHeal && !needsSubHeal) continue;

        if (needsPlanIdHeal && healedPlanId && subscription.metadata?.planId !== healedPlanId) {
            try {
                await stripe.subscriptions.update(subId, {
                    metadata: {
                        ...(subscription.metadata || {}),
                        planId: healedPlanId,
                        listingId: listingId || subscription.metadata?.listingId || "",
                        collectionName: collectionName || subscription.metadata?.collectionName || "",
                    },
                });
            } catch (err) {
                console.warn("   Could not rewrite Stripe plan metadata during heal:", err?.message || err);
            }
        }

        const patch = {
            stripeSubscriptionId: subId,
            updatedAt: new Date(),
        };
        if (needsPlanIdHeal) {
            patch.planId = healedPlanId;
            patch.planName = healedPlanId.replace(/_/g, " ");
        }
        await planDoc.ref.set(patch, { merge: true });

        const listingRef = await resolveListingDocRef(partnerId, collectionName, listingId);
        if (listingRef) {
            const listingPatch = {
                stripeSubscriptionId: subId,
                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            };
            if (needsPlanIdHeal) listingPatch.selectedPlan = healedPlanId;
            await listingRef.set(listingPatch, { merge: true });
        }

        console.warn("   Healed partner plan catalog family mismatch:", {
            partnerId,
            planDocId: planDoc.id,
            listingId,
            fromPlanId: planData.planId,
            toPlanId: needsPlanIdHeal ? healedPlanId : planData.planId,
            subscriptionId: subId,
        });
        healed += 1;
    }

    return { healed };
}

async function ensureCheckoutTransaction(session, partnerId) {
    const existing = await db.collection("transactionsCollection")
        .where("sessionId", "==", session.id)
        .limit(1)
        .get();
    if (!existing.empty) return false;
    const meta = session.metadata || {};
    await db.collection("transactionsCollection").add({
        partnerId,
        amount: (session.amount_total || 0) / 100,
        ...checkoutTaxFields(session),
        currency: session.currency || "usd",
        status: "succeeded",
        type: meta.featureId ? "feature" : "listing",
        planId: meta.planId || null,
        featureId: meta.featureId || null,
        previousFeatureId: meta.previousFeatureId || null,
        isUpgrade: meta.featureUpgrade === "true",
        group: meta.group || null,
        listingId: meta.listingId || null,
        collectionName: meta.collectionName || null,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        sessionId: session.id,
        customerEmail: session.customer_details?.email || "",
    });
    return true;
}

async function cancelSupersededSpotlightSubscriptions(customerId, listingId, keepSubId) {
    const cust = toStripeCustomerId(customerId);
    if (!cust || !listingId || !keepSubId) return;
    let subs;
    try {
        subs = await stripe.subscriptions.list({ customer: cust, status: "active", limit: 30 });
    } catch (err) {
        if (stripeResourceMissing(err)) return;
        throw err;
    }
    const keep = (subs.data || []).find((sub) => sub.id === keepSubId);
    const keepCreated = Number(keep?.created || 0);
    for (const sub of subs.data || []) {
        if (sub.id === keepSubId) continue;
        // An older checkout must not cancel a newer spotlight that was already paid.
        if (keepCreated && Number(sub.created || 0) > keepCreated) continue;
        const meta = sub.metadata || {};
        const isSpotlight = meta.purchaseType === "spotlight_addon" || (meta.featureId && !meta.planId);
        if (!isSpotlight || String(meta.listingId || "") !== String(listingId)) continue;
        try {
            await stripe.subscriptions.cancel(sub.id);
            console.log(`   ✓ Cancelled superseded spotlight subscription ${sub.id}`);
        } catch (err) {
            console.warn("cancelSupersededSpotlightSubscriptions:", err?.message || err);
        }
    }
}

/** Paid Checkout that never reached Firestore (missed webhook) is written on the next dashboard sync. */
async function backfillUnappliedPaidCheckouts(partnerId) {
    const partnerRef = db.collection("partnersCollection").doc(partnerId);
    const partnerSnap = await partnerRef.get();
    const customerId = toStripeCustomerId(partnerSnap.exists ? partnerSnap.data()?.stripeCustomerId : null);
    if (!customerId) return { repaired: 0, transactions: 0 };
    let listed;
    try {
        listed = await stripe.checkout.sessions.list({ customer: customerId, limit: 20 });
    } catch (err) {
        if (stripeResourceMissing(err)) return { repaired: 0, transactions: 0, skipped: "missing_customer" };
        throw err;
    }
    const paid = (listed.data || [])
        .filter((session) => session.status === "complete" && ["paid", "no_payment_required"].includes(session.payment_status))
        .sort((a, b) => a.created - b.created);
    let repaired = 0;
    let transactions = 0;
    for (const summary of paid) {
        // If a transaction is already recorded for this session, it was already processed
        const existingTxn = await db.collection("transactionsCollection")
            .where("sessionId", "==", summary.id)
            .limit(1)
            .get();
        if (!existingTxn.empty) {
            continue;
        }

        const session = await stripe.checkout.sessions.retrieve(summary.id, { expand: ["subscription"] });
        const meta = session.metadata || {};
        const featureId = meta.featureId || "";
        const planId = meta.planId || "";
        const listingId = meta.listingId || "";
        const collectionName = meta.collectionName || "";
        if (featureId && listingId && collectionName) {
            const listingRef = await resolveListingDocRef(partnerId, collectionName, listingId);
            const listingSnap = listingRef ? await listingRef.get() : null;
            const listingData = listingSnap?.exists ? listingSnap.data() || {} : {};
            const currentTier = spotlightTierFromId(listingData.selectedAddon || listingData.featuredPlacement);
            const sessionTier = spotlightTierFromId(featureId);

            // Never downgrade or overwrite if the listing already has an equal or higher active tier
            if (currentTier >= sessionTier && listingData.active !== false) {
                if (await ensureCheckoutTransaction(session, partnerId)) transactions += 1;
                continue;
            }

            const existingFeature = await partnerRef.collection("featuresCollection")
                .where("sessionId", "==", session.id)
                .limit(1)
                .get();
            if (existingFeature.empty) {
                if (meta.featureUpgradeFlow === "true" || meta.featureUpgrade === "true") {
                    await finalizeFeatureUpgradeAfterPayment({
                        session,
                        partnerId,
                        partnerRef,
                        featureId,
                        listingId,
                        collectionName,
                        group: meta.group || null,
                    });
                } else {
                    await finalizeSpotlightAddonPurchaseWrites({
                        session,
                        partnerId,
                        partnerRef,
                        featureId,
                        listingId,
                        resolvedCollectionName: collectionName,
                        group: meta.group || null,
                    });
                }
                repaired += 1;
            }
            if (await ensureCheckoutTransaction(session, partnerId)) transactions += 1;
            continue;
        }
        if (!planId || !listingId || !collectionName || featureId) continue;
        const listingRef = await resolveListingDocRef(partnerId, collectionName, listingId);
        const listingSnap = listingRef ? await listingRef.get() : null;
        const listing = listingSnap?.exists ? listingSnap.data() || {} : null;
        if (listing && listing.status === "pending_payment") {
            const startDate = new Date((session.created || Math.floor(Date.now() / 1000)) * 1000);
            const billingPeriodEnd = await resolvePlanBillingPeriodEndFromCheckout(session, planId, startDate);
            const subId = toStripeSubscriptionId(session.subscription);
            await applyListingPatchEverywhere(partnerId, collectionName, listingId, {
                status: "Approved",
                active: true,
                selectedPlan: planId,
                lastPaymentReceivedAt: admin.firestore.FieldValue.serverTimestamp(),
                ...(subId ? { stripeSubscriptionId: subId } : {}),
                stripeCustomerId: toStripeCustomerId(session.customer),
            });
            const existingPlan = await partnerRef.collection("planCollection")
                .where("sessionId", "==", session.id)
                .limit(1)
                .get();
            if (existingPlan.empty) {
                const isYearly = String(planId).includes("_yr");
                await partnerRef.collection("planCollection").add({
                    planId,
                    planName: String(planId).replace(/_/g, " "),
                    startDate,
                    billingPeriodStart: startDate,
                    billingPeriodEnd,
                    billingInterval: isYearly ? "year" : "month",
                    active: true,
                    lastPaymentReceivedAt: startDate,
                    listingId,
                    collectionName,
                    stripeSubscriptionId: subId,
                    stripeCustomerId: toStripeCustomerId(session.customer),
                    sessionId: session.id,
                });
            }
            repaired += 1;
        }
        if (listing && await ensureCheckoutTransaction(session, partnerId)) transactions += 1;
    }
    return { repaired, transactions };
}

async function syncPartnerPlansFromStripe(partnerId, options = {}) {
    if (!partnerId) return { ok: false, error: "partnerId is required", synced: 0 };

    let clockState = null;
    if (options.waitForClock !== false) {
        try {
            clockState = await ensurePartnerTestClockReady(partnerId);
        } catch (err) {
            console.warn("ensurePartnerTestClockReady:", err?.message || err);
            clockState = { ready: false, error: err?.message || String(err) };
        }
    }

    let healResult = { healed: 0 };
    try {
        healResult = await healPartnerPlanCatalogFamilies(partnerId);
    } catch (err) {
        console.warn("healPartnerPlanCatalogFamilies:", err?.message || err);
    }

    const planSnap = await db.collection("partnersCollection")
        .doc(partnerId)
        .collection("planCollection")
        .get();

    const subIds = new Set();
    for (const planDoc of planSnap.docs) {
        const subId = toStripeSubscriptionId(planDoc.data()?.stripeSubscriptionId);
        if (subId) subIds.add(subId);
    }
    const featSnap = await db.collection("partnersCollection")
        .doc(partnerId)
        .collection("featuresCollection")
        .get()
        .catch(() => ({ docs: [] }));
    for (const featDoc of featSnap.docs || []) {
        const subId = toStripeSubscriptionId(featDoc.data()?.stripeSubscriptionId);
        if (subId) subIds.add(subId);
    }

    let synced = 0;
    const results = [];
    for (const subId of subIds) {
        const result = await syncPlansAndListingsFromStripeSubscription(subId, {
            reason: "partner_sync",
            log: false,
            partnerId,
        });
        if (result.updatedPlans > 0) synced += 1;
        results.push(result);
    }

    let invoiceSync = { processed: 0, invoiceIds: [] };
    if (options.processInvoices) {
        invoiceSync = await processPartnerPaidSubscriptionInvoices(partnerId);
    }

    const warnings = await collectPartnerSubscriptionIntervalWarnings(partnerId);

    let checkoutRepair = { repaired: 0, transactions: 0 };
    try {
        checkoutRepair = await backfillUnappliedPaidCheckouts(partnerId);
    } catch (err) {
        console.warn("backfillUnappliedPaidCheckouts:", err?.message || err);
        checkoutRepair = { repaired: 0, transactions: 0, error: err?.message || String(err) };
    }

    return { ok: true, synced, subscriptions: results, clockState, invoiceSync, warnings, healResult, checkoutRepair };
}

async function syncAllPlansFromStripe() {
    const plansSnap = await db.collectionGroup("planCollection").get();
    const subIds = new Set();
    // Plans that ended more than 30 days ago can't change anymore: don't ask Stripe about them every run.
    const staleCutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
    const toMs = (v) => (v && typeof v.toMillis === "function" ? v.toMillis() : (v?.seconds ? v.seconds * 1000 : (v ? new Date(v).getTime() : 0)));
    for (const planDoc of plansSnap.docs) {
        const plan = planDoc.data() || {};
        const subId = toStripeSubscriptionId(plan.stripeSubscriptionId);
        if (!subId) continue;
        if (plan.active === false) {
            const endedMs = toMs(plan.expiredAt) || toMs(plan.billingPeriodEnd) || toMs(plan.cancelAt);
            if (endedMs && endedMs < staleCutoff) continue;
        }
        subIds.add(subId);
    }

    let synced = 0;
    let updatedPlans = 0;
    let updatedListings = 0;
    const errors = [];

    for (const subId of subIds) {
        const result = await syncPlansAndListingsFromStripeSubscription(subId, {
            reason: "cron_sync",
            log: false,
        });
        if (result.error) {
            errors.push({ subscriptionId: subId, error: result.error });
            continue;
        }
        if (result.updatedPlans > 0) synced += 1;
        updatedPlans += result.updatedPlans;
        updatedListings += result.updatedListings;
    }

    return { synced, updatedPlans, updatedListings, scanned: subIds.size, errors };
}

/**
 * Shared handler for subscription invoice.paid (webhook) and test-only forced billing.
 * Updates planCollection, listing, partner, transactionsCollection (renewals), and audit.
 */
async function processSubscriptionInvoicePaid(invoice, options = {}) {
    const subscriptionId = getInvoiceSubscriptionId(invoice);
    const customerId = getInvoiceCustomerId(invoice);
    const billingReason = invoice.billing_reason || "unknown";

    console.log(`💳 Invoice paid: ${invoice.id} (reason: ${billingReason})`);

    if (!subscriptionId) {
        console.log("   ℹ No subscription ID on invoice, skipping subscription renewal sync.");
        return;
    }

    const {
        billingPeriodStart,
        billingPeriodEnd,
        subscription: invoiceSubscription,
    } = await resolveBillingPeriodFromStripe(stripe, invoice, subscriptionId);
    if (await isKnownSpotlightAddonSubscriptionId(subscriptionId, invoiceSubscription, options.partnerId)) {
        console.log(`   ℹ Invoice ${invoice.id} belongs to a spotlight add-on subscription.`);
        const collidingPlans = options.partnerId
            ? await db.collection("partnersCollection")
                .doc(options.partnerId)
                .collection("planCollection")
                .where("stripeSubscriptionId", "==", subscriptionId)
                .get()
            : await db.collectionGroup("planCollection")
                .where("stripeSubscriptionId", "==", subscriptionId)
                .get();
        for (const planDoc of collidingPlans.docs) {
            const planData = planDoc.data() || {};
            const partnerId = partnerIdFromPartnersPlanRef(planDoc.ref);
            let restoredSubId = null;
            if (partnerId && planData.listingId && planData.collectionName) {
                const listingRef = await resolveListingDocRef(partnerId, planData.collectionName, planData.listingId);
                if (listingRef) {
                    const listingSnap = await listingRef.get();
                    const listingSubId = toStripeSubscriptionId(listingSnap.exists ? listingSnap.data()?.stripeSubscriptionId : null);
                    if (listingSubId && listingSubId !== subscriptionId) restoredSubId = listingSubId;
                }
            }
            await planDoc.ref.set({
                stripeSubscriptionId: restoredSubId || admin.firestore.FieldValue.delete(),
                featureSubscriptionIdMistakenlyStored: subscriptionId,
            }, { merge: true });
            console.warn(
                `   ⚠ Detached spotlight sub ${subscriptionId} from plan ${planDoc.id}${restoredSubId ? `; restored ${restoredSubId}` : ""}`,
            );
        }
        await tryProcessSpotlightAddonInvoicePaid({
            invoice,
            subscriptionId,
            customerId,
            billingReason,
            billingPeriodEnd,
            partnerId: options.partnerId || null,
        });
        return;
    }

    const planSnap = options.partnerId
        ? await db.collection("partnersCollection")
            .doc(options.partnerId)
            .collection("planCollection")
            .where("stripeSubscriptionId", "==", subscriptionId)
            .get()
        : await db.collectionGroup("planCollection")
            .where("stripeSubscriptionId", "==", subscriptionId)
            .get();

    let effectivePlanSnap = planSnap;

    if (planSnap.empty && customerId) {
        console.warn(`   ⚠ No plan doc matched stripeSubscriptionId ${subscriptionId}; trying stripeCustomerId fallback.`);
        const custId = toStripeCustomerId(customerId);
        if (custId) {
            const fallbackSnap = await db.collectionGroup("planCollection")
                .where("stripeCustomerId", "==", custId)
                .where("active", "==", true)
                .get();
            const metaListingId = String(invoiceSubscription?.metadata?.listingId || "");
            const metaCollection = String(invoiceSubscription?.metadata?.collectionName || "");
            let candidates = fallbackSnap.docs;
            if (metaListingId) {
                candidates = candidates.filter((planDoc) => {
                    const planData = planDoc.data() || {};
                    if (planData.listingId && planData.listingId !== metaListingId) return false;
                    if (metaCollection && planData.collectionName && planData.collectionName !== metaCollection) return false;
                    return true;
                });
            }
            // One paid invoice must not rewrite every active plan on the customer.
            if (candidates.length === 1) {
                effectivePlanSnap = { empty: false, docs: candidates, size: 1 };
                console.warn(`   ✓ Matched 1 active plan via stripeCustomerId ${custId}; fixing stripeSubscriptionId.`);
            } else if (candidates.length > 1) {
                console.warn(`   ⚠ Skipped customer fallback for ${subscriptionId}; ${candidates.length} active plans would all be rewritten.`);
            }
        }
    }

    const planSubCancelling = Boolean(
        invoiceSubscription?.cancel_at_period_end || invoiceSubscription?.cancel_at,
    );
    const planCancelCap = invoiceSubscription?.cancel_at
        ? new Date(invoiceSubscription.cancel_at * 1000)
        : (invoiceSubscription?.cancel_at_period_end && invoiceSubscription?.current_period_end
            ? new Date(invoiceSubscription.current_period_end * 1000)
            : null);
    if (
        billingReason === "subscription_cycle" &&
        planSubCancelling &&
        planCancelCap &&
        billingPeriodEnd &&
        billingPeriodEnd.getTime() > planCancelCap.getTime() + 60 * 1000
    ) {
        console.log(`   ℹ Skipping plan renewal extension for ${subscriptionId}; it would extend past the scheduled end.`);
        return;
    }

    if (effectivePlanSnap.empty) {
        await tryProcessSpotlightAddonInvoicePaid({
            invoice,
            subscriptionId,
            customerId,
            billingReason,
            billingPeriodEnd,
            partnerId: options.partnerId || null,
        });
        return;
    }

    const paidSubStatus = String(invoiceSubscription?.status || "").toLowerCase();
    if (paidSubStatus && !["active", "trialing"].includes(paidSubStatus)) {
        console.log(`   ℹ Not applying invoice ${invoice.id}; subscription ${subscriptionId} is ${paidSubStatus}.`);
        return;
    }

    const partnerIds = new Set();
    let primaryPlanContext = null;

    for (const planDoc of effectivePlanSnap.docs) {
        const planData = planDoc.data() || {};
        const partnerId = partnerIdFromPartnersPlanRef(planDoc.ref);
        if (!partnerId) continue;

        partnerIds.add(partnerId);

        const planUpdate = {
            active: true,
            lastPaymentReceivedAt: admin.firestore.FieldValue.serverTimestamp(),
            stripeSubscriptionId: subscriptionId,
            stripeSubscriptionStatus: paidSubStatus || "active",
            expiredAt: admin.firestore.FieldValue.delete(),
            endedForNonpayment: admin.firestore.FieldValue.delete(),
            failedRenewalPeriodStart: admin.firestore.FieldValue.delete(),
            ...(customerId ? { stripeCustomerId: customerId } : {}),
        };
        if (!planSubCancelling) {
            planUpdate.cancelAtPeriodEnd = false;
            planUpdate.cancelAt = admin.firestore.FieldValue.delete();
        }
        // Replaying an older paid invoice must not pull the saved cycle backward.
        const existingEnd = toDateValue(planData.billingPeriodEnd);
        const applyPaidPeriod = billingInstantApplies(existingEnd, billingPeriodEnd);
        if (applyPaidPeriod) {
            planUpdate.billingPeriodEnd = billingPeriodEnd;
            if (billingPeriodStart) planUpdate.billingPeriodStart = billingPeriodStart;
        }
        await planDoc.ref.set(planUpdate, { merge: true });

        if (!primaryPlanContext) {
            primaryPlanContext = {
                partnerId,
                planId: planData.planId || null,
                group: planData.group || null,
                listingId: planData.listingId || null,
                collectionName: planData.collectionName || null,
            };
        }

        if (planData.listingId && planData.collectionName) {
            const listingRef = await resolveListingDocRef(partnerId, planData.collectionName, planData.listingId);
            if (listingRef) {
                const includedSpotlight = PLANS_WITH_INCLUDED_SPOTLIGHT[planData.planId] || null;
                const listingRenew = {
                    active: true,
                    status: "Approved",
                    lastPaymentReceivedAt: admin.firestore.FieldValue.serverTimestamp(),
                    stripeSubscriptionId: subscriptionId,
                    ...(planData.planId ? { selectedPlan: planData.planId } : {}),
                    ...(customerId ? { stripeCustomerId: customerId } : {}),
                };
                if (includedSpotlight) {
                    const currentSnap = await listingRef.get();
                    const currentData = currentSnap.exists ? currentSnap.data() || {} : {};
                    const currentTier = spotlightTierFromId(currentData.selectedAddon || currentData.featuredPlacement);
                    const includedTier = spotlightTierFromId(includedSpotlight);
                    const hasActiveStandalone = Boolean(currentData.featureSpotlightStripeSubscriptionId);

                    if (!hasActiveStandalone && currentTier <= includedTier) {
                        const spotlightEnd = (applyPaidPeriod ? billingPeriodEnd : null)
                            || toDateValue(planData.billingPeriodEnd)
                            || addBillingPeriodFallback(new Date(), planData.planId);
                        listingRenew.selectedAddon = includedSpotlight;
                        listingRenew.featuredPlacement = includedSpotlight;
                        listingRenew.isFeatured = true;
                        listingRenew.lastFeaturePaymentReceivedAt = admin.firestore.FieldValue.serverTimestamp();
                        if (applyPaidPeriod) {
                            listingRenew.featureSpotlightPaidThrough = spotlightEnd;
                            if (billingPeriodStart) {
                                listingRenew.featureSpotlightBillingPeriodStart = billingPeriodStart;
                            }
                        }
                        if (!billingPeriodEnd) {
                            console.warn(`   ⚠ billingPeriodEnd null for included spotlight ${includedSpotlight}; used fallback ${spotlightEnd.toISOString()}`);
                        }
                    }
                }
                await listingRef.set(listingRenew, { merge: true });

                if (includedSpotlight && applyPaidPeriod) {
                    const currentSnap = await listingRef.get();
                    const currentData = currentSnap.exists ? currentSnap.data() || {} : {};
                    const currentTier = spotlightTierFromId(currentData.selectedAddon || currentData.featuredPlacement);
                    const includedTier = spotlightTierFromId(includedSpotlight);
                    const hasActiveStandalone = Boolean(currentData.featureSpotlightStripeSubscriptionId);

                    if (!hasActiveStandalone && currentTier <= includedTier) {
                        const spotlightEnd = billingPeriodEnd
                            || toDateValue(planData.billingPeriodEnd)
                            || addBillingPeriodFallback(new Date(), planData.planId);
                        const partnerRef = db.collection("partnersCollection").doc(partnerId);
                        await upsertIncludedPlanFeature(partnerRef, {
                            featureId: includedSpotlight,
                            listingId: planData.listingId,
                            collectionName: planData.collectionName,
                            planId: planData.planId,
                            sessionId: planData.sessionId || invoice.id || "",
                            accessThrough: spotlightEnd,
                        });
                        await deactivateSupersededPartnerFeatures(partnerRef, planData.listingId, includedSpotlight);
                    }
                }
            }
        }
    }

    for (const partnerId of partnerIds) {
        await db.collection("partnersCollection").doc(partnerId).set({
            partnerStatus: "Approved",
            lastPaymentReceivedAt: admin.firestore.FieldValue.serverTimestamp(),
            stripeSubscriptionId: subscriptionId,
            ...(customerId ? { stripeCustomerId: customerId } : {}),
        }, { merge: true });
    }

    // checkout.session.completed already records the initial charge.
    if (billingReason === "subscription_create") {
        console.log(`   ℹ Initial subscription invoice ${invoice.id} already covered by checkout event.`);
        return;
    }

    const existingInvoiceTxn = await db.collection("transactionsCollection")
        .where("invoiceId", "==", invoice.id).limit(1).get();
    if (!existingInvoiceTxn.empty) {
        const existingDoc = existingInvoiceTxn.docs[0];
        if (String(existingDoc.data()?.status || "").toLowerCase() === "succeeded") {
            console.log(`   ℹ Transaction already exists for invoice ${invoice.id}`);
            return;
        }
        await existingDoc.ref.set({
            status: "succeeded",
            amount: (invoice.amount_paid || invoice.amount_due || 0) / 100,
            ...invoiceTaxFields(invoice),
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        }, { merge: true });
        console.log(`   ✓ Updated incomplete transaction to succeeded for invoice ${invoice.id}`);
        return;
    }

    let detailSource = null;
    if (primaryPlanContext?.listingId && primaryPlanContext?.collectionName) {
        const listingRef = await resolveListingDocRef(
            primaryPlanContext.partnerId,
            primaryPlanContext.collectionName,
            primaryPlanContext.listingId
        );
        if (listingRef) {
            const listingSnap = await listingRef.get();
            if (listingSnap.exists) detailSource = listingSnap.data();
        }
    }

    if (!detailSource && primaryPlanContext?.partnerId) {
        const partnerSnap = await db.collection("partnersCollection").doc(primaryPlanContext.partnerId).get();
        if (partnerSnap.exists) detailSource = partnerSnap.data();
    }

    const renewalTransaction = {
        partnerId: primaryPlanContext?.partnerId || null,
        amount: (invoice.amount_paid || invoice.amount_due || 0) / 100,
        ...invoiceTaxFields(invoice),
        currency: invoice.currency || "usd",
        status: "succeeded",
        type: "listing",
        planId: primaryPlanContext?.planId || null,
        group: primaryPlanContext?.group || null,
        listingId: primaryPlanContext?.listingId || null,
        collectionName: primaryPlanContext?.collectionName || null,
        description: billingReason === "subscription_cycle" ? "Plan renewal" : billingReason === "subscription_update" ? "Plan upgrade (prorated)" : `Subscription payment (${billingReason})`,
        ...(billingReason === "subscription_update" ? { eventType: "upgrade", isUpgrade: true } : {}),
        billingReason,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        invoiceId: invoice.id,
        stripeInvoiceId: invoice.id,
        stripeSubscriptionId: subscriptionId,
        stripeCustomerId: customerId || null,
        customerEmail: invoice.customer_email || "",
        selectedCategories: detailSource?.selectedCategories || [],
        selectedSubcategories: detailSource?.selectedSubcategories || [],
        serviceCountries: detailSource?.serviceCountries || [],
        serviceRegions: detailSource?.serviceRegions || [],
        businessName: detailSource?.businessName || "",
        companyRepresentatives: detailSource?.companyRepresentatives || []
    };

    // A plan change whose invoice was fully covered by account credit (e.g. monthly → annual,
    // already paid through the upgrade checkout) is not a new payment: don't log a $0 transaction.
    if (billingReason === "subscription_update" && !(invoice.amount_paid > 0)) {
        console.log(`   ℹ Upgrade invoice ${invoice.id} covered by credit; no transaction recorded.`);
        return;
    }
    await db.collection("transactionsCollection").add(renewalTransaction);
    console.log(`   ✓ Renewal transaction recorded for invoice ${invoice.id}`);

    for (const partnerId of partnerIds) {
        await logAudit({
            partnerId,
            action: "PLAN_RENEWED",
            details: "Plan renewals",
            category: "billing",
            performedBy: "system",
            metadata: {
                invoiceId: invoice.id,
                subscriptionId,
                billingReason,
                planId: primaryPlanContext?.planId || null,
                listingId: primaryPlanContext?.listingId || null,
                listingName: detailSource?.eventName || detailSource?.jobTitle || detailSource?.businessName || null,
                collectionName: primaryPlanContext?.collectionName || null,
                group: primaryPlanContext?.group || null,
                paymentStatus: "Complete",
            }
        });
    }
}

async function deactivateIncludedPlanFeaturesForListing(partnerId, listingId, collectionName) {
    if (!partnerId || !listingId || !collectionName) return;
    const byListing = await db.collection("partnersCollection")
        .doc(partnerId)
        .collection("featuresCollection")
        .where("listingId", "==", listingId)
        .get();
    for (const doc of byListing.docs) {
        const d = doc.data() || {};
        if (d.collectionName !== collectionName || d.source !== "included_plan" || d.active !== true) continue;
        await doc.ref.set({
            active: false,
            cancelPending: false,
            deactivatedAt: admin.firestore.FieldValue.serverTimestamp(),
        }, { merge: true });
    }
}

const toDateValue = (value) => {
    if (!value) return null;
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
    if (typeof value?.toDate === "function") {
        const converted = value.toDate();
        return converted instanceof Date && !Number.isNaN(converted.getTime()) ? converted : null;
    }
    if (typeof value === "number") {
        const millis = value > 1e12 ? value : value * 1000;
        const converted = new Date(millis);
        return Number.isNaN(converted.getTime()) ? null : converted;
    }
    if (typeof value === "string") {
        const converted = new Date(value);
        return Number.isNaN(converted.getTime()) ? null : converted;
    }
    if (typeof value?.seconds === "number") {
        const converted = new Date(value.seconds * 1000);
        return Number.isNaN(converted.getTime()) ? null : converted;
    }
    return null;
};

const inferPlanGroup = (plan) => {
    if (plan?.group) return plan.group;
    if (plan?.collectionName === "businessOfferingsCollection") return "business_offerings";
    if (plan?.collectionName === "consultingServicesCollection" || plan?.collectionName === "consultingCollection") return "consulting";
    if (plan?.collectionName === "eventsCollection") return "events";
    if (plan?.collectionName === "jobsCollection") return "jobs";
    return "";
};

/**
 * Legacy: older job tier upgrades used a one-time Checkout (payment mode) with metadata jobListingPlanUpgrade.
 * New job listings renew monthly like events. This handler remains for any in-flight legacy sessions.
 */
async function finalizeJobListingPlanUpgradeWrites({
    session,
    partnerId,
    partnerRef,
    listingId,
    collectionName,
    fromPlanId,
    toPlanId,
    group,
}) {
    if (!partnerRef || !listingId || !collectionName || !toPlanId) {
        console.log("   ⚠ Job plan upgrade finalize: missing required fields");
        return { ok: false };
    }

    const listingRef = await resolveListingDocRef(partnerId, collectionName, listingId);
    if (!listingRef) return { ok: false };

    const listingSnap = await listingRef.get();
    if (!listingSnap.exists) return { ok: false };
    const listingData = listingSnap.data() || {};

    let planSnap = await partnerRef
        .collection("planCollection")
        .where("listingId", "==", listingId)
        .where("collectionName", "==", collectionName)
        .limit(8)
        .get();
    let planDoc =
        planSnap.docs.find((d) => {
            const p = d.data() || {};
            return p.active !== false && isFirestorePlanBillingLive(p);
        }) || planSnap.docs[0];
    if (!planDoc) {
        const fallback = await partnerRef
            .collection("planCollection")
            .where("listingId", "==", listingId)
            .limit(8)
            .get();
        planDoc = fallback.docs[0] || null;
    }

    const prevPlanData = planDoc ? planDoc.data() || {} : {};
    const planEnd = toDateValue(prevPlanData.billingPeriodEnd);
    const spotlightThrough =
        planEnd ||
        toDateValue(listingData.featureSpotlightPaidThrough) ||
        addDays(new Date(), 30);

    const includedSpotlight = PLANS_WITH_INCLUDED_SPOTLIGHT[toPlanId] || null;

    const custId =
        typeof session.customer === "string"
            ? session.customer
            : session.customer?.id || null;

    const listingPatch = {
        selectedPlan: toPlanId,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        ...(custId ? { stripeCustomerId: custId } : {}),
        stripeSubscriptionId: admin.firestore.FieldValue.delete(),
    };

    const spotlightPatch = await applyListingSpotlightAfterPlanUpgrade({
        listingRef,
        listingData,
        partnerRef,
        listingId,
        collectionName,
        newPlanId: toPlanId,
        sessionId: session.id,
        accessThrough: spotlightThrough,
    });
    Object.assign(listingPatch, spotlightPatch);

    await listingRef.set(listingPatch, { merge: true });

    if (planDoc) {
        await planDoc.ref.set(
            {
                planId: toPlanId,
                planName: toPlanId.replace(/_/g, " "),
                billingInterval: "month",
                upgradedAt: new Date(),
                stripeSubscriptionId: admin.firestore.FieldValue.delete(),
                ...(custId ? { stripeCustomerId: custId } : { stripeCustomerId: admin.firestore.FieldValue.delete() }),
                cancelAtPeriodEnd: false,
                cancelAt: admin.firestore.FieldValue.delete(),
            },
            { merge: true }
        );
    }

    await logAudit({
        partnerId,
        action: "PLAN_UPGRADED",
        details: `Job listing upgraded from ${(fromPlanId || "").replace(/_/g, " ")} to ${toPlanId.replace(/_/g, " ")}.`,
        category: "billing",
        metadata: {
            sessionId: session.id,
            planId: toPlanId,
            fromPlanId: fromPlanId || null,
            listingId,
            collectionName,
        },
    });

    const txn = await createUpgradeTransactionIfMissing({
        session,
        partnerId,
        newPlanId: toPlanId,
        listingId,
        collectionName,
        group: group || "jobs",
    });
    if (txn.created) {
        console.log(`   ✓ Job plan upgrade transaction recorded for session ${session.id}`);
    }

    return { ok: true, transaction: txn };
}

const isFirestorePlanBillingLive = (plan) => {
    const stripeStatus = String(plan?.stripeSubscriptionStatus || "").toLowerCase();
    if (["canceled", "cancelled", "incomplete_expired"].includes(stripeStatus)) return false;
    if (plan?.endedForNonpayment) return false;
    // A failed renewal keeps its listing for 7 days while the partner updates their card.
    if (plan?.active !== false && isInPaymentGrace(plan)) return true;
    if (["past_due", "unpaid"].includes(stripeStatus)) return false;
    if (["active", "trialing"].includes(stripeStatus)) return true;
    if (plan?.active === false) return false;
    const end = toDateValue(plan?.billingPeriodEnd) || toDateValue(plan?.cancelAt);
    if (end && end.getTime() < Date.now()) return false;
    return true;
};

const PAYMENT_DUE_MESSAGE = "Your last payment did not go through. Update your payment method before changing this plan.";

const isFirestorePlanLockedForChanges = (plan) => {
    if (!plan) return true;
    if (plan.cancelAtPeriodEnd) return true;
    return !isFirestorePlanBillingLive(plan);
};

async function findLivePlanDocForListing(partnerId, listingId, collectionName) {
    if (!partnerId || !listingId || !collectionName) return null;
    const snap = await db
        .collection("partnersCollection")
        .doc(partnerId)
        .collection("planCollection")
        .where("listingId", "==", listingId)
        .where("collectionName", "==", collectionName)
        .where("active", "==", true)
        .limit(8)
        .get();
    return snap.docs.find((doc) => isFirestorePlanBillingLive(doc.data() || {})) || snap.docs[0] || null;
}

const getGroupPurchaseLockForPartner = async (partnerId, group) => {
    if (!partnerId || !["business_offerings", "consulting"].includes(group)) {
        return { blocked: false, blockedUntil: null };
    }

    const now = new Date();
    let blocked = false;
    let blockedUntil = null;
    let hasOpenEndedBlock = false;
    const plansSnap = await db
        .collection("partnersCollection")
        .doc(partnerId)
        .collection("planCollection")
        .where("active", "==", true)
        .get();

    plansSnap.forEach((doc) => {
        const plan = doc.data() || {};
        if (inferPlanGroup(plan) !== group) return;
        if (!isFirestorePlanBillingLive(plan)) return;
        if (!plan.cancelAtPeriodEnd) {
            blocked = true;
            hasOpenEndedBlock = true;
            blockedUntil = null;
            return;
        }
        const periodEnd = toDateValue(plan.billingPeriodEnd) || toDateValue(plan.cancelAt);
        if (!periodEnd || now < periodEnd) {
            blocked = true;
            if (!hasOpenEndedBlock && periodEnd && (!blockedUntil || periodEnd > blockedUntil)) blockedUntil = periodEnd;
        }
    });

    return { blocked, blockedUntil };
};

/**
 * When a monthly spotlight *add-on* Stripe subscription ends, clear add-on fields and optionally restore included-plan spotlight.
 */
async function applyListingAfterSpotlightAddonSubscriptionDeleted(partnerId, listingId, collectionName, deletedSubscriptionId) {
    if (!partnerId || !listingId || !collectionName || !deletedSubscriptionId) return;
    const partnerRef = db.collection("partnersCollection").doc(partnerId);
    const listingRef = await resolveListingDocRef(partnerId, collectionName, listingId);
    if (!listingRef) return;
    const listingSnap = await listingRef.get();
    const currentFeatureSubId = toStripeSubscriptionId(
        listingSnap.exists ? listingSnap.data()?.featureSpotlightStripeSubscriptionId : null,
    );
    if (currentFeatureSubId && currentFeatureSubId !== deletedSubscriptionId) {
        return;
    }

    const planSnap = await partnerRef
        .collection("planCollection")
        .where("listingId", "==", listingId)
        .where("collectionName", "==", collectionName)
        .where("active", "==", true)
        .limit(8)
        .get();
    const livePlan = planSnap.docs.find((doc) => isFirestorePlanBillingLive(doc.data() || {}));

    const patch = {
        featureSpotlightStripeSubscriptionId: admin.firestore.FieldValue.delete(),
        featureSpotlightSubscriptionItemId: admin.firestore.FieldValue.delete(),
        featureSpotlightPaidThrough: admin.firestore.FieldValue.delete(),
        lastFeaturePaymentReceivedAt: admin.firestore.FieldValue.delete(),
    };

    if (livePlan) {
        const planData = livePlan.data() || {};
        const included = PLANS_WITH_INCLUDED_SPOTLIGHT[planData.planId];
        const through = toDateValue(planData.billingPeriodEnd);
        if (included && through) {
            patch.selectedAddon = included;
            patch.featuredPlacement = included;
            patch.isFeatured = true;
            patch.featureSpotlightPaidThrough = through;
            patch.lastFeaturePaymentReceivedAt = admin.firestore.FieldValue.serverTimestamp();
            patch.featureSpotlightCancelPending = admin.firestore.FieldValue.delete();
            patch.featureSpotlightAccessEnd = admin.firestore.FieldValue.delete();
        } else {
            patch.selectedAddon = admin.firestore.FieldValue.delete();
            patch.featuredPlacement = admin.firestore.FieldValue.delete();
            patch.isFeatured = false;
            patch.featureSpotlightCancelPending = admin.firestore.FieldValue.delete();
            patch.featureSpotlightAccessEnd = admin.firestore.FieldValue.delete();
        }
    } else {
        // No live plan left — end spotlight and deactivate listing (plan may have ended earlier).
        patch.selectedAddon = admin.firestore.FieldValue.delete();
        patch.featuredPlacement = admin.firestore.FieldValue.delete();
        patch.isFeatured = false;
        patch.featureSpotlightCancelPending = admin.firestore.FieldValue.delete();
        patch.featureSpotlightAccessEnd = admin.firestore.FieldValue.delete();
        patch.active = false;
        patch.status = "Cancelled";
    }

    await listingRef.set(patch, { merge: true });

    const fSnap = await partnerRef
        .collection("featuresCollection")
        .where("stripeSubscriptionId", "==", deletedSubscriptionId)
        .limit(20)
        .get();
    for (const fd of fSnap.docs) {
        if ((fd.data() || {}).source !== "spotlight_addon") continue;
        await fd.ref.set(
            {
                active: false,
                deactivatedAt: admin.firestore.FieldValue.serverTimestamp(),
            },
            { merge: true }
        );
    }
}

/**
 * POST /api/create-checkout-session
 * Body: { planId, group, partnerId, partnerEmail, successUrl, cancelUrl }
 */
app.post("/api/create-checkout-session", async (req, res) => {
    try {
        console.log("📝 Incoming checkout request:", req.body);
        const { planId, group, partnerId, partnerEmail, successUrl, cancelUrl } = req.body;

        const plan = PLAN_PRICES[planId];
        if (!plan) {
            return res.status(400).json({ error: `Unknown plan: ${planId}` });
        }
        // Events/jobs are monthly-only — never charge yearly totals for these catalog IDs.
        if (isEventOrJobPlanId(planId) && (plan.interval === "year" || plan.amount >= 400000)) {
            console.warn(`Correcting event/job plan ${planId} away from yearly amount ${plan.amount}`);
            const monthlyFallback = {
                basic_event: 50000,
                standard_event: 85000,
                premium_event: 125000,
                premium_plus_event: 145000,
                standard_job: 40000,
                premium_job: 80000,
                premium_plus_job: 100000,
            };
            plan.amount = monthlyFallback[planId] || Math.round(plan.amount / 12);
            plan.interval = "month";
            plan.name = String(plan.name || planId).replace(/\s*\(Annual\)\s*/i, "").trim() || planId;
            PLAN_PRICES[planId] = { ...plan };
        }
        if (!partnerId || !group) {
            return res.status(400).json({ error: "partnerId and group are required." });
        }

        if (group === "business_offerings" || group === "consulting") {
            const lock = await getGroupPurchaseLockForPartner(partnerId, group);
            if (lock.blocked) {
                const listingType = group === "business_offerings" ? "Business Offering" : "Consulting Service";
                const dateLabel = lock.blockedUntil ? lock.blockedUntil.toISOString().slice(0, 10) : null;
                return res.status(409).json({
                    error: dateLabel
                        ? `You can add another ${listingType} after ${dateLabel}.`
                        : `You can only have one active ${listingType} plan at a time.`,
                    blockedUntil: lock.blockedUntil ? lock.blockedUntil.toISOString() : null,
                });
            }
        }

        const lineItems = [];

        if (plan.interval) {
            // Recurring subscription
            lineItems.push({
                price_data: {
                    currency: "usd",
                    product_data: {
                        name: `Pharma Socii — ${plan.name}`,
                        description: `${group.replace(/_/g, " ")} listing plan`,
                    },
                    unit_amount: plan.amount,
                    recurring: getStripeSubscriptionRecurring(plan.interval),
                },
                quantity: 1,
            });
        } else {
            // One-time payment (jobs)
            lineItems.push({
                price_data: {
                    currency: "usd",
                    product_data: {
                        name: `Pharma Socii — ${plan.name}`,
                        description: `${group.replace(/_/g, " ")} listing`,
                    },
                    unit_amount: plan.amount,
                },
                quantity: 1,
            });
        }

        const resolvedCollectionName =
            req.body.collectionName ||
            (group === "business_offerings"
                ? "businessOfferingsCollection"
                : group === "consulting"
                    ? "consultingServicesCollection"
                    : group === "events"
                        ? "eventsCollection"
                        : "jobsCollection");

        const sessionParams = {
            mode: plan.interval ? "subscription" : "payment",
            line_items: lineItems,
            success_url: successUrl || "https://orange-bear-967180.hostingersite.com/partner/dashboard?payment=success",
            cancel_url: cancelUrl || "https://orange-bear-967180.hostingersite.com/partner/complete-profile?payment=cancelled",
            client_reference_id: partnerId,
            metadata: {
                partnerId,
                planId,
                group,
                listingId: req.body.listingId || "",
                collectionName: resolvedCollectionName,
            },
        };

        if (plan.interval) {
            sessionParams.subscription_data = {
                metadata: {
                    partnerId,
                    planId,
                    group,
                    listingId: req.body.listingId || "",
                    collectionName: resolvedCollectionName,
                },
            };
        }

        if (partnerEmail) {
            sessionParams.customer_email = partnerEmail;
        }

        await applyTestCheckoutCustomer(sessionParams, partnerId, partnerEmail);

        const session = await createCheckoutSession(stripe, sessionParams);

        console.log(`✓ Checkout session created: ${session.id} for plan ${planId}`);
        res.json({ url: session.url, sessionId: session.id });
    } catch (err) {
        console.error("❌ Stripe error:", err);
        res.status(500).json({ error: err.message || "Stripe session creation failed", details: typeof err === 'object' ? err : String(err) });
    }
});

/**
 * POST /api/create-feature-checkout
 * Body: { featureId, partnerId, partnerEmail, successUrl, cancelUrl }
 */
app.post("/api/create-feature-checkout", async (req, res) => {
    try {
        const { featureId, partnerId, partnerEmail, listingId, collectionName, group, successUrl, cancelUrl } = req.body;

        const feature = FEATURE_PRICES[featureId];
        if (!feature) {
            return res.status(400).json({ error: `Unknown feature: ${featureId}` });
        }
        if (!partnerId || !listingId || !collectionName) {
            return res.status(400).json({ error: "Feature add-ons require a paid listing-backed plan." });
        }

        const partnerRef = db.collection("partnersCollection").doc(partnerId);
        const listingRef = await resolveListingDocRef(partnerId, collectionName, listingId);
        if (!listingRef) {
            return res.status(400).json({ error: "Unable to resolve listing for feature add-on purchase." });
        }
        const listingSnap = await listingRef.get();
        if (!listingSnap.exists) {
            return res.status(404).json({ error: "Listing not found for feature add-on purchase." });
        }

        const listingDataRaw = listingSnap.data() || {};
        if (listingDataRaw.status === "pending_payment" || listingDataRaw.active === false) {
            return res.status(400).json({ error: "Complete listing plan payment before purchasing a feature add-on." });
        }

        // Drop leftover spotlight fields from a previous plan so repurchase works.
        const reconciled = await reconcileStaleSpotlightOnListing({
            partnerId,
            collectionName,
            listingId,
            listingData: listingDataRaw,
        });
        const listingData = reconciled.listingData || listingDataRaw;

        if (isSpotlightCancelPending(listingData)) {
            return res.status(409).json({
                error: "This spotlight add-on is already scheduled to end. You can purchase again after the current paid period ends.",
            });
        }

        const spotlightCancelPending = await isStandaloneSpotlightCancelPending(
            partnerRef,
            listingId,
            collectionName,
            listingData,
        );
        if (spotlightCancelPending) {
            return res.status(409).json({
                error: "This spotlight add-on is already scheduled to end. You can purchase again after the current paid period ends.",
            });
        }

        const activePlanSnap = await partnerRef
            .collection("planCollection")
            .where("listingId", "==", listingId)
            .where("collectionName", "==", collectionName)
            .where("active", "==", true)
            .limit(5)
            .get();
        const livePlanDoc = activePlanSnap.docs.find((d) => isFirestorePlanBillingLive(d.data() || {}));
        if (!livePlanDoc) {
            return res.status(400).json({ error: "No active paid plan found for this listing." });
        }
        const livePlanData = livePlanDoc.data() || {};
        if (isInPaymentGrace(livePlanData)) {
            return res.status(409).json({ error: PAYMENT_DUE_MESSAGE });
        }
        if (isFirestorePlanLockedForChanges(livePlanData)) {
            return res.status(409).json({
                error: "This plan is scheduled to end or is no longer active. Spotlight add-ons and upgrades are not available.",
            });
        }
        const planIncludedSpotlight = PLANS_WITH_INCLUDED_SPOTLIGHT[livePlanData.planId] || null;

        const pricing = resolveFeatureCheckoutAmount(
            featureId,
            listingData.selectedAddon,
            listingData.featuredPlacement,
            listingData,
            {
                planId: livePlanData.planId || null,
                planIncludedSpotlight,
                collectionName,
            }
        );
        if (pricing.error) {
            return res.status(400).json({ error: pricing.error });
        }

        const featurePaidEnd =
            toDateValue(listingData.featureSpotlightAccessEnd) ||
            toDateValue(listingData.featureSpotlightPaidThrough);
        const featureWindowEnded = Boolean(featurePaidEnd && featurePaidEnd.getTime() <= Date.now());
        if (listingData.featureSpotlightStripeSubscriptionId && !pricing.isUpgrade && !featureWindowEnded) {
            return res.status(400).json({
                error: "This listing already has a monthly spotlight subscription. Use upgrade to change tier, or cancel the add-on in Stripe before subscribing again.",
            });
        }

        const checkoutCustomerId =
            toStripeCustomerId(listingData.stripeCustomerId) ||
            toStripeCustomerId((await partnerRef.get()).data()?.stripeCustomerId);
        if (checkoutCustomerId && !pricing.isUpgrade) {
            try {
                const liveSubs = await stripe.subscriptions.list({
                    customer: checkoutCustomerId,
                    status: "active",
                    limit: 30,
                });
                const alreadyPaid = (liveSubs.data || []).find((sub) => {
                    const meta = sub.metadata || {};
                    const isSpotlight = meta.purchaseType === "spotlight_addon" || (meta.featureId && !meta.planId);
                    return isSpotlight && String(meta.listingId || "") === String(listingId);
                });
                if (alreadyPaid) {
                    const periodEndMs = (alreadyPaid.current_period_end || 0) * 1000;
                    const stillPaid = periodEndMs > Date.now();
                    if (stillPaid) {
                        const restoredFeatureId =
                            normalizeSpotlightFeatureId(alreadyPaid.metadata?.featureId) ||
                            spotlightFeatureIdFromUnitAmount(alreadyPaid.items?.data?.[0]?.price?.unit_amount);
                        if (restoredFeatureId) {
                            const periodEnd = new Date(periodEndMs);
                            const periodStart = alreadyPaid.current_period_start
                                ? new Date(alreadyPaid.current_period_start * 1000)
                                : null;
                            await applyListingPatchEverywhere(partnerId, collectionName, listingId, {
                                selectedAddon: restoredFeatureId,
                                featuredPlacement: restoredFeatureId,
                                isFeatured: true,
                                featureSpotlightStripeSubscriptionId: alreadyPaid.id,
                                featureSpotlightSubscriptionItemId: alreadyPaid.items?.data?.[0]?.id || null,
                                featureSpotlightPaidThrough: periodEnd,
                                ...(periodStart ? { featureSpotlightBillingPeriodStart: periodStart } : {}),
                                featureSpotlightCancelPending: admin.firestore.FieldValue.delete(),
                                featureSpotlightAccessEnd: admin.firestore.FieldValue.delete(),
                            });
                        }
                        return res.status(409).json({
                            error: "A spotlight purchase for this listing is already paid. Refresh the dashboard to see it instead of buying again.",
                        });
                    }
                    try {
                        await stripe.subscriptions.cancel(alreadyPaid.id);
                        console.log(`   ✓ Cancelled expired spotlight subscription ${alreadyPaid.id} so a new purchase can start`);
                    } catch (cancelErr) {
                        console.warn("   ⚠ Could not cancel expired spotlight before repurchase:", cancelErr?.message || cancelErr);
                    }
                }
            } catch (subListErr) {
                if (!stripeResourceMissing(subListErr)) throw subListErr;
            }
        }

        const productName = pricing.isUpgrade
            ? `Pharma Socii — Spotlight upgrade (${pricing.previousFeatureId.replace(/_/g, " ")} → ${feature.name})`
            : `Pharma Socii — ${feature.name}`;
        const productDescription = pricing.isUpgrade
            ? "Monthly spotlight subscription; upgrade may include a one-time proration on your next Stripe invoice."
            : "Monthly recurring spotlight add-on (renews until cancelled in Stripe).";

        let existingSubId = toStripeSubscriptionId(listingData.featureSpotlightStripeSubscriptionId);
        let existingItemId = listingData.featureSpotlightSubscriptionItemId || null;
        if (!existingSubId) {
            const fcSnap = await partnerRef.collection("featuresCollection")
                .where("listingId", "==", listingId)
                .where("active", "==", true)
                .limit(5)
                .get();
            const featDoc = fcSnap.docs.find((d) => d.data()?.stripeSubscriptionId);
            if (featDoc) {
                existingSubId = toStripeSubscriptionId(featDoc.data().stripeSubscriptionId);
                existingItemId = featDoc.data().subscriptionItemId || null;
            }
        }

        if (pricing.isUpgrade && pricing.unitAmount > 0) {
            const newPrice = await stripe.prices.create(taxedPrice({
                currency: "usd",
                unit_amount: feature.amount,
                recurring: getStripeSubscriptionRecurring(feature.interval || "month"),
                product_data: { name: `Pharma Socii — ${feature.name}` },
            }));

            let stripeCustomerId = null;
            let resolvedItemId = existingItemId;
            if (existingSubId) {
                try {
                    const existingSub = await stripe.subscriptions.retrieve(existingSubId);
                    stripeCustomerId =
                        typeof existingSub.customer === "string" ? existingSub.customer : existingSub.customer?.id || null;
                    if (!resolvedItemId) {
                        resolvedItemId = existingSub.items?.data?.[0]?.id || null;
                    }
                } catch (subErr) {
                    console.warn("Feature upgrade: could not load existing subscription customer:", subErr?.message);
                }
            }

            const upgradeMetadata = {
                partnerId: partnerId || "",
                featureUpgradeFlow: "true",
                featureId,
                listingId: listingId || "",
                collectionName: collectionName || "",
                group: group || "",
                previousFeatureId: pricing.previousFeatureId || "",
                featureUpgrade: "true",
                ...(existingSubId && resolvedItemId
                    ? {
                        subscriptionId: existingSubId,
                        subscriptionItemId: resolvedItemId,
                        newPriceId: newPrice.id,
                    }
                    : { featureUpgradeNoSub: "true" }),
            };

            const upgradeSessionParams = {
                mode: "payment",
                line_items: [
                    {
                        price_data: {
                            currency: "usd",
                            product_data: {
                                name: productName,
                                description: productDescription,
                            },
                            unit_amount: pricing.unitAmount,
                        },
                        quantity: 1,
                    },
                ],
                success_url:
                    successUrl ||
                    "https://orange-bear-967180.hostingersite.com/partner/dashboard?feature=success&session_id={CHECKOUT_SESSION_ID}",
                cancel_url: cancelUrl || "https://orange-bear-967180.hostingersite.com/partner/dashboard?feature=cancelled",
                ...(stripeCustomerId
                    ? { customer: stripeCustomerId }
                    : partnerEmail
                      ? { customer_email: partnerEmail }
                      : {}),
                client_reference_id: partnerId,
                metadata: upgradeMetadata,
            };
            const upgradeSession = await createCheckoutSession(stripe, upgradeSessionParams);

            console.log(
                `✓ Feature upgrade checkout created: ${upgradeSession.id} (${pricing.unitAmount} cents, ${existingSubId ? "with sub" : "listing-only"})`
            );
            return res.json({ url: upgradeSession.url, sessionId: upgradeSession.id, proratedAmount: pricing.unitAmount / 100 });
        }

        if (pricing.isUpgrade && pricing.unitAmount <= 0) {
            const newPrice = await stripe.prices.create(taxedPrice({
                currency: "usd",
                unit_amount: feature.amount,
                recurring: getStripeSubscriptionRecurring(feature.interval || "month"),
                product_data: { name: `Pharma Socii — ${feature.name}` },
            }));
            let zeroChargeItemId = existingItemId;
            if (existingSubId && !zeroChargeItemId) {
                try {
                    const existingSub = await stripe.subscriptions.retrieve(existingSubId);
                    zeroChargeItemId = existingSub.items?.data?.[0]?.id || null;
                } catch (subErr) {
                    console.warn("Feature upgrade: could not resolve subscription item:", subErr?.message);
                }
            }
            if (existingSubId && zeroChargeItemId) {
                const updatedSub = await stripe.subscriptions.update(existingSubId, {
                    items: [{ id: zeroChargeItemId, price: newPrice.id, quantity: 1 }],
                    proration_behavior: "none",
                    metadata: {
                        purchaseType: "spotlight_addon",
                        partnerId,
                        featureId,
                        listingId: listingId || "",
                        collectionName: collectionName || "",
                        group: group || "",
                    },
                });
                await finalizeFeatureUpgradeAfterPayment({
                    session: {
                        id: "inline-feature-upgrade",
                        metadata: {
                            subscriptionId: updatedSub.id,
                            subscriptionItemId: updatedSub.items?.data?.[0]?.id || zeroChargeItemId,
                            newPriceId: newPrice.id,
                        },
                    },
                    partnerId,
                    partnerRef,
                    featureId,
                    listingId,
                    collectionName,
                    group,
                });
            } else {
                const existingListingSnap = listingRef ? await listingRef.get() : null;
                const existingListingData = existingListingSnap?.exists ? existingListingSnap.data() || {} : {};
                const preservedPeriodStart =
                    toDateValue(existingListingData.featureSpotlightBillingPeriodStart) ||
                    toDateValue(existingListingData.lastFeaturePaymentReceivedAt) ||
                    new Date();
                await listingRef.set(
                    {
                        selectedAddon: featureId,
                        featuredPlacement: featureId,
                        isFeatured: true,
                        lastFeaturePaymentReceivedAt: admin.firestore.FieldValue.serverTimestamp(),
                        featureSpotlightBillingPeriodStart: preservedPeriodStart,
                    },
                    { merge: true }
                );
                await deactivateSupersededPartnerFeatures(partnerRef, listingId, featureId);
                await partnerRef.set({
                    selectedAddon: featureId,
                    lastPaymentReceivedAt: admin.firestore.FieldValue.serverTimestamp(),
                }, { merge: true });
            }
            await logAudit({
                partnerId,
                action: "FEATURE_UPGRADED",
                details: `Spotlight upgraded to ${featureId.replace(/_/g, " ")}.`,
                category: "listing",
                performedBy: "partner",
                metadata: {
                    featureId,
                    previousFeatureId: pricing.previousFeatureId || null,
                    listingId: listingId || null,
                    collectionName: collectionName || null,
                    group: group || null,
                    noProrationCharge: true,
                    paymentStatus: "Complete",
                },
            });
            return res.json({
                success: true,
                noCheckoutRequired: true,
                upgraded: true,
                message: "Spotlight tier updated with no prorated charge remaining in this period.",
            });
        }

        const featureSessionParams = {
            mode: "subscription",
            line_items: [
                {
                    price_data: {
                        currency: "usd",
                        product_data: {
                            name: productName,
                            description: productDescription,
                        },
                        unit_amount: feature.amount,
                        recurring: getStripeSubscriptionRecurring(feature.interval || "month"),
                    },
                    quantity: 1,
                },
            ],
            success_url: successUrl || "https://orange-bear-967180.hostingersite.com/partner/dashboard?payment=success",
            cancel_url: cancelUrl || "https://orange-bear-967180.hostingersite.com/partner/complete-profile?payment=cancelled",
            customer_email: partnerEmail || undefined,
            client_reference_id: partnerId,
            metadata: {
                partnerId,
                featureId,
                listingId: listingId || "",
                collectionName: collectionName || "",
                group: group || "",
                previousFeatureId: pricing.previousFeatureId || "",
                featureUpgrade: pricing.isUpgrade ? "true" : "false",
            },
            subscription_data: {
                metadata: {
                    purchaseType: "spotlight_addon",
                    partnerId,
                    featureId,
                    listingId: listingId || "",
                    collectionName: collectionName || "",
                    group: group || "",
                    previousFeatureId: pricing.previousFeatureId || "",
                    featureUpgrade: pricing.isUpgrade ? "true" : "false",
                },
            },
        };

        await applyTestCheckoutCustomer(featureSessionParams, partnerId, partnerEmail);

        const session = await createCheckoutSession(stripe, featureSessionParams);

        console.log(
            `✓ Feature subscription checkout created: ${session.id} for ${featureId}${pricing.isUpgrade ? ` (upgrade from ${pricing.previousFeatureId})` : ""}`
        );
        res.json({ url: session.url, sessionId: session.id });
    } catch (err) {
        console.error("Stripe feature error:", err.message);
        res.status(500).json({ error: err.message });
    }
});

// Health check
app.get("/api/health", async (_req, res) => {
    const tax = await getTaxStatus(stripe).catch((err) => ({ enabled: false, status: "error", error: err?.message || String(err) }));
    res.json({
        status: "ok",
        stripe: "connected",
        testMode: STRIPE_IS_TEST,
        testBillingDays: STRIPE_IS_TEST ? STRIPE_TEST_BILLING_DAYS : null,
        testClocksEnabled: STRIPE_TEST_CLOCKS_ENABLED,
        tax,
    });
});

/** Partner ID from a verified Firebase login, or null. Never taken from the request body. */
async function verifiedPartnerId(req) {
    return (await resolveAuthUser(req))?.uid || null;
}

let billingPageConfigId = null;

/** Stripe billing page: card, billing details and invoices only. Cancelling stays in our dashboard. */
async function getBillingPageConfig() {
    if (billingPageConfigId) return billingPageConfigId;
    const existing = await stripe.billingPortal.configurations.list({ active: true, limit: 100 });
    const ours = existing.data.find((item) => item.metadata?.app === "pharmasocii");
    const config = ours || await stripe.billingPortal.configurations.create({
        metadata: { app: "pharmasocii" },
        business_profile: { headline: "Pharma SocII billing" },
        features: {
            payment_method_update: { enabled: true },
            customer_update: { enabled: true, allowed_updates: ["name", "email", "address", "phone", "tax_id"] },
            invoice_history: { enabled: true },
            subscription_cancel: { enabled: false },
            subscription_update: { enabled: false },
        },
    });
    billingPageConfigId = config.id;
    return billingPageConfigId;
}

/** Stripe customers that belong to this partner, the one with a failed payment first. */
async function partnerOwnedCustomerIds(partnerId) {
    const partnerRef = db.collection("partnersCollection").doc(partnerId);
    const [failing, partnerSnap, plans] = await Promise.all([
        paymentRecovery.recordsForPartner(partnerId, "grace"),
        partnerRef.get(),
        partnerRef.collection("planCollection").where("active", "==", true).get(),
    ]);
    const candidates = [
        ...failing.map((record) => record.customerId),
        toStripeCustomerId(partnerSnap.data()?.stripeCustomerId),
        ...plans.docs.map((doc) => toStripeCustomerId(doc.data()?.stripeCustomerId)),
    ].filter(Boolean);
    const owned = [];
    for (const id of new Set(candidates)) {
        try {
            const customer = await stripe.customers.retrieve(id);
            // These IDs are stored where a partner could edit them, so Stripe has the final say.
            if (!customer.deleted && customer.metadata?.partnerId === partnerId) owned.push(id);
        } catch (err) {
            if (!stripeResourceMissing(err)) throw err;
        }
    }
    return { owned, failing };
}

/**
 * POST /api/billing-page
 * Opens Stripe's billing page for the logged-in partner.
 * Header: Authorization: Bearer <Firebase ID token>
 */
app.post("/api/billing-page", async (req, res) => {
    try {
        const partnerId = await verifiedPartnerId(req);
        if (!partnerId) return res.status(401).json({ error: "Please log in again." });
        const { owned, failing } = await partnerOwnedCustomerIds(partnerId);
        if (!owned.length) {
            return res.status(404).json({ error: "There is no billing account yet. It is created with your first purchase." });
        }
        const origin = CORS_ORIGINS.includes(req.headers.origin) ? req.headers.origin : "https://pharmasocii.com";
        const returnUrl = `${origin}/partner/dashboard?billing=updated`;
        // An address problem needs the full page. Otherwise go straight to the card form.
        const addressProblem = failing.some((record) => record.reason === "billing_address");
        const session = await stripe.billingPortal.sessions.create({
            customer: owned[0],
            configuration: await getBillingPageConfig(),
            return_url: returnUrl,
            ...(addressProblem ? {} : {
                flow_data: {
                    type: "payment_method_update",
                    after_completion: { type: "redirect", redirect: { return_url: returnUrl } },
                },
            }),
        });
        return res.json({ url: session.url });
    } catch (err) {
        console.error("billing-page:", err?.message || err);
        return res.status(500).json({ error: "The billing page could not be opened. Please try again." });
    }
});

/**
 * POST /api/billing-updated
 * After the billing page: use the new card for every subscription and charge anything owed.
 * Header: Authorization: Bearer <Firebase ID token>
 */
app.post("/api/billing-updated", async (req, res) => {
    try {
        const partnerId = await verifiedPartnerId(req);
        if (!partnerId) return res.status(401).json({ error: "Please log in again." });
        const { owned } = await partnerOwnedCustomerIds(partnerId);
        for (const customer of owned) {
            for await (const subscription of stripe.subscriptions.list({ customer, limit: 100 })) {
                await paymentRecovery.useNewestCard(subscription);
            }
        }
        return res.json({ ok: true, ...(await paymentRecovery.retryForPartner(partnerId)) });
    } catch (err) {
        console.error("billing-updated:", err?.message || err);
        return res.status(500).json({ error: "Your payment could not be retried. Please try again." });
    }
});

function hasCronSecret(req) {
    const expected = process.env.CRON_SECRET;
    return Boolean(expected && req.headers["x-cron-secret"] === expected);
}

/**
 * POST /api/cron/process-payment-recovery
 * Hourly: send due payment emails, close recovered payments, apply holds on day 7.
 */
app.post("/api/cron/process-payment-recovery", async (req, res) => {
    if (!hasCronSecret(req)) return res.status(401).json({ error: "Unauthorized" });
    try {
        return res.json({ ok: true, ...(await paymentRecovery.runDue()) });
    } catch (err) {
        console.error("process-payment-recovery:", err);
        return res.status(500).json({ error: err.message || "Payment recovery failed" });
    }
});

/**
 * POST /api/cron/sync-partner-customer
 * Called when a profile is saved, by the partner or by an admin. Body: { partnerId }
 */
app.post("/api/cron/sync-partner-customer", async (req, res) => {
    if (!hasCronSecret(req)) return res.status(401).json({ error: "Unauthorized" });
    const partnerId = String(req.body?.partnerId || "").trim();
    if (!partnerId) return res.status(400).json({ error: "partnerId is required." });
    return res.json({ ok: true, ...(await pushPartnerDetailsToStripe(partnerId)) });
});

/**
 * POST /api/advance-test-billing
 * Test keys only: advance a partner's Stripe test clock to trigger subscription renewal.
 * Body: { partnerId, advanceDays? }
 */
app.post("/api/advance-test-billing", async (req, res) => {
    if (!STRIPE_IS_TEST) {
        return res.status(403).json({ error: "Only available with Stripe test keys (sk_test_)." });
    }
    try {
        const partnerId = String(req.body?.partnerId || "").trim();
        if (!partnerId) {
            return res.status(400).json({ error: "partnerId is required." });
        }
        const result = await advancePartnerTestClock(partnerId, req.body?.advanceDays);
        if (result.error) {
            return res.status(400).json(result);
        }
        return res.json({
            ...result,
            note: "Test clock advanced, Stripe finished processing, and partner plans were synced from Stripe.",
        });
    } catch (err) {
        console.error("advance-test-billing:", err);
        return res.status(500).json({ error: err.message || "Advance failed" });
    }
});

/**
 * POST /api/cron/advance-test-clock
 * Test keys only: advance test clock by STRIPE_TEST_BILLING_DAYS (default 4).
 * Header: x-cron-secret: process.env.CRON_SECRET
 * Body: { partnerId, advanceDays? }
 */
app.post("/api/cron/advance-test-clock", async (req, res) => {
    const expected = process.env.CRON_SECRET;
    if (!expected || req.headers["x-cron-secret"] !== expected) {
        return res.status(401).json({ error: "Unauthorized" });
    }
    if (!STRIPE_IS_TEST) {
        return res.status(403).json({ error: "Only available with Stripe test keys (sk_test_)." });
    }
    try {
        const partnerId = String(req.body?.partnerId || "").trim();
        // No partnerId → catch up every stale test clock (test renewals on always-on instance).
        if (!partnerId) {
            const force = Boolean(req.body?.force);
            res.status(202).json({
                ok: true,
                accepted: true,
                message: "Advancing stale test clocks in background.",
            });
            setImmediate(() => {
                runAdvanceAllStaleTestClocks({ force })
                    .then((result) => {
                        console.log(
                            "advance-test-clock (all) background:",
                            JSON.stringify({
                                advanced: result.advanced,
                                skipped: result.skipped,
                                errors: result.errors,
                            }),
                        );
                    })
                    .catch((err) => console.error("advance-test-clock (all) background:", err));
            });
            return;
        }
        const result = await advancePartnerTestClock(partnerId, req.body?.advanceDays, {
            catchUpToNow: Boolean(req.body?.catchUpToNow),
        });
        if (result.error) {
            return res.status(400).json(result);
        }
        return res.json({ ok: true, ...result });
    } catch (err) {
        console.error("advance-test-clock:", err);
        return res.status(500).json({ error: err.message || "Advance failed" });
    }
});

/**
 * POST /api/cron/advance-stale-test-clocks
 * Test keys only: catch up every partner test clock behind wall clock, then sync renewals.
 * Enables accelerated test billing on a paid always-on Render instance without manual CLI.
 * Header: x-cron-secret: process.env.CRON_SECRET
 *
 * Returns 202 immediately and runs in the background — full catch-up of many clocks
 * exceeds typical Render / Cloud Functions HTTP timeouts (which caused fetch failed).
 */
app.post("/api/cron/advance-stale-test-clocks", async (req, res) => {
    const expected = process.env.CRON_SECRET;
    if (!expected || req.headers["x-cron-secret"] !== expected) {
        return res.status(401).json({ error: "Unauthorized" });
    }
    if (!STRIPE_IS_TEST) {
        return res.status(403).json({ error: "Only available with Stripe test keys (sk_test_)." });
    }
    const force = Boolean(req.body?.force);
    res.status(202).json({
        ok: true,
        accepted: true,
        message: "Advancing stale test clocks in background.",
    });
    setImmediate(() => {
        runAdvanceAllStaleTestClocks({ force })
            .then((result) => {
                console.log(
                    "advance-stale-test-clocks background:",
                    JSON.stringify({
                        advanced: result.advanced,
                        skipped: result.skipped,
                        errors: result.errors,
                    }),
                );
            })
            .catch((err) => {
                console.error("advance-stale-test-clocks background:", err);
            });
    });
});

/**
 * POST /api/cron/cleanup-expired-spotlights
 * Clears spotlight addon after featureSpotlightAccessEnd when cancel was pending.
 * Header: x-cron-secret: process.env.CRON_SECRET (or Cloud Scheduler OIDC to your gateway).
 */
app.post("/api/cron/cleanup-expired-spotlights", async (req, res) => {
    const expected = process.env.CRON_SECRET;
    if (!expected || req.headers["x-cron-secret"] !== expected) {
        return res.status(401).json({ error: "Unauthorized" });
    }
    if (!admin.apps?.length) {
        return res.status(503).json({ error: "Firebase Admin not initialized" });
    }
    try {
        const result = await cleanupExpiredSpotlights();
        return res.json({ ok: true, ...result });
    } catch (err) {
        console.error("cleanup-expired-spotlights:", err);
        return res.status(500).json({ error: err.message || "Cleanup failed" });
    }
});

/**
 * POST /api/sync-all-test-billing
 * Test keys only: wait for test clocks, refresh all partner plans from Stripe, and apply paid renewal invoices.
 */
async function runSyncAllTestBilling() {
    if (!STRIPE_IS_TEST) {
        return { error: "Only available with Stripe test keys (sk_test_)." };
    }
    const partnersSnap = await db.collection("partnersCollection").get();
    const results = [];
    for (const partnerDoc of partnersSnap.docs) {
        const data = partnerDoc.data() || {};
        if (!data.stripeTestClockId && !data.stripeCustomerId) continue;
        const result = await syncPartnerPlansFromStripe(partnerDoc.id, {
            waitForClock: true,
            processInvoices: true,
        });
        results.push({ partnerId: partnerDoc.id, ...result });
    }
    return { ok: true, partners: results };
}

app.post("/api/sync-all-test-billing", async (req, res) => {
    try {
        const result = await runSyncAllTestBilling();
        if (result.error) {
            return res.status(403).json(result);
        }
        return res.json(result);
    } catch (err) {
        console.error("sync-all-test-billing:", err);
        return res.status(500).json({ error: err.message || "Sync failed" });
    }
});

/**
 * POST /api/sync-partner-billing
 * Refresh plan renewal dates from Stripe for one partner (dashboard load / manual fix).
 * Body: { partnerId }
 */
app.post("/api/sync-partner-billing", async (req, res) => {
    try {
        const partnerId = String(req.body?.partnerId || "").trim();
        if (!partnerId) {
            return res.status(400).json({ error: "partnerId is required." });
        }
        const result = await syncPartnerPlansFromStripe(partnerId, {
            waitForClock: true,
            processInvoices: Boolean(req.body?.processInvoices),
        });
        return res.json(result);
    } catch (err) {
        console.error("sync-partner-billing:", err);
        return res.status(500).json({ error: err.message || "Sync failed" });
    }
});

/**
 * POST /api/cron/sync-subscription-billing
 * Refresh all plan renewal dates from Stripe (safety net when webhooks are missed).
 * Header: x-cron-secret: process.env.CRON_SECRET
 */
let syncSubscriptionBillingRunning = false;
app.post("/api/cron/sync-subscription-billing", async (req, res) => {
    const expected = process.env.CRON_SECRET;
    if (!expected || req.headers["x-cron-secret"] !== expected) {
        return res.status(401).json({ error: "Unauthorized" });
    }
    if (!admin.apps?.length) {
        return res.status(503).json({ error: "Firebase Admin not initialized" });
    }
    // Reply right away and finish in the background (the scheduler gives up after ~110s).
    if (syncSubscriptionBillingRunning) {
        return res.status(202).json({ ok: true, alreadyRunning: true });
    }
    syncSubscriptionBillingRunning = true;
    res.status(202).json({ ok: true, started: true });
    syncAllPlansFromStripe()
        .then((result) => console.log("sync-subscription-billing done:", { ...result, errors: result.errors?.length || 0 }))
        .catch((err) => console.error("sync-subscription-billing:", err))
        .finally(() => {
            syncSubscriptionBillingRunning = false;
        });
});

/**
 * POST /api/cron/cleanup-expired-listings
 * Deactivates listings whose plan billing period has ended (e.g. auto-cancelled subscriptions).
 * Header: x-cron-secret: process.env.CRON_SECRET
 */
let cleanupExpiredListingsRunning = false;
app.post("/api/cron/cleanup-expired-listings", async (req, res) => {
    const expected = process.env.CRON_SECRET;
    if (!expected || req.headers["x-cron-secret"] !== expected) {
        return res.status(401).json({ error: "Unauthorized" });
    }
    if (!admin.apps?.length) {
        return res.status(503).json({ error: "Firebase Admin not initialized" });
    }
    // Reply right away and finish in the background: the scheduler gives up after ~110s,
    // and the first run after this change still has to work through every ended plan once.
    if (cleanupExpiredListingsRunning) {
        return res.status(202).json({ ok: true, alreadyRunning: true });
    }
    cleanupExpiredListingsRunning = true;
    res.status(202).json({ ok: true, started: true });
    cleanupExpiredListings({ stripe })
        .then((result) => console.log("cleanup-expired-listings done:", result))
        .catch((err) => console.error("cleanup-expired-listings:", err))
        .finally(() => {
            cleanupExpiredListingsRunning = false;
        });
});

/**
 * POST /api/cron/bill-subscription-now
 * Test keys only: creates, finalizes, and pays a subscription invoice so Stripe sends invoice.paid (or call processSubscriptionInvoicePaid after pay).
 * Header: x-cron-secret: process.env.CRON_SECRET
 * Body: { subscriptionId: string }
 */
app.post("/api/cron/bill-subscription-now", async (req, res) => {
    const expected = process.env.CRON_SECRET;
    if (!expected || req.headers["x-cron-secret"] !== expected) {
        return res.status(401).json({ error: "Unauthorized" });
    }
    if (!STRIPE_SECRET_KEY?.startsWith("sk_test_")) {
        return res.status(403).json({ error: "Only allowed with Stripe test secret key (sk_test_)." });
    }
    const subscriptionId = toStripeSubscriptionId(req.body?.subscriptionId);
    if (!subscriptionId) {
        return res.status(400).json({ error: "subscriptionId is required." });
    }
    try {
        const sub = await stripe.subscriptions.retrieve(subscriptionId);
        const customerId = typeof sub.customer === "string" ? sub.customer : sub.customer?.id;
        if (!customerId) {
            return res.status(400).json({ error: "Subscription has no customer id." });
        }

        let invoice = await stripe.invoices.create({
            customer: customerId,
            subscription: subscriptionId,
            auto_advance: true,
        });

        if (invoice.status === "draft") {
            invoice = await stripe.invoices.finalizeInvoice(invoice.id);
        }
        if (invoice.status === "open") {
            invoice = await stripe.invoices.pay(invoice.id);
        }

        const retrieved = await stripe.invoices.retrieve(invoice.id);
        await processSubscriptionInvoicePaid(retrieved);

        return res.json({
            ok: true,
            invoiceId: retrieved.id,
            status: retrieved.status,
            note: "If your server also receives invoice.paid via webhook, processing is idempotent (same invoiceId).",
        });
    } catch (err) {
        console.error("bill-subscription-now:", err);
        return res.status(500).json({
            error: err.message || "Billing failed",
            hint: "If Stripe reports nothing to invoice, attach a Test Clock to the customer and advance time, or wait for the natural renewal.",
        });
    }
});

/**
 * POST /api/upgrade-subscription
 * Upgrade a subscription to a higher tier plan
 * Body: { subscriptionId, newPlanId, partnerId, listingId, collectionName }
 */
app.post("/api/upgrade-subscription", async (req, res) => {
    try {
        const {
            subscriptionId,
            newPlanId,
            currentPlanId: expectedCurrentPlanId,
            partnerId,
            listingId,
            collectionName,
            partnerEmail,
            successUrl,
            cancelUrl,
            pendingEventStartDate,
            pendingEventEndDate,
        } = req.body;

        const pendingEventDates = buildPendingEventDatesPatch(pendingEventStartDate, pendingEventEndDate);

        console.log(`⬆️ Upgrading subscription: ${subscriptionId} to ${newPlanId}`);

        if (partnerId && listingId && collectionName) {
            const planDoc = await findLivePlanDocForListing(partnerId, listingId, collectionName);
            if (planDoc && isInPaymentGrace(planDoc.data())) {
                return res.status(409).json({ error: PAYMENT_DUE_MESSAGE });
            }
            if (planDoc && isFirestorePlanLockedForChanges(planDoc.data() || {})) {
                return res.status(409).json({
                    error: "This plan is scheduled to end or is no longer active. Editing and upgrades are not available until you repurchase.",
                });
            }
        }

        const newPlan = PLAN_PRICES[newPlanId];
        if (!newPlan) {
            return res.status(400).json({ error: `Unknown plan: ${newPlanId}` });
        }
        if (isEventOrJobPlanId(newPlanId) && (newPlan.interval === "year" || newPlan.amount >= 400000)) {
            console.warn(`Correcting event/job upgrade plan ${newPlanId} away from yearly amount ${newPlan.amount}`);
            const monthlyFallback = {
                basic_event: 50000,
                standard_event: 85000,
                premium_event: 125000,
                premium_plus_event: 145000,
                standard_job: 40000,
                premium_job: 80000,
                premium_plus_job: 100000,
            };
            newPlan.amount = monthlyFallback[newPlanId] || Math.round(newPlan.amount / 12);
            newPlan.interval = "month";
            newPlan.name = String(newPlan.name || newPlanId).replace(/\s*\(Annual\)\s*/i, "").trim() || newPlanId;
            PLAN_PRICES[newPlanId] = { ...newPlan };
        }

        let effectiveSubscriptionId = toStripeSubscriptionId(subscriptionId);
        let firestorePlanDoc = null;
        if (partnerId && listingId && collectionName) {
            firestorePlanDoc = await findLivePlanDocForListing(partnerId, listingId, collectionName);
            let planSubFromDoc = toStripeSubscriptionId(firestorePlanDoc?.data()?.stripeSubscriptionId);
            if (planSubFromDoc && (await isKnownSpotlightAddonSubscriptionId(planSubFromDoc, null, partnerId))) {
                console.warn("   planCollection points at a spotlight subscription; will resolve the real plan sub.", {
                    planDocId: firestorePlanDoc?.id,
                    badSubscriptionId: planSubFromDoc,
                });
                planSubFromDoc = null;
            }
            if (planSubFromDoc) {
                // Prefer the planCollection subscription over any spotlight add-on id the client may send.
                if (
                    !effectiveSubscriptionId ||
                    effectiveSubscriptionId === planSubFromDoc ||
                    (await isKnownSpotlightAddonSubscriptionId(effectiveSubscriptionId, null, partnerId))
                ) {
                    if (effectiveSubscriptionId && effectiveSubscriptionId !== planSubFromDoc) {
                        console.log("   Using planCollection subscription instead of requested/spotlight id:", {
                            requestedSubscriptionId: effectiveSubscriptionId,
                            planCollectionSubscriptionId: planSubFromDoc,
                        });
                    }
                    effectiveSubscriptionId = planSubFromDoc;
                }
            } else if (effectiveSubscriptionId && (await isKnownSpotlightAddonSubscriptionId(effectiveSubscriptionId, null, partnerId))) {
                effectiveSubscriptionId = null;
            }
        }
        if (!effectiveSubscriptionId && partnerId) {
            const partnerPlanQuery = db.collection("partnersCollection").doc(partnerId).collection("planCollection");
            if (listingId) {
                const listingPlanSnap = await partnerPlanQuery
                    .where("listingId", "==", listingId)
                    .where("active", "==", true)
                    .limit(5)
                    .get();
                for (const planDoc of listingPlanSnap.docs) {
                    const candidate = toStripeSubscriptionId(planDoc.data()?.stripeSubscriptionId);
                    if (candidate && !(await isKnownSpotlightAddonSubscriptionId(candidate, null, partnerId))) {
                        effectiveSubscriptionId = candidate;
                        firestorePlanDoc = firestorePlanDoc || planDoc;
                        break;
                    }
                }
            }
            if (!effectiveSubscriptionId && !listingId) {
                const anyActivePlanSnap = await partnerPlanQuery
                    .where("active", "==", true)
                    .limit(10)
                    .get();
                for (const planDoc of anyActivePlanSnap.docs) {
                    const candidate = toStripeSubscriptionId(planDoc.data()?.stripeSubscriptionId);
                    if (candidate && !(await isKnownSpotlightAddonSubscriptionId(candidate, null, partnerId))) {
                        effectiveSubscriptionId = candidate;
                        firestorePlanDoc = firestorePlanDoc || planDoc;
                        break;
                    }
                }
            }
            // Last resort: find a live Stripe plan subscription for this listing via partner customer.
            if (!effectiveSubscriptionId) {
                const partnerSnap = await db.collection("partnersCollection").doc(partnerId).get();
                const customerId = toStripeCustomerId(partnerSnap.data()?.stripeCustomerId);
                const expectedFamily = planCatalogFamily(expectedCurrentPlanId) || planCatalogFamily(newPlanId);
                if (customerId) {
                    const allCustomerSubscriptions = await stripe.subscriptions.list({
                        customer: customerId,
                        status: "all",
                        limit: 100,
                    });
                    const liveStatuses = new Set(["active", "trialing", "past_due", "unpaid"]);
                    const match = (allCustomerSubscriptions.data || []).find((sub) => {
                        if (!liveStatuses.has(sub.status)) return false;
                        if (isSpotlightAddonSubscription(sub)) return false;
                        const metaPlanId = sub.metadata?.planId || "";
                        if (!metaPlanId || !PLAN_PRICES[metaPlanId]) return false;
                        if (expectedFamily && planCatalogFamily(metaPlanId) !== expectedFamily) return false;
                        if (listingId) {
                            const metaListingId = sub.metadata?.listingId || "";
                            if (metaListingId && metaListingId !== listingId) return false;
                        }
                        if (expectedCurrentPlanId && metaPlanId !== expectedCurrentPlanId) {
                            // Still allow if family matches and listing matches.
                            if (!listingId || (sub.metadata?.listingId || "") !== listingId) return false;
                        }
                        return Boolean(sub.items?.data?.[0]?.price?.recurring?.interval);
                    });
                    if (match) {
                        effectiveSubscriptionId = match.id;
                        console.log("   Recovered plan subscription from Stripe customer list:", match.id);
                    }
                }
            }
        }

        if (!effectiveSubscriptionId) {
            return res.status(400).json({
                error:
                    "Could not find an existing subscription to upgrade for this listing. Refresh the dashboard and try again, or contact support if this persists.",
            });
        }

        if (await isKnownSpotlightAddonSubscriptionId(effectiveSubscriptionId, null, partnerId)) {
            return res.status(400).json({
                error:
                    "This upgrade targeted a feature add-on subscription instead of the listing plan. Refresh the dashboard and try again.",
            });
        }

        {
            let subscription = await stripe.subscriptions.retrieve(effectiveSubscriptionId);
            const customerIdForLookup = typeof subscription.customer === "string" ? subscription.customer : null;
            const expectedCurrentPlan = PLAN_PRICES[expectedCurrentPlanId] || null;
            const expectedFamily = planCatalogFamily(expectedCurrentPlanId) || planCatalogFamily(newPlanId);

            if (customerIdForLookup) {
                const allCustomerSubscriptions = await stripe.subscriptions.list({
                    customer: customerIdForLookup,
                    status: "all",
                    limit: 100,
                });

                const liveStatuses = new Set(["active", "trialing", "past_due", "unpaid"]);
                const list = (allCustomerSubscriptions.data || []).filter(
                    (sub) => !isSpotlightAddonSubscription(sub),
                );
                const hasExpectedListingContext = Boolean(listingId);
                const collectionMatchRequired = Boolean(collectionName);

                const byPlanMetadata = list.find((sub) => {
                    if (!liveStatuses.has(sub.status)) return false;
                    const metaPlanId = sub.metadata?.planId || "";
                    if (!metaPlanId || !PLAN_PRICES[metaPlanId]) return false;
                    if (expectedCurrentPlanId && metaPlanId !== expectedCurrentPlanId) return false;
                    if (hasExpectedListingContext) {
                        const metaListingId = sub.metadata?.listingId || "";
                        if (metaListingId && metaListingId !== listingId) return false;
                    }
                    return Boolean(sub.items?.data?.[0]?.price?.recurring?.interval);
                });

                const byListingPlan = hasExpectedListingContext
                    ? list.find((sub) => {
                        if (!liveStatuses.has(sub.status)) return false;
                        if (!sub.metadata?.planId) return false;
                        const metaListingId = sub.metadata?.listingId || "";
                        const metaCollection = sub.metadata?.collectionName || "";
                        if (metaListingId !== listingId) return false;
                        if (collectionMatchRequired && metaCollection && metaCollection !== collectionName) return false;
                        if (expectedFamily && planCatalogFamily(sub.metadata.planId) !== expectedFamily) return false;
                        return Boolean(sub.items?.data?.[0]?.price?.recurring?.interval);
                    })
                    : null;

                const byExpectedPlan = expectedCurrentPlan
                    ? list.find((sub) => {
                        if (!liveStatuses.has(sub.status)) return false;
                        // Require plan metadata so a same-priced spotlight never wins.
                        if (!sub.metadata?.planId) return false;
                        if (expectedFamily && planCatalogFamily(sub.metadata.planId) !== expectedFamily) return false;
                        const item = sub.items?.data?.[0];
                        const amt = item?.price?.unit_amount ?? null;
                        return amt === expectedCurrentPlan.amount &&
                            stripeRecurringMatchesCatalog(
                                item?.price?.recurring,
                                expectedCurrentPlan.interval,
                            );
                    })
                    : null;

                const resolvedSubscription =
                    byPlanMetadata || byListingPlan || byExpectedPlan || subscription;
                if (resolvedSubscription.id !== subscription.id) {
                    console.log("   Resolved upgrade subscription mismatch:", {
                        requestedSubscriptionId: effectiveSubscriptionId,
                        resolvedSubscriptionId: resolvedSubscription.id,
                        strategy: byPlanMetadata
                            ? "plan-metadata"
                            : byListingPlan
                                ? "listing-plan-metadata"
                                : "expected-current-plan",
                    });
                }
                if (await isKnownSpotlightAddonSubscriptionId(resolvedSubscription.id, resolvedSubscription, partnerId)) {
                    return res.status(400).json({
                        error:
                            "Could not resolve the listing plan subscription for upgrade (feature add-on matched instead). Refresh and try again.",
                    });
                }
                subscription = resolvedSubscription;
                effectiveSubscriptionId = resolvedSubscription.id;
            }

            const subscriptionItem = subscription.items?.data?.[0];
            if (!subscriptionItem) {
                return res.status(400).json({ error: "Unable to locate active subscription item for upgrade." });
            }

            const collectionFamily = familyFromCollectionName(collectionName);
            const newPlanFamily = planCatalogFamily(newPlanId);
            if (collectionFamily && newPlanFamily && collectionFamily !== newPlanFamily) {
                return res.status(400).json({
                    error:
                        "That upgrade target does not match this listing type. Refresh the dashboard and try again.",
                });
            }

            const currentAmount = subscriptionItem.price?.unit_amount || 0;
            const currentInterval = subscriptionItem.price?.recurring?.interval || null;
            const stripeMetaPlanId =
                subscription.metadata?.planId && PLAN_PRICES[subscription.metadata.planId]
                    ? subscription.metadata.planId
                    : null;
            let firestorePlanId = firestorePlanDoc?.data()?.planId || expectedCurrentPlanId || null;

            // Heal listings that were previously flipped to the wrong catalog family (e.g. business → job).
            if (
                firestorePlanDoc &&
                collectionFamily &&
                firestorePlanId &&
                planCatalogFamily(firestorePlanId) &&
                planCatalogFamily(firestorePlanId) !== collectionFamily
            ) {
                const healedId =
                    (stripeMetaPlanId && planCatalogFamily(stripeMetaPlanId) === collectionFamily
                        ? stripeMetaPlanId
                        : null) ||
                    (expectedCurrentPlanId &&
                    planCatalogFamily(expectedCurrentPlanId) === collectionFamily
                        ? expectedCurrentPlanId
                        : null) ||
                    inferCurrentPlanIdFromSubscription(subscription, subscriptionItem, {
                        preferredPlanId:
                            (stripeMetaPlanId && planCatalogFamily(stripeMetaPlanId) === collectionFamily
                                ? stripeMetaPlanId
                                : null) ||
                            (newPlanFamily === collectionFamily ? newPlanId : null) ||
                            null,
                    });
                if (healedId && planCatalogFamily(healedId) === collectionFamily) {
                    console.warn("   Healing cross-family planId on planCollection/listing:", {
                        from: firestorePlanId,
                        to: healedId,
                        collectionName,
                        subscriptionId: subscription.id,
                    });
                    await firestorePlanDoc.ref.set(
                        {
                            planId: healedId,
                            planName: healedId.replace(/_/g, " "),
                            stripeSubscriptionId: subscription.id,
                            updatedAt: new Date(),
                        },
                        { merge: true },
                    );
                    const listingRefForHeal = await resolveListingDocRef(partnerId, collectionName, listingId);
                    if (listingRefForHeal) {
                        await listingRefForHeal.set(
                            {
                                selectedPlan: healedId,
                                stripeSubscriptionId: subscription.id,
                                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                            },
                            { merge: true },
                        );
                    }
                    firestorePlanId = healedId;
                } else {
                    return res.status(400).json({
                        error:
                            "This listing’s saved plan type looks corrupted (business/consulting vs job/event). Refresh and try again, or contact support.",
                    });
                }
            }

            // Keep planCollection pointed at the real plan subscription (not a spotlight add-on).
            if (
                firestorePlanDoc &&
                toStripeSubscriptionId(firestorePlanDoc.data()?.stripeSubscriptionId) !== subscription.id
            ) {
                await firestorePlanDoc.ref.set(
                    {
                        stripeSubscriptionId: subscription.id,
                        stripeCustomerId: subscription.customer || null,
                        updatedAt: new Date(),
                    },
                    { merge: true },
                );
            }

            let currentPlanId = inferCurrentPlanIdFromSubscription(subscription, subscriptionItem, {
                preferredPlanId: firestorePlanId || expectedCurrentPlanId || newPlanId,
            });

            // Trust the live Firestore/client plan id when Stripe amount inference is ambiguous or wrong-family.
            if (
                firestorePlanId &&
                PLAN_PRICES[firestorePlanId] &&
                planCatalogFamily(firestorePlanId) === (planCatalogFamily(newPlanId) || planCatalogFamily(firestorePlanId))
            ) {
                if (
                    !currentPlanId ||
                    planCatalogFamily(currentPlanId) !== planCatalogFamily(firestorePlanId)
                ) {
                    console.log("   Preferring Firestore/client current plan id over Stripe inference:", {
                        inferred: currentPlanId,
                        firestorePlanId,
                    });
                    currentPlanId = firestorePlanId;
                }
            }

            if (
                collectionFamily &&
                currentPlanId &&
                planCatalogFamily(currentPlanId) &&
                planCatalogFamily(currentPlanId) !== collectionFamily
            ) {
                return res.status(400).json({
                    error:
                        "Could not match this listing to the correct plan subscription. Refresh the dashboard and try again.",
                });
            }

            console.log("   Upgrade validation input:", {
                effectiveSubscriptionId,
                expectedCurrentPlanId: expectedCurrentPlanId || null,
                currentPlanId,
                currentAmount,
                currentInterval,
                newPlanId,
                newPlanInterval: newPlan.interval || null,
            });

            if (!currentPlanId) {
                return res.status(400).json({
                    error:
                        "Could not determine your current plan from Stripe. Please contact support or complete the upgrade after your subscription metadata is updated.",
                });
            }

            // Only sync Firestore when Stripe metadata explicitly confirms a same-family plan id change.
            // Never rewrite from amount-only inference — that previously flipped business plans to job plans.
            if (
                partnerId &&
                listingId &&
                collectionName &&
                expectedCurrentPlanId &&
                stripeMetaPlanId &&
                stripeMetaPlanId === currentPlanId &&
                expectedCurrentPlanId !== currentPlanId &&
                planCatalogFamily(expectedCurrentPlanId) === planCatalogFamily(currentPlanId)
            ) {
                const listingRef = await resolveListingDocRef(partnerId, collectionName, listingId);
                if (listingRef) {
                    await listingRef.set({
                        selectedPlan: currentPlanId,
                        stripeSubscriptionId: subscription.id,
                        stripeCustomerId: subscription.customer || null,
                        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                    }, { merge: true });
                }

                const planCollectionRef = db.collection("partnersCollection").doc(partnerId).collection("planCollection");
                let planByListingSnap = await planCollectionRef
                    .where("listingId", "==", listingId)
                    .where("collectionName", "==", collectionName)
                    .limit(5)
                    .get();
                if (planByListingSnap.empty) {
                    planByListingSnap = await planCollectionRef
                        .where("listingId", "==", listingId)
                        .limit(8)
                        .get();
                }
                const mismatchedPlanDoc = planByListingSnap.docs.find((doc) => {
                    const d = doc.data() || {};
                    return toStripeSubscriptionId(d.stripeSubscriptionId) === effectiveSubscriptionId || d.planId === expectedCurrentPlanId;
                }) || planByListingSnap.docs[0];
                if (mismatchedPlanDoc) {
                    await mismatchedPlanDoc.ref.set({
                        planId: currentPlanId,
                        planName: currentPlanId.replace(/_/g, " "),
                        stripeSubscriptionId: subscription.id,
                        stripeCustomerId: subscription.customer || null,
                        billingPeriodEnd: subscription.current_period_end
                            ? new Date(subscription.current_period_end * 1000)
                            : admin.firestore.FieldValue.delete(),
                        updatedAt: new Date(),
                    }, { merge: true });
                }
            } else if (
                expectedCurrentPlanId &&
                currentPlanId &&
                planCatalogFamily(expectedCurrentPlanId) &&
                planCatalogFamily(currentPlanId) &&
                planCatalogFamily(expectedCurrentPlanId) !== planCatalogFamily(currentPlanId)
            ) {
                console.warn("   Refusing cross-family plan id rewrite during upgrade:", {
                    expectedCurrentPlanId,
                    currentPlanId,
                });
                return res.status(400).json({
                    error:
                        "Could not match this listing to the correct plan subscription (a feature add-on may have been selected). Refresh the dashboard and try again.",
                });
            }

            if (currentPlanId === newPlanId) {
                return res.status(409).json({
                    error: `This listing is already on ${newPlanId.replace(/_/g, " ")}. Refresh the dashboard.`,
                    alreadyOnPlan: true,
                    subscriptionId: effectiveSubscriptionId,
                });
            }

            if (!isAllowedSubscriptionUpgrade({
                currentPlanId,
                newPlanId,
                currentAmount: PLAN_PRICES[currentPlanId]?.amount ?? currentAmount,
                currentInterval: PLAN_PRICES[currentPlanId]?.interval ?? currentInterval,
            })) {
                return res.status(400).json({
                    error:
                        "That plan change is not allowed. Choose a higher tier on the same billing cycle, or an annual plan at the same tier or higher.",
                });
            }

            // Use catalog amounts for proration when Stripe item amount is a spotlight / mismatched price.
            const catalogCurrentAmount = PLAN_PRICES[currentPlanId]?.amount ?? currentAmount;
            const catalogCurrentInterval = PLAN_PRICES[currentPlanId]?.interval ?? currentInterval;
            const prorationCurrentAmount =
                currentAmount === catalogCurrentAmount ? currentAmount : catalogCurrentAmount;
            const periodStart = subscription.current_period_start || Math.floor(Date.now() / 1000);
            const periodEnd = subscription.current_period_end || periodStart;
            const now = Math.floor(Date.now() / 1000);
            const totalSeconds = Math.max(periodEnd - periodStart, 1);
            const remainingSeconds = Math.max(periodEnd - now, 0);
            const remainingRatio = Math.min(Math.max(remainingSeconds / totalSeconds, 0), 1);

            const newInterval = newPlan.interval;
            const normalizedCurrentIv = catalogCurrentInterval || currentInterval || null;
            const normalizedNewIv = newInterval || null;
            const alignedBillingIntervals = normalizedCurrentIv === normalizedNewIv;

            let proratedDiffAmount;
            if (alignedBillingIntervals) {
                const planDiffAmount = newPlan.amount - prorationCurrentAmount;
                if (planDiffAmount <= 0) {
                    return res.status(400).json({ error: "Selected plan is not higher than the current plan." });
                }
                proratedDiffAmount = Math.max(Math.round(planDiffAmount * remainingRatio), 0);
            } else {
                // e.g. monthly → annual: credit unused monthly prepayment, charge annual slice for the same wall time.
                const creditCents = Math.round(prorationCurrentAmount * remainingRatio);
                if (normalizedCurrentIv === "month" && normalizedNewIv === "year") {
                    // For monthly -> annual upgrades, charge annual price now minus unused monthly credit.
                    // This avoids accidental $0 upgrades caused by prorating annual cost to only the remaining month.
                    proratedDiffAmount = Math.max(0, newPlan.amount - creditCents);
                } else {
                    const newCentsForRemainder =
                        newInterval === "year"
                            ? Math.round((remainingSeconds / SECONDS_PER_YEAR) * newPlan.amount)
                            : Math.round((remainingSeconds / totalSeconds) * newPlan.amount);
                    proratedDiffAmount = Math.max(0, newCentsForRemainder - creditCents);
                }
            }

            const newPrice = await stripe.prices.create(taxedPrice({
                currency: "usd",
                unit_amount: newPlan.amount,
                recurring: newPlan.interval ? getStripeSubscriptionRecurring(newPlan.interval) : undefined,
                product_data: {
                    name: `Pharma Socii — ${newPlan.name}`,
                },
            }));

            const currentTierRank = resolveTierRank({
                planId: currentPlanId,
                amount: prorationCurrentAmount,
                interval: catalogCurrentInterval,
            });
            const newTierRank = resolveTierRank({
                planId: newPlanId,
                amount: newPlan.amount,
                interval: newPlan.interval,
            });
            const isPaidTierUpgrade = newTierRank > currentTierRank && newPlan.amount > prorationCurrentAmount;

            // Avoid silent $0 upgrades when moving to a higher tier — always collect via Checkout when owed.
            if (proratedDiffAmount <= 0 && isPaidTierUpgrade) {
                const fullDiff = newPlan.amount - prorationCurrentAmount;
                proratedDiffAmount = Math.max(
                    50,
                    Math.round(fullDiff * Math.max(remainingRatio, 0.05))
                );
                console.log("   Applied minimum prorated upgrade charge:", {
                    proratedDiffAmount,
                    fullDiff,
                    remainingRatio,
                });
            }

            if (proratedDiffAmount <= 0) {
                const updatedSubscription = await stripe.subscriptions.update(effectiveSubscriptionId, {
                    items: [{ id: subscriptionItem.id, price: newPrice.id }],
                    proration_behavior: "none",
                    metadata: {
                        partnerId: partnerId || "",
                        planId: newPlanId,
                        listingId: listingId || "",
                        collectionName: collectionName || "",
                    },
                });

                let inlineListingRef = null;
                if (listingId && collectionName && partnerId) {
                    inlineListingRef = await resolveListingDocRef(partnerId, collectionName, listingId);
                    if (inlineListingRef) {
                        const inlineListingSnap = await inlineListingRef.get();
                        const inlineListingData = inlineListingSnap.exists ? inlineListingSnap.data() || {} : {};
                        const inlineEventDates = await resolveEventDatesAfterPlanUpgrade({
                            metadata: {
                                pendingEventStartDate: pendingEventDates?.startDate,
                                pendingEventEndDate: pendingEventDates?.endDate,
                            },
                            listingRef: inlineListingRef,
                            newPlanId,
                        });
                        const inlineAccessThrough = updatedSubscription.current_period_end
                            ? new Date(updatedSubscription.current_period_end * 1000)
                            : null;
                        const inlineListingPatch = {
                            selectedPlan: newPlanId,
                            stripeSubscriptionId: updatedSubscription.id,
                            stripeCustomerId: updatedSubscription.customer || null,
                            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                            pendingUpgradeEventDates: admin.firestore.FieldValue.delete(),
                            ...(inlineEventDates || {}),
                        };
                        const inlinePartnerRef = db.collection("partnersCollection").doc(partnerId);
                        const spotlightPatch = await applyListingSpotlightAfterPlanUpgrade({
                            listingRef: inlineListingRef,
                            listingData: inlineListingData,
                            partnerRef: inlinePartnerRef,
                            listingId,
                            collectionName,
                            newPlanId,
                            sessionId: "",
                            accessThrough: inlineAccessThrough,
                        });
                        Object.assign(inlineListingPatch, spotlightPatch);
                        if (partnerId && listingId && collectionName) {
                            await applyListingPatchEverywhere(
                                partnerId,
                                collectionName,
                                listingId,
                                inlineListingPatch
                            );
                        } else {
                            await inlineListingRef.set(inlineListingPatch, { merge: true });
                        }
                    }
                }

                if (partnerId) {
                    const planCollectionRef = db.collection("partnersCollection").doc(partnerId).collection("planCollection");
                    let targetPlanDoc = null;

                    if (listingId) {
                        let byListingQuery = planCollectionRef.where("listingId", "==", listingId);
                        if (collectionName) {
                            byListingQuery = byListingQuery.where("collectionName", "==", collectionName);
                        }
                        const byListingSnap = await byListingQuery.limit(5).get();
                        targetPlanDoc = byListingSnap.docs.find((doc) => {
                            const d = doc.data() || {};
                            return toStripeSubscriptionId(d.stripeSubscriptionId) === effectiveSubscriptionId;
                        }) || byListingSnap.docs[0] || null;
                    }

                    if (!targetPlanDoc) {
                        const bySubSnap = await planCollectionRef
                            .where("stripeSubscriptionId", "==", effectiveSubscriptionId)
                            .limit(3)
                            .get();
                        targetPlanDoc = bySubSnap.docs[0] || null;
                    }

                    if (targetPlanDoc) {
                        await targetPlanDoc.ref.set({
                            planId: newPlanId,
                            planName: newPlanId.replace(/_/g, " "),
                            billingPeriodStart: updatedSubscription.current_period_start
                                ? new Date(updatedSubscription.current_period_start * 1000)
                                : admin.firestore.FieldValue.delete(),
                            billingPeriodEnd: updatedSubscription.current_period_end
                                ? new Date(updatedSubscription.current_period_end * 1000)
                                : admin.firestore.FieldValue.delete(),
                            upgradedAt: new Date(),
                            stripeSubscriptionId: updatedSubscription.id,
                            stripeCustomerId: updatedSubscription.customer || null,
                            cancelAtPeriodEnd: false,
                            cancelAt: admin.firestore.FieldValue.delete(),
                        }, { merge: true });
                    }

                    await logAudit({
                        partnerId,
                        action: "PLAN_UPGRADED",
                        details: `Plan upgraded to ${newPlanId.replace(/_/g, " ")} with no prorated payment required.`,
                        category: "billing",
                        performedBy: "partner",
                        metadata: {
                            subscriptionId: updatedSubscription.id,
                            planId: newPlanId,
                            fromPlanId: currentPlanId || null,
                            listingId: listingId || null,
                            collectionName: collectionName || null,
                            group: req.body.group || (targetPlanDoc ? targetPlanDoc.data()?.group : null) || null,
                            noProrationCharge: true,
                            paymentStatus: "Complete",
                        },
                    });

                    const inlineTxn = await recordPlanUpgradeWithoutCheckoutIfMissing({
                        partnerId,
                        newPlanId,
                        listingId: listingId || null,
                        collectionName: collectionName || null,
                        group: req.body.group || (targetPlanDoc ? targetPlanDoc.data()?.group : null) || null,
                        amount: 0,
                        stripeSubscriptionId: updatedSubscription.id,
                        subscriptionPeriodEndSec: updatedSubscription.current_period_end || 0,
                    });
                    if (inlineTxn.created) {
                        console.log("   ✓ Transaction recorded for plan upgrade (no Checkout session)");
                    } else {
                        console.log(`   ℹ Inline upgrade transaction: ${inlineTxn.reason}`);
                    }
                }

                return res.json({
                    success: true,
                    noCheckoutRequired: true,
                    subscriptionId: updatedSubscription.id,
                    proratedAmount: 0,
                    message: "Upgrade applied with no prorated charge remaining in this billing cycle.",
                });
            }

            const stripeCustomerId =
                typeof subscription.customer === "string"
                    ? subscription.customer
                    : null;

            if (pendingEventDates && listingId && collectionName && partnerId) {
                const checkoutListingRef = await resolveListingDocRef(partnerId, collectionName, listingId);
                if (checkoutListingRef) {
                    await persistPendingUpgradeEventDatesOnListing(
                        checkoutListingRef,
                        newPlanId,
                        pendingEventDates
                    );
                }
            }

            const session = await createCheckoutSession(stripe, {
                mode: "payment",
                line_items: [
                    {
                        price_data: {
                            currency: "usd",
                            product_data: {
                                name: `Pharma Socii — ${newPlan.name} Upgrade (Prorated)`,
                                description: "Prorated charge for upgrading your active subscription",
                            },
                            unit_amount: proratedDiffAmount,
                        },
                        quantity: 1,
                    },
                ],
                success_url: successUrl || "https://orange-bear-967180.hostingersite.com/partner/dashboard?upgrade=success&session_id={CHECKOUT_SESSION_ID}",
                cancel_url: cancelUrl || "https://orange-bear-967180.hostingersite.com/partner/dashboard?upgrade=cancelled",
                ...(stripeCustomerId
                    ? { customer: stripeCustomerId }
                    : (partnerEmail ? { customer_email: partnerEmail } : {})),
                client_reference_id: partnerId,
                metadata: {
                    partnerId: partnerId || "",
                    upgradeFlow: "true",
                    subscriptionId: effectiveSubscriptionId,
                    subscriptionItemId: subscriptionItem.id,
                    newPriceId: newPrice.id,
                    newPlanId,
                    fromPlanId: currentPlanId || "",
                    listingId: listingId || "",
                    collectionName: collectionName || "",
                    planId: newPlanId,
                    group: req.body.group || "",
                    ...(pendingEventDates
                        ? {
                            pendingEventStartDate: pendingEventDates.startDate,
                            pendingEventEndDate: pendingEventDates.endDate,
                        }
                        : {}),
                },
            });

            console.log(`   ✓ Upgrade checkout session created: ${session.id} (prorated ${proratedDiffAmount} cents)`);
            return res.json({
                success: true,
                url: session.url,
                sessionId: session.id,
                proratedAmount: proratedDiffAmount / 100,
            });
        }

    } catch (err) {
        console.error("❌ Upgrade subscription error:", err.message);
        res.status(500).json({ error: err.message });
    }
});

/**
 * POST /api/cancel-plan
 * Cancel spotlight add-on only, or cancel the plan subscription.
 * Cancelling the plan also schedules any linked spotlight to end on the plan end date
 * (even if the spotlight was paid through a later date).
 * Body: { partnerId, planDocId, cancelScope }
 * cancelScope: "feature" | "plan" (plan_and_feature accepted as alias of plan for older clients)
 */
app.post("/api/cancel-plan", async (req, res) => {
    try {
        const { partnerId, planDocId, cancelScope = "plan" } = req.body;

        if (!partnerId || !planDocId) {
            return res.status(400).json({ error: "partnerId and planDocId are required." });
        }
        if (!["feature", "plan", "plan_and_feature"].includes(cancelScope)) {
            return res.status(400).json({ error: "cancelScope must be feature or plan." });
        }

        const partnerRef = db.collection("partnersCollection").doc(partnerId);
        const planRef = partnerRef.collection("planCollection").doc(planDocId);
        const planSnap = await planRef.get();
        if (!planSnap.exists) {
            return res.status(404).json({ error: "Plan not found." });
        }

        const cancelFeatureOnly = cancelScope === "feature";
        const cancelPlan = cancelScope === "plan" || cancelScope === "plan_and_feature";

        const plan = planSnap.data() || {};
        if (cancelPlan && plan.cancelAtPeriodEnd) {
            return res.status(409).json({ error: "This plan is already scheduled to cancel at period end." });
        }
        let cancelledPlan = false;
        let cancelledFeature = false;
        let stripeCancelAt = null;
        let linkedFeatureId = null;

        const resolveAccessEndDate = async () => {
            let end = toDateValue(plan.billingPeriodEnd) || toDateValue(plan.cancelAt);
            if (!end && plan.stripeSubscriptionId) {
                try {
                    const planSubId = toStripeSubscriptionId(plan.stripeSubscriptionId);
                    if (!planSubId) {
                        return end;
                    }
                    const sub = await stripe.subscriptions.retrieve(planSubId);
                    if (sub?.current_period_end) {
                        end = new Date(sub.current_period_end * 1000);
                    }
                } catch (e) {
                    console.warn("   ⚠ Could not read Stripe subscription for access end:", e.message);
                }
            }
            if (!end) {
                end = addDays(new Date(), 30);
            }
            return end;
        };

        // Standalone spotlight: schedule removal at billing-period end; do not strip visibility immediately.
        if (cancelFeatureOnly) {
            if (isEventOrJobPlanId(plan.planId) || isEventOrJobCollection(plan.collectionName)) {
                return res.status(400).json({
                    error: "Event and job features are included in the plan and cannot be cancelled separately.",
                });
            }
            if (!plan.listingId || !plan.collectionName) {
                return res.status(400).json({ error: "Feature cancellation requires a listing-backed plan." });
            }
            const listingRef = await resolveListingDocRef(partnerId, plan.collectionName, plan.listingId);
            if (!listingRef) {
                return res.status(400).json({ error: "Unable to resolve listing for feature cancellation." });
            }
            const listingSnap = await listingRef.get();
            if (!listingSnap.exists) {
                return res.status(404).json({ error: "Listing not found for feature cancellation." });
            }
            const listingData = listingSnap.data() || {};
            if (isSpotlightCancelPending(listingData)) {
                return res.status(409).json({
                    error: "Feature add-on cancellation is already scheduled for this listing.",
                });
            }

            const spotlightCtx = await resolveStandaloneSpotlightForCancel(
                partnerRef,
                plan.listingId,
                plan.collectionName,
                listingData,
            );
            linkedFeatureId = spotlightCtx.linkedFeatureId;
            if (!linkedFeatureId || !spotlightCtx.hasPaidStandalone) {
                return res.status(400).json({
                    error: "No active standalone feature add-on found for this listing.",
                });
            }

            const planSubId = toStripeSubscriptionId(plan.stripeSubscriptionId);
            const listingPlanSubId = toStripeSubscriptionId(listingData.stripeSubscriptionId);
            const distinctFeatureSubId = await resolveDistinctSpotlightSubscriptionId({
                candidateSubId: spotlightCtx.featureSubId || toStripeSubscriptionId(listingData.featureSpotlightStripeSubscriptionId),
                planSubId,
                listingPlanSubId,
                featureDocs: spotlightCtx.featureDocs,
                stripeCustomerId:
                    toStripeCustomerId(listingData.stripeCustomerId) ||
                    toStripeCustomerId(plan.stripeCustomerId),
            });

            const accessEnd = await resolveSpotlightAddonAccessEndDate(
                {
                    ...listingData,
                    featureSpotlightStripeSubscriptionId:
                        distinctFeatureSubId || listingData.featureSpotlightStripeSubscriptionId,
                },
                plan,
            );

            if (distinctFeatureSubId) {
                try {
                    await stripe.subscriptions.update(distinctFeatureSubId, { cancel_at_period_end: true });
                    if (distinctFeatureSubId !== listingData.featureSpotlightStripeSubscriptionId) {
                        await applyListingPatchEverywhere(partnerId, plan.collectionName, plan.listingId, {
                            featureSpotlightStripeSubscriptionId: distinctFeatureSubId,
                        });
                    }
                } catch (stripeErr) {
                    // Don't mark the feature as cancelled locally if Stripe will keep charging for it.
                    console.error("   ✗ Could not set Stripe spotlight cancel_at_period_end:", stripeErr?.message || stripeErr);
                    return res.status(502).json({
                        error: "We couldn't cancel the feature with our payment provider. Nothing was changed. Please try again or contact support.",
                    });
                }
            } else if (spotlightCtx.featureSubId && (spotlightCtx.featureSubId === planSubId || spotlightCtx.featureSubId === listingPlanSubId)) {
                console.warn(
                    "   ⚠ Refusing to cancel spotlight using the listing plan subscription id; marking feature cancel locally only.",
                );
            }

            const listingPatch = {
                featureSpotlightCancelPending: true,
                featureSpotlightCancelRequestedAt: admin.firestore.FieldValue.serverTimestamp(),
                featureSpotlightCancelScope: "feature",
                featureSpotlightAccessEnd: accessEnd,
                featureSpotlightPaidThrough: accessEnd,
                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            };
            const { updated: listingsUpdated } = await applyListingPatchEverywhere(
                partnerId,
                plan.collectionName,
                plan.listingId,
                listingPatch,
            );
            if (listingsUpdated === 0) {
                return res.status(404).json({ error: "Listing not found for feature cancellation." });
            }

            for (const fDoc of spotlightCtx.featureDocs) {
                await fDoc.ref.set(
                    {
                        cancelPending: true,
                        cancelRequestedAt: new Date(),
                        accessThrough: accessEnd,
                        cancelScope: "feature",
                        active: true,
                    },
                    { merge: true },
                );
            }
            cancelledFeature = true;
        }

        if (cancelPlan) {
            const planStripeSubId = toStripeSubscriptionId(plan.stripeSubscriptionId);
            // The current period was never paid for, so there is nothing to keep until its end.
            if (isInPaymentGrace(plan) && await paymentRecovery.cancelDuringGrace(planStripeSubId)) {
                await planRef.set({ cancelledAt: new Date() }, { merge: true });
                await logAudit({
                    partnerId,
                    action: "PLAN_CANCELLED",
                    details: "Listing plan cancelled while a payment was overdue. It ended immediately.",
                    category: "billing",
                    performedBy: "partner",
                    metadata: { cancelScope, planDocId, subscriptionId: planStripeSubId },
                });
                return res.json({ success: true, cancelledPlan: true, cancelledFeature: false, cancelScope, cancelAt: null, endedNow: true });
            }
            if (planStripeSubId) {
                try {
                    const subscription = await stripe.subscriptions.update(planStripeSubId, {
                        cancel_at_period_end: true,
                    });
                    stripeCancelAt = subscription.current_period_end;
                } catch (stripeErr) {
                    console.warn("   ⚠ Stripe cancel_at_period_end failed:", stripeErr?.message || stripeErr);
                    if (!plan.cancelAtPeriodEnd) {
                        return res.status(502).json({
                            error:
                                stripeErr?.message ||
                                "Could not schedule cancellation in Stripe. Try again or contact support.",
                        });
                    }
                }
            }

            const existingPlanEnd = toDateValue(plan.billingPeriodEnd) || toDateValue(plan.cancelAt);
            const stripeEnd = stripeCancelAt ? new Date(stripeCancelAt * 1000) : null;
            // Cancelling must not move the plan end later. Keep the date already on the plan.
            const planAccessEnd = earlierDate(existingPlanEnd, stripeEnd)
                || existingPlanEnd
                || stripeEnd
                || await resolveAccessEndDate();

            await planRef.set({
                cancelAtPeriodEnd: true,
                cancelledAt: new Date(),
                cancelAt: planAccessEnd,
                ...(stripeCancelAt
                    ? {}
                    : {
                        active: false,
                    }),
            }, { merge: true });

            const spotlightCascade = await scheduleSpotlightEndWithPlanCancel(
                partnerRef,
                partnerId,
                plan,
                planAccessEnd,
            );
            if (spotlightCascade.cancelledFeature || spotlightCascade.alreadyScheduled) {
                cancelledFeature = Boolean(spotlightCascade.cancelledFeature);
                if (spotlightCascade.linkedFeatureId) {
                    linkedFeatureId = spotlightCascade.linkedFeatureId;
                }
                await planRef.set({
                    spotlightEndsWithPlan: true,
                    ...(linkedFeatureId ? { spotlightFeatureId: linkedFeatureId } : {}),
                }, { merge: true });
            }

            // Events/Jobs included spotlight ends with the plan at period end — do not strip early.
            // Business/Consulting standalone spotlights are scheduled above to end with the plan.
            cancelledPlan = true;
        }

        await logAudit({
            partnerId,
            action: cancelScope === "feature" ? "FEATURE_CANCELLED" : "PLAN_CANCELLED",
            details: "N/A",
            category: "billing",
            performedBy: "partner",
            metadata: {
                cancelScope,
                planDocId,
                subscriptionId: plan.stripeSubscriptionId || null,
                planId: plan.planId || null,
                featureId: linkedFeatureId || null,
                listingId: plan.listingId || null,
                collectionName: plan.collectionName || null,
                group: plan.group || inferPlanGroup(plan) || null,
                paymentStatus: "N/A",
            },
        });

        res.json({
            success: true,
            cancelledPlan,
            cancelledFeature,
            cancelScope,
            cancelAt: stripeCancelAt,
        });
    } catch (err) {
        console.error("❌ Cancel plan error:", err.message);
        res.status(500).json({ error: err.message || "Failed to process cancellation." });
    }
});

/**
 * POST /api/cancel-subscription
 * Cancel a Stripe subscription at period end
 * Body: { subscriptionId }
 */
app.post("/api/cancel-subscription", async (req, res) => {
    try {
        const { subscriptionId } = req.body;

        const subId = toStripeSubscriptionId(subscriptionId);
        if (!subId) {
            return res.status(400).json({ error: "subscriptionId is required" });
        }

        console.log(`🚫 Cancelling subscription: ${subId}`);

        // Cancel at period end (not immediately)
        const subscription = await stripe.subscriptions.update(subId, {
            cancel_at_period_end: true
        });

        console.log(`   ✓ Subscription will cancel at: ${new Date(subscription.current_period_end * 1000).toISOString()}`);

        res.json({
            success: true,
            cancelAt: subscription.current_period_end,
            status: subscription.status
        });

    } catch (err) {
        console.error("❌ Cancel subscription error:", err.message);
        res.status(500).json({ error: err.message });
    }
});

/**
 * POST /api/verify-payment
 * Fallback endpoint to verify payment status and update listing if webhook failed
 * Body: { sessionId }
 */
app.post("/api/verify-payment", async (req, res) => {
    try {
        const { sessionId } = req.body;

        if (!sessionId) {
            return res.status(400).json({ error: "sessionId is required" });
        }

        console.log(`🔍 Verifying payment for session: ${sessionId}`);

        // Retrieve the checkout session from Stripe (expand subscription for spotlight add-on writes)
        const session = await stripe.checkout.sessions.retrieve(sessionId, {
            expand: ["subscription"],
        });

        if (!session) {
            return res.status(404).json({ error: "Session not found" });
        }

        console.log(`   Session status: ${session.status}, payment_status: ${session.payment_status}`);

        // Check that Checkout completed and Stripe recorded payment (subscriptions may use no_payment_required in edge cases).
        const checkoutPaid =
            session.status === "complete" &&
            ["paid", "no_payment_required"].includes(session.payment_status);
        if (!checkoutPaid) {
            return res.json({
                success: false,
                message: "Payment not completed",
                status: session.status,
                paymentStatus: session.payment_status
            });
        }

        const { planId, group, listingId, collectionName, featureId } = session.metadata || {};
        const partnerId =
            (session.metadata?.partnerId && String(session.metadata.partnerId).trim()) ||
            (session.client_reference_id && String(session.client_reference_id).trim()) ||
            null;
        const partnerRef = partnerId ? db.collection("partnersCollection").doc(partnerId) : null;

        // Determine the correct collection name
        const resolvedCollectionName = collectionName ||
            (group === "business_offerings" ? "businessOfferingsCollection" :
                group === "consulting" ? "consultingServicesCollection" :
                    group === "events" ? "eventsCollection" :
                        group === "jobs" ? "jobsCollection" : null);

        console.log(`   Metadata: partnerId=${partnerId}, listingId=${listingId}, collection=${resolvedCollectionName}`);

        let updated = false;
        let listingData = null;
        let detailSource = null;

        // Reopening an old payment link must not bring back a listing whose subscription has ended.
        const paidSubscription = typeof session.subscription === "object" ? session.subscription : null;
        if (["canceled", "incomplete_expired"].includes(String(paidSubscription?.status || ""))) {
            return res.json({ success: true, updated: false, ended: true, status: session.status, paymentStatus: session.payment_status });
        }
        await paymentRecovery.closeAfterRepurchase(session);

        if (session.metadata?.jobListingPlanUpgrade === "true") {
            if (!partnerRef || !partnerId) {
                return res.status(400).json({ error: "Missing partner for job plan upgrade verification." });
            }
            const upgradeListingId = session.metadata?.listingId || listingId;
            const upgradeCollectionName = collectionName || resolvedCollectionName;
            const fromPlanId = session.metadata?.fromPlanId || "";
            const toPlanId = session.metadata?.toPlanId || session.metadata?.planId || "";
            if (!upgradeListingId || !upgradeCollectionName || !toPlanId) {
                return res.status(400).json({ error: "Job upgrade verification metadata is incomplete." });
            }
            await finalizeJobListingPlanUpgradeWrites({
                session,
                partnerId,
                partnerRef,
                listingId: upgradeListingId,
                collectionName: upgradeCollectionName,
                fromPlanId,
                toPlanId,
                group: session.metadata?.group || "jobs",
            });
            await notifyPartnerAfterPaidChange({
                partnerId,
                sessionId: session.id,
                kind: "plan",
            });
            return res.json({
                success: true,
                updated: true,
                jobUpgrade: true,
                status: session.status,
                paymentStatus: session.payment_status,
            });
        }

        if (session.metadata?.featureUpgradeFlow === "true") {
            const upgradeFeatureId = session.metadata?.featureId;
            const upgradeListingId = session.metadata?.listingId || listingId;
            const upgradeCollectionName = session.metadata?.collectionName || resolvedCollectionName;
            if (!partnerRef || !partnerId || !upgradeFeatureId || !upgradeListingId || !upgradeCollectionName) {
                return res.status(400).json({ error: "Feature upgrade verification metadata is incomplete." });
            }
            await finalizeFeatureUpgradeAfterPayment({
                session,
                partnerId,
                partnerRef,
                featureId: upgradeFeatureId,
                listingId: upgradeListingId,
                collectionName: upgradeCollectionName,
                group: session.metadata?.group || group || null,
            });
            const existingFeatureUpgradeTxn = await db.collection("transactionsCollection")
                .where("sessionId", "==", session.id)
                .limit(1)
                .get();
            if (existingFeatureUpgradeTxn.empty) {
                let detailSource = null;
                const listingRef = await resolveListingDocRef(partnerId, upgradeCollectionName, upgradeListingId);
                if (listingRef) {
                    const listingSnap = await listingRef.get();
                    if (listingSnap.exists) detailSource = listingSnap.data();
                }
                const previousFeatureId = session.metadata?.previousFeatureId || null;
                await logAudit({
                    partnerId,
                    action: "FEATURE_UPGRADED",
                    details: `Feature upgraded to ${upgradeFeatureId.replace(/_/g, " ")}.`,
                    category: "listing",
                    performedBy: "partner",
                    metadata: {
                        featureId: upgradeFeatureId,
                        previousFeatureId,
                        listingId: upgradeListingId,
                        listingName: detailSource?.eventName || detailSource?.jobTitle || detailSource?.businessName || null,
                        collectionName: upgradeCollectionName,
                        group: session.metadata?.group || group || null,
                        sessionId: session.id,
                        paymentStatus: "Complete",
                        verifyFallback: true,
                    },
                });
                await db.collection("transactionsCollection").add({
                    partnerId,
                    amount: (session.amount_total || 0) / 100,
                    ...checkoutTaxFields(session),
                    currency: session.currency || "usd",
                    status: "succeeded",
                    type: "feature",
                    featureId: upgradeFeatureId,
                    previousFeatureId,
                    isUpgrade: true,
                    description: buildFeatureTransactionDescription({
                        featureId: upgradeFeatureId,
                        previousFeatureId,
                        isUpgrade: true,
                    }),
                    group: session.metadata?.group || group || null,
                    listingId: upgradeListingId,
                    collectionName: upgradeCollectionName,
                    createdAt: admin.firestore.FieldValue.serverTimestamp(),
                    sessionId: session.id,
                    customerEmail: session.customer_details?.email || "",
                    businessName: detailSource?.businessName || detailSource?.eventName || "",
                });
            }
            await notifyPartnerAfterPaidChange({
                partnerId,
                sessionId: session.id,
                kind: "plan",
            });
            return res.json({
                success: true,
                updated: true,
                featureUpgradeProcessed: true,
                status: session.status,
                paymentStatus: session.payment_status,
            });
        }

        const isUpgradeFlow = session.metadata?.upgradeFlow === "true" || Boolean(session.metadata?.newPriceId && session.metadata?.subscriptionId);

        if (isUpgradeFlow) {
            const {
                subscriptionId: upgradeSubscriptionId,
                subscriptionItemId,
                newPriceId,
                newPlanId,
                listingId: upgradeListingId,
                collectionName: upgradeCollectionName,
            } = session.metadata || {};

            const upgradeSubId = toStripeSubscriptionId(upgradeSubscriptionId);
            if (!upgradeSubId || !newPriceId || !newPlanId || !partnerId) {
                return res.status(400).json({ error: "Upgrade verification metadata is incomplete." });
            }

            const currentSubscription = await stripe.subscriptions.retrieve(upgradeSubId);
            const currentItem = currentSubscription.items?.data?.[0];
            const alreadyUpgraded = currentItem?.price?.id === newPriceId;
            const itemIdToUpdate = subscriptionItemId || currentItem?.id;
            if (!alreadyUpgraded && !itemIdToUpdate) {
                return res.status(400).json({ error: "Unable to resolve subscription item for upgrade verification." });
            }
            const upgradedSubscription = alreadyUpgraded
                ? currentSubscription
                : await applyPaidUpgradeToSubscription({
                    subscriptionId: upgradeSubId,
                    subscriptionItemId: itemIdToUpdate,
                    newPriceId,
                    sessionId: session.id,
                    metadata: {
                        partnerId,
                        planId: newPlanId,
                        listingId: upgradeListingId || "",
                        collectionName: upgradeCollectionName || "",
                    },
                });

            if (upgradeListingId && upgradeCollectionName) {
                const listingRef = await resolveListingDocRef(partnerId, upgradeCollectionName, upgradeListingId);
                if (listingRef) {
                    const listingSnap = await listingRef.get();
                    const listingData = listingSnap.exists ? listingSnap.data() || {} : {};
                    const pendingEventDates = await resolveEventDatesAfterPlanUpgrade({
                        metadata: session.metadata,
                        listingRef,
                        newPlanId,
                    });
                    const accessThrough = upgradedSubscription.current_period_end
                        ? new Date(upgradedSubscription.current_period_end * 1000)
                        : null;
                    const listingUpgradePatch = {
                        selectedPlan: newPlanId,
                        stripeSubscriptionId: upgradedSubscription.id,
                        stripeCustomerId: toStripeCustomerId(upgradedSubscription.customer),
                        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                        pendingUpgradeEventDates: admin.firestore.FieldValue.delete(),
                        ...(pendingEventDates || {}),
                    };
                    const spotlightPatch = await applyListingSpotlightAfterPlanUpgrade({
                        listingRef,
                        listingData,
                        partnerRef,
                        listingId: upgradeListingId,
                        collectionName: upgradeCollectionName,
                        newPlanId,
                        sessionId: session.id,
                        accessThrough,
                    });
                    Object.assign(listingUpgradePatch, spotlightPatch);
                    await listingRef.set(listingUpgradePatch, { merge: true });
                    updated = true;
                }
            }

            const planByListingSnap = await db.collection("partnersCollection")
                .doc(partnerId)
                .collection("planCollection")
                .where("listingId", "==", (upgradeListingId || null))
                .limit(3)
                .get();
            const planDocToUpdate = planByListingSnap.docs.find((doc) => {
                const data = doc.data() || {};
                if (data.stripeSubscriptionId) {
                    return toStripeSubscriptionId(data.stripeSubscriptionId) === upgradeSubId;
                }
                return true;
            }) || planByListingSnap.docs[0];
            if (planDocToUpdate) {
                await planDocToUpdate.ref.set({
                    planId: newPlanId,
                    planName: newPlanId.replace(/_/g, " "),
                    billingPeriodStart: upgradedSubscription.current_period_start
                        ? new Date(upgradedSubscription.current_period_start * 1000)
                        : admin.firestore.FieldValue.delete(),
                    billingPeriodEnd: upgradedSubscription.current_period_end
                        ? new Date(upgradedSubscription.current_period_end * 1000)
                        : admin.firestore.FieldValue.delete(),
                    upgradedAt: new Date(),
                    stripeSubscriptionId: upgradedSubscription.id,
                    stripeCustomerId: toStripeCustomerId(upgradedSubscription.customer),
                    cancelAtPeriodEnd: false,
                    cancelAt: admin.firestore.FieldValue.delete(),
                }, { merge: true });
                updated = true;
            }

            const upgradeTxnVerify = await createUpgradeTransactionIfMissing({
                session,
                partnerId,
                newPlanId,
                listingId: upgradeListingId,
                collectionName: upgradeCollectionName,
                group,
            });
            if (upgradeTxnVerify.created) {
                await logAudit({
                    partnerId,
                    action: "PLAN_UPGRADED",
                    details: `Plan upgraded to ${newPlanId.replace(/_/g, " ")}.`,
                    category: "billing",
                    performedBy: "partner",
                    metadata: {
                        subscriptionId: upgradedSubscription.id,
                        sessionId: session.id,
                        planId: newPlanId,
                        fromPlanId: session.metadata?.fromPlanId || null,
                        listingId: upgradeListingId || null,
                        collectionName: upgradeCollectionName || null,
                        group: group || null,
                        paymentStatus: "Complete",
                        verifyFallback: true,
                    },
                });
                console.log(`   ✓ Upgrade transaction recorded via verify-payment (${session.id})`);
            } else {
                console.log(`   ℹ verify-payment upgrade transaction: ${upgradeTxnVerify.reason}`);
                // createUpgradeTransactionIfMissing only notifies when it inserts; still notify
                // when the txn already existed (e.g. webhook wrote txn but email queue failed).
                await notifyPartnerAfterPaidChange({
                    partnerId,
                    sessionId: session.id,
                    kind: "plan",
                });
            }

            return res.json({
                success: true,
                updated,
                upgradeProcessed: true,
                status: session.status,
                paymentStatus: session.payment_status,
            });
        }

        if (featureId) {
            if (!partnerRef) {
                return res.status(400).json({ error: "Missing partner for feature verification." });
            }
            await finalizeSpotlightAddonPurchaseWrites({
                session,
                partnerId,
                partnerRef,
                featureId,
                listingId,
                resolvedCollectionName,
                group: group || null,
            });
            if (listingId && resolvedCollectionName) {
                const listingRef = await resolveListingDocRef(partnerId, resolvedCollectionName, listingId);
                if (listingRef) {
                    const listingSnap = await listingRef.get();
                    if (listingSnap.exists) {
                        listingData = listingSnap.data();
                        detailSource = listingData;
                    }
                }
            }
            updated = true;
            console.log(`   ✓ Spotlight add-on verified for session ${session.id}`);
        } else if (listingId && resolvedCollectionName) {
            // Check current listing status
            const listingRef = await resolveListingDocRef(partnerId, resolvedCollectionName, listingId);
            if (!listingRef) {
                return res.status(400).json({ error: "Unable to resolve listing for payment verification." });
            }
            const listingSnap = await listingRef.get();

            if (listingSnap.exists) {
                listingData = listingSnap.data();
                detailSource = listingData;

                await listingRef.update({
                    status: "Approved",
                    active: true,
                    lastPaymentReceivedAt: admin.firestore.FieldValue.serverTimestamp(),
                    stripeSubscriptionId: toStripeSubscriptionId(session.subscription),
                    stripeCustomerId: toStripeCustomerId(session.customer),
                });
                updated = true;
                console.log(`   ✓ Listing ${listingId} updated to status: Approved`);

                // Billing period from Stripe subscription (month-end anchors match Stripe renewals)
                const startDate = new Date();
                const isYearly = planId?.includes("_yr");
                const billingPeriodEnd = await resolvePlanBillingPeriodEndFromCheckout(session, planId, startDate);
                const spotlightPaidThrough = billingPeriodEnd;

                const includedSpotlight = PLANS_WITH_INCLUDED_SPOTLIGHT[planId] || null;
                if (includedSpotlight) {
                    await listingRef.set({
                        selectedAddon: includedSpotlight,
                        featuredPlacement: includedSpotlight,
                        isFeatured: true,
                        lastFeaturePaymentReceivedAt: admin.firestore.FieldValue.serverTimestamp(),
                        featureSpotlightPaidThrough: spotlightPaidThrough,
                    }, { merge: true });
                    await upsertIncludedPlanFeature(partnerRef, {
                        featureId: includedSpotlight,
                        listingId,
                        collectionName: resolvedCollectionName,
                        planId,
                        sessionId: session.id,
                        accessThrough: spotlightPaidThrough,
                    });
                    await deactivateSupersededPartnerFeatures(partnerRef, listingId, includedSpotlight);
                    updated = true;
                } else if (listingData) {
                    await reconcileStaleSpotlightOnListing({
                        partnerId,
                        collectionName: resolvedCollectionName,
                        listingId,
                        listingData: {
                            ...listingData,
                            stripeSubscriptionId: toStripeSubscriptionId(session.subscription),
                        },
                    });
                }

                // Check if plan record already exists
                const existingPlan = await db.collection("partnersCollection").doc(partnerId)
                    .collection("planCollection").where("sessionId", "==", session.id).limit(1).get();

                if (existingPlan.empty) {
                    await db.collection("partnersCollection").doc(partnerId).collection("planCollection").add({
                        planId,
                        planName: planId.replace(/_/g, " "),
                        startDate: startDate,
                        billingPeriodEnd: billingPeriodEnd,
                        billingInterval: isYearly ? "year" : "month",
                        active: true,
                        lastPaymentReceivedAt: startDate,
                        listingId,
                        collectionName: resolvedCollectionName,
                        stripeSubscriptionId: toStripeSubscriptionId(session.subscription),
                        stripeCustomerId: toStripeCustomerId(session.customer),
                        sessionId: session.id,
                        companyRepresentatives: listingData?.companyRepresentatives || []
                    });
                    updated = true;
                    console.log(`   ✓ Plan record created`);
                }
            } else {
                console.log(`   ⚠ Listing not found: ${listingId}`);
            }
        } else if (partnerId && planId) {
            const partnerRef = db.collection("partnersCollection").doc(partnerId);
            const partnerSnap = await partnerRef.get();
            const partnerData = partnerSnap.exists ? partnerSnap.data() : {};
            detailSource = partnerData || null;

            const existingPlan = await partnerRef.collection("planCollection").where("sessionId", "==", session.id).get();
            if (existingPlan.empty) {
                const startDate = new Date();
                const isYearly = planId?.includes('_yr');
                const billingPeriodEnd = await resolvePlanBillingPeriodEndFromCheckout(session, planId, startDate);

                await partnerRef.collection("planCollection").add({
                    planId,
                    planName: planId.replace(/_/g, " "),
                    startDate: startDate,
                    billingPeriodEnd: billingPeriodEnd,
                    billingInterval: isYearly ? "year" : "month",
                    active: true,
                    lastPaymentReceivedAt: startDate,
                    listingId: null,
                    collectionName: null,
                    group: group || null,
                    stripeSubscriptionId: toStripeSubscriptionId(session.subscription),
                    stripeCustomerId: toStripeCustomerId(session.customer),
                    sessionId: session.id,
                    companyRepresentatives: partnerData?.companyRepresentatives || []
                });
                updated = true;
            }

            const existingTxn = await db.collection("transactionsCollection")
                .where("sessionId", "==", session.id).get();

            if (existingTxn.empty) {
                await db.collection("transactionsCollection").add({
                    partnerId,
                    amount: session.amount_total / 100,
                    ...checkoutTaxFields(session),
                    currency: session.currency,
                    status: "succeeded",
                    type: "listing",
                    planId: planId || null,
                    group: group || null,
                    listingId: null,
                    collectionName: null,
                    createdAt: admin.firestore.FieldValue.serverTimestamp(),
                    sessionId: session.id,
                    customerEmail: session.customer_details?.email || "",
                    selectedCategories: detailSource?.selectedCategories || [],
                    selectedSubcategories: detailSource?.selectedSubcategories || [],
                    serviceCountries: detailSource?.serviceCountries || [],
                    serviceRegions: detailSource?.serviceRegions || [],
                    businessName: detailSource?.businessName || "",
                    companyRepresentatives: detailSource?.companyRepresentatives || []
                });
                updated = true;
            }
        }

        if (partnerRef) {
            await partnerRef.set({
                partnerStatus: "Approved",
                lastPaymentReceivedAt: admin.firestore.FieldValue.serverTimestamp(),
            }, { merge: true });
            updated = true;
        }

        const existingTxn = await db.collection("transactionsCollection")
            .where("sessionId", "==", session.id).limit(1).get();

        if (existingTxn.empty) {
            await db.collection("transactionsCollection").add({
                partnerId,
                amount: session.amount_total / 100,
                ...checkoutTaxFields(session),
                currency: session.currency,
                status: "succeeded",
                type: featureId ? "feature" : "listing",
                planId: planId || null,
                featureId: featureId || null,
                group: group || null,
                listingId: listingId || null,
                collectionName: resolvedCollectionName || null,
                createdAt: admin.firestore.FieldValue.serverTimestamp(),
                sessionId: session.id,
                customerEmail: session.customer_details?.email || "",
                selectedCategories: detailSource?.selectedCategories || [],
                selectedSubcategories: detailSource?.selectedSubcategories || [],
                serviceCountries: detailSource?.serviceCountries || [],
                serviceRegions: detailSource?.serviceRegions || [],
                businessName: detailSource?.businessName || "",
                companyRepresentatives: detailSource?.companyRepresentatives || []
            });
            if (featureId) {
                await logAudit({
                    partnerId,
                    action: session.metadata?.featureUpgrade === "true" ? "FEATURE_UPGRADED" : "FEATURE_ADDED",
                    details: session.metadata?.featureUpgrade === "true"
                        ? `Spotlight upgraded to ${featureId.replace(/_/g, " ")}.`
                        : `New feature added: ${featureId.replace(/_/g, " ")}.`,
                    category: "listing",
                    performedBy: "partner",
                    metadata: {
                        featureId,
                        previousFeatureId: session.metadata?.previousFeatureId || null,
                        listingId: listingId || null,
                        listingName: detailSource?.eventName || detailSource?.jobTitle || detailSource?.businessName || null,
                        collectionName: resolvedCollectionName || null,
                        group: group || null,
                        sessionId: session.id,
                        paymentStatus: "Complete",
                        verifyFallback: true,
                    },
                });
            } else {
                await logAudit({
                    partnerId,
                    action: "SUBSCRIPTION_PURCHASED",
                    details: "Initial Listing",
                    category: "billing",
                    performedBy: "partner",
                    metadata: {
                        sessionId: session.id,
                        subscriptionId: toStripeSubscriptionId(session.subscription) || null,
                        type: "listing",
                        planId: planId || null,
                        group: group || null,
                        listingId: listingId || null,
                        listingName: detailSource?.eventName || detailSource?.jobTitle || detailSource?.businessName || null,
                        collectionName: resolvedCollectionName || null,
                        paymentStatus: "Complete",
                        verifyFallback: true,
                    },
                });
            }
            updated = true;
            console.log(`   ✓ Transaction record created`);
        }

        // Client return path often finalizes payment here when the Stripe webhook is delayed
        // or missed — queue welcome / plan-changed the same way checkout.session.completed does.
        if (partnerId) {
            const paidKind =
                listingId && resolvedCollectionName && !featureId ? "listing" : "plan";
            await notifyPartnerAfterPaidChange({
                partnerId,
                sessionId: session.id,
                kind: paidKind,
            });
        }

        res.json({
            success: true,
            updated,
            status: session.status,
            paymentStatus: session.payment_status
        });

    } catch (err) {
        console.error("❌ Verify payment error:", err.message);
        res.status(500).json({ error: err.message });
    }
});

/**
 * POST /api/backfill-upgrade-transactions
 * Scans paid Stripe upgrade checkout sessions and inserts missing transactionsCollection records.
 * Body: { daysBack?: number, limit?: number }
 */
app.post("/api/backfill-upgrade-transactions", async (req, res) => {
    try {
        const daysBackRaw = Number(req.body?.daysBack);
        const limitRaw = Number(req.body?.limit);
        const daysBack = Number.isFinite(daysBackRaw) && daysBackRaw > 0 ? Math.min(Math.floor(daysBackRaw), 3650) : 365;
        const maxToScan = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 5000) : 1000;
        const createdGteSeconds = Math.floor(Date.now() / 1000) - (daysBack * 24 * 60 * 60);

        let scanned = 0;
        let matchedUpgradeSessions = 0;
        let inserted = 0;
        let alreadyPresent = 0;
        let skippedMissingContext = 0;
        let lastSessionId = null;

        while (scanned < maxToScan) {
            const pageLimit = Math.min(100, maxToScan - scanned);
            const page = await stripe.checkout.sessions.list({
                limit: pageLimit,
                ...(lastSessionId ? { starting_after: lastSessionId } : {}),
                created: { gte: createdGteSeconds },
            });

            const sessions = page.data || [];
            if (sessions.length === 0) break;

            for (const session of sessions) {
                scanned += 1;
                lastSessionId = session.id;

                const isUpgrade = session.metadata?.upgradeFlow === "true";
                const paid = session.payment_status === "paid" || session.status === "complete";
                if (!isUpgrade || !paid) continue;

                matchedUpgradeSessions += 1;
                const result = await createUpgradeTransactionIfMissing({
                    session,
                    partnerId: session.metadata?.partnerId || null,
                    newPlanId: session.metadata?.newPlanId || session.metadata?.planId || null,
                    listingId: session.metadata?.listingId || null,
                    collectionName: session.metadata?.collectionName || null,
                    group: session.metadata?.group || null,
                });

                if (result.created) inserted += 1;
                else if (result.reason === "exists") alreadyPresent += 1;
                else skippedMissingContext += 1;
            }

            if (!page.has_more) break;
        }

        return res.json({
            success: true,
            daysBack,
            maxToScan,
            scanned,
            matchedUpgradeSessions,
            inserted,
            alreadyPresent,
            skippedMissingContext,
        });
    } catch (err) {
        console.error("❌ Backfill upgrade transactions error:", err.message);
        return res.status(500).json({ error: err.message || "Backfill failed." });
    }
});

// ─── Contact Us Config Endpoints ───
app.get("/api/contact-config", async (req, res) => {
    try {
        const docSnap = await db.collection("config").doc("contactConfig").get();
        if (docSnap.exists) {
            return res.json(docSnap.data());
        }
        return res.json(null);
    } catch (err) {
        console.error("Error reading contactConfig:", err);
        return res.status(500).json({ error: err.message });
    }
});

app.post("/api/admin/contact-config", async (req, res) => {
    // Admin check happens in requireAdmin middleware above.
    try {
        const {
            headline,
            subtitle,
            description,
            globalPhone,
            globalAddress,
            globalHours,
            showContactForm,
            departments
        } = req.body;

        const payload = {
            headline: headline || "Contact Us",
            subtitle: subtitle || "Got Questions?",
            description: description || "",
            globalPhone: globalPhone || "",
            globalAddress: globalAddress || "",
            globalHours: globalHours || "Monday – Friday: 9:00 AM – 6:00 PM EST",
            showContactForm: showContactForm !== false,
            departments: Array.isArray(departments) ? departments.map(d => ({
                id: d.id || `dept_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
                title: d.title || "",
                email: d.email || "",
                phone: d.phone || "",
                description: d.description || "",
                hours: d.hours || "",
                icon: d.icon || "HelpCircle"
            })) : [],
            updatedAt: admin.firestore.FieldValue.serverTimestamp()
        };

        await db.collection("config").doc("contactConfig").set(payload, { merge: true });
        console.log("Successfully saved contactConfig via API endpoint.");
        return res.json({ success: true, config: payload });
    } catch (err) {
        console.error("Error saving contactConfig:", err);
        return res.status(500).json({ error: err.message });
    }
});

// ─── Admin Partner Creation ───
app.post("/api/admin/create-partner", async (req, res) => {
    try {
        const idToken = req.headers.authorization?.split("Bearer ")[1];
        if (!idToken) return res.status(401).json({ error: "Unauthorized" });

        const decodedToken = await admin.auth().verifyIdToken(idToken);
        const adminDoc = await db.collection("adminCollection").doc(decodedToken.uid).get();
        if (!adminDoc.exists) return res.status(403).json({ error: "Forbidden: Admins only" });

        const {
            firstName,
            lastName,
            email,
            phone,
            altFirstName,
            altLastName,
            altContactName,
            altEmail,
            password,
            companyName,
            companyWebsite,
            businessPhone,
            linkedinProfile,
            profileHtml,
            addressHtml,
            status,
            selectedGroup,
            selectedPlan,
            featuredPlan,
            trialPeriod,

            // New fields
            billingEmail,
            businessId,
            businessCountry,
            selectedCategories,
            selectedSubcategories,
            selectedSubSubcategories,
            companyRepresentatives,

            // Business Offerings / Consulting metadata
            bioSafetyLevel,
            certifications,
            serviceRegions,
            serviceCountries,

            // Event fields
            eventName,
            eventLink,
            startDate: eventStartDate,
            endDate,
            eventCountry,
            stateRegion,
            city,
            location,
            eventProfile,
            agendaHighlights,
            agendaPdfUrl,

            // Job fields
            jobTitle,
            industry,
            positionType,
            experienceLevel,
            positionLink,
            jobCountry,
            jobSummary,
            education,
            workModel,
            applicationDeadline,
            jobDescriptionPdfUrl,

            // Display category fields
            displayCategory,
            displaySubcategory,
            displaySubSubcategory
        } = req.body;

        if (!email || !password || !firstName || !companyName) {
            return res.status(400).json({ error: "Missing required fields" });
        }

        const userRecord = await admin.auth().createUser({
            email,
            password,
            displayName: `${firstName} ${lastName}`.trim(),
            emailVerified: true
        });

        const uid = userRecord.uid;

        // Create member doc
        await db.collection("membersCollection").doc(uid).set({
            userId: uid,
            email,
            name: `${firstName} ${lastName}`.trim(),
            userName: `${firstName} ${lastName}`.trim().toLowerCase().replace(/\s+/g, ""),
            accountStatus: status === "Inactive" ? "disabled" : "active",
            role: "partner",
            createdAt: admin.firestore.FieldValue.serverTimestamp()
        });

        // Determine group conversion
        let groupKey = "business_offerings";
        let collectionName = "businessOfferingsCollection";
        if (selectedGroup === "Consulting Services" || selectedGroup === "consulting") {
            groupKey = "consulting";
            collectionName = "consultingServicesCollection";
        } else if (selectedGroup === "Events" || selectedGroup === "events") {
            groupKey = "events";
            collectionName = "eventsCollection";
        } else if (selectedGroup === "Jobs" || selectedGroup === "jobs") {
            groupKey = "jobs";
            collectionName = "jobsCollection";
        }

        // Initialize listing document reference
        let listingRef;
        if (groupKey === "business_offerings") {
            listingRef = db.collection("partnersCollection").doc(uid).collection("businessOfferingsCollection").doc();
        } else {
            listingRef = db.collection(collectionName).doc();
        }
        const listingDocId = listingRef.id;

        // Calculate unified trial and billing period end date for plan & featured plan
        const startDate = new Date();
        const billingPeriodEnd = new Date();
        let isTrial = false;

        if (trialPeriod === "7_days") {
            isTrial = true;
            billingPeriodEnd.setDate(billingPeriodEnd.getDate() + 7);
        } else if (trialPeriod === "30_days") {
            isTrial = true;
            billingPeriodEnd.setDate(billingPeriodEnd.getDate() + 30);
        } else if (trialPeriod === "90_days" || trialPeriod === "3_months") {
            isTrial = true;
            billingPeriodEnd.setDate(billingPeriodEnd.getDate() + 90);
        } else {
            const isYearly = selectedPlan && selectedPlan.endsWith("_yr");
            if (isYearly) billingPeriodEnd.setFullYear(billingPeriodEnd.getFullYear() + 1);
            else billingPeriodEnd.setMonth(billingPeriodEnd.getMonth() + 1);
        }

        const resolvedStatus = status || "Approved";
        const effectiveFeaturedPlan =
            featuredPlan && featuredPlan !== "none"
                ? featuredPlan
                : (groupKey === "events" || groupKey === "jobs"
                    ? (selectedPlan === "premium_plus_event" || selectedPlan === "premium_plus_job"
                        ? "home_page"
                        : selectedPlan === "premium_event" || selectedPlan === "premium_job"
                            ? "landing_page"
                            : "none")
                    : "none");

        // Build listing payload
        const listingData = {
            partnerId: uid,
            createdByAdmin: true,
            businessName: companyName,
            companyWebsite: companyWebsite || null,
            companyWebsiteLink: companyWebsite || null,
            linkedinProfile: linkedinProfile || null,
            linkedInProfileLink: linkedinProfile || null,
            linkedin: linkedinProfile || null,
            ...(groupKey === "jobs" ? { linkedInJob: linkedinProfile || null } : {}),
            selectedGroup: groupKey,
            selectedPlan: selectedPlan || "none",
            selectedAddon: (effectiveFeaturedPlan && effectiveFeaturedPlan !== "none") ? effectiveFeaturedPlan : "",
            featuredPlacement: (effectiveFeaturedPlan && effectiveFeaturedPlan !== "none") ? effectiveFeaturedPlan : "",
            isFeatured: (effectiveFeaturedPlan && effectiveFeaturedPlan !== "none"),
            ...(effectiveFeaturedPlan && effectiveFeaturedPlan !== "none" ? {
                featureSpotlightPaidThrough: new Date(billingPeriodEnd.getTime()),
                lastFeaturePaymentReceivedAt: admin.firestore.FieldValue.serverTimestamp()
            } : {}),
            selectedCategories: selectedCategories || [],
            selectedSubcategories: selectedSubcategories || [],
            selectedSubSubcategories: selectedSubSubcategories || [],
            companyRepresentatives: companyRepresentatives || [],
            status: resolvedStatus,
            active: resolvedStatus !== "Inactive",
            createdAt: admin.firestore.FieldValue.serverTimestamp(),
            displayCategory: displayCategory || "",
            displaySubcategory: displaySubcategory || "",
            displaySubSubcategory: displaySubSubcategory || "",
        };

        if (groupKey === "business_offerings") {
            Object.assign(listingData, {
                bioSafetyLevel: bioSafetyLevel || [],
                certifications: certifications || [],
                serviceRegions: serviceRegions || [],
                serviceCountries: serviceCountries || [],
                companyProfileText: (profileHtml || "").slice(0, 1000),
                businessAddress: addressHtml || "",
                businessCountry: businessCountry || ""
            });
        } else if (groupKey === "consulting") {
            Object.assign(listingData, {
                serviceRegions: serviceRegions || [],
                serviceCountries: serviceCountries || [],
                companyProfileText: (profileHtml || "").slice(0, 1000),
                businessAddress: addressHtml || "",
                businessCountry: businessCountry || ""
            });
        } else if (groupKey === "events") {
            Object.assign(listingData, {
                eventName: eventName || "",
                eventLink: eventLink || "",
                startDate: eventStartDate || "",
                endDate: endDate || "",
                eventCountry: eventCountry || "",
                stateRegion: stateRegion || "",
                city: city || "",
                location: location || "",
                eventProfile: eventProfile || "",
                agendaHighlights: agendaHighlights || "",
                agenda: agendaHighlights || "",
                agendaPdfUrl: agendaPdfUrl || ""
            });
        } else if (groupKey === "jobs") {
            Object.assign(listingData, {
                jobTitle: jobTitle || "",
                industry: industry || "",
                jobtype: positionType || "",
                positionType: positionType || "",
                experienceLevel: experienceLevel || "",
                positionLink: positionLink || "",
                jobCountry: jobCountry || "",
                stateRegion: stateRegion || "",
                city: city || "",
                location: location || "",
                jobSummary: jobSummary || "",
                education: education || "",
                workModel: workModel || "",
                applicationDeadline: applicationDeadline || "",
                jobDescriptionPdfUrl: jobDescriptionPdfUrl || ""
            });
        }

        await listingRef.set(listingData);

        // Build partner payload
        const partnerData = {
            firstName,
            lastName,
            email,
            phone: phone || null,
            altContactName: altContactName || (altFirstName || altLastName ? `${altFirstName || ''} ${altLastName || ''}`.trim() : null),
            altFirstName: altFirstName || null,
            altLastName: altLastName || null,
            altEmail: altEmail || null,
            secondaryFirstName: altFirstName || null,
            secondaryLastName: altLastName || null,
            secondaryName: altContactName || (altFirstName || altLastName ? `${altFirstName || ''} ${altLastName || ''}`.trim() : null),
            secondaryEmail: altEmail || null,
            companyName,
            companyWebsite: companyWebsite || null,
            companyWebsiteLink: companyWebsite || null,
            businessPhone: businessPhone || null,
            linkedinProfile: linkedinProfile || null,
            linkedInProfileLink: linkedinProfile || null,
            linkedin: linkedinProfile || null,
            profileHtml: profileHtml || null,
            companyProfileText: (profileHtml || "").slice(0, 1000),
            addressHtml: addressHtml || null,
            status: resolvedStatus,
            createdAt: admin.firestore.FieldValue.serverTimestamp(),
            createdByAdmin: true,

            businessName: companyName,
            primaryEmail: email,
            primaryName: `${firstName} ${lastName}`.trim(),
            phoneNumber: phone || null,
            partnerStatus: resolvedStatus,
            businessAddress: addressHtml || null,
            businessCountry: businessCountry || null,

            billingEmailAddress: billingEmail || null,
            VAT_ABN_EIN_businessId: businessId || null,
            selectedGroup: groupKey,
            selectedPlan: selectedPlan || "none",
            selectedAddon: (effectiveFeaturedPlan && effectiveFeaturedPlan !== "none") ? effectiveFeaturedPlan : "",
            isFeatured: (effectiveFeaturedPlan && effectiveFeaturedPlan !== "none"),
            ...(effectiveFeaturedPlan && effectiveFeaturedPlan !== "none" ? {
                featureSpotlightPaidThrough: new Date(billingPeriodEnd.getTime()),
                lastFeaturePaymentReceivedAt: admin.firestore.FieldValue.serverTimestamp()
            } : {}),
            selectedCategories: selectedCategories || [],
            selectedSubcategories: selectedSubcategories || [],
            selectedSubSubcategories: selectedSubSubcategories || [],
            companyRepresentatives: companyRepresentatives || [],
            displayCategory: displayCategory || "",
            displaySubcategory: displaySubcategory || "",
            displaySubSubcategory: displaySubSubcategory || "",
        };

        if (groupKey === "business_offerings") {
            Object.assign(partnerData, {
                bioSafetyLevel: bioSafetyLevel || [],
                certifications: certifications || [],
                serviceRegions: serviceRegions || [],
                serviceCountries: serviceCountries || [],
                companyProfileText: (profileHtml || "").slice(0, 1000)
            });
        } else if (groupKey === "consulting") {
            Object.assign(partnerData, {
                serviceRegions: serviceRegions || [],
                serviceCountries: serviceCountries || [],
                companyProfileText: (profileHtml || "").slice(0, 1000)
            });
        } else if (groupKey === "events") {
            Object.assign(partnerData, {
                eventName: eventName || "",
                eventLink: eventLink || "",
                startDate: eventStartDate || "",
                endDate: endDate || "",
                eventCountry: eventCountry || "",
                stateRegion: stateRegion || "",
                city: city || "",
                location: location || "",
                eventProfile: eventProfile || "",
                agendaHighlights: agendaHighlights || "",
                agendaPdfUrl: agendaPdfUrl || ""
            });
        } else if (groupKey === "jobs") {
            Object.assign(partnerData, {
                jobTitle: jobTitle || "",
                industry: industry || "",
                positionType: positionType || "",
                experienceLevel: experienceLevel || "",
                positionLink: positionLink || "",
                jobCountry: jobCountry || "",
                stateRegion: stateRegion || "",
                city: city || "",
                location: location || "",
                jobSummary: jobSummary || "",
                education: education || "",
                workModel: workModel || "",
                applicationDeadline: applicationDeadline || "",
                jobDescriptionPdfUrl: jobDescriptionPdfUrl || ""
            });
        }

        await db.collection("partnersCollection").doc(uid).set(partnerData);

        // Handle Plan Selection (Paid Grant by Admin with Trial Period)
        if (selectedPlan && selectedPlan !== "none") {
            const isYearly = selectedPlan.endsWith("_yr");

            const planPayload = {
                planId: selectedPlan,
                planName: selectedPlan.replace(/_/g, " "),
                startDate,
                billingPeriodEnd: new Date(billingPeriodEnd.getTime()),
                billingInterval: isYearly ? "year" : "month",
                active: true,
                lastPaymentReceivedAt: startDate,
                partnerId: uid,
                collectionName,
                source: "admin_granted",
                createdByAdmin: true,
                isTrial: isTrial,
                trialPeriod: trialPeriod || null,
                listingId: listingDocId
            };

            await db.collection("partnersCollection").doc(uid).collection("planCollection").add(planPayload);
        }

        // Handle Featured Plan (Synchronized trial expiration with main plan)
        if (effectiveFeaturedPlan && effectiveFeaturedPlan !== "none") {
            const isEventOrJob = groupKey === "events" || groupKey === "jobs";
            await db.collection("partnersCollection").doc(uid).collection("featuresCollection").add({
                featureId: effectiveFeaturedPlan,
                featureName: effectiveFeaturedPlan.replace(/_/g, " "),
                active: true,
                lastPaymentReceived: startDate,
                accessThrough: new Date(billingPeriodEnd.getTime()),
                partnerId: uid,
                listingId: listingDocId,
                collectionName,
                group: groupKey,
                planId: selectedPlan || "",
                source: isEventOrJob ? "included_plan" : "admin_granted",
                createdByAdmin: true,
                isTrial: isTrial,
                trialPeriod: trialPeriod || null
            });
        }

        // Log to Audit Trail
        const adminEmail = decodedToken.email || adminDoc.data()?.email || "Admin";
        await logAudit({
            partnerId: uid,
            partnerName: companyName,
            action: "ACCOUNT_CREATED",
            details: `Partner account created by admin (${adminEmail}).`,
            category: "account",
            performedBy: "admin",
            metadata: { adminEmail, createdByAdmin: true, plan: selectedPlan || "none", performedBy: "admin" }
        });

        const listingItemName = eventName || jobTitle || companyName;
        await logAudit({
            partnerId: uid,
            partnerName: companyName,
            action: "SUBSCRIPTION_PURCHASED",
            details: "Initial Listing",
            category: "listing",
            performedBy: "admin",
            metadata: {
                adminEmail,
                listingId: listingDocId,
                listingName: listingItemName,
                group: groupKey,
                type: groupKey,
                collectionName,
                planId: selectedPlan || "none",
                plan: selectedPlan || "none",
                isFeatured: Boolean(effectiveFeaturedPlan && effectiveFeaturedPlan !== "none"),
                paymentStatus: "Complete",
                performedBy: "admin"
            }
        });
        if (effectiveFeaturedPlan && effectiveFeaturedPlan !== "none") {
            await logAudit({
                partnerId: uid,
                partnerName: companyName,
                action: "FEATURE_ADDED",
                details: "Feature added",
                category: "listing",
                performedBy: "admin",
                metadata: {
                    adminEmail,
                    listingId: listingDocId,
                    listingName: listingItemName,
                    group: groupKey,
                    collectionName,
                    featureId: effectiveFeaturedPlan,
                    paymentStatus: "Complete",
                    performedBy: "admin",
                }
            });
        }

        return res.json({ success: true, uid, listingId: listingDocId, collectionName });
    } catch (err) {
        console.error("❌ Add partner error:", err.message);
        return res.status(500).json({ error: err.message || "Failed to create partner." });
    }
});

// ─── Serve Static Frontend (Production) ───
const distPath = resolve(__dirname, "..", "dist");
if (existsSync(distPath)) {
    app.use(express.static(distPath));
    // SPA Catch-all: Route everything else to index.html
    app.get("*", (req, res) => {
        if (!req.path.startsWith("/api/")) {
            res.sendFile(resolve(distPath, "index.html"));
        } else {
            res.status(404).json({ error: "API endpoint not found" });
        }
    });
    console.log("✓ Serving static files from /dist");
} else {
    console.log("⚠ /dist directory not found. Server running in API-only mode.");
}

const PORT = process.env.PORT || 3001;
const cliCommand = process.argv[2];

async function runBillingCli() {
    if (cliCommand === "sync-all-test-billing") {
        const result = await runSyncAllTestBilling();
        console.log(JSON.stringify(result, null, 2));
        if (result.error) process.exit(1);
        return;
    }

    if (cliCommand === "advance-test-billing") {
        const partnerId = String(process.argv[3] || "").trim();
        const advanceDays = Number(process.argv[4] || STRIPE_TEST_BILLING_DAYS);
        if (!partnerId) {
            console.error("Usage: node index.js advance-test-billing <partnerId> [advanceDays]");
            process.exit(1);
        }
        const result = await advancePartnerTestClock(partnerId, advanceDays, {
            catchUpToNow: process.argv.includes("--catch-up"),
        });
        console.log(JSON.stringify(result, null, 2));
        if (result.error) process.exit(1);
        if (Array.isArray(result.warnings) && result.warnings.length > 0) {
            console.warn("\nWarnings:");
            for (const warning of result.warnings) console.warn(`- ${warning}`);
        }
        return;
    }

    if (cliCommand === "advance-stale-test-clocks") {
        const result = await runAdvanceAllStaleTestClocks({
            force: process.argv.includes("--force"),
        });
        console.log(JSON.stringify(result, null, 2));
        if (result.error) process.exit(1);
        return;
    }

    if (cliCommand === "migrate-test-billing-interval") {
        const result = await migrateAllTestSubscriptionsToConfiguredInterval();
        console.log(JSON.stringify(result, null, 2));
        if (result.error || result.errors > 0) process.exit(1);
        return;
    }

    if (cliCommand === "repair-paid-checkouts") {
        const partnerId = String(process.argv[3] || "").trim();
        if (!partnerId) {
            console.error("Usage: node index.js repair-paid-checkouts <partnerId>");
            process.exit(1);
        }
        const result = await backfillUnappliedPaidCheckouts(partnerId);
        console.log(JSON.stringify(result, null, 2));
        process.exit(0);
    }

    if (cliCommand === "sync-partner-billing") {
        const partnerId = String(process.argv[3] || "").trim();
        if (!partnerId) {
            console.error("Usage: node index.js sync-partner-billing <partnerId>");
            process.exit(1);
        }
        const result = await syncPartnerPlansFromStripe(partnerId, {
            waitForClock: true,
            processInvoices: true,
        });
        console.log(JSON.stringify(result, null, 2));
        if (!result.ok) process.exit(1);
        return;
    }

    if (cliCommand === "backfill-renewal-transactions") {
        const onlyPartnerId = process.argv[3] && !String(process.argv[3]).startsWith("--")
            ? String(process.argv[3]).trim()
            : null;
        const skipPlanSync = process.argv.includes("--invoices-only");

        let partnerIds = [];
        if (onlyPartnerId) {
            partnerIds = [onlyPartnerId];
        } else {
            const partnersSnap = await db.collection("partnersCollection").select().get();
            partnerIds = partnersSnap.docs.map((d) => d.id);
        }

        let totalInserted = 0;
        let totalAlreadyPresent = 0;
        let totalProcessed = 0;
        let partnersWithInserts = 0;
        const allErrors = [];

        for (const partnerId of partnerIds) {
            try {
                if (!skipPlanSync) {
                    await syncPartnerPlansFromStripe(partnerId, {
                        waitForClock: false,
                        processInvoices: false,
                    });
                }
                const invoiceSync = await processPartnerPaidSubscriptionInvoices(partnerId);
                totalInserted += invoiceSync.inserted || 0;
                totalAlreadyPresent += invoiceSync.alreadyPresent || 0;
                totalProcessed += invoiceSync.processed || 0;
                if ((invoiceSync.inserted || 0) > 0) partnersWithInserts += 1;
                if (invoiceSync.errors?.length) {
                    allErrors.push({ partnerId, errors: invoiceSync.errors });
                }
                if ((invoiceSync.inserted || 0) > 0) {
                    console.log(
                        `✓ ${partnerId}: inserted ${invoiceSync.inserted} renewal transaction(s)`,
                    );
                }
            } catch (err) {
                allErrors.push({ partnerId, error: err?.message || String(err) });
            }
        }

        console.log(
            JSON.stringify(
                {
                    ok: true,
                    partnersScanned: partnerIds.length,
                    partnersWithInserts,
                    totalProcessed,
                    totalInserted,
                    totalAlreadyPresent,
                    errors: allErrors,
                },
                null,
                2,
            ),
        );
        if (allErrors.length > 0) process.exit(1);
        return;
    }

    app.listen(PORT, "0.0.0.0", () => {
        console.log(`\n🚀 Pharma Socii API server running at port ${PORT}`);
        console.log(`   Stripe test mode connected\n`);
    });
}

runBillingCli().catch((err) => {
    console.error(err);
    process.exit(1);
});
