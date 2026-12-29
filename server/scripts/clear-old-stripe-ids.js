/**
 * One-off, for moving to a different Stripe account: clear the Stripe IDs that
 * belong to the old account from partners, listings, plans and features.
 *
 * Run it AFTER server/.env has the NEW account's key. Every stored ID is looked up
 * in that account and only the ones it does not have are cleared, so anything
 * bought on the new account is left alone. Listings stay as they are, and
 * transactions keep their old IDs as payment history.
 *
 * Preview (default, changes nothing):
 *   node server/scripts/clear-old-stripe-ids.js --account=acct_NEW
 *
 * Apply (writes a backup to server/migration-logs first):
 *   node server/scripts/clear-old-stripe-ids.js --account=acct_NEW --apply
 */
import admin from "firebase-admin";
import Stripe from "stripe";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { dirname, resolve } from "path";
import { fileURLToPath } from "url";

const SERVER_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APPLY = process.argv.includes("--apply");
const EXPECTED_ACCOUNT = (process.argv.find((arg) => arg.startsWith("--account=")) || "").split("=")[1] || "";

function loadEnvFile(filePath) {
    if (!existsSync(filePath)) return;
    for (const line of readFileSync(filePath, "utf8").split("\n")) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const eq = trimmed.indexOf("=");
        if (eq <= 0) continue;
        const key = trimmed.slice(0, eq).trim();
        if (!process.env[key]) process.env[key] = trimmed.slice(eq + 1).trim();
    }
}

loadEnvFile(resolve(SERVER_DIR, ".env"));

const LISTING_FIELDS = {
    stripeCustomerId: "customer",
    stripeSubscriptionId: "subscription",
    featureSpotlightStripeSubscriptionId: "subscription",
    featureSpotlightSubscriptionItemId: "item",
};
const TARGETS = [
    {
        name: "partnersCollection",
        fields: { stripeCustomerId: "customer", stripeSubscriptionId: "subscription", stripeTestClockId: "clock" },
    },
    { name: "eventsCollection", fields: LISTING_FIELDS },
    { name: "jobsCollection", fields: LISTING_FIELDS },
    { name: "consultingServicesCollection", fields: LISTING_FIELDS },
    { name: "consultingCollection", fields: LISTING_FIELDS },
    { name: "businessOfferingsCollection", fields: LISTING_FIELDS, group: true },
    {
        name: "planCollection",
        group: true,
        fields: { stripeCustomerId: "customer", stripeSubscriptionId: "subscription", sessionId: "session" },
    },
    {
        name: "featuresCollection",
        group: true,
        fields: {
            stripeCustomerId: "customer",
            stripeSubscriptionId: "subscription",
            subscriptionItemId: "item",
            restoredFromSubscriptionId: "subscription",
            sessionId: "session",
        },
    },
];
const ID_PREFIX = { customer: "cus_", subscription: "sub_", item: "si_", clock: "clock_", session: "cs_" };

function idOf(value) {
    const raw = typeof value === "string" ? value : value?.id;
    return typeof raw === "string" ? raw.trim() : "";
}

function initAdmin() {
    const keyPath = resolve(SERVER_DIR, "pharmasocii_admin.json");
    admin.initializeApp({
        credential: existsSync(keyPath)
            ? admin.credential.cert(JSON.parse(readFileSync(keyPath, "utf8")))
            : admin.credential.applicationDefault(),
        projectId: "pharmasocii",
    });
}

/** True when this account owns the ID. Anything other than a clear "not found" stops the run. */
async function existsInAccount(stripe, kind, id, attempt = 0) {
    try {
        if (kind === "customer") await stripe.customers.retrieve(id);
        else if (kind === "subscription") await stripe.subscriptions.retrieve(id);
        else if (kind === "item") await stripe.subscriptionItems.retrieve(id);
        else if (kind === "session") await stripe.checkout.sessions.retrieve(id);
        else await stripe.testHelpers.testClocks.retrieve(id);
        return true;
    } catch (err) {
        if (err?.code === "resource_missing" || err?.statusCode === 404) return false;
        // A live key cannot open test-mode IDs, and test clocks do not exist in live mode at all.
        if (/similar object exists in (test|live) mode|test clock|testmode|test mode/i.test(String(err?.message || ""))) {
            return false;
        }
        if (err?.statusCode === 429 && attempt < 8) {
            await new Promise((done) => setTimeout(done, 1000 * (attempt + 1)));
            return existsInAccount(stripe, kind, id, attempt + 1);
        }
        throw err;
    }
}

async function mapLimit(items, limit, worker) {
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (next < items.length) {
            const index = next;
            next += 1;
            await worker(items[index]);
        }
    }));
}

async function main() {
    const stripeKey = process.env.STRIPE_SECRET_KEY;
    if (!stripeKey) throw new Error("STRIPE_SECRET_KEY is not set.");
    const stripe = new Stripe(stripeKey, { maxNetworkRetries: 4 });
    const account = await stripe.accounts.retrieve();
    console.log(`Stripe account: ${account.id} (${account.settings?.dashboard?.display_name || "no name"})`);
    console.log(`Mode: ${stripeKey.includes("_live_") ? "LIVE" : "test"} | ${APPLY ? "APPLY" : "PREVIEW, nothing will be changed"}`);

    if (EXPECTED_ACCOUNT && EXPECTED_ACCOUNT !== account.id) {
        throw new Error(`server/.env is using ${account.id}, not ${EXPECTED_ACCOUNT}. Nothing was changed.`);
    }
    if (APPLY && !EXPECTED_ACCOUNT) {
        throw new Error("Add --account=acct_... with the NEW account's ID to apply. Nothing was changed.");
    }

    initAdmin();
    const db = admin.firestore();

    const found = [];
    const unique = new Map();
    for (const target of TARGETS) {
        const snap = await (target.group ? db.collectionGroup(target.name) : db.collection(target.name)).get();
        for (const doc of snap.docs) {
            const data = doc.data() || {};
            const ids = [];
            for (const [field, kind] of Object.entries(target.fields)) {
                const id = idOf(data[field]);
                // Some sessionId values are internal keys, not Stripe IDs.
                if (!id.startsWith(ID_PREFIX[kind])) continue;
                ids.push({ field, kind, id });
                unique.set(`${kind}:${id}`, { kind, id });
            }
            if (ids.length) found.push({ target: target.name, doc, data, ids });
        }
    }

    console.log(`Checking ${unique.size} different IDs from ${found.length} records against this account...`);
    const owned = new Set();
    await mapLimit([...unique.entries()], 5, async ([key, { kind, id }]) => {
        if (await existsInAccount(stripe, kind, id)) owned.add(key);
    });

    const changes = [];
    const totals = {};
    let kept = 0;
    for (const { target, doc, data, ids } of found) {
        const fields = {};
        for (const { field, kind, id } of ids) {
            if (owned.has(`${kind}:${id}`)) {
                kept += 1;
                continue;
            }
            fields[field] = data[field];
            totals[`${target}.${field}`] = (totals[`${target}.${field}`] || 0) + 1;
        }
        if (!Object.keys(fields).length) continue;
        // Without a subscription, a stored "active" status would keep the plan live past its
        // end date. Removing it makes the plan end on the date the partner paid through.
        const status = String(data.stripeSubscriptionStatus || "").toLowerCase();
        if (target === "planCollection" && fields.stripeSubscriptionId && ["active", "trialing", "past_due"].includes(status)) {
            fields.stripeSubscriptionStatus = data.stripeSubscriptionStatus;
            totals["planCollection.stripeSubscriptionStatus"] = (totals["planCollection.stripeSubscriptionStatus"] || 0) + 1;
        }
        changes.push({ ref: doc.ref, path: doc.ref.path, fields });
    }

    console.table(totals);
    console.log(`${changes.length} records would change. ${kept} IDs belong to this account and stay.`);

    if (!APPLY) {
        console.log("Preview only. Nothing was changed.");
        return;
    }
    if (!changes.length) return;

    const logDir = resolve(SERVER_DIR, "migration-logs");
    mkdirSync(logDir, { recursive: true });
    const backupPath = resolve(logDir, `old-stripe-ids-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
    writeFileSync(backupPath, JSON.stringify(changes.map(({ path, fields }) => ({ path, fields })), null, 2));
    console.log(`Backup of the old values: ${backupPath}`);

    for (let i = 0; i < changes.length; i += 400) {
        const batch = db.batch();
        for (const change of changes.slice(i, i + 400)) {
            batch.update(change.ref, Object.fromEntries(
                Object.keys(change.fields).map((field) => [field, admin.firestore.FieldValue.delete()]),
            ));
        }
        await batch.commit();
        console.log(`Cleared ${Math.min(i + 400, changes.length)} of ${changes.length}`);
    }
}

main().then(() => process.exit(0)).catch((err) => {
    console.error("Stopped:", err?.message || err);
    process.exit(1);
});
