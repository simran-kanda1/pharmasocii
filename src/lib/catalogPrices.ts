/**
 * Catalog prices for plans and featured placements, read from Firestore
 * config/plansConfig and config/featuredPlansConfig (the Plans and Featured
 * Plans tabs in the admin dashboard). This is the source of truth for what a
 * plan or feature renews at.
 */
import { DEFAULT_PLANS_CONFIG, type PlansConfig } from "@/hooks/usePlansConfig";
import { DEFAULT_FEATURED_PLANS_CONFIG, type FeaturedPlansConfig } from "@/hooks/useFeaturedPlansConfig";

let plansConfig: PlansConfig = DEFAULT_PLANS_CONFIG;
let featuredConfig: FeaturedPlansConfig = DEFAULT_FEATURED_PLANS_CONFIG;

/** Called by the admin dashboard whenever the live configs load or change. */
export function setCatalogConfigs(plans: PlansConfig | null | undefined, featured: FeaturedPlansConfig | null | undefined) {
    if (plans?.groups?.length) plansConfig = plans;
    if (featured?.groups?.length) featuredConfig = featured;
}

const norm = (v: unknown) => String(v ?? "").trim().toLowerCase();
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : Number(v)) || 0;

/**
 * Recurring catalog price for a plan id such as "premium_mo", "basic_yr",
 * "standard_job" or "premium_plus_event". Returns 0 when the id is unknown.
 */
export function getPlanCatalogPrice(planId: unknown, interval?: unknown): number {
    const id = norm(planId);
    if (!id) return 0;
    const wantsYear = norm(interval) === "year";
    for (const group of plansConfig.groups || []) {
        for (const plan of group.plans || []) {
            if (norm(plan.stripeYearlyId) === id) return num(plan.yearlyTotalPrice);
            if (norm(plan.stripeMonthlyId) === id) return num(plan.monthlyPrice);
            if (norm(plan.id) === id) return wantsYear ? num(plan.yearlyTotalPrice) : num(plan.monthlyPrice);
        }
    }
    return 0;
}

/**
 * Catalog price for a featured placement id ("home_page", "landing_page",
 * "both"). Older ids like "home_spotlight" or "both_spotlight" are matched by
 * keyword. Returns 0 when nothing matches.
 */
export function getFeatureCatalogPrice(featureId: unknown, featureName?: unknown): number {
    const options = (featuredConfig.groups || []).flatMap((g) => g.options || []);
    const priceOf = (o: any) => num(o?.price) || num(o?.amount);
    const id = norm(featureId);
    const exact = options.find((o) => norm(o.id) === id);
    if (exact) return priceOf(exact);
    const text = `${id} ${norm(featureName)}`;
    const key = text.includes("both") ? "both" : text.includes("home") ? "home" : (text.includes("landing") || text.includes("category")) ? "landing" : "";
    if (!key) return 0;
    const byKeyword = options.find((o) => norm(o.id).includes(key) || norm(o.label).includes(key));
    return byKeyword ? priceOf(byKeyword) : 0;
}
