import { collectionGroup, getDocs, limit, query, where } from "firebase/firestore";
import { db } from "@/firebase";
import { buildLiveListingKeySet } from "@/lib/partnerListingPublic";

/**
 * Which listings have a billing-live plan. Shared by Home, All Categories and listing pages.
 *
 * Reads only plans with active == true (ended plans are ~90% of the collection and are never
 * live), and caches the result for a few minutes so moving between pages doesn't re-read
 * every plan. Falls back to the old full scan if the collection-group index isn't deployed yet.
 */
const TTL_MS = 3 * 60 * 1000;
let cache: { at: number; keys: Set<string> } | null = null;
let inflight: Promise<Set<string>> | null = null;

async function load(): Promise<Set<string>> {
    let snap;
    try {
        snap = await getDocs(query(collectionGroup(db, "planCollection"), where("active", "==", true)));
    } catch (e) {
        console.warn("liveListingKeys: active-plan query failed (index not deployed?), using full scan.", e);
        snap = await getDocs(query(collectionGroup(db, "planCollection"), limit(10000)));
    }
    return buildLiveListingKeySet(
        snap.docs.map((d) => ({ path: d.ref.path, data: d.data() as Record<string, unknown> })),
    );
}

export async function getLiveListingKeys(): Promise<Set<string>> {
    if (cache && Date.now() - cache.at < TTL_MS) return cache.keys;
    if (!inflight) {
        inflight = load()
            .then((keys) => {
                cache = { at: Date.now(), keys };
                return keys;
            })
            .finally(() => {
                inflight = null;
            });
    }
    return inflight;
}
