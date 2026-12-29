/**
 * Create the webhook endpoint on the Stripe account whose key is in server/.env.
 * Run once in test mode and once with the live key.
 *
 * Preview (default, changes nothing):
 *   node server/scripts/setup-stripe-webhook.js --url=https://YOUR-SERVER/api/webhook
 *
 * Create it and print the signing secret for STRIPE_WEBHOOK_SECRET:
 *   node server/scripts/setup-stripe-webhook.js --url=https://YOUR-SERVER/api/webhook --apply
 */
import Stripe from "stripe";
import { existsSync, readFileSync } from "fs";
import { dirname, resolve } from "path";
import { fileURLToPath } from "url";

// Must match the version stripe-node 17 uses, so events arrive in the shape the server reads.
const API_VERSION = "2025-02-24.acacia";
const EVENTS = [
    "checkout.session.completed",
    "checkout.session.async_payment_failed",
    "checkout.session.expired",
    "invoice.paid",
    "invoice.payment_failed",
    "invoice.finalization_failed",
    "customer.subscription.updated",
    "customer.subscription.deleted",
];

const envPath = resolve(dirname(fileURLToPath(import.meta.url)), "..", ".env");
if (!process.env.STRIPE_SECRET_KEY && existsSync(envPath)) {
    const line = readFileSync(envPath, "utf8").split("\n").find((l) => l.trim().startsWith("STRIPE_SECRET_KEY="));
    if (line) process.env.STRIPE_SECRET_KEY = line.slice(line.indexOf("=") + 1).trim();
}

const url = (process.argv.find((arg) => arg.startsWith("--url=")) || "").slice("--url=".length);
const apply = process.argv.includes("--apply");
const key = process.env.STRIPE_SECRET_KEY;

if (!key || !/^https:\/\/.+\/api\/webhook$/.test(url)) {
    console.error("Needs STRIPE_SECRET_KEY in server/.env and --url=https://YOUR-SERVER/api/webhook");
    process.exit(1);
}

const stripe = new Stripe(key, { apiVersion: API_VERSION });
const account = await stripe.accounts.retrieve();
const name = account.settings?.dashboard?.display_name || account.business_profile?.name || "";
console.log(`Account: ${account.id} ${name} (${key.includes("_live_") ? "LIVE" : "test"})`);

const existing = await stripe.webhookEndpoints.list({ limit: 100 });
for (const endpoint of existing.data) {
    console.log(`Existing: ${endpoint.id} ${endpoint.url} ${endpoint.status} ${endpoint.api_version || "account default"}`);
}

if (existing.data.some((endpoint) => endpoint.url === url)) {
    // Stripe shows a signing secret only once, and two endpoints would process everything twice.
    console.log("This URL already has a webhook. Nothing was created.");
} else if (!apply) {
    console.log(`Would create: ${url}\n  ${EVENTS.join("\n  ")}\nAdd --apply to create it.`);
} else {
    const created = await stripe.webhookEndpoints.create({ url, enabled_events: EVENTS, api_version: API_VERSION });
    console.log(`Created ${created.id}\nSTRIPE_WEBHOOK_SECRET=${created.secret}`);
}
