/**
 * Scheduled cleanup: remove spotlight fields after featureSpotlightAccessEnd.
 * advanceStaleTestClocks calls Render for accelerated 4-day test renewals.
 * Community: comment counts, spam thresholds, spam-block release.
 * Member emails: onMemberDocumentCreatedVerificationMirror (activation) +
 * requestVerificationEmailCc (resend) + sendPasswordResetEmail (forgot password).
 * Activation emails and verification links stay on the admin log only until the
 * account is activated, then they are removed. cleanupEmailLog sweeps leftovers.
 *
 * Partner emails: onPartnerEmailQueued (partnerEmailQueue) + onPartnerProfileUpdated.
 * The admin log shows plan and profile-change emails only. cleanupEmailLog deletes
 * partner log rows after 30 days. Welcome/plan emails are enqueued by the Stripe
 * server after paid checkout. Payment-failed and on-hold emails are enqueued by
 * server/paymentRecovery.js, which processPaymentRecovery runs every hour.
 *
 * Deploy: cd functions && npm install && cd .. && firebase deploy --only functions,firestore:rules,firestore:indexes
 *
 * Production SMTP (required to deliver mail): set on Cloud Functions:
 *   SMTP_HOST=smtp.gmail.com  SMTP_PORT=465  SMTP_USER=...  SMTP_PASS=app-password  SMTP_FROM=...
 * Optional QA: VERIFICATION_CC_EMAIL=you@...,... (CC'd on every transactional email with the real subject).
 * COMMUNITY_EMAIL_CC_ALL is deprecated — CC is on by default whenever VERIFICATION_CC_EMAIL is set.
 *
 * Keep logic aligned with server/cleanupExpiredSpotlights.js (HTTP cron fallback).
 */
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { onDocumentCreated, onDocumentUpdated } = require("firebase-functions/v2/firestore");
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const admin = require("firebase-admin");
const nodemailer = require("nodemailer");

if (!admin.apps.length) {
    admin.initializeApp();
}

const db = admin.firestore();
const FieldValue = admin.firestore.FieldValue;

const listingClearPayload = () => ({
    isFeatured: false,
    featureSpotlightCancelPending: FieldValue.delete(),
    featureSpotlightAccessEnd: FieldValue.delete(),
    featureSpotlightPaidThrough: FieldValue.delete(),
    featureSpotlightBillingPeriodStart: FieldValue.delete(),
    lastFeaturePaymentReceivedAt: FieldValue.delete(),
    featureSpotlightStripeSubscriptionId: FieldValue.delete(),
    featureSpotlightSubscriptionItemId: FieldValue.delete(),
    updatedAt: FieldValue.serverTimestamp(),
});

async function deactivateFeaturesForListing(listingDoc) {
    const path = listingDoc.ref.path || "";
    let partnerId = null;
    const parts = path.split("/");
    if (parts[0] === "partnersCollection" && parts[1]) {
        partnerId = parts[1];
    } else {
        partnerId = String(listingDoc.data()?.partnerId || "").trim() || null;
    }
    if (!partnerId) return;

    const listingId = listingDoc.id;
    const featSnap = await db
        .collection("partnersCollection")
        .doc(partnerId)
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
                cancelPending: FieldValue.delete(),
                deactivatedAt: FieldValue.serverTimestamp(),
            },
            { merge: true },
        );
    }
}

async function cleanupCollectionGroup(collectionId, useCollectionGroup) {
    const now = admin.firestore.Timestamp.now();
    let snap;
    if (useCollectionGroup) {
        snap = await db
            .collectionGroup(collectionId)
            .where("featureSpotlightCancelPending", "==", true)
            .where("featureSpotlightAccessEnd", "<=", now)
            .get();
    } else {
        snap = await db
            .collection(collectionId)
            .where("featureSpotlightCancelPending", "==", true)
            .where("featureSpotlightAccessEnd", "<=", now)
            .get();
    }
    let n = 0;
    for (const doc of snap.docs) {
        await doc.ref.set(listingClearPayload(), { merge: true });
        await deactivateFeaturesForListing(doc);
        n += 1;
    }
    return n;
}

async function runCleanup() {
    const top = ["eventsCollection", "jobsCollection", "consultingServicesCollection", "consultingCollection"];
    let total = 0;
    for (const col of top) {
        total += await cleanupCollectionGroup(col, false);
    }
    total += await cleanupCollectionGroup("businessOfferingsCollection", true);
    console.log(`cleanupExpiredSpotlights: updated ${total} listing(s).`);
    return total;
}

exports.cleanupExpiredSpotlights = onSchedule(
    {
        schedule: "every 60 minutes",
        timeZone: "Etc/UTC",
        retryCount: 1,
    },
    async () => {
        await runCleanup();
    }
);

/**
 * Ask the billing server to advance stale Stripe test clocks so 4-day test
 * subscriptions renew. Keeps Stripe/test-clock logic on Render; Firebase only schedules.
 *
 * Env (functions/.env.pharmasocii or Cloud Console):
 *   BILLING_API_URL=https://pharmasocii.onrender.com
 *   CRON_SECRET=<same value as server CRON_SECRET>
 */
exports.advanceStaleTestClocks = onSchedule(
    {
        // Check every 6 hours so a failed run does not leave test renewals stuck.
        schedule: "every 6 hours",
        timeZone: "Etc/UTC",
        retryCount: 1,
        timeoutSeconds: 120,
        region: "us-central1",
    },
    async () => {
        // 202 = accepted for background processing (long catch-ups).
        await callBillingServer("/api/cron/advance-stale-test-clocks");
    }
);

/** POST to the billing server with the shared secret. Skips quietly when the secret is not set. */
async function callBillingServer(path, body = {}, timeoutMs = 60000) {
    const baseUrl = String(process.env.BILLING_API_URL || "https://pharmasocii.onrender.com").replace(/\/$/, "");
    const cronSecret = process.env.CRON_SECRET;
    if (!cronSecret || cronSecret === "replace-with-shared-secret") {
        console.warn(`${path}: CRON_SECRET missing or still placeholder; skipping.`);
        return;
    }
    const res = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-cron-secret": cronSecret },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    if (!res.ok) {
        console.error(`${path} failed`, res.status, text);
        throw new Error(`${path} HTTP ${res.status}`);
    }
    console.log(`${path} ok`, res.status, text);
}

/** Failed renewals: send due emails, notice payments, and apply the hold on day 7. */
exports.processPaymentRecovery = onSchedule(
    {
        schedule: "every 60 minutes",
        timeZone: "Etc/UTC",
        retryCount: 2,
        timeoutSeconds: 300,
        region: "us-central1",
    },
    async () => {
        await callBillingServer("/api/cron/process-payment-recovery", {}, 280000);
    }
);

/** Profile fields that are copied to the partner's Stripe customer. */
const STRIPE_PROFILE_FIELDS = [
    "businessName", "companyName", "primaryName", "firstName", "lastName",
    "primaryEmail", "billingEmailAddress", "phoneNumber", "businessPhoneNumber",
    "businessAddress", "addressHtml", "businessCountry", "VAT_ABN_EIN_businessId", "businessId",
];

/** Runs for profile edits by the partner and by an admin. */
exports.syncPartnerProfileToStripe = onDocumentUpdated(
    {
        document: "partnersCollection/{partnerId}",
        region: "us-central1",
    },
    async (event) => {
        const before = event.data?.before?.data() || {};
        const after = event.data?.after?.data() || {};
        if (!after.stripeCustomerId) return;
        const changed = STRIPE_PROFILE_FIELDS.some(
            (field) => String(before[field] || "").trim() !== String(after[field] || "").trim(),
        );
        if (!changed) return;
        await callBillingServer("/api/cron/sync-partner-customer", { partnerId: event.params.partnerId });
    },
);

const SPAM_THRESHOLD = 3;
const BLOCK_DAYS = 30;

function computeSpamBlockEnd(startDate) {
    const until = new Date(startDate.getTime());
    until.setDate(until.getDate() + BLOCK_DAYS);
    return until;
}
const { renderEmail } = require("./emailTemplates");

function parseVerificationCcEmails() {
    const raw =
        process.env.VERIFICATION_CC_EMAIL ||
        "simrankaurkanda42@gmail.com,singhamyw@outlook.com";
    return raw
        .split(/[,;]+/)
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean);
}

const VERIFICATION_CC_EMAILS = parseVerificationCcEmails();
/** Comma-separated CC list for Firestore logs and display. */
const VERIFICATION_CC_EMAIL = VERIFICATION_CC_EMAILS.join(", ");
/** @deprecated CC is always applied via VERIFICATION_CC_EMAIL when set; kept for env compatibility. */
const COMMUNITY_EMAIL_CC_ALL = process.env.COMMUNITY_EMAIL_CC_ALL !== "false";
void COMMUNITY_EMAIL_CC_ALL;
/** Must be an authorized domain in Firebase Auth (e.g. pharmasocii.com, pharmasocii.firebaseapp.com or localhost). */
const APP_PUBLIC_URL =
    process.env.APP_PUBLIC_URL || "https://pharmasocii.com";

function escapeHtmlVerification(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Parse SMTP_FROM env (plain email or `Name <email>`) for nodemailer. */
function getNodemailerFrom() {
    const raw = String(process.env.SMTP_FROM || process.env.SMTP_USER || "").trim();
    if (!raw) return null;
    const angle = raw.match(/<([^>]+)>/);
    if (angle) {
        const name = raw.replace(/<[^>]+>/, "").trim().replace(/^["']|["']$/g, "") || "Pharmasocii";
        return `"${name}" <${angle[1].trim()}>`;
    }
    return `"Pharmasocii" <${raw}>`;
}

async function recountActiveCommentCount(postId) {
    const commentsSnap = await db
        .collection("postsCollection")
        .doc(postId)
        .collection("commentsCollection")
        .get();
    let count = 0;
    for (const c of commentsSnap.docs) {
        if (c.data().archived !== true) count += 1;
    }
    await db.collection("postsCollection").doc(postId).update({ commentCount: count });
    return count;
}

async function archiveCommentWithReplies(postId, commentId, reason, archivedAt) {
    const commentsSnap = await db
        .collection("postsCollection")
        .doc(postId)
        .collection("commentsCollection")
        .get();
    let batch = db.batch();
    let batchOps = 0;
    let archived = 0;
    const archivedAtValue = archivedAt || FieldValue.serverTimestamp();
    for (const c of commentsSnap.docs) {
        const data = c.data();
        if (data.archived === true) continue;
        const isParent = c.id === commentId;
        const isReply = data.parentCommentId === commentId;
        if (!isParent && !isReply) continue;
        const update = {
            archived: true,
            archivedAt: archivedAtValue,
            archivedReason: isReply ? "parent_archived" : reason || "admin",
        };
        batch.update(c.ref, update);
        batchOps += 1;
        archived += 1;
        if (batchOps >= 450) {
            await batch.commit();
            batch = db.batch();
            batchOps = 0;
        }
    }
    if (batchOps > 0) await batch.commit();
    return archived;
}

async function restoreCommentWithReplies(postId, commentId) {
    const commentsSnap = await db
        .collection("postsCollection")
        .doc(postId)
        .collection("commentsCollection")
        .get();
    let batch = db.batch();
    let batchOps = 0;
    let restored = 0;
    for (const c of commentsSnap.docs) {
        const data = c.data();
        if (data.archived !== true) continue;
        const isParent = c.id === commentId;
        const isReply = data.parentCommentId === commentId && data.archivedReason === "parent_archived";
        if (!isParent && !isReply) continue;
        const update = {
            archived: false,
            archivedReason: FieldValue.delete(),
            archivedAt: FieldValue.delete(),
        };
        if (isParent) {
            update.spamReportCount = 0;
            update.reportedBy = [];
        }
        batch.update(c.ref, update);
        batchOps += 1;
        restored += 1;
        if (batchOps >= 450) {
            await batch.commit();
            batch = db.batch();
            batchOps = 0;
        }
    }
    if (batchOps > 0) await batch.commit();
    return restored;
}

async function archiveAllCommentsForPost(postId) {
    const commentsSnap = await db
        .collection("postsCollection")
        .doc(postId)
        .collection("commentsCollection")
        .get();
    const batch = db.batch();
    let n = 0;
    for (const c of commentsSnap.docs) {
        if (c.data().archived === true) continue;
        batch.update(c.ref, { archived: true, archivedReason: "post_archived" });
        n += 1;
    }
    if (n > 0) await batch.commit();
    return n;
}

/** Restore comments archived only because their parent post was archived (not independently spam-removed). */
async function restoreCommentsArchivedForPost(postId) {
    const commentsSnap = await db
        .collection("postsCollection")
        .doc(postId)
        .collection("commentsCollection")
        .get();
    let batch = db.batch();
    let batchOps = 0;
    let restored = 0;
    for (const c of commentsSnap.docs) {
        const data = c.data();
        if (data.archived !== true || data.archivedReason !== "post_archived") continue;
        batch.update(c.ref, {
            archived: false,
            archivedReason: FieldValue.delete(),
            archivedAt: FieldValue.delete(),
        });
        batchOps += 1;
        restored += 1;
        if (batchOps >= 450) {
            await batch.commit();
            batch = db.batch();
            batchOps = 0;
        }
    }
    if (batchOps > 0) await batch.commit();
    return restored;
}

function buildSpamCountUpdate(existingData, reporterId) {
    const reportedBy = Array.isArray(existingData?.reportedBy) ? existingData.reportedBy : [];
    if (reportedBy.includes(reporterId)) {
        return { duplicate: true, update: null, nextCount: existingData?.spamReportCount || 0 };
    }
    const next = (existingData?.spamReportCount || 0) + 1;
    return {
        duplicate: false,
        nextCount: next,
        update: {
            spamReportCount: next,
            reportedBy: [...reportedBy, reporterId],
        },
    };
}

function memberTimestampToDate(value) {
    if (!value) return null;
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
    if (typeof value.toDate === "function") {
        const d = value.toDate();
        return d instanceof Date && !Number.isNaN(d.getTime()) ? d : null;
    }
    if (typeof value.seconds === "number") {
        const d = new Date(value.seconds * 1000);
        return Number.isNaN(d.getTime()) ? null : d;
    }
    return null;
}

/** Timestamp of the spam report doc — used as block/archive start on the 3rd strike only. */
function resolveReportCreatedAt(snap, data) {
    if (snap?.createTime?.toDate) {
        const created = snap.createTime.toDate();
        if (created instanceof Date && !Number.isNaN(created.getTime())) return created;
    }
    const fromField = memberTimestampToDate(data?.createdAt);
    if (fromField) return fromField;
    return new Date();
}

/** Account cannot post/comment — spam block or admin hold. Reports while restricted do not move counters or extend blocks. */
function isMemberSpamRestricted(data) {
    if (!data) return false;
    if (data.accountStatus === "spam_blocked" || data.accountStatus === "admin_hold") return true;
    const until = memberTimestampToDate(data.spamBlockUntil);
    if (until && until.getTime() > Date.now()) return true;
    return false;
}

async function sendAccountActivationEmail(userId, userEmail, userName, verifyLink, options = {}) {
    const { forceResend = false } = options;
    if (!verifyLink || !userEmail) return { sent: false };

    if (!forceResend && userId) {
        const pending = await db.collection("pendingVerifications").doc(userId).get();
        // Admin SDK DocumentSnapshot uses `.exists` (boolean property), not `.exists()`.
        if (pending.exists && pending.data()?.activationEmailSentAt) {
            return { sent: false, skipped: "already_sent" };
        }
    }

    try {
        let firstName = null;
        let displayName = userName;
        if (userId) {
            const profile = await getMemberEmailAndName(userId);
            firstName = profile.firstName;
            displayName = profile.userName || userName;
        } else if (userName) {
            const trimmed = String(userName).trim();
            firstName = trimmed.includes(" ") ? trimmed.split(/\s+/)[0] : trimmed;
        }
        await sendCommunityEmail({
            type: "account_activation",
            toEmail: userEmail,
            payload: { userName: displayName, firstName, verifyLink },
            link: verifyLink,
            userId,
            audience: "member",
        });
        if (userId) {
            await updatePendingVerificationDoc(userId, {
                activationEmailSentAt: FieldValue.serverTimestamp(),
            });
        }
        return { sent: true };
    } catch (mailErr) {
        console.error("sendAccountActivationEmail", userId, userEmail, mailErr);
        return { sent: false, error: mailErr?.message || String(mailErr) };
    }
}

async function sendCommunityEmail({ type, toEmail, payload, link, cc = [], userId, audience }) {
    if (!toEmail) return;
    const mergedPayload = {
        ...(payload || {}),
        ...(link ? { verifyLink: link, resetLink: link } : {}),
    };
    const { subject, text, html } = renderEmail(type, mergedPayload);
    // CC admin/QA addresses on the same message (same subject/body as the recipient).
    // Never CC password-reset emails: the link in them lets anyone who reads it take over the account.
    const internalCc = type === "password_reset" ? [] : VERIFICATION_CC_EMAILS;
    const ccList = Array.from(new Set([...(cc || []), ...internalCc].map((a) => String(a || "").trim()).filter(Boolean)))
        .filter((addr) => addr.toLowerCase() !== String(toEmail).trim().toLowerCase());
    const ccTo = ccList.length ? ccList.join(", ") : null;

    const logEntry = {
        type,
        toEmail,
        subject,
        bodyText: text,
        link: link || null,
        payload: payload || {},
        ccTo: ccTo || null,
        createdAt: FieldValue.serverTimestamp(),
    };
    if (userId) logEntry.userId = userId;
    if (audience) logEntry.audience = audience;
    await db.collection("emailLogCollection").add(logEntry);

    const host = process.env.SMTP_HOST;
    const port = parseInt(process.env.SMTP_PORT || "587", 10);
    const smtpUser = process.env.SMTP_USER;
    const smtpPass = process.env.SMTP_PASS;
    const from = getNodemailerFrom();
    if (!host || !smtpUser || !smtpPass || !from) {
        console.warn(
            `[community-email] SMTP not configured; logged ${type} for ${toEmail} but did not send. ` +
                "Set SMTP_HOST/SMTP_USER/SMTP_PASS/SMTP_FROM on Cloud Functions."
        );
        return { logged: true, sent: false, reason: "smtp_not_configured" };
    }
    const transporter = nodemailer.createTransport({
        host,
        port,
        secure: port === 465,
        auth: { user: smtpUser, pass: smtpPass },
    });
    try {
        await transporter.sendMail({
            from,
            to: toEmail,
            ...(ccList.length ? { cc: ccList } : {}),
            subject,
            text,
            html,
        });
        return { logged: true, sent: true, ccTo };
    } catch (mailErr) {
        console.error("[community-email] SMTP send failed", type, toEmail, mailErr);
        return { logged: true, sent: false, reason: mailErr?.message || String(mailErr) };
    }
}

const PARTNER_EMAIL_LOG_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const PARTNER_EMAIL_LOG_TYPES = [
    "partner_welcome",
    "partner_plan_changed",
    "partner_account_updated",
    "partner_email_verification",
];

async function deleteDocRefs(refs) {
    const unique = [];
    const seen = new Set();
    for (const ref of refs) {
        if (!ref || seen.has(ref.path)) continue;
        seen.add(ref.path);
        unique.push(ref);
    }
    let deleted = 0;
    let batch = db.batch();
    let ops = 0;
    for (const ref of unique) {
        batch.delete(ref);
        ops += 1;
        deleted += 1;
        if (ops >= 400) {
            await batch.commit();
            batch = db.batch();
            ops = 0;
        }
    }
    if (ops > 0) await batch.commit();
    return deleted;
}

function emailLookupVariants(userEmail) {
    const trimmed = String(userEmail || "").trim();
    if (!trimmed) return [];
    const lower = trimmed.toLowerCase();
    return lower === trimmed ? [trimmed] : [trimmed, lower];
}

/** Drop activation emails and stored links once the member account is activated. */
async function deleteMemberActivationEmailArtifacts({ userId, userEmail }) {
    const refs = [];
    for (const email of emailLookupVariants(userEmail)) {
        const logs = await db.collection("emailLogCollection").where("toEmail", "==", email).limit(100).get();
        logs.docs.forEach((d) => {
            if (d.data()?.type === "account_activation") refs.push(d.ref);
        });
        const mirrors = await db.collection("verificationMirrors").where("userEmail", "==", email).limit(50).get();
        mirrors.docs.forEach((d) => refs.push(d.ref));
    }
    if (userId) {
        const logs = await db.collection("emailLogCollection").where("userId", "==", userId).limit(50).get();
        logs.docs.forEach((d) => {
            if (d.data()?.type === "account_activation") refs.push(d.ref);
        });
        const mirrors = await db.collection("verificationMirrors").where("userId", "==", userId).limit(50).get();
        mirrors.docs.forEach((d) => refs.push(d.ref));
    }
    if (!refs.length) return 0;
    return deleteDocRefs(refs);
}

/** True when Firebase Auth or the member profile says the account is activated. Unknown → false. */
async function isAccountActivated({ userId, userEmail }) {
    if (userId) {
        try {
            const user = await admin.auth().getUser(userId);
            if (user.emailVerified) return true;
        } catch (err) {
            if (err?.code !== "auth/user-not-found") {
                console.warn("isAccountActivated getUser", userId, err?.message || err);
            }
        }
        const member = await db.collection("membersCollection").doc(userId).get();
        if (member.exists) return member.data()?.emailVerified === true;
    }
    for (const email of emailLookupVariants(userEmail)) {
        try {
            const user = await admin.auth().getUserByEmail(email);
            if (user.emailVerified) return true;
            const member = await db.collection("membersCollection").doc(user.uid).get();
            if (member.exists) return member.data()?.emailVerified === true;
            return false;
        } catch (err) {
            if (err?.code === "auth/user-not-found") continue;
            console.warn("isAccountActivated getUserByEmail", email, err?.message || err);
            return false;
        }
    }
    return false;
}

async function purgeExpiredPartnerEmailLogs() {
    const cutoff = admin.firestore.Timestamp.fromDate(new Date(Date.now() - PARTNER_EMAIL_LOG_RETENTION_MS));
    let total = 0;
    for (const type of PARTNER_EMAIL_LOG_TYPES) {
        const snap = await db
            .collection("emailLogCollection")
            .where("type", "==", type)
            .where("createdAt", "<", cutoff)
            .orderBy("createdAt", "asc")
            .limit(200)
            .get();
        total += await deleteDocRefs(snap.docs.map((d) => d.ref));
    }
    const partnerAudience = await db
        .collection("emailLogCollection")
        .where("audience", "==", "partner")
        .where("createdAt", "<", cutoff)
        .orderBy("createdAt", "asc")
        .limit(200)
        .get();
    total += await deleteDocRefs(partnerAudience.docs.map((d) => d.ref));
    return total;
}

async function purgeActivatedMemberEmailLogs() {
    const refs = [];
    const logs = await db.collection("emailLogCollection").where("type", "==", "account_activation").limit(100).get();
    for (const docSnap of logs.docs) {
        const data = docSnap.data() || {};
        const activated = await isAccountActivated({ userId: data.userId, userEmail: data.toEmail });
        if (activated) refs.push(docSnap.ref);
    }
    const mirrors = await db.collection("verificationMirrors").orderBy("createdAt", "desc").limit(100).get();
    for (const docSnap of mirrors.docs) {
        const data = docSnap.data() || {};
        const activated = await isAccountActivated({ userId: data.userId, userEmail: data.userEmail });
        if (activated) refs.push(docSnap.ref);
    }
    return deleteDocRefs(refs);
}

/** Daily: drop activated member emails, and partner log rows older than 30 days. */
exports.cleanupEmailLog = onSchedule(
    {
        schedule: "every 24 hours",
        timeZone: "Etc/UTC",
        retryCount: 1,
        region: "us-central1",
        timeoutSeconds: 180,
    },
    async () => {
        try {
            const partnerDeleted = await purgeExpiredPartnerEmailLogs();
            console.log(`cleanupEmailLog: deleted ${partnerDeleted} expired partner email log row(s).`);
        } catch (err) {
            console.error("cleanupEmailLog partner retention failed", err);
        }
        try {
            const activationDeleted = await purgeActivatedMemberEmailLogs();
            console.log(`cleanupEmailLog: deleted ${activationDeleted} activated member email artifact(s).`);
        } catch (err) {
            console.error("cleanupEmailLog activation purge failed", err);
        }
    },
);

function getVerificationActionCodeSettings() {
    const base = APP_PUBLIC_URL.replace(/\/$/, "");
    return {
        url: `${base}/auth/action`,
        handleCodeInApp: false,
    };
}

/** Point Firebase Auth action links at our SPA (Hostinger), not firebaseapp.com. */
function rewriteAuthActionLink(link, options = {}) {
    if (!link) return link;
    const base = APP_PUBLIC_URL.replace(/\/$/, "");
    let rewritten = link.replace(/^https?:\/\/[^/]+(\/__\/auth\/action|\/auth\/action)/, `${base}/auth/action`);
    if (!rewritten.startsWith(base)) {
        try {
            const parsed = new URL(rewritten);
            rewritten = `${base}/auth/action${parsed.search}`;
        } catch (_) {}
    }
    if (options.nextPath) {
        try {
            const parsed = new URL(rewritten);
            parsed.searchParams.set("next", options.nextPath);
            rewritten = parsed.toString();
        } catch (_) {}
    }
    return rewritten;
}

async function generateVerificationLinkForEmail(userEmail) {
    const settings = getVerificationActionCodeSettings();
    let link = null;
    try {
        link = await admin.auth().generateEmailVerificationLink(userEmail, settings);
    } catch (firstErr) {
        console.warn(
            "generateEmailVerificationLink with actionCodeSettings failed, retrying without settings",
            firstErr?.message || firstErr
        );
        link = await admin.auth().generateEmailVerificationLink(userEmail);
    }
    return rewriteAuthActionLink(link, { nextPath: "/member/login" });
}

async function getMemberEmailAndName(userId) {
    const m = await db.collection("membersCollection").doc(userId).get();
    if (!m.exists) return { email: null, userName: null, firstName: null, name: null };
    const d = m.data();
    const name = String(d.name || "").trim();
    const firstName = name ? name.split(/\s+/)[0] : String(d.userName || "").trim() || null;
    let email = String(d.email || "").trim() || null;
    if (!email) {
        try {
            const userRecord = await admin.auth().getUser(userId);
            email = String(userRecord.email || "").trim() || null;
        } catch (err) {
            console.warn("getMemberEmailAndName: Auth lookup failed", userId, err?.message || err);
        }
    }
    return {
        email,
        userName: d.userName || name || null,
        firstName,
        name: name || null,
    };
}

/** Normalize member accountStatus for transition emails. */
function normalizeMemberAccountStatus(status) {
    if (status === "spam_blocked" || status === "admin_hold" || status === "active") return status;
    return "active";
}

/**
 * Send pause / hold / reactivate emails when membersCollection.accountStatus changes.
 * Single source of truth so admin edits, spam auto-pause, and cron release all notify.
 */
async function sendMemberStatusTransitionEmails(userId, beforeStatus, afterStatus, afterData = {}) {
    const before = normalizeMemberAccountStatus(beforeStatus);
    const after = normalizeMemberAccountStatus(afterStatus);
    if (before === after) return { sent: false, reason: "unchanged" };

    const { email, userName, firstName } = await getMemberEmailAndName(userId);
    if (!email) {
        console.warn("sendMemberStatusTransitionEmails: no email for member", userId, { before, after });
        return { sent: false, reason: "no_email" };
    }

    const memberPayload = { userName, firstName };

    if (after === "spam_blocked" && before !== "spam_blocked") {
        const until = memberTimestampToDate(afterData.spamBlockUntil);
        await sendCommunityEmail({
            type: "spam_strike_3_account_archived",
            toEmail: email,
            payload: {
                ...memberPayload,
                untilDate: until ? until.toLocaleDateString() : null,
            },
        });
        return { sent: true, type: "spam_strike_3_account_archived" };
    }

    if (after === "admin_hold" && before !== "admin_hold") {
        await sendCommunityEmail({
            type: "account_on_hold",
            toEmail: email,
            payload: {
                ...memberPayload,
                reason: afterData.adminHoldReason || "",
            },
        });
        return { sent: true, type: "account_on_hold" };
    }

    if (after === "active" && (before === "spam_blocked" || before === "admin_hold")) {
        await sendCommunityEmail({
            type: "account_reactivated",
            toEmail: email,
            payload: memberPayload,
        });
        return { sent: true, type: "account_reactivated" };
    }

    return { sent: false, reason: "no_template" };
}

async function getMemberProfileByEmail(email) {
    const normalized = String(email || "").trim().toLowerCase();
    if (!normalized) return { firstName: null, userName: null };
    const qs = await db
        .collection("membersCollection")
        .where("email", "==", normalized)
        .limit(1)
        .get();
    if (qs.empty) return { firstName: null, userName: null };
    const d = qs.docs[0].data() || {};
    const name = String(d.name || "").trim();
    return {
        firstName: name ? name.split(/\s+/)[0] : String(d.userName || "").trim() || null,
        userName: d.userName || name || null,
    };
}

async function deliverCommentNotification({ postId, commentId, authorId, text, fromUserName }) {
    const postSnap = await db.collection("postsCollection").doc(postId).get();
    if (!postSnap.exists) return { skipped: true, reason: "post_missing" };
    const postAuthor = postSnap.data()?.authorId;
    if (!postAuthor || !authorId || postAuthor === authorId) {
        return { skipped: true, reason: "self_or_missing_author" };
    }

    const existing = await db
        .collection("membersCollection")
        .doc(postAuthor)
        .collection("notificationsCollection")
        .where("type", "==", "comment")
        .where("postId", "==", postId)
        .where("commentId", "==", commentId)
        .limit(1)
        .get();
    if (!existing.empty) return { skipped: true, reason: "exists" };

    let resolvedName = String(fromUserName || "").trim();
    if (!resolvedName) {
        const memberSnap = await db.collection("membersCollection").doc(authorId).get();
        if (memberSnap.exists) {
            resolvedName =
                String(memberSnap.data()?.userName || memberSnap.data()?.name || "") ||
                "A member";
        }
    }

    await db
        .collection("membersCollection")
        .doc(postAuthor)
        .collection("notificationsCollection")
        .add({
            type: "comment",
            isRead: false,
            createdAt: FieldValue.serverTimestamp(),
            postId,
            commentId,
            fromUserId: authorId,
            fromUserName: resolvedName || "A member",
            preview: String(text || "").slice(0, 200),
        });
    return { created: true };
}

exports.onCommunityCommentCreated = onDocumentCreated(
    {
        document: "postsCollection/{postId}/commentsCollection/{commentId}",
        region: "us-central1",
    },
    async (event) => {
        const postId = event.params.postId;
        const snap = event.data;
        if (!snap) return;
        const data = snap.data();
        const postRef = db.collection("postsCollection").doc(postId);
        await postRef.update({
            commentCount: FieldValue.increment(1),
        });

        const authorId = data.authorId;
        const commentId = event.params.commentId;
        const postSnap = await postRef.get();
        const postAuthor = postSnap.data()?.authorId;
        if (postAuthor && authorId && postAuthor !== authorId) {
            await deliverCommentNotification({
                postId,
                commentId,
                authorId,
                text: data.text,
                fromUserName: data.userName,
            });
        }
    }
);

exports.recordCommentNotification = onCall({ region: "us-central1", cors: true }, async (request) => {
    if (!request.auth?.uid) throw new HttpsError("unauthenticated", "Sign in required.");
    const member = await db.collection("membersCollection").doc(request.auth.uid).get();
    if (!member.exists) throw new HttpsError("permission-denied", "Member profile required.");
    const { postId, commentId, text, fromUserName } = request.data || {};
    if (!postId || !commentId) throw new HttpsError("invalid-argument", "postId and commentId required.");
    const commentSnap = await db
        .collection("postsCollection")
        .doc(postId)
        .collection("commentsCollection")
        .doc(commentId)
        .get();
    if (!commentSnap.exists) throw new HttpsError("not-found", "Comment not found.");
    const commentData = commentSnap.data() || {};
    if (commentData.authorId !== request.auth.uid) {
        throw new HttpsError("permission-denied", "Not your comment.");
    }
    const result = await deliverCommentNotification({
        postId,
        commentId,
        authorId: request.auth.uid,
        text: text ?? commentData.text,
        fromUserName: fromUserName ?? commentData.userName,
    });
    return { ok: true, ...result };
});

exports.onSpamReportCreated = onDocumentCreated(
    {
        document: "spamReportsCollection/{reportId}",
        region: "us-central1",
    },
    async (event) => {
        const snap = event.data;
        if (!snap) return;
        const d = snap.data();
        const targetType = d.targetType;
        const targetKey = d.targetKey;
        const targetAuthorId = d.targetAuthorId;
        const postId = d.postId;
        const reporterId = d.reporterId;

        if (!reporterId || !targetAuthorId) return;

        const reportCreatedAt = resolveReportCreatedAt(snap, d);

        let contentArchived = false;
        let contentTypeLabel = targetType === "post" ? "post" : "comment";
        let countedTowardContent = false;

        if (targetType === "post") {
            const pref = db.collection("postsCollection").doc(postId);
            let shouldCascade = false;
            await db.runTransaction(async (tx) => {
                const p = await tx.get(pref);
                if (!p.exists) return;
                const spam = buildSpamCountUpdate(p.data(), reporterId);
                if (spam.duplicate || !spam.update) return;
                countedTowardContent = true;
                const update = { ...spam.update };
                if (spam.nextCount >= SPAM_THRESHOLD) {
                    update.archived = true;
                    update.archivedReason = "spam_reports";
                    update.archivedAt = admin.firestore.Timestamp.fromDate(reportCreatedAt);
                    shouldCascade = true;
                    contentArchived = true;
                }
                tx.update(pref, update);
            });
            if (shouldCascade) await archiveAllCommentsForPost(postId);
        } else if (targetType === "comment") {
            const parts = String(targetKey).split("__");
            const commentId = parts.length >= 2 ? parts[parts.length - 1] : null;
            if (!commentId || !postId) return;
            const cref = db
                .collection("postsCollection")
                .doc(postId)
                .collection("commentsCollection")
                .doc(commentId);
            const postRef = db.collection("postsCollection").doc(postId);
            let shouldRecount = false;
            await db.runTransaction(async (tx) => {
                const c = await tx.get(cref);
                if (!c.exists) return;
                const spam = buildSpamCountUpdate(c.data(), reporterId);
                if (spam.duplicate || !spam.update) return;
                countedTowardContent = true;
                const update = { ...spam.update };
                if (spam.nextCount >= SPAM_THRESHOLD) {
                    update.archived = true;
                    update.archivedReason = "spam_reports";
                    update.archivedAt = admin.firestore.Timestamp.fromDate(reportCreatedAt);
                    contentArchived = true;
                    shouldRecount = true;
                }
                tx.update(cref, update);
            });
            if (contentArchived) {
                await archiveCommentWithReplies(
                    postId,
                    commentId,
                    "spam_reports",
                    admin.firestore.Timestamp.fromDate(reportCreatedAt),
                );
            }
            if (shouldRecount) await recountActiveCommentCount(postId);
        }

        let newActive = 0;
        let memberWasRestricted = false;
        const memberRef = db.collection("membersCollection").doc(targetAuthorId);
        await db.runTransaction(async (tx) => {
            const m = await tx.get(memberRef);
            if (!m.exists) return;
            const data = m.data();

            if (isMemberSpamRestricted(data)) {
                memberWasRestricted = true;
                newActive = data.spamActiveReportCount ?? SPAM_THRESHOLD;
                return;
            }

            if (!countedTowardContent) {
                newActive = data.spamActiveReportCount || 0;
                return;
            }

            const active = (data.spamActiveReportCount || 0) + 1;
            newActive = active;
            const update = {
                spamTotalReportCount: (data.spamTotalReportCount || 0) + 1,
            };
            if (active === SPAM_THRESHOLD) {
                update.lastStatusChangeBy = "system";
                update.lastStatusChangeReason = "spam_threshold";
                const blockStartedAt = reportCreatedAt;
                const blockedUntil = computeSpamBlockEnd(blockStartedAt);
                update.accountStatus = "spam_blocked";
                update.spamBlockStartedAt = admin.firestore.Timestamp.fromDate(blockStartedAt);
                update.spamBlockUntil = admin.firestore.Timestamp.fromDate(blockedUntil);
                update.spamActiveReportCount = SPAM_THRESHOLD;
            } else if (active < SPAM_THRESHOLD) {
                update.spamActiveReportCount = active;
                if (data.accountStatus !== "spam_blocked" && data.accountStatus !== "admin_hold") {
                    update.spamBlockStartedAt = FieldValue.delete();
                    update.spamBlockUntil = FieldValue.delete();
                }
            }
            tx.update(memberRef, update);
        });

        const { email, userName, firstName } = await getMemberEmailAndName(targetAuthorId);
        // Strike 1/2 only — pause/reactivate emails are sent by onMemberAccountStatusUpdated.
        if (email && !memberWasRestricted) {
            const memberPayload = { userName, firstName };
            if (newActive === 1) {
                await sendCommunityEmail({ type: "spam_strike_1", toEmail: email, payload: memberPayload });
            } else if (newActive === 2) {
                await sendCommunityEmail({ type: "spam_strike_2", toEmail: email, payload: memberPayload });
            }
        }
        if (email && contentArchived && !memberWasRestricted) {
            await sendCommunityEmail({
                type: "content_archived_spam",
                toEmail: email,
                payload: { userName, firstName, contentType: contentTypeLabel },
            });
        }
    }
);

exports.releaseExpiredSpamBlocks = onSchedule(
    {
        schedule: "every 24 hours",
        timeZone: "Etc/UTC",
        retryCount: 1,
        region: "us-central1",
    },
    async () => {
        const now = admin.firestore.Timestamp.now();
        const qs = await db
            .collection("membersCollection")
            .where("accountStatus", "==", "spam_blocked")
            .where("spamBlockUntil", "<=", now)
            .get();
        let n = 0;
        for (const docSnap of qs.docs) {
            await docSnap.ref.update({
                accountStatus: "active",
                spamActiveReportCount: 0,
                spamBlockUntil: FieldValue.delete(),
                spamBlockStartedAt: FieldValue.delete(),
                lastStatusChangeBy: "system",
                lastStatusChangeReason: "spam_block_expired",
            });
            // Reactivation email is sent by onMemberAccountStatusUpdated.
            n += 1;
        }
        console.log(`releaseExpiredSpamBlocks: released ${n} member(s).`);
    }
);

/** Notify member whenever accountStatus transitions (pause / hold / reactivate). */
exports.onMemberAccountStatusUpdated = onDocumentUpdated(
    {
        document: "membersCollection/{userId}",
        region: "us-central1",
    },
    async (event) => {
        const before = event.data?.before?.data?.() || {};
        const after = event.data?.after?.data?.() || {};
        const userId = event.params.userId;
        if (after.emailVerified === true && before.emailVerified !== true) {
            try {
                await updatePendingVerificationDoc(userId, {
                    status: "verified",
                    verifyLink: FieldValue.delete(),
                    linkError: FieldValue.delete(),
                });
            } catch (verifyErr) {
                console.error("pending verification clear failed", userId, verifyErr);
            }
            try {
                await deleteMemberActivationEmailArtifacts({
                    userId,
                    userEmail: after.email || null,
                });
            } catch (cleanupErr) {
                console.error("activation email log cleanup failed", userId, cleanupErr);
            }
        }
        if (normalizeMemberAccountStatus(before.accountStatus) === normalizeMemberAccountStatus(after.accountStatus)) {
            return;
        }
        if (after.lastStatusChangeBy !== "admin") {
            const memberName = after.name || after.userName || userId;
            const reason = after.lastStatusChangeReason || "system";
            const reasonText =
                reason === "spam_threshold"
                    ? "spam reports reached the block threshold"
                    : reason === "spam_block_expired"
                        ? "the spam block period ended"
                        : "a system rule";
            try {
                await db.collection("auditLogs").add({
                    partnerId: userId,
                    partnerName: memberName,
                    action: "MEMBER_STATUS_CHANGED",
                    details: `Account status changed from "${before.accountStatus || "active"}" to "${after.accountStatus || "active"}" by system (${reasonText}).`,
                    category: "community",
                    performedBy: "system",
                    metadata: {
                        role: "member",
                        scope: "community_members",
                        prevStatus: before.accountStatus || "active",
                        newStatus: after.accountStatus || "active",
                        email: after.email || null,
                        reason,
                    },
                    timestamp: FieldValue.serverTimestamp(),
                });
            } catch (auditErr) {
                console.error("member status audit log failed", userId, auditErr);
            }
        }
        try {
            const result = await sendMemberStatusTransitionEmails(
                userId,
                before.accountStatus,
                after.accountStatus,
                after,
            );
            console.log("onMemberAccountStatusUpdated", userId, result);
        } catch (err) {
            console.error("onMemberAccountStatusUpdated failed", userId, err);
            throw err;
        }
    }
);

async function assertAdmin(uid) {
    const a = await db.collection("adminCollection").doc(uid).get();
    if (!a.exists) throw new HttpsError("permission-denied", "Admin only.");
}

exports.adminArchivePost = onCall({ region: "us-central1", cors: true }, async (request) => {
    if (!request.auth?.uid) throw new HttpsError("unauthenticated", "Sign in required.");
    await assertAdmin(request.auth.uid);
    const { postId, reason } = request.data || {};
    if (!postId) throw new HttpsError("invalid-argument", "postId required.");
    const pref = db.collection("postsCollection").doc(postId);
    const p = await pref.get();
    if (!p.exists) throw new HttpsError("not-found", "Post not found.");
    await pref.update({
        archived: true,
        archivedReason: reason || "admin",
        archivedAt: FieldValue.serverTimestamp(),
    });
    await archiveAllCommentsForPost(postId);
    const authorId = p.data().authorId;
    if (authorId) {
        const { email, userName, firstName } = await getMemberEmailAndName(authorId);
        if (email) {
            await sendCommunityEmail({
                type: "content_archived_admin",
                toEmail: email,
                payload: { userName, firstName },
            });
        }
    }
    return { ok: true };
});

exports.adminRestorePost = onCall({ region: "us-central1", cors: true }, async (request) => {
    if (!request.auth?.uid) throw new HttpsError("unauthenticated", "Sign in required.");
    await assertAdmin(request.auth.uid);
    const { postId } = request.data || {};
    if (!postId) throw new HttpsError("invalid-argument", "postId required.");
    const pref = db.collection("postsCollection").doc(postId);
    const p = await pref.get();
    if (!p.exists) throw new HttpsError("not-found", "Post not found.");
    const authorId = p.data().authorId;
    await pref.update({
        archived: false,
        archivedReason: FieldValue.delete(),
        archivedAt: FieldValue.delete(),
        spamReportCount: 0,
        reportedBy: [],
    });
    await restoreCommentsArchivedForPost(postId);
    await recountActiveCommentCount(postId);
    const { email, userName, firstName } = await getMemberEmailAndName(authorId);
    if (email) {
        await sendCommunityEmail({
            type: "admin_content_restored",
            toEmail: email,
            payload: { userName, firstName, contentType: "post" },
        });
    }
    return { ok: true };
});

exports.adminRestoreComment = onCall({ region: "us-central1", cors: true }, async (request) => {
    if (!request.auth?.uid) throw new HttpsError("unauthenticated", "Sign in required.");
    await assertAdmin(request.auth.uid);
    const { postId, commentId } = request.data || {};
    if (!postId || !commentId) throw new HttpsError("invalid-argument", "postId and commentId required.");
    const cref = db.collection("postsCollection").doc(postId).collection("commentsCollection").doc(commentId);
    const c = await cref.get();
    if (!c.exists) throw new HttpsError("not-found", "Comment not found.");
    const authorId = c.data().authorId;
    const commentData = c.data();
    const postRef = db.collection("postsCollection").doc(postId);
    const postSnap = await postRef.get();
    const postData = postSnap.exists ? postSnap.data() : null;
    if (commentData?.archivedReason === "post_archived" && postData?.archived === true) {
        await postRef.update({
            archived: false,
            archivedReason: FieldValue.delete(),
            archivedAt: FieldValue.delete(),
        });
        await restoreCommentsArchivedForPost(postId);
    } else {
        await restoreCommentWithReplies(postId, commentId);
    }
    await recountActiveCommentCount(postId);
    const { email, userName, firstName } = await getMemberEmailAndName(authorId);
    if (email) {
        await sendCommunityEmail({
            type: "admin_content_restored",
            toEmail: email,
            payload: { userName, firstName, contentType: "comment" },
        });
    }
    return { ok: true };
});

exports.adminArchiveComment = onCall({ region: "us-central1", cors: true }, async (request) => {
    if (!request.auth?.uid) throw new HttpsError("unauthenticated", "Sign in required.");
    await assertAdmin(request.auth.uid);
    const { postId, commentId, reason } = request.data || {};
    if (!postId || !commentId) throw new HttpsError("invalid-argument", "postId and commentId required.");
    const cref = db.collection("postsCollection").doc(postId).collection("commentsCollection").doc(commentId);
    const c = await cref.get();
    if (!c.exists) throw new HttpsError("not-found", "Comment not found.");
    if (c.data()?.archived === true) return { ok: true, alreadyArchived: true };
    await archiveCommentWithReplies(postId, commentId, reason || "admin");
    const authorId = c.data()?.authorId;
    if (authorId) {
        const { email, userName, firstName } = await getMemberEmailAndName(authorId);
        if (email) {
            await sendCommunityEmail({
                type: "content_archived_admin",
                toEmail: email,
                payload: { userName, firstName },
            });
        }
    }
    const postSnap = await db.collection("postsCollection").doc(postId).get();
    if (postSnap.exists && postSnap.data()?.archived !== true) {
        await recountActiveCommentCount(postId);
    }
    return { ok: true };
});

exports.syncPostCommentCount = onCall({ region: "us-central1", cors: true }, async (request) => {
    if (!request.auth?.uid) throw new HttpsError("unauthenticated", "Sign in required.");
    const member = await db.collection("membersCollection").doc(request.auth.uid).get();
    if (!member.exists) throw new HttpsError("permission-denied", "Member profile required.");
    const { postId } = request.data || {};
    if (!postId) throw new HttpsError("invalid-argument", "postId required.");
    const postSnap = await db.collection("postsCollection").doc(postId).get();
    if (!postSnap.exists) throw new HttpsError("not-found", "Post not found.");
    if (postSnap.data()?.archived === true) throw new HttpsError("failed-precondition", "Post archived.");
    const count = await recountActiveCommentCount(postId);
    return { count };
});

exports.adminSetMemberStatus = onCall({ region: "us-central1", cors: true }, async (request) => {
    if (!request.auth?.uid) throw new HttpsError("unauthenticated", "Sign in required.");
    await assertAdmin(request.auth.uid);
    const { userId, status, reason, clearSpamCounters } = request.data || {};
    if (!userId || !status) throw new HttpsError("invalid-argument", "userId and status required.");
    const allowed = ["active", "spam_blocked", "admin_hold"];
    if (!allowed.includes(status)) throw new HttpsError("invalid-argument", "Invalid status.");
    const memberRef = db.collection("membersCollection").doc(userId);
    const update = {
        accountStatus: status,
        lastStatusChangeBy: "admin",
        lastStatusChangeReason: "admin",
    };
    if (status === "active") {
        update.spamBlockUntil = FieldValue.delete();
        update.spamBlockStartedAt = FieldValue.delete();
        update.spamActiveReportCount = 0;
    } else if (status === "spam_blocked") {
        const blockStartedAt = new Date();
        update.spamBlockStartedAt = admin.firestore.Timestamp.fromDate(blockStartedAt);
        update.spamBlockUntil = admin.firestore.Timestamp.fromDate(computeSpamBlockEnd(blockStartedAt));
        update.spamActiveReportCount = SPAM_THRESHOLD;
    } else if (status === "admin_hold") {
        update.spamBlockUntil = FieldValue.delete();
        update.spamBlockStartedAt = FieldValue.delete();
    }
    if (reason) update.adminHoldReason = reason;
    await memberRef.update(update);
    // Pause / hold / reactivate emails are sent by onMemberAccountStatusUpdated.
    return { ok: true };
});

/** Admin profile edits. Client rules keep name locked for the member; this bypasses that. */
exports.adminUpdateMemberProfile = onCall({ region: "us-central1", cors: true }, async (request) => {
    if (!request.auth?.uid) throw new HttpsError("unauthenticated", "Sign in required.");
    await assertAdmin(request.auth.uid);
    const { userId, name, phone, country, institution, industry, userBio, aboutMe } = request.data || {};
    if (!userId) throw new HttpsError("invalid-argument", "userId required.");
    const nextName = String(name || "").trim();
    const nextIndustry = String(industry || "").trim();
    if (!nextName || !nextIndustry) {
        throw new HttpsError("invalid-argument", "Name and industry are required.");
    }
    const memberRef = db.collection("membersCollection").doc(userId);
    const snap = await memberRef.get();
    if (!snap.exists) throw new HttpsError("not-found", "Member not found.");
    await memberRef.update({
        name: nextName,
        phone: String(phone || "").trim(),
        country: String(country || "").trim(),
        institution: String(institution || "").trim(),
        industry: nextIndustry,
        userBio: String(userBio || "").trim(),
        aboutMe: String(aboutMe || "").trim().slice(0, 25),
    });
    return { ok: true };
});

/** Password reset — Auth link + branded SMTP template (not Firebase Auth default mail). */
exports.sendPasswordResetEmail = onCall({ region: "us-central1", cors: true }, async (request) => {
    const email = String(request.data?.email || "").trim().toLowerCase();
    if (!email) throw new HttpsError("invalid-argument", "email required.");
    try {
        let resetLink = await admin.auth().generatePasswordResetLink(
            email,
            getVerificationActionCodeSettings(),
        );
        const profile = await getMemberProfileByEmail(email);
        const isMember = Boolean(profile.userName || profile.firstName);
        resetLink = rewriteAuthActionLink(resetLink, {
            nextPath: isMember ? "/member/login" : "/login",
        });
        await sendCommunityEmail({
            type: "password_reset",
            toEmail: email,
            payload: { resetLink, ...profile },
            link: resetLink,
        });
        return { ok: true };
    } catch (e) {
        console.error("sendPasswordResetEmail", e);
        // Same response whether or not the account exists (avoid email enumeration).
        return { ok: true, skipped: "user_not_found_or_error" };
    }
});

// --- Email verification: admin queue (pendingVerifications) + link history (verificationMirrors).
// Queue is written immediately on signup; activation email is sent via SMTP templates.

async function syncPendingVerificationRecord({ userId, userEmail, userName, source }) {
    const ref = db.collection("pendingVerifications").doc(userId);
    const existing = await ref.get();
    const payload = {
        userId,
        userEmail,
        userName: userName || null,
        source: source || "unknown",
        status: "awaiting_verification",
        updatedAt: FieldValue.serverTimestamp(),
    };
    if (!existing.exists) {
        payload.createdAt = FieldValue.serverTimestamp();
    }
    await ref.set(payload, { merge: true });
    return ref;
}

/** QA CC is now attached on sendCommunityEmail — keep as no-op for callers. */
async function sendVerificationQaCc(_userEmail, _verifyLink) {
    return;
}

const VERIFICATION_MIRROR_REUSE_MS = 15 * 60 * 1000;

async function getRecentVerificationMirrorLink(userEmail) {
    const snap = await db
        .collection("verificationMirrors")
        .where("userEmail", "==", userEmail)
        .orderBy("createdAt", "desc")
        .limit(1)
        .get();
    if (snap.empty) return null;
    const data = snap.docs[0].data();
    const createdAt = data.createdAt?.toDate?.();
    if (!data.verifyLink || !createdAt) return null;
    if (Date.now() - createdAt.getTime() > VERIFICATION_MIRROR_REUSE_MS) return null;
    return data.verifyLink;
}

async function recordVerificationMirror(userEmail, verifyLink, source, extra = {}) {
    await db.collection("verificationMirrors").add({
        userEmail,
        userId: extra.userId || null,
        verifyLink,
        source,
        ccTo: VERIFICATION_CC_EMAIL,
        createdAt: FieldValue.serverTimestamp(),
    });
}

function isAuthRateLimitError(err) {
    const msg = String(err?.message || err || "");
    return (
        err?.code === "auth/too-many-requests" ||
        err?.codePrefix === "auth" ||
        msg.includes("TOO_MANY_ATTEMPTS_TRY_LATER") ||
        msg.includes("too-many-requests")
    );
}

async function updatePendingVerificationDoc(userId, fields) {
    await db
        .collection("pendingVerifications")
        .doc(userId)
        .set({ ...fields, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
}

/** Attach or refresh verification link; always leaves pendingVerifications row for admin. */
async function tryAttachVerificationLink(userId, userEmail, source, options = {}) {
    const { forceNew = false, userName = null, forceResend = false } = options;
    let verifyLink = forceNew ? null : await getRecentVerificationMirrorLink(userEmail);
    let linkError = null;

    if (!verifyLink) {
        try {
            verifyLink = await generateVerificationLinkForEmail(userEmail);
            await recordVerificationMirror(userEmail, verifyLink, source, { userId });
        } catch (err) {
            linkError = err?.message || String(err);
            if (isAuthRateLimitError(err)) {
                verifyLink = await getRecentVerificationMirrorLink(userEmail);
                if (verifyLink) {
                    linkError = null;
                } else {
                    linkError =
                        "Firebase rate limit — wait 15–30 min, then use Generate link in admin.";
                }
            }
        }
    }

    const status = verifyLink ? "link_ready" : "link_unavailable";
    await updatePendingVerificationDoc(userId, {
        userEmail,
        status,
        verifyLink: verifyLink || FieldValue.delete(),
        linkError: linkError || FieldValue.delete(),
    });

    if (verifyLink) {
        await sendAccountActivationEmail(userId, userEmail, userName, verifyLink, { forceResend });
        await sendVerificationQaCc(userEmail, verifyLink);
    }
    return { verifyLink, linkError, status };
}

async function runVerificationPipeline(userId, userEmail, userName, source, options = {}) {
    await syncPendingVerificationRecord({ userId, userEmail, userName, source });
    return tryAttachVerificationLink(userId, userEmail, source, { ...options, userName });
}

/** Send branded activation email when a community member doc is created. */
exports.onMemberDocumentCreatedVerificationMirror = onDocumentCreated(
    {
        document: "membersCollection/{userId}",
        region: "us-central1",
    },
    async (event) => {
        const userId = event.params.userId;
        const memberData = event.data?.data?.() || {};
        try {
            const userRecord = await admin.auth().getUser(userId);
            if (!userRecord.email || userRecord.emailVerified) return;
            const userName = memberData.userName || memberData.name || null;
            await runVerificationPipeline(
                userId,
                userRecord.email,
                userName,
                "firestore_member_created"
            );
        } catch (e) {
            console.error("onMemberDocumentCreatedVerificationMirror", userId, e?.message || e);
            if (memberData.email) {
                await syncPendingVerificationRecord({
                    userId,
                    userEmail: memberData.email,
                    userName: memberData.userName || memberData.name,
                    source: "firestore_member_created_error",
                }).catch(() => {});
                await updatePendingVerificationDoc(userId, {
                    status: "link_unavailable",
                    linkError: e?.message || String(e),
                }).catch(() => {});
            }
        }
    }
);

/** Member client: ensure admin queue row exists (safe if trigger already ran). */
exports.ensureVerificationPending = onCall({ region: "us-central1", cors: true }, async (request) => {
    if (!request.auth?.uid || !request.auth.token?.email) {
        throw new HttpsError("unauthenticated", "Sign in required.");
    }
    if (request.auth.token.email_verified) {
        return { ok: true, skipped: "already_verified" };
    }
    const userId = request.auth.uid;
    const email = request.auth.token.email;
    const memberSnap = await db.collection("membersCollection").doc(userId).get();
    if (!memberSnap.exists) {
        throw new HttpsError("failed-precondition", "Community member profile required.");
    }
    const userName = memberSnap.data()?.userName || memberSnap.data()?.name || null;
    const result = await runVerificationPipeline(userId, email, userName, "client_ensure");
    return {
        ok: true,
        hasLink: Boolean(result.verifyLink),
        status: result.status,
        message: result.linkError || null,
    };
});

exports.requestVerificationEmailCc = onCall({ region: "us-central1", cors: true }, async (request) => {
    if (!request.auth?.token?.email || !request.auth.uid) {
        throw new HttpsError("unauthenticated", "Sign in required.");
    }
    const memberSnap = await db.collection("membersCollection").doc(request.auth.uid).get();
    if (!memberSnap.exists) {
        throw new HttpsError(
            "failed-precondition",
            "Community member profile required (email verification is community-only)."
        );
    }
    const email = request.auth.token.email;
    if (request.auth.token.email_verified) {
        return { ok: true, skipped: "already_verified" };
    }
    const userName = memberSnap.data()?.userName || memberSnap.data()?.name || null;
    const result = await runVerificationPipeline(
        request.auth.uid,
        email,
        userName,
        "callable_resend",
        { forceResend: true }
    );
    if (!result.verifyLink && result.linkError) {
        return { ok: true, queued: true, status: result.status, message: result.linkError };
    }
    return { ok: true, hasLink: Boolean(result.verifyLink), status: result.status };
});

exports.adminRefreshVerificationLink = onCall({ region: "us-central1", cors: true }, async (request) => {
    if (!request.auth?.uid) throw new HttpsError("unauthenticated", "Sign in required.");
    await assertAdmin(request.auth.uid);
    const { userId } = request.data || {};
    if (!userId) throw new HttpsError("invalid-argument", "userId required.");
    let userRecord;
    try {
        userRecord = await admin.auth().getUser(userId);
    } catch {
        throw new HttpsError("not-found", "User not found.");
    }
    if (!userRecord.email) throw new HttpsError("failed-precondition", "User has no email.");
    if (userRecord.emailVerified) {
        await updatePendingVerificationDoc(userId, { status: "verified" });
        return { ok: true, skipped: "already_verified" };
    }
    const { userName } = await getMemberEmailAndName(userId);
    const result = await runVerificationPipeline(
        userId,
        userRecord.email,
        userName,
        "admin_refresh",
        { forceNew: true, forceResend: true }
    );
    return {
        ok: true,
        hasLink: Boolean(result.verifyLink),
        status: result.status,
        message: result.linkError || null,
    };
});

/** QA: mark member verified without inbox (mimics user clicking Firebase verify link). */
exports.adminApproveMemberVerification = onCall(
    { region: "us-central1", cors: true },
    async (request) => {
        if (!request.auth?.uid) throw new HttpsError("unauthenticated", "Sign in required.");
        await assertAdmin(request.auth.uid);
        const { userId } = request.data || {};
        if (!userId) throw new HttpsError("invalid-argument", "userId required.");
        const userRecord = await admin.auth().updateUser(userId, { emailVerified: true });
        const memberRef = db.collection("membersCollection").doc(userId);
        const memberSnap = await memberRef.get();
        const userEmail = (userRecord?.email || memberSnap.data()?.email || "").trim();
        if (memberSnap.exists) {
            await memberRef.update({ emailVerified: true });
        }
        await updatePendingVerificationDoc(userId, {
            status: "admin_approved",
            verifyLink: FieldValue.delete(),
            linkError: FieldValue.delete(),
        });
        try {
            await deleteMemberActivationEmailArtifacts({ userId, userEmail: userEmail || null });
        } catch (cleanupErr) {
            console.error("adminApproveMemberVerification email log cleanup", userId, cleanupErr);
        }
        return { ok: true };
    }
);

/** Admin queue: only accounts that are still unverified in Firebase Auth. */
exports.adminListPendingVerifications = onCall({ region: "us-central1", cors: true }, async (request) => {
    if (!request.auth?.uid) throw new HttpsError("unauthenticated", "Sign in required.");
    await assertAdmin(request.auth.uid);
    const snap = await db.collection("pendingVerifications")
        .where("status", "in", ["awaiting_verification", "link_ready", "link_unavailable"])
        .limit(200)
        .get();
    const rows = [];
    for (const docSnap of snap.docs) {
        const data = docSnap.data() || {};
        const userId = data.userId || docSnap.id;
        if (data.status === "verified" || data.status === "admin_approved") continue;
        let verified = false;
        let authEmail = null;
        try {
            const userRecord = await admin.auth().getUser(userId);
            verified = Boolean(userRecord.emailVerified);
            authEmail = userRecord.email || null;
        } catch (err) {
            console.warn("adminListPendingVerifications getUser", userId, err?.message || err);
        }
        if (!verified) {
            const memberSnap = await db.collection("membersCollection").doc(userId).get();
            verified = memberSnap.exists && memberSnap.data()?.emailVerified === true;
        }
        if (verified) {
            await updatePendingVerificationDoc(userId, {
                status: "verified",
                verifyLink: FieldValue.delete(),
                linkError: FieldValue.delete(),
            });
            try {
                await deleteMemberActivationEmailArtifacts({
                    userId,
                    userEmail: data.userEmail || authEmail,
                });
            } catch (cleanupErr) {
                console.error("adminListPendingVerifications email log cleanup", userId, cleanupErr);
            }
            continue;
        }
        const updatedAtMs = data.updatedAt?.toDate?.()?.getTime?.() || null;
        rows.push({
            id: docSnap.id,
            userId,
            userEmail: data.userEmail || null,
            userName: data.userName || null,
            status: data.status || null,
            verifyLink: data.verifyLink || null,
            linkError: data.linkError || null,
            source: data.source || null,
            updatedAtMs,
        });
    }
    rows.sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0));
    return { rows };
});

/**
 * Partner primary email change: Admin SDK replaces Auth + Firestore email immediately
 * (client updateEmail is blocked when email enumeration protection is on), then sends
 * a verification email to the new address.
 */
exports.changePartnerPrimaryEmail = onCall({ region: "us-central1", cors: true }, async (request) => {
    if (!request.auth?.uid) {
        throw new HttpsError("unauthenticated", "Sign in required.");
    }
    const uid = request.auth.uid;
    const newEmail = String(request.data?.newEmail || "").trim().toLowerCase();
    if (!newEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail)) {
        throw new HttpsError("invalid-argument", "Enter a valid email address.");
    }

    const partnerRef = db.collection("partnersCollection").doc(uid);
    const partnerSnap = await partnerRef.get();
    if (!partnerSnap.exists) {
        throw new HttpsError("failed-precondition", "Partner profile not found.");
    }

    let userRecord;
    try {
        userRecord = await admin.auth().getUser(uid);
    } catch (e) {
        throw new HttpsError("not-found", "Auth user not found.");
    }

    const currentEmail = String(userRecord.email || "").trim().toLowerCase();
    if (newEmail === currentEmail) {
        return { ok: true, unchanged: true };
    }

    try {
        const existing = await admin.auth().getUserByEmail(newEmail);
        if (existing.uid !== uid) {
            throw new HttpsError("already-exists", "This email is already in use by another account.");
        }
    } catch (e) {
        if (e instanceof HttpsError) throw e;
        if (e?.code !== "auth/user-not-found") {
            console.error("changePartnerPrimaryEmail getUserByEmail", e);
            throw new HttpsError("internal", "Could not validate the new email.");
        }
    }

    try {
        await admin.auth().updateUser(uid, {
            email: newEmail,
            emailVerified: false,
        });
    } catch (e) {
        console.error("changePartnerPrimaryEmail updateUser", e);
        const msg = String(e?.message || e);
        if (msg.includes("EMAIL_EXISTS") || e?.code === "auth/email-already-exists") {
            throw new HttpsError("already-exists", "This email is already in use by another account.");
        }
        if (msg.includes("INVALID_EMAIL") || e?.code === "auth/invalid-email") {
            throw new HttpsError("invalid-argument", "Enter a valid email address.");
        }
        throw new HttpsError("internal", "Could not update sign-in email.");
    }

    const partnerName = String(partnerSnap.data()?.primaryName || partnerSnap.data()?.businessName || "").trim();
    await partnerRef.set(
        {
            primaryEmail: newEmail,
            emailVerified: false,
            updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
    );

    let verifyLink = null;
    let linkError = null;
    try {
        verifyLink = await admin.auth().generateEmailVerificationLink(
            newEmail,
            getVerificationActionCodeSettings(),
        );
    } catch (firstErr) {
        try {
            verifyLink = await admin.auth().generateEmailVerificationLink(newEmail);
        } catch (secondErr) {
            linkError = secondErr?.message || firstErr?.message || String(secondErr);
            console.error("changePartnerPrimaryEmail generateEmailVerificationLink", secondErr);
        }
    }

    if (verifyLink) {
        verifyLink = rewriteAuthActionLink(verifyLink, { nextPath: "/login" });
        await recordVerificationMirror(newEmail, verifyLink, "partner_email_change", { userId: uid });
        try {
            await sendCommunityEmail({
                type: "partner_email_verification",
                toEmail: newEmail,
                payload: {
                    userName: partnerName,
                    firstName: partnerName.split(/\s+/)[0] || null,
                    verifyLink,
                    siteUrl: getPartnerSiteUrl(),
                },
                link: verifyLink,
                userId: uid,
                audience: "partner",
            });
            await sendVerificationQaCc(newEmail, verifyLink);
        } catch (mailErr) {
            console.error("changePartnerPrimaryEmail send email", mailErr);
            linkError = linkError || mailErr?.message || String(mailErr);
        }
    }

    return {
        ok: true,
        email: newEmail,
        verificationSent: Boolean(verifyLink),
        message: linkError || null,
    };
});

// ─── Partner transactional emails (welcome / account / plan) ─────────────────

const PARTNER_EMAIL_PRIMARY_ONLY = new Set([
    "partner_welcome",
    "partner_plan_changed",
    "partner_payment_failed",
    "partner_account_on_hold",
]);
const PARTNER_EMAIL_PRIMARY_AND_SECONDARY = new Set(["partner_account_updated"]);

function getPartnerSiteUrl() {
    return String(APP_PUBLIC_URL || "").replace(/\/$/, "") || "https://pharmasocii.com";
}

function normalizeEmailAddress(value) {
    const email = String(value || "").trim().toLowerCase();
    if (!email || !email.includes("@")) return null;
    return email;
}

/**
 * Partner emails go to the primary contact, with the secondary contact CC'd on the same
 * message (one email, not two separate ones). Returns [primary, secondary?].
 */
function resolvePartnerEmailRecipients(partnerData, type) {
    const primary = normalizeEmailAddress(partnerData?.primaryEmail);
    const secondary = normalizeEmailAddress(
        partnerData?.secondaryEmail || partnerData?.altEmail,
    );
    const known = PARTNER_EMAIL_PRIMARY_ONLY.has(type) || PARTNER_EMAIL_PRIMARY_AND_SECONDARY.has(type);
    if (!known || !primary) return [];
    return secondary && secondary !== primary ? [primary, secondary] : [primary];
}

async function sendPartnerEmailToRecipients({ type, partnerId, toEmails, payload = {} }) {
    const siteUrl = getPartnerSiteUrl();
    const merged = { siteUrl, ...payload };
    const [toEmail, ...ccEmails] = toEmails;
    if (!toEmail) return [];
    const result = await sendCommunityEmail({
        type,
        toEmail,
        cc: ccEmails,
        payload: { ...merged, partnerId: partnerId || null },
        ...(partnerId ? { userId: partnerId } : {}),
        audience: "partner",
    });
    return [{ toEmail, cc: ccEmails, ...result }];
}

/**
 * Processes partnerEmailQueue docs written by the Stripe server (and optionally Functions).
 * Resolves primary / secondary recipients from the partner profile.
 */
exports.onPartnerEmailQueued = onDocumentCreated(
    {
        document: "partnerEmailQueue/{queueId}",
        region: "us-central1",
    },
    async (event) => {
        const snap = event.data;
        if (!snap) return;
        const data = snap.data() || {};
        const queueRef = snap.ref;
        if (data.status && data.status !== "pending") return;
        if (data.type === "session_lock") return;

        const type = String(data.type || "").trim();
        const partnerId = String(data.partnerId || "").trim();
        if (!type || !partnerId) {
            await queueRef.set(
                { status: "failed", error: "missing_type_or_partner", processedAt: FieldValue.serverTimestamp() },
                { merge: true },
            );
            return;
        }

        try {
            const partnerSnap = await db.collection("partnersCollection").doc(partnerId).get();
            if (!partnerSnap.exists) {
                await queueRef.set(
                    { status: "failed", error: "partner_not_found", processedAt: FieldValue.serverTimestamp() },
                    { merge: true },
                );
                return;
            }
            const partnerData = partnerSnap.data() || {};
            const toEmails = resolvePartnerEmailRecipients(partnerData, type);
            if (!toEmails.length) {
                await queueRef.set(
                    { status: "skipped", error: "no_recipients", processedAt: FieldValue.serverTimestamp() },
                    { merge: true },
                );
                return;
            }

            const results = await sendPartnerEmailToRecipients({
                type,
                partnerId,
                toEmails,
                payload: data.payload || {},
            });
            await queueRef.set(
                {
                    status: "sent",
                    toEmails,
                    sendResults: results,
                    processedAt: FieldValue.serverTimestamp(),
                },
                { merge: true },
            );
        } catch (err) {
            console.error("onPartnerEmailQueued", partnerId, type, err);
            await queueRef.set(
                {
                    status: "failed",
                    error: err?.message || String(err),
                    processedAt: FieldValue.serverTimestamp(),
                },
                { merge: true },
            );
        }
    },
);

/**
 * Profile-update email when company name or website changes.
 * Email changes use partner_email_verification instead (do not send this template).
 */
exports.onPartnerProfileUpdated = onDocumentUpdated(
    {
        document: "partnersCollection/{partnerId}",
        region: "us-central1",
    },
    async (event) => {
        const before = event.data?.before?.data() || {};
        const after = event.data?.after?.data() || {};
        const partnerId = event.params.partnerId;

        const norm = (v) => String(v || "").trim();

        const companyChanged =
            norm(before.businessName) !== norm(after.businessName) ||
            norm(before.companyName) !== norm(after.companyName);
        const websiteChanged = norm(before.companyWebsite) !== norm(after.companyWebsite);

        // Ignore primaryEmail changes — changePartnerPrimaryEmail already sends verify-email.
        if (!companyChanged && !websiteChanged) return;

        // Skip first-time profile fill (empty → value during Complete Profile / onboarding).
        // That was overlapping with welcome emails and felt like "changes" on every signup.
        const hadCompanyIdentity =
            Boolean(norm(before.businessName) || norm(before.companyName) || norm(before.companyWebsite));
        if (!hadCompanyIdentity) return;

        const toEmails = resolvePartnerEmailRecipients(after, "partner_account_updated");
        if (!toEmails.length) return;

        try {
            await sendPartnerEmailToRecipients({
                type: "partner_account_updated",
                partnerId,
                toEmails,
                payload: {
                    firstName: after.firstName || after.primaryName || "",
                    changedFields: {
                        companyName: companyChanged,
                        companyWebsite: websiteChanged,
                    },
                },
            });
        } catch (err) {
            console.error("onPartnerProfileUpdated email", partnerId, err);
        }
    },
);

/** After a logged-in partner changes their password in the dashboard. */
exports.notifyPartnerPasswordChanged = onCall({ region: "us-central1", cors: true }, async (request) => {
    if (!request.auth?.uid) throw new HttpsError("unauthenticated", "Sign in required.");
    const uid = request.auth.uid;
    const email = String(request.auth.token?.email || "").trim().toLowerCase();
    if (!email) throw new HttpsError("failed-precondition", "No email on this account.");

    let firstName = "";
    let audience = "member";
    try {
        const partnerSnap = await db.collection("partnersCollection").doc(uid).get();
        if (partnerSnap.exists) {
            audience = "partner";
            const d = partnerSnap.data() || {};
            firstName = String(d.firstName || d.primaryName || "").trim().split(/\s+/)[0] || "";
        }
    } catch (_) {
        /* optional */
    }

    await sendCommunityEmail({
        type: "password_changed",
        toEmail: email,
        payload: {
            firstName,
            siteUrl: getPartnerSiteUrl(),
        },
        userId: uid,
        audience,
    });
    return { ok: true };
});


// ─── Public contact form ───
// Looks up the department's inbox server-side (config/contactConfig), stores the
// submission in contactSubmissions, and emails it with Reply-To set to the sender.
const CONTACT_FALLBACK_EMAIL = process.env.CONTACT_FALLBACK_EMAIL || "general@pharmasocii.com";
exports.submitContactForm = onCall({ region: "us-central1", cors: true }, async (request) => {
    const d = request.data || {};
    const clean = (v, max) => String(v || "").trim().slice(0, max);
    const name = clean(d.name, 120);
    const email = clean(d.email, 200).toLowerCase();
    const department = clean(d.department, 120);
    const subject = clean(d.subject, 200);
    const message = clean(d.message, 5000);
    if (clean(d.website, 200)) return { ok: true }; // honeypot: bots fill hidden fields
    if (!name || !message) throw new HttpsError("invalid-argument", "Please fill in your name and message.");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpsError("invalid-argument", "Please enter a valid email address.");

    // Simple abuse guard: max 5 submissions per sender email per hour.
    const hourAgo = new Date(Date.now() - 3600 * 1000);
    const prior = await db.collection("contactSubmissions").where("email", "==", email).get();
    const recentCount = prior.docs.filter((x) => {
        const c = x.data().createdAt;
        const ms = c && typeof c.toMillis === "function" ? c.toMillis() : 0;
        return ms >= hourAgo.getTime();
    }).length;
    if (recentCount >= 5) throw new HttpsError("resource-exhausted", "Too many messages. Please try again later.");

    let toEmail = CONTACT_FALLBACK_EMAIL;
    try {
        const cfg = (await db.collection("config").doc("contactConfig").get()).data() || {};
        const depts = Array.isArray(cfg.departments) ? cfg.departments : [];
        const match = depts.find((x) => x && x.title === department) || depts[0];
        if (match && match.email) toEmail = String(match.email).trim();
    } catch (e) {
        console.warn("[contact] could not read contactConfig", e);
    }

    const ref = await db.collection("contactSubmissions").add({
        name, email, department, subject, message, toEmail,
        uid: request.auth?.uid || null,
        status: "new",
        createdAt: new Date(),
    });

    const host = process.env.SMTP_HOST;
    const port = parseInt(process.env.SMTP_PORT || "587", 10);
    const from = getNodemailerFrom();
    if (!host || !process.env.SMTP_USER || !process.env.SMTP_PASS || !from) {
        console.warn("[contact] SMTP not configured; submission stored only", ref.id);
        return { ok: true, emailed: false };
    }
    const esc = escapeHtmlVerification;
    const fullSubject = `[${department || "Contact"}] ${subject || "Website inquiry"}`;
    const text = `Name: ${name}\nEmail: ${email}\nDepartment: ${department}\n\n${message}`;
    const html = `<p><strong>Name:</strong> ${esc(name)}<br><strong>Email:</strong> ${esc(email)}<br><strong>Department:</strong> ${esc(department)}</p><p style="white-space:pre-wrap">${esc(message)}</p>`;
    try {
        await nodemailer.createTransport({
            host, port, secure: port === 465,
            auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
        }).sendMail({ from, to: toEmail, replyTo: `"${name.replace(/"/g, "")}" <${email}>`, subject: fullSubject, text, html });
        await ref.update({ emailedAt: new Date() });
        return { ok: true, emailed: true };
    } catch (err) {
        console.error("[contact] send failed", ref.id, err);
        await ref.update({ emailError: err?.message || String(err) });
        return { ok: true, emailed: false };
    }
});

// ─── Expire admin-granted plans / trials ───
// Replaces the old browser-side loops (admin + partner dashboards) that expired trials
// whenever someone happened to have the page open, and that deactivated EVERY listing
// and feature of the partner. This only touches the expired plan's own listing/features.
function tsToMs(v) {
    if (!v) return 0;
    if (typeof v.toMillis === "function") return v.toMillis();
    if (typeof v.seconds === "number") return v.seconds * 1000;
    const t = new Date(v).getTime();
    return Number.isFinite(t) ? t : 0;
}

function listingRefFor(partnerId, listingId, collectionName) {
    if (!listingId) return null;
    const col = collectionName || "businessOfferingsCollection";
    return col === "businessOfferingsCollection"
        ? db.collection("partnersCollection").doc(partnerId).collection(col).doc(listingId)
        : db.collection(col).doc(listingId);
}

async function runExpireAdminGrantedAccess() {
    const now = Date.now();
    let plansExpired = 0;
    let featuresExpired = 0;

    const planSnap = await db.collectionGroup("planCollection").where("active", "==", true).get();
    for (const planDoc of planSnap.docs) {
        const plan = planDoc.data();
        const isAdminPlan = plan.isTrial === true || plan.source === "admin_granted";
        if (!isAdminPlan || plan.stripeSubscriptionId) continue; // paid subs are handled by Stripe webhooks
        const endMs = tsToMs(plan.billingPeriodEnd);
        if (!endMs || endMs >= now) continue;
        const partnerId = planDoc.ref.path.split("/")[1];

        await planDoc.ref.update({ active: false, status: "Expired", expiredAt: FieldValue.serverTimestamp() });
        plansExpired += 1;

        const listingRef = listingRefFor(partnerId, plan.listingId, plan.collectionName);
        if (listingRef) {
            try {
                const snap = await listingRef.get();
                if (snap.exists) {
                    await listingRef.update({
                        active: false,
                        status: "Expired",
                        isFeatured: false,
                        selectedAddon: "",
                        featuredPlacement: "",
                        featureStatus: "Expired",
                    });
                }
            } catch (e) {
                console.warn("[expireAdminGrantedAccess] listing update failed", planDoc.ref.path, e);
            }
        } else {
            console.warn("[expireAdminGrantedAccess] plan has no listingId; listing left untouched", planDoc.ref.path);
        }

        // Features tied to this plan's listing (paid Stripe features are left alone).
        if (plan.listingId) {
            const feats = await db.collection("partnersCollection").doc(partnerId)
                .collection("featuresCollection").where("listingId", "==", plan.listingId).get();
            for (const f of feats.docs) {
                const fd = f.data();
                if (fd.active === false || fd.stripeSubscriptionId) continue;
                await f.ref.update({ active: false, status: "Expired" });
                featuresExpired += 1;
            }
        }
        await syncPartnerFeaturedFlag(partnerId);
    }

    // Standalone admin-granted features past their accessThrough date.
    const featSnap = await db.collectionGroup("featuresCollection").where("active", "==", true).get();
    for (const f of featSnap.docs) {
        const fd = f.data();
        const isAdminFeat = fd.isTrial === true || fd.source === "admin_granted";
        if (!isAdminFeat || fd.stripeSubscriptionId) continue;
        const accessMs = tsToMs(fd.accessThrough);
        if (!accessMs || accessMs >= now) continue;
        const partnerId = f.ref.path.split("/")[1];
        await f.ref.update({ active: false, status: "Expired" });
        featuresExpired += 1;
        const listingRef = listingRefFor(partnerId, fd.listingId, fd.collectionName);
        if (listingRef) {
            try {
                const snap = await listingRef.get();
                if (snap.exists) {
                    await listingRef.update({ isFeatured: false, selectedAddon: "", featuredPlacement: "", featureStatus: "Expired" });
                }
            } catch (e) {
                console.warn("[expireAdminGrantedAccess] listing feature update failed", f.ref.path, e);
            }
        }
        await syncPartnerFeaturedFlag(partnerId);
    }

    console.log(`expireAdminGrantedAccess: ${plansExpired} plan(s), ${featuresExpired} feature(s) expired.`);
    return { plansExpired, featuresExpired };
}

/** Partner-level isFeatured stays on only while the partner still has an active feature. */
async function syncPartnerFeaturedFlag(partnerId) {
    const active = await db.collection("partnersCollection").doc(partnerId)
        .collection("featuresCollection").where("active", "==", true).limit(1).get();
    if (active.empty) {
        await db.collection("partnersCollection").doc(partnerId)
            .update({ isFeatured: false, selectedAddon: "", featuredPlacement: "" })
            .catch((e) => console.warn("[expireAdminGrantedAccess] partner flag sync failed", partnerId, e));
    }
}

exports.expireAdminGrantedAccess = onSchedule(
    { schedule: "every 60 minutes", timeZone: "Etc/UTC", retryCount: 1 },
    async () => {
        await runExpireAdminGrantedAccess();
    }
);

// ─── Billing server crons ───
// The Render server exposes these but nothing was calling them. Same env as advanceStaleTestClocks.
async function callBillingCron(path) {
    const baseUrl = String(process.env.BILLING_API_URL || "https://pharmasocii.onrender.com").replace(/\/$/, "");
    const cronSecret = process.env.CRON_SECRET;
    if (!cronSecret || cronSecret === "replace-with-shared-secret") {
        console.warn(`${path}: CRON_SECRET missing or still placeholder; skipping.`);
        return;
    }
    const res = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-cron-secret": cronSecret },
        body: "{}",
        signal: AbortSignal.timeout(110000),
    });
    const text = await res.text();
    if (!res.ok) {
        console.error(`${path} failed`, res.status, text.slice(0, 500));
        throw new Error(`${path} HTTP ${res.status}`);
    }
    console.log(`${path} ok`, res.status, text.slice(0, 500));
}

/** Re-sync plan/listing status from Stripe (catches missed webhooks and deleted subscriptions). */
exports.syncSubscriptionBilling = onSchedule(
    { schedule: "every 6 hours", timeZone: "Etc/UTC", retryCount: 1, timeoutSeconds: 120, region: "us-central1" },
    async () => callBillingCron("/api/cron/sync-subscription-billing"),
);

/** Turn off listings whose paid period has ended. */
exports.cleanupExpiredListings = onSchedule(
    { schedule: "every 60 minutes", timeZone: "Etc/UTC", retryCount: 1, timeoutSeconds: 120, region: "us-central1" },
    async () => callBillingCron("/api/cron/cleanup-expired-listings"),
);
