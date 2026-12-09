import { useEffect, useState } from "react";
import { collection, doc, getDoc, getDocs, limit, orderBy, query, where } from "firebase/firestore";
import { db } from "@/firebase";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { adminListPendingVerifications } from "@/lib/adminCommunityCallables";

const PARTNER_VISIBLE_TYPES = new Set(["partner_plan_changed", "partner_account_updated"]);
const EMAIL_LOG_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

type EmailRow = {
  id: string;
  type?: string;
  toEmail?: string;
  subject?: string;
  bodyText?: string;
  link?: string;
  ccTo?: string;
  userId?: string;
  audience?: string;
  createdAt?: { toDate: () => Date };
};

type ActivationLinkRow = {
  id: string;
  userId?: string;
  userEmail?: string;
  verifyLink?: string;
  source?: string;
  ccTo?: string;
  createdAt?: { toDate: () => Date };
};

function normalizeEmail(value?: string) {
  return (value || "").trim().toLowerCase();
}

function createdAtMs(createdAt?: { toDate: () => Date }) {
  if (!createdAt?.toDate) return null;
  const ms = createdAt.toDate().getTime();
  return Number.isNaN(ms) ? null : ms;
}

function isOlderThanRetention(createdAt?: { toDate: () => Date }) {
  const ms = createdAtMs(createdAt);
  if (ms == null) return false;
  return Date.now() - ms > EMAIL_LOG_RETENTION_MS;
}

function isPartnerActivationSource(source?: string) {
  return String(source || "").startsWith("partner_");
}

async function memberIsVerified(userId: string) {
  const memberSnap = await getDoc(doc(db, "membersCollection", userId));
  return memberSnap.exists() && memberSnap.data()?.emailVerified === true;
}

async function emailBelongsToVerifiedMember(email: string) {
  const variants = Array.from(new Set([email.trim(), email.trim().toLowerCase()].filter(Boolean)));
  for (const variant of variants) {
    const snap = await getDocs(query(collection(db, "membersCollection"), where("email", "==", variant), limit(5)));
    if (snap.empty) continue;
    return snap.docs.every((d) => d.data()?.emailVerified === true);
  }
  return false;
}

async function emailBelongsToPartner(email: string) {
  const variants = Array.from(new Set([email.trim(), email.trim().toLowerCase()].filter(Boolean)));
  for (const variant of variants) {
    const snap = await getDocs(query(collection(db, "partnersCollection"), where("primaryEmail", "==", variant), limit(1)));
    if (!snap.empty) return true;
  }
  return false;
}

export function AdminEmailLogPanel() {
  const [emails, setEmails] = useState<EmailRow[]>([]);
  const [activationLinks, setActivationLinks] = useState<ActivationLinkRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const retentionCutoff = new Date(Date.now() - EMAIL_LOG_RETENTION_MS);
        const [recentSnap, activationSnap, mirrorSnap] = await Promise.all([
          getDocs(
            query(
              collection(db, "emailLogCollection"),
              where("createdAt", ">=", retentionCutoff),
              orderBy("createdAt", "desc"),
              limit(400),
            ),
          ),
          getDocs(query(collection(db, "emailLogCollection"), where("type", "==", "account_activation"), limit(80))),
          getDocs(query(collection(db, "verificationMirrors"), orderBy("createdAt", "desc"), limit(80))),
        ]);
        if (cancelled) return;

        const merged = new Map<string, EmailRow>();
        for (const snap of [recentSnap, activationSnap]) {
          snap.docs.forEach((d) => merged.set(d.id, { id: d.id, ...d.data() } as EmailRow));
        }
        const allEmails = Array.from(merged.values());
        const links = mirrorSnap.docs.map((d) => ({ id: d.id, ...d.data() } as ActivationLinkRow));

        let unverifiedEmails = new Set<string>();
        let unverifiedIds = new Set<string>();
        let usedQueue = false;
        try {
          const pending = await adminListPendingVerifications();
          usedQueue = true;
          for (const row of pending.data.rows || []) {
            const email = normalizeEmail(row.userEmail || undefined);
            if (email) unverifiedEmails.add(email);
            if (row.userId) unverifiedIds.add(row.userId);
          }
        } catch (queueErr) {
          console.warn("Could not load unverified activation queue", queueErr);
        }
        if (cancelled) return;

        const verifiedIds = new Set<string>();
        const verifiedEmails = new Set<string>();
        if (!usedQueue) {
          const ids = new Set<string>();
          for (const row of allEmails) {
            if (row.type === "account_activation" && row.userId) ids.add(row.userId);
          }
          for (const link of links) {
            if (link.userId) ids.add(link.userId);
          }
          await Promise.all(
            Array.from(ids).map(async (uid) => {
              if (await memberIsVerified(uid)) verifiedIds.add(uid);
            }),
          );
          const emailsToCheck = new Set<string>();
          for (const row of allEmails) {
            if (row.type !== "account_activation" || !row.toEmail) continue;
            if (row.userId && verifiedIds.has(row.userId)) continue;
            if (row.userId && ids.has(row.userId)) continue;
            emailsToCheck.add(row.toEmail.trim());
          }
          for (const link of links) {
            if (!link.userEmail) continue;
            if (link.userId && (verifiedIds.has(link.userId) || ids.has(link.userId))) continue;
            emailsToCheck.add(link.userEmail.trim());
          }
          await Promise.all(
            Array.from(emailsToCheck).map(async (email) => {
              if (await emailBelongsToVerifiedMember(email)) verifiedEmails.add(normalizeEmail(email));
            }),
          );
        }
        if (cancelled) return;

        const stillUnverified = (email?: string, userId?: string) => {
          const normalized = normalizeEmail(email);
          const uid = userId || "";
          if (usedQueue) {
            return Boolean((normalized && unverifiedEmails.has(normalized)) || (uid && unverifiedIds.has(uid)));
          }
          if (uid && verifiedIds.has(uid)) return false;
          if (normalized && verifiedEmails.has(normalized)) return false;
          return true;
        };

        const partnerPasswordEmails = new Set<string>();
        const passwordLookups = new Set<string>();
        for (const row of allEmails) {
          if (row.type !== "password_changed" || !row.toEmail) continue;
          if (row.audience === "partner" || row.audience === "member") continue;
          passwordLookups.add(row.toEmail.trim());
        }
        await Promise.all(
          Array.from(passwordLookups).map(async (email) => {
            if (await emailBelongsToPartner(email)) partnerPasswordEmails.add(normalizeEmail(email));
          }),
        );
        if (cancelled) return;

        const visibleEmails = allEmails
          .filter((row) => {
            if (row.type === "account_activation") return stillUnverified(row.toEmail, row.userId);
            if (row.type === "password_changed") {
              if (row.audience === "partner") return false;
              if (row.audience !== "member" && partnerPasswordEmails.has(normalizeEmail(row.toEmail))) return false;
              return true;
            }
            if (PARTNER_VISIBLE_TYPES.has(row.type || "")) return !isOlderThanRetention(row.createdAt);
            if ((row.type || "").startsWith("partner_") || row.audience === "partner") return false;
            return true;
          })
          .sort((a, b) => (createdAtMs(b.createdAt) || 0) - (createdAtMs(a.createdAt) || 0));

        setEmails(visibleEmails);
        setActivationLinks(
          links.filter(
            (link) => !isPartnerActivationSource(link.source) && stillUnverified(link.userEmail, link.userId),
          ),
        );
      } catch (e) {
        console.error(e);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshKey]);

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-4">
          <div>
            <CardTitle className="text-base">Transactional email log</CardTitle>
            <CardDescription>
              Member activation emails stay on this list until the account is activated. Partner entries are plan
              and profile changes only, and those are removed after 30 days.
            </CardDescription>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={() => setRefreshKey((k) => k + 1)}>
            Refresh
          </Button>
        </CardHeader>
        <CardContent>
          {loading ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : emails.length === 0 ? (
            <p className="text-sm text-muted-foreground">No emails to show.</p>
          ) : (
            <ul className="space-y-3 max-h-[420px] overflow-y-auto">
              {emails.map((row) => (
                <li key={row.id} className="rounded-lg border border-foreground/10 p-3 text-sm space-y-1">
                  <div className="flex flex-wrap gap-2 items-center">
                    <span className="font-medium">{row.type || "unknown"}</span>
                    <span className="text-muted-foreground">{row.toEmail}</span>
                    {row.createdAt?.toDate && (
                      <span className="text-xs text-muted-foreground ml-auto">
                        {row.createdAt.toDate().toLocaleString()}
                      </span>
                    )}
                  </div>
                  <p className="text-xs font-medium">{row.subject}</p>
                  {row.link && (
                    <a href={row.link} target="_blank" rel="noopener noreferrer" className="text-xs text-primary break-all underline">
                      {row.link}
                    </a>
                  )}
                  {row.bodyText && !row.link && (
                    <p className="text-xs text-muted-foreground line-clamp-2">{row.bodyText}</p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Activation links</CardTitle>
          <CardDescription>
            Activation links for accounts that are not verified yet. A link drops off this list once the account is activated.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : activationLinks.length === 0 ? (
            <p className="text-sm text-muted-foreground">No activation links for unverified accounts.</p>
          ) : (
            <ul className="space-y-3 max-h-80 overflow-y-auto">
              {activationLinks.map((row) => (
                <li key={row.id} className="rounded-lg border border-foreground/10 p-3 text-sm">
                  <p className="font-medium">{row.userEmail}</p>
                  <p className="text-xs text-muted-foreground">{row.source}</p>
                  {row.verifyLink && (
                    <a
                      href={row.verifyLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs text-primary break-all underline mt-1 inline-block"
                    >
                      Open verification link
                    </a>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
