/**
 * Deactivates listings whose backing plan is no longer billing-live (cancelled / expired).
 * Used by POST /api/cron/cleanup-expired-listings.
 */
import admin from "firebase-admin";
import { isInPaymentGrace } from "./paymentRecovery.js";

function toDateValue(value) {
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
}

function isFirestorePlanBillingLive(plan) {
    if (plan?.active === false) return false;
    if (plan?.endedForNonpayment) return false;

    const stripeStatus = String(plan?.stripeSubscriptionStatus || "").toLowerCase();
    if (["canceled", "cancelled", "incomplete_expired"].includes(stripeStatus)) return false;
    if (isInPaymentGrace(plan)) return true;
    if (["past_due", "unpaid"].includes(stripeStatus)) return false;

    const end = toDateValue(plan?.billingPeriodEnd) || toDateValue(plan?.cancelAt);
    if (end && end.getTime() < Date.now()) return false;

    if (["active", "trialing"].includes(stripeStatus)) return true;

    return true;
}

function partnerIdFromPartnersPlanRef(ref) {
    const parts = String(ref?.path || "").split("/");
    if (parts[0] === "partnersCollection" && parts[2] === "planCollection") return parts[1] || null;
    return null;
}

function getListingDocRef(db, partnerId, collectionName, listingId) {
    if (!collectionName || !listingId) return null;
    if (collectionName === "businessOfferingsCollection") {
        if (!partnerId) return null;
        return db.collection("partnersCollection").doc(partnerId).collection(collectionName).doc(listingId);
    }
    return db.collection(collectionName).doc(listingId);
}

async function resolveListingDocRef(db, partnerId, collectionName, listingId) {
    const canonicalRef = getListingDocRef(db, partnerId, collectionName, listingId);
    if (!canonicalRef) return null;

    const canonicalSnap = await canonicalRef.get();
    if (canonicalSnap.exists) return canonicalRef;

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

const STRIPE_LIVE_SUBSCRIPTION_STATUSES = new Set(["active", "trialing"]);
// past_due and unpaid are still open. paymentRecovery.js ends them after 7 days.
const STRIPE_OPEN_SUBSCRIPTION_STATUSES = new Set(["active", "trialing", "past_due", "unpaid"]);

async function stripeSubscriptionStillLive(stripe, subscriptionId) {
    if (!stripe || !subscriptionId) return false;
    try {
        const sub = await stripe.subscriptions.retrieve(String(subscriptionId));
        const status = String(sub?.status || "").toLowerCase();
        if (!STRIPE_OPEN_SUBSCRIPTION_STATUSES.has(status)) return false;
        if (
            STRIPE_LIVE_SUBSCRIPTION_STATUSES.has(status) &&
            sub.cancel_at_period_end &&
            sub.current_period_end &&
            sub.current_period_end * 1000 < Date.now()
        ) {
            return false;
        }
        return true;
    } catch {
        return false;
    }
}

export async function cleanupExpiredListings(options = {}) {
    const { stripe = null } = options;
    const db = admin.firestore();
    const fv = admin.firestore.FieldValue;
    const listingUpdateOnEnd = {
        active: false,
        status: "Cancelled",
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

    let updatedListings = 0;
    let updatedPlans = 0;

    const plansSnap = await db.collectionGroup("planCollection").get();

    // Plans already cleaned up for their current period are skipped; without this every run
    // re-checked ~600 long-ended plans against Stripe one by one and timed out.
    const periodKey = (plan) => {
        const v = plan.billingPeriodEnd || plan.cancelAt || plan.expiredAt || null;
        const ms = v && typeof v.toMillis === "function" ? v.toMillis() : (v?.seconds ? v.seconds * 1000 : (v ? new Date(v).getTime() : 0));
        return Number.isFinite(ms) ? ms : 0;
    };
    const markDone = (planDoc, plan) =>
        planDoc.ref.set({ cleanupDoneForPeriodEnd: periodKey(plan) }, { merge: true }).catch(() => {});
    let skippedDone = 0;

    for (const planDoc of plansSnap.docs) {
        const plan = planDoc.data() || {};
        if (isFirestorePlanBillingLive(plan)) continue;
        if (plan.active === false && plan.cleanupDoneForPeriodEnd === periodKey(plan)) {
            skippedDone += 1;
            continue;
        }

        const stripeSubId = plan.stripeSubscriptionId;
        if (stripe && stripeSubId && (await stripeSubscriptionStillLive(stripe, stripeSubId))) {
            continue;
        }

        const partnerId = partnerIdFromPartnersPlanRef(planDoc.ref);
        const listingId = plan.listingId;
        const collectionName = plan.collectionName;
        if (!partnerId || !listingId || !collectionName) {
            await markDone(planDoc, { ...plan, active: false });
            continue;
        }

        if (plan.active !== false || !plan.expiredAt) {
            await planDoc.ref.set(
                {
                    active: false,
                    expiredAt: fv.serverTimestamp(),
                },
                { merge: true },
            );
            updatedPlans += 1;
        }

        const siblingSnap = await db.collection("partnersCollection")
            .doc(partnerId)
            .collection("planCollection")
            .where("listingId", "==", listingId)
            .get();
        const anotherLivePlan = siblingSnap.docs.some((sibling) => {
            if (sibling.id === planDoc.id) return false;
            const siblingPlan = sibling.data() || {};
            if (siblingPlan.collectionName && siblingPlan.collectionName !== collectionName) return false;
            return isFirestorePlanBillingLive(siblingPlan);
        });
        if (anotherLivePlan) continue;

        const listingRef = await resolveListingDocRef(db, partnerId, collectionName, listingId);
        if (!listingRef) {
            await markDone(planDoc, plan);
            continue;
        }

        const listingSnap = await listingRef.get();
        if (!listingSnap.exists) {
            await markDone(planDoc, plan);
            continue;
        }

        const listingData = listingSnap.data() || {};
        const featureSubId = listingData.featureSpotlightStripeSubscriptionId
            ? String(listingData.featureSpotlightStripeSubscriptionId)
            : "";
        const planSubId = plan.stripeSubscriptionId ? String(plan.stripeSubscriptionId) : "";
        // Plan end always ends the spotlight, even if the add-on subscription is still live in Stripe.
        if (stripe && featureSubId && featureSubId !== planSubId) {
            try {
                const featureSub = await stripe.subscriptions.retrieve(featureSubId);
                const featureStatus = String(featureSub?.status || "").toLowerCase();
                if (["active", "trialing", "past_due", "unpaid"].includes(featureStatus)) {
                    await stripe.subscriptions.cancel(featureSubId);
                }
            } catch (featureCancelErr) {
                console.warn(
                    "cleanupExpiredListings: could not cancel spotlight subscription",
                    featureSubId,
                    featureCancelErr?.message || featureCancelErr,
                );
            }
        }

        const alreadyCleared =
            listingData.active === false &&
            String(listingData.status || "").toLowerCase() === "cancelled" &&
            !listingData.selectedAddon &&
            !listingData.featuredPlacement &&
            !listingData.isFeatured;
        if (!alreadyCleared) {
            await listingRef.set(listingUpdateOnEnd, { merge: true });
            updatedListings += 1;
            if (collectionName !== "businessOfferingsCollection") {
                const legacyRef = db.collection("partnersCollection").doc(partnerId).collection(collectionName).doc(listingId);
                if (legacyRef.path !== listingRef.path) {
                    const legacySnap = await legacyRef.get();
                    if (legacySnap.exists) {
                        await legacyRef.set(listingUpdateOnEnd, { merge: true });
                    }
                }
            }
        }

        const featSnap = await db.collection("partnersCollection")
            .doc(partnerId)
            .collection("featuresCollection")
            .where("listingId", "==", listingId)
            .get();
        for (const fDoc of featSnap.docs) {
            const fd = fDoc.data() || {};
            if (fd.collectionName && fd.collectionName !== collectionName) continue;
            if (fd.active === false) continue;
            await fDoc.ref.set(
                {
                    active: false,
                    cancelPending: false,
                    deactivatedAt: fv.serverTimestamp(),
                },
                { merge: true },
            );
        }
        await markDone(planDoc, plan);
    }

    return { updatedListings, updatedPlans, skippedDone };
}
