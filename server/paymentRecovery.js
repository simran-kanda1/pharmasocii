/**
 * What happens after a renewal cannot be charged.
 *
 *   Day 0, 1, 3, 5  payment-failed email, listing stays up
 *   Day 7           on hold: listing hidden, subscription cancelled, missed invoice voided
 *   Day 7, 8        account-on-hold email
 *
 * One record per subscription in paymentRecoveryCollection. Only this server reads or
 * writes it. Paying during the 7 days closes the record and leaves the renewal date
 * alone. After a hold the partner buys the listing again, which starts a new period.
 *
 * If only a spotlight add-on fails, day 7 removes the spotlight, the listing stays up,
 * and no on-hold email goes out because the account is not on hold.
 */
export const PAYMENT_FAILED_EMAIL_DAYS = [0, 1, 3, 5];
export const HOLD_AFTER_DAYS = 7;
export const ON_HOLD_EMAIL_DAYS = [0, 1];

const COLLECTION = "paymentRecoveryCollection";
const REAL_DAY_MS = 24 * 60 * 60 * 1000;
const LIVE = new Set(["active", "trialing"]);
const ENDED = new Set(["canceled", "incomplete_expired"]);

const idOf = (value) => (typeof value === "string" ? value : value?.id) || null;
const statusOf = (sub) => String(sub?.status || "").toLowerCase();
const alreadyExists = (err) => err?.code === 6 || /already exists/i.test(String(err?.message || ""));
const missing = (err) => err?.code === "resource_missing";

export function createPaymentRecovery({
    db,
    admin,
    stripe,
    isTest,
    getInvoiceSubscriptionId,
    isSpotlightSubscription,
    partnerIdFromRef,
    applyListingPatchEverywhere,
    processSubscriptionInvoicePaid,
    ensureFailedInvoiceTransaction,
    endFailedRenewalAccess,
    logAudit,
}) {
    const fv = admin.firestore.FieldValue;
    const records = db.collection(COLLECTION);

    // Test mode can shorten a "day" so the whole schedule can be checked in minutes.
    const testDayMinutes = Number(process.env.PAYMENT_RECOVERY_DAY_MINUTES || 0);
    const dayMs = isTest && testDayMinutes > 0 ? testDayMinutes * 60 * 1000 : REAL_DAY_MS;

    async function readRecord(subscriptionId) {
        const snap = await records.doc(subscriptionId).get();
        return snap.exists ? { id: snap.id, ...snap.data() } : null;
    }

    /** Plan, feature and listing records affected by this subscription. */
    async function findTargets(subscriptionId, partnerId, kind) {
        const partnerRef = db.collection("partnersCollection").doc(partnerId);
        const own = await partnerRef
            .collection(kind === "spotlight" ? "featuresCollection" : "planCollection")
            .where("stripeSubscriptionId", "==", subscriptionId)
            .get();
        const refs = new Map();
        const listings = new Map();
        let primary = null;
        for (const doc of own.docs) {
            const data = doc.data() || {};
            refs.set(doc.ref.path, doc.ref);
            if (!data.listingId || !data.collectionName) continue;
            const listing = { listingId: data.listingId, collectionName: data.collectionName };
            listings.set(`${data.collectionName}:${data.listingId}`, listing);
            if (!primary || data.active !== false) {
                primary = { ...listing, planId: data.planId || null, featureId: data.featureId || null };
            }
        }
        if (kind === "plan") {
            // A plan can include a spotlight, which has to stay up with the listing.
            for (const listing of listings.values()) {
                const features = await partnerRef.collection("featuresCollection")
                    .where("listingId", "==", listing.listingId)
                    .get();
                for (const doc of features.docs) {
                    const data = doc.data() || {};
                    if (data.source !== "included_plan" || data.active === false) continue;
                    refs.set(doc.ref.path, doc.ref);
                }
            }
        }
        return { refs: [...refs.values()], listings: [...listings.values()], primary, found: !own.empty };
    }

    async function writeGrace(subscriptionId, partnerId, kind, graceUntil) {
        const targets = await findTargets(subscriptionId, partnerId, kind);
        for (const ref of targets.refs) {
            await ref.set({ paymentGraceUntil: graceUntil || fv.delete() }, { merge: true });
        }
        for (const { listingId, collectionName } of targets.listings) {
            await applyListingPatchEverywhere(partnerId, collectionName, listingId, {
                featureSpotlightGraceUntil: graceUntil || fv.delete(),
            });
        }
    }

    /**
     * Queue one email. The ID is per partner, type and day, so retries cannot send it
     * twice and two listings failing on the same day produce one email, not two.
     */
    async function queueEmail(type, partnerId) {
        const day = Math.floor(Date.now() / dayMs);
        try {
            await db.collection("partnerEmailQueue").doc(`${type}_${partnerId}_${day}`).create({
                type,
                partnerId,
                dedupeKey: `${type}:${partnerId}:${day}`,
                payload: {},
                status: "pending",
                createdAt: fv.serverTimestamp(),
            });
            return true;
        } catch (err) {
            if (alreadyExists(err)) return false;
            throw err;
        }
    }

    /** Send whatever is due. If the job was down and several are overdue, only one goes out. */
    async function sendDueEmails(record) {
        const onHold = record.status === "on_hold";
        const days = onHold ? (record.kind === "plan" ? ON_HOLD_EMAIL_DAYS : []) : PAYMENT_FAILED_EMAIL_DAYS;
        const type = onHold ? "partner_account_on_hold" : "partner_payment_failed";
        const startedAt = (onHold ? record.holdAt : record.firstFailedAt).toMillis();
        const sent = new Set(record.sentSteps || []);
        const due = days
            .filter((day) => startedAt + day * dayMs <= Date.now())
            .map((day) => `${type}_day_${day}`)
            .filter((step) => !sent.has(step));
        let queued = false;
        if (due.length) queued = await queueEmail(type, record.partnerId);
        due.forEach((step) => sent.add(step));
        const holdFinished = onHold && days.every((day) => sent.has(`${type}_day_${day}`));
        if (due.length || holdFinished) {
            await records.doc(record.id).set({
                sentSteps: [...sent],
                ...(due.length ? { lastEmailAt: fv.serverTimestamp() } : {}),
                ...(holdFinished ? { needsCheck: false } : {}),
            }, { merge: true });
        }
        return queued;
    }

    /** Begin the 7 days for a renewal invoice that was not paid. Safe to call repeatedly. */
    async function start(invoiceInput, { reason = "card" } = {}) {
        const invoice = await stripe.invoices.retrieve(invoiceInput.id);
        const subscriptionId = getInvoiceSubscriptionId(invoice);
        if (!subscriptionId || invoice.billing_reason !== "subscription_cycle") return { created: false, reason: "not_a_renewal" };
        const unpaid = invoice.status === "open" || (reason === "billing_address" && invoice.status === "draft");
        if (!unpaid) return { created: false, reason: "not_unpaid" };

        const subscription = await stripe.subscriptions.retrieve(subscriptionId);
        if (ENDED.has(statusOf(subscription))) return { created: false, reason: "subscription_ended" };

        const kind = (await isSpotlightSubscription(subscriptionId, subscription)) ? "spotlight" : "plan";
        let partnerId = String(subscription.metadata?.partnerId || "").trim() || null;
        if (!partnerId) {
            const snap = await db.collectionGroup(kind === "spotlight" ? "featuresCollection" : "planCollection")
                .where("stripeSubscriptionId", "==", subscriptionId)
                .limit(1)
                .get();
            partnerId = snap.empty ? null : partnerIdFromRef(snap.docs[0].ref);
        }
        if (!partnerId) return { created: false, reason: "no_partner" };
        const targets = await findTargets(subscriptionId, partnerId, kind);
        if (!targets.found) return { created: false, reason: "no_plan" };

        const now = Date.now();
        const graceUntil = admin.firestore.Timestamp.fromMillis(now + HOLD_AFTER_DAYS * dayMs);
        const created = await db.runTransaction(async (tx) => {
            const ref = records.doc(subscriptionId);
            const snap = await tx.get(ref);
            const existing = snap.exists ? snap.data() : null;
            // Stripe retries the same invoice, and a retry must not restart the 7 days.
            if (existing && (["grace", "on_hold"].includes(existing.status) || existing.invoiceId === invoice.id)) return false;
            tx.set(ref, {
                subscriptionId,
                partnerId,
                customerId: idOf(subscription.customer),
                kind,
                reason,
                invoiceId: invoice.id,
                listingId: targets.primary?.listingId || null,
                collectionName: targets.primary?.collectionName || null,
                planId: targets.primary?.planId || null,
                featureId: targets.primary?.featureId || null,
                status: "grace",
                needsCheck: true,
                firstFailedAt: admin.firestore.Timestamp.fromMillis(now),
                graceUntil,
                sentSteps: [],
                createdAt: fv.serverTimestamp(),
            });
            return true;
        });

        const record = await readRecord(subscriptionId);
        if (record.status === "grace") {
            // Repeated on every call so a crash halfway through is repaired by the next one.
            await writeGrace(subscriptionId, partnerId, kind, record.graceUntil);
            await sendDueEmails(record);
        }
        if (created) {
            await ensureFailedInvoiceTransaction(invoice, { partnerId, subscriptionId });
            console.log(`   ⏳ Payment recovery started for ${subscriptionId}; hold on ${graceUntil.toDate().toISOString()}`);
        }
        return { created, record };
    }

    async function markRecovered(record, invoice, { invoiceProcessed = false } = {}) {
        if (!invoiceProcessed && invoice?.status === "paid") {
            await processSubscriptionInvoicePaid(invoice, { partnerId: record.partnerId });
        }
        await writeGrace(record.subscriptionId, record.partnerId, record.kind, null);
        await records.doc(record.id).set({
            status: "recovered",
            needsCheck: false,
            recoveredAt: fv.serverTimestamp(),
        }, { merge: true });
        console.log(`   ✓ Payment recovered for ${record.subscriptionId}`);
        return { state: "recovered" };
    }

    async function close(record, closedReason) {
        await writeGrace(record.subscriptionId, record.partnerId, record.kind, null);
        await records.doc(record.id).set({
            status: "closed",
            closedReason,
            needsCheck: false,
            closedAt: fv.serverTimestamp(),
        }, { merge: true });
    }

    async function readStripeState(record) {
        const invoice = await stripe.invoices.retrieve(record.invoiceId);
        let subscription = null;
        try {
            subscription = await stripe.subscriptions.retrieve(record.subscriptionId);
        } catch (err) {
            if (!missing(err)) throw err;
        }
        if (!subscription || ENDED.has(statusOf(subscription))) return { state: "ended", subscription, invoice };
        if (LIVE.has(statusOf(subscription)) && !["open", "draft"].includes(invoice.status)) {
            return { state: "recovered", subscription, invoice };
        }
        return { state: "failing", subscription, invoice };
    }

    /** Re-read Stripe for one subscription and close its record if the payment went through. */
    async function refresh(subscriptionId, options = {}) {
        const record = subscriptionId ? await readRecord(subscriptionId) : null;
        if (!record || record.status !== "grace") return { state: record?.status || "none" };
        const current = await readStripeState(record);
        if (current.state === "recovered") return markRecovered(record, current.invoice, options);
        return { state: current.state };
    }

    async function unpaidInvoices(record) {
        const open = await stripe.invoices.list({ subscription: record.subscriptionId, status: "open", limit: 20 });
        return open.data
            .filter((inv) => inv.billing_reason === "subscription_cycle")
            .sort((a, b) => a.created - b.created);
    }

    /** Void the missed invoices. Returns false if one was paid at the last moment. */
    async function voidMissedInvoices(record) {
        for (const invoice of await unpaidInvoices(record)) {
            try {
                await stripe.invoices.voidInvoice(invoice.id);
            } catch (err) {
                const latest = await stripe.invoices.retrieve(invoice.id);
                if (latest.status === "paid") return false;
                if (latest.status !== "void") throw err;
            }
        }
        return true;
    }

    /** End billing and access. Throws if Stripe has not actually stopped, so it is retried. */
    async function endAccess(record, invoice) {
        await writeGrace(record.subscriptionId, record.partnerId, record.kind, null);
        await endFailedRenewalAccess(record.subscriptionId, invoice);
        try {
            const after = await stripe.subscriptions.retrieve(record.subscriptionId);
            if (!ENDED.has(statusOf(after))) throw new Error(`Subscription ${record.subscriptionId} is still ${after.status}`);
        } catch (err) {
            if (!missing(err)) throw err;
        }
    }

    async function putOnHold(record, invoice) {
        if (record.status === "grace") {
            if (!(await voidMissedInvoices(record))) return refresh(record.subscriptionId);
            // Saved before cancelling, so the cancellation webhook knows this was a hold.
            await records.doc(record.id).set({
                status: "on_hold",
                holdAt: admin.firestore.Timestamp.now(),
                accessEnded: false,
            }, { merge: true });
        }
        await endAccess(record, invoice);
        if (record.kind === "plan") {
            const { refs } = await findTargets(record.subscriptionId, record.partnerId, "plan");
            for (const ref of refs.filter((r) => r.parent.id === "planCollection")) {
                await ref.set({ paymentOnHoldAt: fv.serverTimestamp() }, { merge: true });
            }
        }
        await records.doc(record.id).set({ accessEnded: true }, { merge: true });
        await logAudit({
            partnerId: record.partnerId,
            action: record.kind === "plan" ? "ACCOUNT_ON_HOLD" : "SPOTLIGHT_ENDED_NONPAYMENT",
            details: record.kind === "plan"
                ? "Listing put on hold after 7 days without payment."
                : "Spotlight removed after 7 days without payment.",
            category: "billing",
            metadata: { subscriptionId: record.subscriptionId, invoiceId: record.invoiceId },
        });
        await sendDueEmails(await readRecord(record.id));
        return { state: "on_hold" };
    }

    /** Use the card the partner just saved for this subscription. True when it changed. */
    async function useNewestCard(subscription) {
        const customer = await stripe.customers.retrieve(idOf(subscription.customer));
        const card = customer.deleted ? null : idOf(customer.invoice_settings?.default_payment_method);
        if (!card || card === idOf(subscription.default_payment_method)) return false;
        await stripe.subscriptions.update(subscription.id, { default_payment_method: card });
        return true;
    }

    /** Charge what is owed now. Returns an error message for the partner, or null. */
    async function chargeNow(record) {
        try {
            const invoice = await stripe.invoices.retrieve(record.invoiceId);
            // A draft here means tax could not be worked out until the address was fixed.
            if (invoice.status === "draft") await stripe.invoices.finalizeInvoice(invoice.id);
            for (const open of await unpaidInvoices(record)) await stripe.invoices.pay(open.id);
            return null;
        } catch (err) {
            console.warn(`   ⚠ Retry for ${record.subscriptionId} did not go through:`, err?.message || err);
            return err?.type === "StripeCardError"
                ? err.message
                : "The payment could not be completed. Check your card and billing address.";
        }
    }

    async function step(record) {
        if (record.status === "on_hold") {
            if (!record.accessEnded) return putOnHold(record, await stripe.invoices.retrieve(record.invoiceId));
            await sendDueEmails(record);
            return { state: "on_hold" };
        }
        let current = await readStripeState(record);
        if (current.state === "failing" && await useNewestCard(current.subscription)) {
            // They saved a card but closed the page before coming back to the dashboard.
            await chargeNow(record);
            current = await readStripeState(record);
        }
        if (current.state === "recovered") return markRecovered(record, current.invoice);
        if (current.state === "ended") return subscriptionEnded(record, current.subscription, current.invoice);
        if (record.graceUntil.toMillis() <= Date.now()) return putOnHold(record, current.invoice);
        await sendDueEmails(record);
        return { state: "grace" };
    }

    async function subscriptionEnded(record, subscription, invoice) {
        // Stripe can be set to cancel after its own retries. That is still a hold.
        if (subscription?.cancellation_details?.reason === "payment_failed") {
            return putOnHold(record, invoice || await stripe.invoices.retrieve(record.invoiceId));
        }
        await close(record, "subscription_cancelled");
        return { state: "closed" };
    }

    let running = false;

    /** Hourly job. */
    async function runDue() {
        if (running) return { skipped: "already_running" };
        running = true;
        const summary = { started: 0, checked: 0, states: {}, errors: [] };
        try {
            // Safety net for a payment_failed webhook that never arrived.
            for (const status of ["past_due", "unpaid"]) {
                for await (const subscription of stripe.subscriptions.list({ status, limit: 100, expand: ["data.latest_invoice"] })) {
                    const invoice = subscription.latest_invoice;
                    if (invoice?.status !== "open" || !Number(invoice.attempt_count || 0)) continue;
                    try {
                        const result = await start(invoice);
                        if (result.created) summary.started += 1;
                    } catch (err) {
                        summary.errors.push({ subscriptionId: subscription.id, error: err?.message || String(err) });
                    }
                }
            }
            const due = await records.where("needsCheck", "==", true).get();
            for (const doc of due.docs) {
                summary.checked += 1;
                try {
                    const { state } = await step({ id: doc.id, ...doc.data() });
                    summary.states[state] = (summary.states[state] || 0) + 1;
                } catch (err) {
                    console.error(`payment recovery ${doc.id}:`, err?.message || err);
                    summary.errors.push({ subscriptionId: doc.id, error: err?.message || String(err) });
                }
            }
        } finally {
            running = false;
        }
        return summary;
    }

    async function recordsForPartner(partnerId, status) {
        const snap = await records.where("partnerId", "==", partnerId).get();
        return snap.docs.map((doc) => ({ id: doc.id, ...doc.data() })).filter((record) => record.status === status);
    }

    /** After the partner updates their card or address: charge what is owed right away. */
    async function retryForPartner(partnerId) {
        const failing = await recordsForPartner(partnerId, "grace");
        const result = { owed: failing.length, paid: 0, error: null };
        for (const record of failing) {
            const current = await readStripeState(record);
            if (current.state === "failing") {
                await useNewestCard(current.subscription);
                const error = await chargeNow(record);
                if (error) result.error = error;
            }
            const { state } = await refresh(record.subscriptionId);
            if (state === "recovered") result.paid += 1;
        }
        // Stripe's webhook may have closed the record a moment before this call.
        const justRecovered = (await recordsForPartner(partnerId, "recovered"))
            .filter((record) => record.recoveredAt && Date.now() - record.recoveredAt.toMillis() < 2 * 60 * 1000);
        result.paid = Math.max(result.paid, justRecovered.length);
        result.owed = Math.max(result.owed, result.paid);
        return result;
    }

    /** The partner bought the held listing or spotlight again. */
    async function closeAfterRepurchase(session) {
        const meta = session?.metadata || {};
        const partnerId = String(meta.partnerId || session?.client_reference_id || "").trim();
        if (!partnerId || !meta.listingId || session.mode !== "subscription") return;
        if (!meta.featureId) {
            // The admin view keeps showing "Failed Payment" while the listing carries this flag.
            const collections = new Set(meta.collectionName ? [meta.collectionName] : []);
            const plans = await db.collection("partnersCollection").doc(partnerId)
                .collection("planCollection").where("listingId", "==", meta.listingId).get();
            for (const doc of plans.docs) if (doc.data()?.collectionName) collections.add(doc.data().collectionName);
            for (const collectionName of collections) {
                await applyListingPatchEverywhere(partnerId, collectionName, meta.listingId, { endedForNonpayment: fv.delete() });
            }
        }
        for (const record of await recordsForPartner(partnerId, "on_hold")) {
            if (record.listingId !== meta.listingId || record.subscriptionId === idOf(session.subscription)) continue;
            // Buying a spotlight does not settle a plan that is on hold.
            if (meta.featureId && record.kind === "plan") continue;
            await close(record, "repurchased");
            const { refs } = await findTargets(record.subscriptionId, partnerId, record.kind);
            for (const ref of refs) await ref.set({ paymentOnHoldAt: fv.delete() }, { merge: true });
        }
    }

    /** The partner cancelled during the 7 days: stop now, charge nothing, send nothing more. */
    async function cancelDuringGrace(subscriptionId) {
        const record = subscriptionId ? await readRecord(subscriptionId) : null;
        if (!record || record.status !== "grace") return false;
        if (!(await voidMissedInvoices(record))) {
            await refresh(subscriptionId);
            return false;
        }
        const invoice = await stripe.invoices.retrieve(record.invoiceId);
        await close(record, "cancelled_by_partner");
        await endAccess(record, invoice);
        const { refs } = await findTargets(subscriptionId, record.partnerId, record.kind);
        for (const ref of refs.filter((r) => r.parent.id === "planCollection")) {
            await ref.set({ endedForNonpayment: fv.delete(), cancelAtPeriodEnd: true }, { merge: true });
        }
        return true;
    }

    async function handleWebhookEvent(event) {
        const object = event.data.object;
        if (event.type === "invoice.payment_failed") {
            await start(object);
        } else if (event.type === "invoice.finalization_failed") {
            await start(object, { reason: "billing_address" });
        } else if (event.type === "invoice.paid") {
            await refresh(getInvoiceSubscriptionId(object), { invoiceProcessed: true });
        } else if (event.type === "customer.subscription.updated" && LIVE.has(statusOf(object))) {
            await refresh(object.id);
        } else if (event.type === "customer.subscription.deleted") {
            const record = await readRecord(object.id);
            if (record?.status === "grace") await subscriptionEnded(record, object, null);
        } else if (event.type === "checkout.session.completed") {
            await closeAfterRepurchase(object);
        }
    }

    return {
        start,
        refresh,
        runDue,
        retryForPartner,
        recordsForPartner,
        closeAfterRepurchase,
        cancelDuringGrace,
        handleWebhookEvent,
        useNewestCard,
    };
}

/** True while a failed renewal is inside its 7 days. */
export function isInPaymentGrace(data) {
    const until = data?.paymentGraceUntil;
    const millis = typeof until?.toMillis === "function" ? until.toMillis() : new Date(until || 0).getTime();
    return Number.isFinite(millis) && millis > Date.now();
}
