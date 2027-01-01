import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { authedFetch } from "@/lib/authedFetch";
import { clampAtWord, limitCounterClass, LISTING_DESCRIPTION_MAX, EVENT_PROFILE_MAX } from "@/lib/textLimits";
import { useNavigate } from "react-router-dom";
import { auth, db } from "@/firebase";
import { doc, getDoc, updateDoc, deleteDoc, collection, query, onSnapshot, where, writeBatch, getDocs } from "firebase/firestore";
import { logActivity } from "@/lib/auditLogger";
import { onAuthStateChanged, signOut, updatePassword, EmailAuthProvider, reauthenticateWithCredential, reload } from "firebase/auth";
import { API_BASE_URL } from "@/apiConfig";
import { changePartnerPrimaryEmail } from "@/lib/changePartnerPrimaryEmail";
import { notifyPasswordChanged } from "@/lib/adminCommunityCallables";
import { buildDisplayCategoryFields, sanitizeLowestLevelSelections, splitCurrentSelections } from "@/lib/categorySelection";
import { isValidBusinessAddress } from "@/lib/addressValidation";
import { getPasswordPolicyChecks, isPasswordPolicyValid, PASSWORD_POLICY_ERROR_MESSAGE } from "@/lib/passwordPolicy";
import { formatPartnerTransaction, sortPartnerTransactionsNewestFirst, type PartnerTransactionRow } from "@/lib/partnerTransactions";
import {
    downloadPartnerTransactionsCsv,
    downloadPartnerTransactionsExcel,
    downloadPartnerTransactionsPdf,
    downloadSingleTransactionInvoicePdf,
} from "@/lib/transactionExport";
import { normalizeServiceCountriesToArray } from "@/lib/utils";
import { uploadJobDescriptionPdf, uploadEventAgendaPdf, validateJobDescriptionPdf } from "@/lib/jobDescriptionUpload";
import { uploadCompanyLogo, validateCompanyLogo } from "@/lib/companyLogoUpload";
import { getFriendlyErrorMessage } from "@/lib/errorHandler";
import { isInPaymentGrace, isSpotlightAccessEnded, isSpotlightRenewalPending } from "@/lib/partnerListingPublic";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
    LayoutDashboard, User, KeyRound, Receipt, LogOut, Download, FileSpreadsheet, FileText, Info,
    Building, Mail, Phone, MapPin,
    PlusCircle, Save, CheckCircle2,
    Clock, ChevronDown, ChevronRight, UploadCloud, Eye, EyeOff,
    CreditCard, Star, Crown, Check, X, Calendar,
    Edit3, Globe, Tag, Search, Trash2, Menu, AlertTriangle
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import PhoneInput from 'react-phone-number-input';
import { toPhoneInputValue, getServiceCountryFromPhone, isCompletePhoneNumber } from "@/lib/phone";
import 'react-phone-number-input/style.css';
import {
    useDirectoryCategories,
} from "@/hooks/useDirectoryCategories";
import type {
    SubcategoryEntry,
} from "@/lib/defaultDirectoryCategories";
import { REGION_COUNTRY_MAP, SERVICE_COUNTRIES, SERVICE_REGIONS } from "@/constants/regions";
import { usePlansConfig, DEFAULT_PLANS_CONFIG } from "@/hooks/usePlansConfig";
import { useFeaturedPlansConfig } from "@/hooks/useFeaturedPlansConfig";



type TabType = "dashboard" | "profile" | "password" | "transactions";
type CancelScope = "feature" | "plan";

// ─── PLAN CONFIG ───
// Maps plan IDs to their limits and features
interface PlanConfig {
    label: string;
    subtitle: string;
    price: string;
    period: string;
    maxCategories: number; // -1 = unlimited
    maxCountries: number;  // -1 = unlimited
    features: string[];
    featurePlan?: string; // which feature spotlight comes included
}

const PLAN_CONFIGS: Record<string, PlanConfig> = {
    // Business & Consulting — Monthly
    basic_mo: { label: "Basic", subtitle: "Getting started", price: "$100.00", period: "/month", maxCategories: 3, maxCountries: 1, features: ["Access to specialized categories — list up to 3", "List primary service country — 1", "Company profile to highlight your key offerings", "Display your logo for branding", "Direct website link", "Add representative(s) for direct communication", "Certifications (optional)", "Biosafety level (optional) — BSL disclosure"] },
    standard_mo: { label: "Standard", subtitle: "Multi country presence", price: "$200.00", period: "/month", maxCategories: 5, maxCountries: 3, features: ["Access to specialized categories — list up to 5", "List primary service countries — up to 3", "Company profile to highlight your key offerings", "Display your logo for branding", "Direct website link", "Add representative(s) for direct communication", "Certifications (optional)", "Biosafety level (optional) — BSL disclosure"] },
    premium_mo: { label: "Premium", subtitle: "Broad scope & presence", price: "$400.00", period: "/month", maxCategories: 15, maxCountries: 15, features: ["Access to specialized categories — list up to 15", "List primary service countries — up to 15", "Company profile to highlight your key offerings", "Display your logo for branding", "Direct website link", "Add representative(s) for direct communication", "Certifications (optional)", "Biosafety level (optional) — BSL disclosure"] },
    premium_plus_mo: { label: "Premium Plus", subtitle: "Global scale", price: "$1,000.00", period: "/month", maxCategories: -1, maxCountries: -1, features: ["Access to specialized categories — Unlimited", "List primary service countries — Unlimited", "Company profile to highlight your key offerings", "Display your logo for branding", "Direct website link", "Add representative(s) for direct communication", "Certifications (optional)", "Biosafety level (optional) — BSL disclosure"] },
    // Business & Consulting — Yearly
    basic_yr: { label: "Basic Yearly", subtitle: "Getting started", price: "$1,080.00", period: "/year", maxCategories: 3, maxCountries: 1, features: ["Access to specialized categories — list up to 3", "List primary service country — 1", "Company profile to highlight your key offerings", "Display your logo for branding", "Direct website link", "Add representative(s) for direct communication", "Certifications (optional)", "Biosafety level (optional) — BSL disclosure"] },
    standard_yr: { label: "Standard Yearly", subtitle: "Multi country presence", price: "$2,184.00", period: "/year", maxCategories: 5, maxCountries: 3, features: ["Access to specialized categories — list up to 5", "List primary service countries — up to 3", "Company profile to highlight your key offerings", "Display your logo for branding", "Direct website link", "Add representative(s) for direct communication", "Certifications (optional)", "Biosafety level (optional) — BSL disclosure"] },
    premium_yr: { label: "Premium Yearly", subtitle: "Broad scope & presence", price: "$4,320.00", period: "/year", maxCategories: 15, maxCountries: 15, features: ["Access to specialized categories — list up to 15", "List primary service countries — up to 15", "Company profile to highlight your key offerings", "Display your logo for branding", "Direct website link", "Add representative(s) for direct communication", "Option to highlight certifications", "Optional BSL (Biosafety Level) disclosure"] },
    premium_plus_yr: { label: "Premium Plus Yearly", subtitle: "Global scale", price: "$10,800.00", period: "/year", maxCategories: -1, maxCountries: -1, features: ["Access to specialized categories — Unlimited", "List primary service countries — Unlimited", "Company profile to highlight your key offerings", "Display your logo for branding", "Direct website link", "Add representative(s) for direct communication", "Option to highlight certifications", "Optional BSL (Biosafety Level) disclosure"] },
    // Events
    basic_event: { label: "Basic", subtitle: "Single day conference/event", price: "$500.00", period: "/month", maxCategories: -1, maxCountries: -1, features: ["Event profile", "Agenda highlights + full agenda PDF", "Event date", "Event Location", "Select multiple categories for better visibility", "Company profile", "Display your logo for branding", "Direct link to your site for easy sign up", "Add representative(s) for direct communication"] },
    standard_event: { label: "Standard", subtitle: "Multi day conference/event", price: "$850.00", period: "/month", maxCategories: -1, maxCountries: -1, features: ["Event profile", "Agenda highlights + full agenda PDF", "Event dates", "Event Location", "Select multiple categories for better visibility", "Company profile", "Display your logo for branding", "Direct link to your site for easy sign up", "Add representative(s) for direct communication"] },
    premium_event: { label: "Premium", subtitle: "Event listing + landing page feature", price: "$1,250.00", period: "/month", maxCategories: -1, maxCountries: -1, featurePlan: "landing_page", features: ["Extra Feature: Landing page feature for increased visibility", "Event profile", "Agenda highlights + full agenda PDF", "Event dates", "Event Location", "Select multiple categories for better visibility", "Company profile", "Display your logo for branding", "Direct link to your site for easy sign up", "Add representative(s) for direct communication"] },
    premium_plus_event: { label: "Premium Plus", subtitle: "Event listing + home page feature", price: "$1,450.00", period: "/month", maxCategories: -1, maxCountries: -1, featurePlan: "home_page", features: ["Extra Feature: Home page feature for maximum visibility", "Event profile", "Agenda highlights + full agenda PDF", "Event dates", "Event Location", "Select multiple categories", "Company profile", "Display your logo for branding", "Direct link to your site for easy sign up", "Add representative(s) for direct communication"] },
    event_basic: { label: "Basic", subtitle: "Single day conference/event", price: "$500.00", period: "/month", maxCategories: -1, maxCountries: -1, features: ["Event profile", "Agenda highlights + full agenda PDF", "Event date", "Event Location", "Select multiple categories for better visibility", "Company profile", "Display your logo for branding", "Direct link to your site for easy sign up", "Add representative(s) for direct communication"] },
    event_standard: { label: "Standard", subtitle: "Multi day conference/event", price: "$850.00", period: "/month", maxCategories: -1, maxCountries: -1, features: ["Event profile", "Agenda highlights + full agenda PDF", "Event dates", "Event Location", "Select multiple categories for better visibility", "Company profile", "Display your logo for branding", "Direct link to your site for easy sign up", "Add representative(s) for direct communication"] },
    event_premium: { label: "Premium", subtitle: "Event listing + landing page feature", price: "$1,250.00", period: "/month", maxCategories: -1, maxCountries: -1, featurePlan: "landing_page", features: ["Extra Feature: Landing page feature for increased visibility", "Event profile", "Agenda highlights + full agenda PDF", "Event dates", "Event Location", "Select multiple categories for better visibility", "Company profile", "Display your logo for branding", "Direct link to your site for easy sign up", "Add representative(s) for direct communication"] },
    event_premium_plus: { label: "Premium Plus", subtitle: "Event listing + home page feature", price: "$1,450.00", period: "/month", maxCategories: -1, maxCountries: -1, featurePlan: "home_page", features: ["Extra Feature: Home page feature for maximum visibility", "Event profile", "Agenda highlights + full agenda PDF", "Event dates", "Event Location", "Select multiple categories", "Company profile", "Display your logo for branding", "Direct link to your site for easy sign up", "Add representative(s) for direct communication"] },
    // Jobs
    standard_job: { label: "Standard", subtitle: "Job posting", price: "$400.00", period: "/month", maxCategories: -1, maxCountries: -1, features: ["Position title for quick search", "Job description outlining key responsibilities", "Company profile to showcase your brand and attract top talent", "Direct link to your site for easy applications", "Display your logo for branding", "Location for filtering and relevance", "Industry classification to improve discoverability", "Add representative(s) for direct communication"] },
    premium_job: { label: "Premium", subtitle: "Job posting & landing page feature", price: "$800.00", period: "/month", maxCategories: -1, maxCountries: -1, featurePlan: "landing_page", features: ["Extra Feature: Landing page feature for increased visibility", "Position title for quick search", "Job description outlining key responsibilities", "Company profile to showcase your brand and attract top talent", "Direct link to your site for easy applications", "Display your logo for branding", "Location for filtering and relevance", "Industry classification to improve discoverability", "Add representative(s) for direct communication"] },
    premium_plus_job: { label: "Premium Plus", subtitle: "Job posting + home page feature", price: "$1,000.00", period: "/month", maxCategories: -1, maxCountries: -1, featurePlan: "home_page", features: ["Extra Feature: Home page feature for maximum visibility", "Position title for quick search", "Job description outlining key responsibilities", "Company profile to showcase your brand and attract top talent", "Direct link to your site for easy applications", "Display your logo for branding", "Location for filtering and relevance", "Industry classification to improve discoverability", "Add representative(s) for direct communication"] },
    job_standard: { label: "Standard", subtitle: "Job posting", price: "$400.00", period: "/month", maxCategories: -1, maxCountries: -1, features: ["Position title for quick search", "Job description outlining key responsibilities", "Company profile to showcase your brand and attract top talent", "Direct link to your site for easy applications", "Display your logo for branding", "Location for filtering and relevance", "Industry classification to improve discoverability", "Add representative(s) for direct communication"] },
    job_premium: { label: "Premium", subtitle: "Job posting & landing page feature", price: "$800.00", period: "/month", maxCategories: -1, maxCountries: -1, featurePlan: "landing_page", features: ["Extra Feature: Landing page feature for increased visibility", "Position title for quick search", "Job description outlining key responsibilities", "Company profile to showcase your brand and attract top talent", "Direct link to your site for easy applications", "Display your logo for branding", "Location for filtering and relevance", "Industry classification to improve discoverability", "Add representative(s) for direct communication"] },
    job_premium_plus: { label: "Premium Plus", subtitle: "Job posting + home page feature", price: "$1,000.00", period: "/month", maxCategories: -1, maxCountries: -1, featurePlan: "home_page", features: ["Extra Feature: Home page feature for maximum visibility", "Position title for quick search", "Job description outlining key responsibilities", "Company profile to showcase your brand and attract top talent", "Direct link to your site for easy applications", "Display your logo for branding", "Location for filtering and relevance", "Industry classification to improve discoverability", "Add representative(s) for direct communication"] },
};

const PLAN_UPGRADE_TIER_ORDER: Record<string, number> = {
    basic_mo: 1, standard_mo: 2, premium_mo: 3, premium_plus_mo: 4,
    basic_yr: 1, standard_yr: 2, premium_yr: 3, premium_plus_yr: 4,
    basic_event: 1, standard_event: 2, premium_event: 3, premium_plus_event: 4,
    event_basic: 1, event_standard: 2, event_premium: 3, event_premium_plus: 4,
    standard_job: 1, premium_job: 2, premium_plus_job: 3,
    job_standard: 1, job_premium: 2, job_premium_plus: 3,
};

function planFamilyFromId(planId?: string | null): "business" | "event" | "job" | null {
    const id = String(planId || "");
    if (id.includes("_event")) return "event";
    if (id.includes("_job")) return "job";
    if (id.includes("_mo") || id.includes("_yr")) return "business";
    return null;
}

function planFamilyFromCollection(collectionName?: string | null): "business" | "event" | "job" | null {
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

function getAvailablePlanUpgradeIds(
    currentPlanId: string | undefined,
    collectionName?: string | null,
): string[] {
    if (!currentPlanId) return [];
    const collectionFamily = planFamilyFromCollection(collectionName);
    const planFamily = planFamilyFromId(currentPlanId);
    // Prefer listing type when planId was corrupted onto the wrong catalog family.
    const family = collectionFamily || planFamily;
    if (collectionFamily && planFamily && collectionFamily !== planFamily) {
        return [];
    }
    const currentTier = PLAN_UPGRADE_TIER_ORDER[currentPlanId] || 0;
    const isBusinessMonthly = currentPlanId.includes("_mo");
    const isBusinessYearly = currentPlanId.includes("_yr");
    return Object.keys(PLAN_CONFIGS).filter((id) => {
        const targetTier = PLAN_UPGRADE_TIER_ORDER[id] || 0;
        if (family === "event") return id.includes("_event") && targetTier > currentTier;
        if (family === "job") return id.includes("_job") && targetTier > currentTier;
        const targetMo = id.includes("_mo");
        const targetYr = id.includes("_yr");
        if (!targetMo && !targetYr) return false;
        if (isBusinessMonthly) {
            if (targetMo) return targetTier > currentTier;
            if (targetYr) return targetTier >= currentTier;
            return false;
        }
        if (isBusinessYearly) return targetYr && targetTier > currentTier;
        return false;
    });
}

const FEATURE_PLANS = [
    { id: "landing_page", label: "Landing Page Feature", description: "Featured on the category landing page for increased visibility", price: "$700.00", numericPrice: 700, durationDays: 30, countryLimit: 5, categoryLimit: 5, icon: Star },
    { id: "home_page", label: "Home Page Feature", description: "Featured on the home page for maximum brand visibility", price: "$1,000.00", numericPrice: 1000, durationDays: 30, countryLimit: 1, categoryLimit: 2, icon: Crown },
    { id: "both", label: "Both (Landing & Home Page)", description: "Featured on both the category landing page and the home page", price: "$1,500.00", numericPrice: 1500, durationDays: 30, countryLimit: 5, categoryLimit: 2, icon: Star },
];


const FEATURE_SPOTLIGHT_TIER: Record<string, number> = {
    landing_page: 1,
    home_page: 2,
    both: 3,
};

const isEventOrJobPlanId = (planId?: string | null) => {
    const id = String(planId || "");
    return id.includes("_event") || id.includes("_job");
};

const isEventOrJobListing = (planId?: string | null, listing?: any) =>
    isEventOrJobPlanId(planId) ||
    listing?.__col === "eventsCollection" ||
    listing?.__col === "jobsCollection";

const JOB_INDUSTRY_OPTIONS = [
    "Biotechnology",
    "Pharmaceutical",
    "Pharmaceuticals",
    "Medical Devices",
    "Medical Device",
    "Clinical Research",
    "Diagnostics",
    "Digital Health",
    "Life Sciences",
    "Healthcare",
    "Radiopharmaceuticals",
    "Information Technology",
    "Other",
];

const spotlightTierFromId = (featureId?: string | null) =>
    FEATURE_SPOTLIGHT_TIER[String(featureId || "").trim()] || 0;

const spotlightIdFromTier = (tier: number): string | null => {
    if (tier >= 3) return "both";
    if (tier >= 2) return "home_page";
    if (tier >= 1) return "landing_page";
    return null;
};

const getEffectiveSpotlightTier = (listing: any, planId?: string | null) => {
    // Expired cancelled add-ons should not block repurchase or keep an "active" tier.
    const addon = isSpotlightAccessEnded(listing) ? null : getSpotlightAddonTierId(listing);
    const included = planId ? PLAN_CONFIGS[planId]?.featurePlan : null;
    return Math.max(spotlightTierFromId(addon), spotlightTierFromId(included));
};

const getEffectiveSpotlightFeatureId = (listing: any, planId?: string | null) =>
    spotlightIdFromTier(getEffectiveSpotlightTier(listing, planId));

const hasStandaloneSpotlightAddon = (listing: any, planId?: string | null) => {
    if (!listing) return false;
    // After cancel access ends, treat as no longer having an active add-on so Buy returns.
    if (isSpotlightAccessEnded(listing)) return false;
    if (isEventOrJobListing(planId, listing)) return false;
    const listingPlanSubId = String(listing.stripeSubscriptionId || "").trim();
    const featureSubId = String(listing.featureSpotlightStripeSubscriptionId || "").trim();
    if (featureSubId && featureSubId !== listingPlanSubId) return true;
    const addon = getSpotlightAddonTierId(listing);
    if (!addon) return false;
    const included = planId ? PLAN_CONFIGS[planId]?.featurePlan : null;
    if (included && addon === included) return false;
    return Boolean(
        listing.lastFeaturePaymentReceivedAt ||
        listing.featureSpotlightPaidThrough ||
        listing.featureSpotlightSubscriptionItemId,
    );
};

/** Scheduled to cancel, still within paid window. */
const isSpotlightCancelPending = (listing: any): boolean => {
    if (!listing?.featureSpotlightCancelPending) return false;
    if (isSpotlightAccessEnded(listing)) return false;
    const end =
        toDateValue(listing?.featureSpotlightAccessEnd) ||
        toDateValue(listing?.featureSpotlightPaidThrough);
    if (!end) return true;
    return end.getTime() > Date.now();
};

const mergeSpotlightListingFields = (preferred: any, other: any) => {
    if (!preferred) return other;
    if (!other) return preferred;
    const merged = { ...preferred };
    const preferredSub = String(preferred.featureSpotlightStripeSubscriptionId || "").trim();
    const otherSub = String(other.featureSpotlightStripeSubscriptionId || "").trim();
    if (preferredSub && otherSub && preferredSub !== otherSub) {
        const preferredEnd =
            toDateValue(preferred.featureSpotlightPaidThrough) ||
            toDateValue(preferred.featureSpotlightAccessEnd);
        const otherEnd =
            toDateValue(other.featureSpotlightPaidThrough) ||
            toDateValue(other.featureSpotlightAccessEnd);
        const source = otherEnd && (!preferredEnd || otherEnd.getTime() > preferredEnd.getTime()) ? other : preferred;
        merged.featureSpotlightCancelPending = Boolean(source.featureSpotlightCancelPending);
        merged.featureSpotlightCancelScope = source.featureSpotlightCancelScope;
        merged.featureSpotlightAccessEnd = source.featureSpotlightAccessEnd;
        merged.featureSpotlightPaidThrough = source.featureSpotlightPaidThrough;
        merged.featureSpotlightBillingPeriodStart = source.featureSpotlightBillingPeriodStart;
        merged.featureSpotlightStripeSubscriptionId = source.featureSpotlightStripeSubscriptionId;
        merged.featureSpotlightSubscriptionItemId = source.featureSpotlightSubscriptionItemId;
        merged.lastFeaturePaymentReceivedAt = source.lastFeaturePaymentReceivedAt;
        if (source.selectedAddon) merged.selectedAddon = source.selectedAddon;
        if (source.featuredPlacement) merged.featuredPlacement = source.featuredPlacement;
        return merged;
    }
    if (other.featureSpotlightCancelPending) merged.featureSpotlightCancelPending = true;
    // When cancel is pending, prefer the earlier end so a plan-cancel shorten
    // is not overwritten by a stale longer copy of the listing.
    const pickEndDate = (a: any, b: any) => {
        const da = toDateValue(a);
        const db = toDateValue(b);
        if (!da) return b ?? a;
        if (!db) return a;
        if (merged.featureSpotlightCancelPending) {
            return db.getTime() < da.getTime() ? b : a;
        }
        return db.getTime() > da.getTime() ? b : a;
    };
    merged.featureSpotlightAccessEnd = pickEndDate(preferred.featureSpotlightAccessEnd, other.featureSpotlightAccessEnd);
    merged.featureSpotlightPaidThrough = pickEndDate(preferred.featureSpotlightPaidThrough, other.featureSpotlightPaidThrough);
    if (!merged.featureSpotlightStripeSubscriptionId && other.featureSpotlightStripeSubscriptionId) {
        merged.featureSpotlightStripeSubscriptionId = other.featureSpotlightStripeSubscriptionId;
    }
    if (!merged.featureSpotlightSubscriptionItemId && other.featureSpotlightSubscriptionItemId) {
        merged.featureSpotlightSubscriptionItemId = other.featureSpotlightSubscriptionItemId;
    }
    if (!merged.lastFeaturePaymentReceivedAt && other.lastFeaturePaymentReceivedAt) {
        merged.lastFeaturePaymentReceivedAt = other.lastFeaturePaymentReceivedAt;
    }
    if (!merged.selectedAddon && other.selectedAddon) merged.selectedAddon = other.selectedAddon;
    if (!merged.featuredPlacement && other.featuredPlacement) merged.featuredPlacement = other.featuredPlacement;
    return merged;
};

const getStandaloneSpotlightFeatureId = (listing: any, planId?: string | null): string | null => {
    if (!hasStandaloneSpotlightAddon(listing, planId)) return null;
    return getSpotlightAddonTierId(listing);
};

const getSpotlightAddonTierId = (listing: any): string | null => {
    const raw = String(listing?.selectedAddon || listing?.featuredPlacement || "").trim();
    if (raw === "landing_page" || raw === "home_page" || raw === "both") return raw;
    return null;
};

const getFeatureUpgradeTargets = (
    currentId: string | null | undefined,
    planId?: string | null,
    listing?: any,
): string[] => {
    if (listing && isSpotlightCancelPending(listing)) return [];
    const effectiveTier = Math.max(
        spotlightTierFromId(currentId),
        spotlightTierFromId(planId ? PLAN_CONFIGS[planId]?.featurePlan : null),
    );
    if (effectiveTier >= 3) return [];
    if (isEventOrJobListing(planId, listing)) return [];

    const c = (currentId || "").trim();
    if (c === "landing_page") return ["home_page", "both"];
    if (c === "home_page") return ["both"];
    if (effectiveTier === 1) return ["home_page", "both"];
    if (effectiveTier === 2) return ["both"];
    return [];
};

const getFeaturePurchaseTargets = (planId?: string | null, listing?: any): string[] => {
    if (listing && isSpotlightCancelPending(listing)) return [];
    const effectiveTier = getEffectiveSpotlightTier(listing, planId);
    if (effectiveTier >= 3) return [];
    if (hasStandaloneSpotlightAddon(listing, planId)) return [];

    if (isEventOrJobListing(planId, listing)) return [];

    if (effectiveTier === 0) return ["landing_page", "home_page", "both"];
    return getFeatureUpgradeTargets(getSpotlightAddonTierId(listing), planId, listing);
};


const COMPANY_PROFILE_MAX_LENGTH = 1000;
const AGENDA_HIGHLIGHTS_MAX = 500;

const toDateValue = (value: any): Date | null => {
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

const getPlanPeriodEndDate = (plan: any): Date | null =>
    toDateValue(plan?.billingPeriodEnd) || toDateValue(plan?.cancelAt);

const formatBillingDate = (date: Date | null | undefined): string =>
    date ? `${String(date.getMonth() + 1).padStart(2, "0")}/${String(date.getDate()).padStart(2, "0")}/${date.getFullYear()}` : "N/A";

/** Stripe period_end is exclusive — last paid calendar day is the day before. */
const getInclusivePeriodLastDay = (periodEnd: Date | null): Date | null => {
    if (!periodEnd) return null;
    const lastDay = new Date(periodEnd.getTime());
    lastDay.setDate(lastDay.getDate() - 1);
    return lastDay;
};

const formatPlanDuration = (periodStart: Date | null, periodEnd: Date | null): string => {
    const inclusiveEnd = getInclusivePeriodLastDay(periodEnd);
    if (periodStart && inclusiveEnd) {
        return `${formatBillingDate(periodStart)} – ${formatBillingDate(inclusiveEnd)}`;
    }
    return formatBillingDate(periodStart) || formatBillingDate(inclusiveEnd);
};

/** Renewal charges on period_end (start of the next cycle). */
const getRenewalDate = (periodEnd: Date | null): Date | null => periodEnd;

/**
 * Payment failed for the cycle after the last one that was paid.
 * If the stored window starts well after the last successful charge, that window
 * is the unpaid cycle and the previous one is what should be shown.
 */
const calendarDaySpan = (earlier: Date, later: Date): number => {
    const startUtc = Date.UTC(earlier.getFullYear(), earlier.getMonth(), earlier.getDate());
    const endUtc = Date.UTC(later.getFullYear(), later.getMonth(), later.getDate());
    return Math.round((endUtc - startUtc) / 86400000);
};

const shiftCalendarDays = (date: Date, days: number): Date => {
    const next = new Date(date.getTime());
    next.setDate(next.getDate() + days);
    return next;
};

const resolveNonpaymentPeriods = (
    plan: any,
    paidAt: Date | null,
): { paidStart: Date | null; paidEnd: Date | null; failedStart: Date | null } => {
    const start = toDateValue(plan?.billingPeriodStart) || toDateValue(plan?.startDate);
    const end = toDateValue(plan?.billingPeriodEnd) || toDateValue(plan?.cancelAt);
    const storedFailed = toDateValue(plan?.failedRenewalPeriodStart);
    if (storedFailed && end && storedFailed.getTime() + 60 * 1000 >= end.getTime()) {
        return { paidStart: start, paidEnd: end, failedStart: storedFailed };
    }
    const spanDays = start && end ? calendarDaySpan(start, end) : 0;
    const gapDays = paidAt && start ? calendarDaySpan(paidAt, start) : 0;
    if (spanDays > 0 && start && gapDays > spanDays * 0.5) {
        return {
            paidStart: shiftCalendarDays(start, -spanDays),
            paidEnd: new Date(start.getTime()),
            failedStart: new Date(start.getTime()),
        };
    }
    return { paidStart: start, paidEnd: end, failedStart: storedFailed || end };
};

const latestCompletedPlanPaymentAt = (plan: any, transactions: any[]): Date | null => {
    const listingId = plan?.listingId ? String(plan.listingId) : "";
    const match = transactions.find((t) => {
        if (t?.statusLabel !== "Completed") return false;
        if (t.type === "feature" || (t.featureId && !t.planId)) return false;
        if (listingId && t.listingId && t.listingId !== listingId) return false;
        if (plan?.planId && t.planId && t.planId !== plan.planId) return false;
        if (plan?.stripeSubscriptionId && t.stripeSubscriptionId && t.stripeSubscriptionId !== plan.stripeSubscriptionId) {
            return false;
        }
        return Boolean(t.listingId || t.planId || t.stripeSubscriptionId);
    });
    if (!match?.createdAtIso) return null;
    const paidAt = new Date(match.createdAtIso);
    return Number.isNaN(paidAt.getTime()) ? null : paidAt;
};

const sameCalendarDay = (a: Date | null, b: Date | null): boolean =>
    Boolean(a && b && a.toDateString() === b.toDateString());

/** Paid access still in effect (not lapsed / not deactivated). */
const isPlanBillingLive = (plan: any): boolean => {
    if (plan?.active === false) return false;
    if (plan?.endedForNonpayment) return false;

    const stripeStatus = String(plan?.stripeSubscriptionStatus || "").toLowerCase();
    if (["canceled", "cancelled", "incomplete_expired"].includes(stripeStatus)) return false;
    if (isInPaymentGrace(plan)) return true;
    if (["past_due", "unpaid"].includes(stripeStatus)) return false;

    // A stored period end behind wall clock is a test clock or a missed renewal
    // webhook. Stripe status active means the partner did not cancel.
    if (["active", "trialing"].includes(stripeStatus)) {
        return true;
    }

    const end = getPlanPeriodEndDate(plan);
    if (end && end.getTime() < Date.now()) {
        return false;
    }

    if (plan?.isTrial || plan?.source === "admin_granted" || Boolean(plan?.createdByAdmin)) {
        return true;
    }

    return true;
};

/** POST to the billing server as the logged-in partner. Throws a message that can be shown. */
const postWithLogin = async (path: string): Promise<any> => {
    const resp = await authedFetch(`${API_BASE_URL}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
    }).catch(() => null);
    const data = await resp?.json().catch(() => null);
    if (!resp?.ok) throw new Error(data?.error || "Billing is not reachable right now. Please try again.");
    return data;
};

/** Cancelled or lapsed plans — no edits, upgrades, or new add-ons. */
const isPlanLockedForChanges = (plan: any): boolean => {
    if (!plan) return true;
    if (plan.cancelAtPeriodEnd) return true;
    return !isPlanBillingLive(plan);
};

const inferPlanGroup = (plan: any): string => {
    if (plan?.group) return plan.group;
    if (plan?.collectionName === "businessOfferingsCollection") return "business_offerings";
    if (plan?.collectionName === "consultingServicesCollection" || plan?.collectionName === "consultingCollection") return "consulting";
    if (plan?.collectionName === "eventsCollection") return "events";
    if (plan?.collectionName === "jobsCollection") return "jobs";
    return "";
};


const inferListingGroup = (listing: any): string => {
    if (listing?.selectedGroup) return listing.selectedGroup;
    if (listing?.__col === "businessOfferingsCollection") return "business_offerings";
    if (listing?.__col === "consultingServicesCollection" || listing?.__col === "consultingCollection") return "consulting";
    if (listing?.__col === "eventsCollection") return "events";
    if (listing?.__col === "jobsCollection") return "jobs";
    return "";
};

const formatPlanGroupLabel = (group: string): string => {
    const labels: Record<string, string> = {
        business_offerings: "Business Offerings",
        consulting: "Consulting",
        events: "Events",
        jobs: "Jobs",
    };
    if (labels[group]) return labels[group];
    if (!group) return "";
    return group.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
};

const getListingDisplayName = (listing: any, plan?: any): string => {
    if (!listing) return "";
    const name =
        (listing.eventName || "").trim() ||
        (listing.jobTitle || "").trim() ||
        (listing.businessName || "").trim() ||
        (listing.companyName || "").trim();
    if (name) return name;
    const group = inferListingGroup(listing) || inferPlanGroup(plan);
    return formatPlanGroupLabel(group) || "Listing";
};

const formatPlanTierLabel = (plan: any, planConfig: any): string => {
    const raw =
        planConfig?.label ||
        plan?.planName ||
        (plan?.planId ? plan.planId.replace(/_/g, " ").replace(/\b\w/g, (c: string) => c.toUpperCase()) : "Plan");
    return raw.replace(/\bAnnual\b/gi, "Yearly");
};

const normalizeRepresentative = (rep: any): { firstName: string; lastName: string; email: string } | null => {
    const firstName = (rep?.firstName || "").trim();
    const lastName = (rep?.lastName || "").trim();
    const email = (rep?.email || "").trim();
    if (!firstName || !lastName || !email) return null;
    return { firstName, lastName, email };
};

const representativeKey = (rep: { firstName: string; lastName: string; email: string }): string =>
    `${rep.firstName.toLowerCase()}|${rep.lastName.toLowerCase()}|${rep.email.toLowerCase()}`;

const getGroupPlanLock = (plans: any[], group: "business_offerings" | "consulting") => {
    const now = new Date();
    let blocked = false;
    let blockedUntil: Date | null = null;
    let hasOpenEndedBlock = false;

    for (const plan of plans || []) {
        if (inferPlanGroup(plan) !== group) continue;
        if (!isPlanBillingLive(plan)) continue;

        if (!plan?.cancelAtPeriodEnd) {
            blocked = true;
            hasOpenEndedBlock = true;
            blockedUntil = null;
            continue;
        }

        const periodEnd = toDateValue(plan?.billingPeriodEnd) || toDateValue(plan?.cancelAt);
        if (!periodEnd || now < periodEnd) {
            blocked = true;
            if (!hasOpenEndedBlock && periodEnd && (!blockedUntil || periodEnd > blockedUntil)) blockedUntil = periodEnd;
        }
    }

    return { blocked, blockedUntil };
};

export default function Dashboard() {
    const navigate = useNavigate();
    const [partnerData, setPartnerData] = useState<any>(null);
    const [offerings, setOfferings] = useState<any[]>([]);
    const [loading, setLoading] = useState(true);
    const [activeTab, setActiveTab] = useState<TabType>("dashboard");
    const [mobileNavOpen, setMobileNavOpen] = useState(false);
    useEffect(() => { setMobileNavOpen(false); }, [activeTab]);
    const [transactions, setTransactions] = useState<any[]>([]);
    const [transactionDetailRow, setTransactionDetailRow] = useState<PartnerTransactionRow | null>(null);
    const [txnSearch, setTxnSearch] = useState("");
    const [txnMonth, setTxnMonth] = useState("all");
    const [activePlans, setActivePlans] = useState<any[]>([]);
    const [partnerFeatures, setPartnerFeatures] = useState<any[]>([]);
    const [showAllPending, setShowAllPending] = useState(false);

    // Auto-heal any listing marked as pending_payment that corresponds to an active plan in planCollection
    useEffect(() => {
        if (!auth.currentUser || offerings.length === 0) return;

        offerings.forEach(async (offering) => {
            const listingGroup = inferListingGroup(offering);
            const col = offering.__col || (listingGroup === "business_offerings" ? "businessOfferingsCollection" : listingGroup === "consulting" ? "consultingServicesCollection" : listingGroup === "events" ? "eventsCollection" : "jobsCollection");
            const source = offering.__source || "partner";

            const plansForThisListing = activePlans.filter((p) => p.listingId && p.listingId === offering.id);
            const paidPlanForListing = plansForThisListing.find((p) =>
                isPlanBillingLive(p) && (p.stripeSubscriptionId || p.billingPeriodEnd || p.source === "admin_granted" || p.isTrial)
            );

            if (offering.status === "pending_payment" && paidPlanForListing) {
                try {
                    const listingPatch = { status: "Approved", active: true };
                    if (source === "partner" || col === "businessOfferingsCollection") {
                        await updateDoc(doc(db, "partnersCollection", auth.currentUser!.uid, col, offering.id), listingPatch);
                    } else {
                        await updateDoc(doc(db, col, offering.id), listingPatch);
                    }
                    setOfferings((prev) =>
                        prev.map((o) => (o.id === offering.id ? { ...o, status: "Approved", active: true } : o))
                    );
                } catch (e) {
                    console.error("Error auto-healing paid listing:", e);
                }
            }

            // Unpaid drafts were marked Approved whenever any other business or consulting plan
            // was still active. They then looked like purchased plans with no dates.
            const looksApproved = offering.status === "Approved" || offering.status === "Active";
            if (looksApproved && !offering.stripeSubscriptionId && plansForThisListing.length === 0) {
                try {
                    const listingPatch = { status: "pending_payment", active: false };
                    if (source === "partner" || col === "businessOfferingsCollection") {
                        await updateDoc(doc(db, "partnersCollection", auth.currentUser!.uid, col, offering.id), listingPatch);
                    } else {
                        await updateDoc(doc(db, col, offering.id), listingPatch);
                    }
                    setOfferings((prev) =>
                        prev.map((o) => (o.id === offering.id ? { ...o, status: "pending_payment", active: false } : o))
                    );
                } catch (e) {
                    console.error("Error returning unpaid listing to draft:", e);
                }
            }

            // Spotlight flags on the listing are written by the billing server only (Firestore rules block partner writes).
        });
    }, [activePlans, offerings, partnerFeatures]);

    // Feature plan modal
    const [showFeatureModal, setShowFeatureModal] = useState(false);
    const [selectedFeaturePlan, setSelectedFeaturePlan] = useState<string>("");
    const [featureProcessing, setFeatureProcessing] = useState(false);

    // Profile form state
    const [profileForm, setProfileForm] = useState<any>({
        firstName: "", lastName: "", email: "", phone: "",
        altName: "", altEmail: "", companyName: "", companyWebsite: "",
        businessPhone: "", linkedin: "", companyProfile: "", businessAddress: "", businessCountry: "",
        billingEmail: "", businessId: "",
    });
    const [profileSaving, setProfileSaving] = useState(false);
    const [profileMsg, setProfileMsg] = useState("");
    /** Required when changing login email (Firebase recent-auth / re-auth). */
    const [profileEmailReauthPassword, setProfileEmailReauthPassword] = useState("");
    const [showReauthPw, setShowReauthPw] = useState(false);
    
    // Logo upload state
    const [companyLogoFile, setCompanyLogoFile] = useState<File | null>(null);
    const [companyLogoPreview, setCompanyLogoPreview] = useState<string>("");
    const [companyLogoError, setCompanyLogoError] = useState("");
    const logoInputRef = useRef<HTMLInputElement | null>(null);

    // Password form state
    const [passwordForm, setPasswordForm] = useState({ currentPassword: "", newPassword: "", confirmPassword: "" });
    const [showCurrentPw, setShowCurrentPw] = useState(false);
    const [showNewPw, setShowNewPw] = useState(false);
    const [showConfirmPw, setShowConfirmPw] = useState(false);
    const [passwordSaving, setPasswordSaving] = useState(false);
    const [passwordMsg, setPasswordMsg] = useState({ type: "", text: "" });

    // Subscription management modals
    const [showEditListingModal, setShowEditListingModal] = useState(false);
    const [showUpgradeModal, setShowUpgradeModal] = useState(false);
    const [showCancelModal, setShowCancelModal] = useState(false);
    const [cancelModalScope, setCancelModalScope] = useState<CancelScope>("plan");
    const [showAddFeatureModal, setShowAddFeatureModal] = useState(false);
    const [showUpgradeFeatureModal, setShowUpgradeFeatureModal] = useState(false);
    const [selectedPlanForAction, setSelectedPlanForAction] = useState<any>(null);
    const [selectedListingForEdit, setSelectedListingForEdit] = useState<any>(null);
    const [pendingUpgradePlanId, setPendingUpgradePlanId] = useState<string | null>(null);
    const [pendingEventUpgradeDates, setPendingEventUpgradeDates] = useState<{ startDate: string; endDate: string } | null>(null);
    /** Survives async save + re-renders so Stripe checkout always has plan/subscription context. */
    const upgradeCheckoutContextRef = useRef<{
        targetPlanId: string;
        planForCheckout: any;
        eventDates?: { startDate: string; endDate: string } | null;
    } | null>(null);
    const [actionProcessing, setActionProcessing] = useState(false);
    const [cancelModalError, setCancelModalError] = useState("");
    const [billingNotice, setBillingNotice] = useState<{ tone: "info" | "success" | "error"; text: string } | null>(null);

    const { config: livePlansConfig } = usePlansConfig();
    const { config: liveFeaturedPlansConfig } = useFeaturedPlansConfig();

    const dynamicFeaturePlans = useMemo(() => {
        const activeOptions = liveFeaturedPlansConfig?.groups?.flatMap(g => g.options.filter(o => o.status !== "Inactive")) || [];
        if (activeOptions.length === 0) return FEATURE_PLANS;
        return activeOptions.map(opt => {
            const icon = opt.id === "landing_page" ? Star : opt.id === "home_page" ? Crown : Star;
            return {
                id: opt.id,
                label: opt.label,
                description: opt.description || opt.specification || "Featured placement",
                specification: opt.specification,
                durationDays: opt.durationDays || 30,
                countryLimit: opt.countryLimit,
                categoryLimit: opt.categoryLimit,
                price: `$${Number(opt.price || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
                numericPrice: opt.price || 0,
                icon,
            };
        });
    }, [liveFeaturedPlansConfig]);

    const dynamicPlanConfigs = useMemo(() => {
        const merged: Record<string, PlanConfig> = { ...PLAN_CONFIGS };
        const activeConfig = livePlansConfig || DEFAULT_PLANS_CONFIG;
        if (activeConfig && activeConfig.groups) {
            for (const group of activeConfig.groups) {
                const isAnnualGroup = Boolean(group.hasAnnualToggle) && group.id !== "events" && group.id !== "jobs";
                for (const plan of group.plans) {
                    const planKey = plan.stripeMonthlyId || plan.id;
                    const isEventOrJob =
                        group.id === "events" ||
                        group.id === "jobs" ||
                        plan.id.includes("event") ||
                        plan.id.includes("job") ||
                        (planKey && (planKey.includes("event") || planKey.includes("job")));

                    const yearlyKey = (isAnnualGroup && !isEventOrJob) ? plan.stripeYearlyId : undefined;

                    const baseConfig: PlanConfig = {
                        label: plan.badge,
                        subtitle: plan.subtitle || "",
                        price: `$${plan.monthlyPrice.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
                        period: "/month",
                        maxCategories: plan.maxCategories ?? -1,
                        maxCountries: plan.maxCountries ?? -1,
                        features: plan.features || [],
                        featurePlan: (plan.id === "premium_event" || plan.id === "event_premium" || plan.stripeMonthlyId === "premium_event" || plan.id === "premium_job" || plan.id === "job_premium" || plan.stripeMonthlyId === "premium_job")
                            ? "landing_page"
                            : (plan.id === "premium_plus_event" || plan.id === "event_premium_plus" || plan.stripeMonthlyId === "premium_plus_event" || plan.id === "premium_plus_job" || plan.id === "job_premium_plus" || plan.stripeMonthlyId === "premium_plus_job")
                            ? "home_page"
                            : undefined,
                    };

                    if (planKey) {
                        merged[planKey] = { ...baseConfig };
                    }
                    if (plan.id) {
                        merged[plan.id] = { ...baseConfig };
                    }
                    if (yearlyKey && isAnnualGroup && yearlyKey !== planKey && !isEventOrJob) {
                        merged[yearlyKey] = {
                            ...baseConfig,
                            label: `${plan.badge} (Yearly)`,
                            price: `$${plan.yearlyTotalPrice.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
                            period: "/year",
                        };
                    }
                }
            }
        }
        return merged;
    }, [livePlansConfig]);

    const getStandaloneFeatureRecordForPlan = (plan: any, listing?: any) => {
        if (!plan?.listingId) return null;
        const matches = partnerFeatures.filter((feature) => {
            if (feature.listingId !== plan.listingId) return false;
            if (feature.source === "included_plan") return false;
            if (feature.active === false && !feature.cancelPending) return false;
            if (plan.collectionName && feature.collectionName && feature.collectionName !== plan.collectionName) {
                return false;
            }
            return feature.source === "spotlight_addon" || Boolean(feature.stripeSubscriptionId);
        });

        // Sort matches by active status first, then highest spotlight tier, then recency
        const sortedMatches = [...matches].sort((a, b) => {
            if (a.active !== b.active) return a.active ? -1 : 1;
            const tierA = spotlightTierFromId(a.featureId);
            const tierB = spotlightTierFromId(b.featureId);
            if (tierA !== tierB) return tierB - tierA;
            const timeA = toDateValue(a.lastPaymentReceived)?.getTime() || toDateValue(a.createdAt)?.getTime() || 0;
            const timeB = toDateValue(b.lastPaymentReceived)?.getTime() || toDateValue(b.createdAt)?.getTime() || 0;
            return timeB - timeA;
        });

        const currentSub = String(listing?.featureSpotlightStripeSubscriptionId || "").trim();
        if (currentSub) {
            const current = sortedMatches.find((feature) => String(feature.stripeSubscriptionId || "").trim() === currentSub && feature.active !== false);
            if (current) return current;
        }
        return sortedMatches.find((feature) => feature.source === "spotlight_addon" && !feature.cancelPending)
            || sortedMatches.find((feature) => !feature.cancelPending)
            || sortedMatches.find((feature) => feature.cancelPending)
            || sortedMatches[0]
            || null;
    };

    const enrichListingSpotlightFromFeatures = (listing: any, plan: any) => {
        if (!listing || !plan) return listing;
        const featureRecord = getStandaloneFeatureRecordForPlan(plan, listing);
        let updatedListing = { ...listing };

        // Enrich the listing with active feature fields if an active standalone feature record exists
        if (featureRecord && featureRecord.active !== false && !featureRecord.cancelPending) {
            const activeFeatureId = featureRecord.featureId;
            if (activeFeatureId) {
                updatedListing.selectedAddon = activeFeatureId;
                updatedListing.featuredPlacement = activeFeatureId;
                updatedListing.isFeatured = true;
            }
            if (featureRecord.accessThrough) {
                updatedListing.featureSpotlightPaidThrough = featureRecord.accessThrough;
            }
            if (featureRecord.billingPeriodStart) {
                updatedListing.featureSpotlightBillingPeriodStart = featureRecord.billingPeriodStart;
            }
            if (featureRecord.stripeSubscriptionId) {
                updatedListing.featureSpotlightStripeSubscriptionId = featureRecord.stripeSubscriptionId;
            }
            if (featureRecord.subscriptionItemId) {
                updatedListing.featureSpotlightSubscriptionItemId = featureRecord.subscriptionItemId;
            }
        }

        const listingSub = String(updatedListing.featureSpotlightStripeSubscriptionId || "").trim();
        const recordSub = String(featureRecord?.stripeSubscriptionId || "").trim();
        const recordMatchesListing = !listingSub || !recordSub || recordSub === listingSub;
        const planEndsFeature = Boolean(plan.cancelAtPeriodEnd);
        const hasSpotlight = Boolean(
            getSpotlightAddonTierId(updatedListing) ||
            (plan.planId && PLAN_CONFIGS[plan.planId]?.featurePlan) ||
            featureRecord,
        );
        if (
            !recordMatchesListing ||
            (!featureRecord?.cancelPending && !updatedListing.featureSpotlightCancelPending && !(planEndsFeature && hasSpotlight))
        ) {
            return updatedListing;
        }
        const listingEnd =
            toDateValue(updatedListing.featureSpotlightAccessEnd) ||
            toDateValue(updatedListing.featureSpotlightPaidThrough);
        const featureEnd = recordMatchesListing ? toDateValue(featureRecord?.accessThrough) : null;
        const planEnd = getPlanPeriodEndDate(plan);
        // Prefer the earlier scheduled end so a later feature date cannot outlast a plan cancel.
        let accessEnd = updatedListing.featureSpotlightAccessEnd || featureRecord?.accessThrough || null;
        if (listingEnd && featureEnd) {
            accessEnd = featureEnd.getTime() < listingEnd.getTime()
                ? featureRecord.accessThrough
                : (updatedListing.featureSpotlightAccessEnd || updatedListing.featureSpotlightPaidThrough);
        } else if (featureEnd && !listingEnd) {
            accessEnd = featureRecord.accessThrough;
        }
        if (planEndsFeature && planEnd) {
            const currentEnd = toDateValue(accessEnd);
            // A later plan date must not extend the feature. Only shorten when the plan ends first.
            if (!currentEnd || planEnd.getTime() + 60 * 1000 < currentEnd.getTime()) {
                accessEnd = planEnd;
            }
        }
        const cancelScope = planEndsFeature
            ? "plan"
            : (updatedListing.featureSpotlightCancelScope || featureRecord?.cancelScope || "feature");
        return {
            ...updatedListing,
            featureSpotlightCancelPending: true,
            featureSpotlightCancelScope: cancelScope,
            featureSpotlightAccessEnd: accessEnd,
        };
    };

    const getLinkedListingForPlan = (plan: any) => {
        const matches = offerings.filter(
            (o) =>
                o.id === plan?.listingId &&
                (!plan?.collectionName || o.__col === plan.collectionName),
        );
        if (matches.length === 0) {
            const fallback = offerings.find((o) => o.id === plan?.listingId);
            return enrichListingSpotlightFromFeatures(fallback, plan);
        }
        const preferred =
            plan?.collectionName !== "businessOfferingsCollection"
                ? matches.find((o) => o.__source === "global") || matches[0]
                : matches.find((o) => o.__source === "partner") || matches[0];
        const merged = matches.reduce((acc, entry) => mergeSpotlightListingFields(acc, entry), preferred);
        return enrichListingSpotlightFromFeatures(merged, plan);
    };

    const isSpotlightCancelPendingForPlan = (plan: any, listing?: any) => {
        const linked = listing ?? getLinkedListingForPlan(plan);
        return isSpotlightCancelPending(linked);
    };
    /** Plan edit/upgrade locked only when the plan itself is ending or inactive — not when feature cancel is pending. */
    const arePlanActionsLocked = (plan: any, _linkedListing?: any) => {
        return isPlanLockedForChanges(plan);
    };
    /** Feature add/upgrade locked when plan is locked OR spotlight cancel is pending. */
    const areFeatureActionsLocked = (plan: any, linkedListing?: any) => {
        if (isPlanLockedForChanges(plan)) return true;
        return isSpotlightCancelPendingForPlan(plan, linkedListing);
    };
    const isFeatureEligiblePlan = (plan: any) => {
        if (isPlanLockedForChanges(plan) || !plan.listingId || !plan.collectionName) return false;
        if (isEventOrJobListing(plan?.planId, getLinkedListingForPlan(plan))) return false;
        if (isSpotlightCancelPendingForPlan(plan)) return false;
        const linkedListing = getLinkedListingForPlan(plan);
        if (!linkedListing) return false;
        return linkedListing.status !== "pending_payment" && linkedListing.active !== false;
    };

    const assertPlanUnlockedForChanges = (plan: any) => {
        if (isPlanLockedForChanges(plan)) {
            throw new Error(
                plan?.cancelAtPeriodEnd
                    ? "This plan is scheduled to end. Editing and upgrades are not available until you repurchase."
                    : "This plan is no longer active. Editing and upgrades are not available until you repurchase.",
            );
        }
    };

    // Verify payment on return from Stripe checkout
    useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        const sessionId = params.get("session_id");
        const paymentStatus = params.get("payment");

        // Prevent duplicate calls by checking if we've already processed this session
        const processedKey = `payment_verified_${sessionId}`;

        if (sessionId && paymentStatus === "success" && !sessionStorage.getItem(processedKey)) {
            // Mark as processing immediately to prevent duplicates
            sessionStorage.setItem(processedKey, "true");

            console.log("Verifying payment for session:", sessionId);
            // Use our central API verification endpoint
            authedFetch(`${API_BASE_URL}/api/verify-payment`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ sessionId })
            })
                .then(res => res.json())
                .then(data => {
                    console.log("Payment verification result:", data);
                    if (data.success && data.updated) {
                        console.log("Payment verified and listing updated!");
                    }
                    // Clean up URL
                    window.history.replaceState({}, document.title, "/partner/dashboard");
                })
                .catch(err => {
                    console.error("Payment verification failed:", err);
                    // Remove the flag so user can retry
                    sessionStorage.removeItem(processedKey);
                });
        } else if (paymentStatus === "success") {
            // Clean up URL even without session_id or if already processed
            window.history.replaceState({}, document.title, "/partner/dashboard");
        }

        const featureStatus = params.get("feature");
        if (featureStatus === "success" && sessionId && !sessionStorage.getItem(processedKey)) {
            sessionStorage.setItem(processedKey, "true");
            authedFetch(`${API_BASE_URL}/api/verify-payment`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ sessionId }),
            })
                .then(async (res) => {
                    const data = await res.json().catch(() => null);
                    if (!res.ok || data?.success === false) {
                        sessionStorage.removeItem(processedKey);
                        window.alert(data?.error || data?.message || "The feature payment could not be saved. Refresh and try again before buying another.");
                        return;
                    }
                    window.history.replaceState({}, document.title, "/partner/dashboard");
                    window.location.reload();
                })
                .catch((err) => {
                    console.error("Feature verification failed:", err);
                    sessionStorage.removeItem(processedKey);
                    window.alert("The feature payment could not be saved. Refresh and try again before buying another.");
                });
        } else if (featureStatus === "success") {
            window.history.replaceState({}, document.title, "/partner/dashboard");
        }
    }, []);

    useEffect(() => {
        let unsubOff: any = null;

        const unsubscribe = onAuthStateChanged(auth, async (user) => {
            if (user) {
                const docRef = doc(db, "partnersCollection", user.uid);
                const docSnap = await getDoc(docRef);

                if (docSnap.exists()) {
                    const data = docSnap.data();
                    setPartnerData(data);

                    // Refresh renewal dates from Stripe so auto-renewed subs stay active in the dashboard.
                    authedFetch(`${API_BASE_URL}/api/sync-partner-billing`, {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ partnerId: user.uid, processInvoices: true }),
                    }).catch((err) => console.warn("Partner billing sync:", err?.message || err));

                    // Back from Stripe's billing page: use the new card and pay anything overdue.
                    if (new URLSearchParams(window.location.search).get("billing") === "updated") {
                        window.history.replaceState({}, document.title, "/partner/dashboard");
                        setBillingNotice({ tone: "info", text: "Checking your payment..." });
                        try {
                            const result = await postWithLogin("/api/billing-updated");
                            if (result.error) setBillingNotice({ tone: "error", text: result.error });
                            else if (result.paid > 0) setBillingNotice({ tone: "success", text: "Payment received. Your plan is active and your renewal date has not changed." });
                            else setBillingNotice(null);
                        } catch (err: any) {
                            setBillingNotice({ tone: "error", text: err.message });
                        }
                    }

                    const [fName, ...lNames] = (data.primaryName || "").trim().split(/\s+/);
                    const resolvedAltName =
                        data.secondaryName ||
                        data.altName ||
                        (data.secondaryFirstName ? `${data.secondaryFirstName} ${data.secondaryLastName || ""}`.trim() : "") ||
                        (Array.isArray(data.companyRepresentatives) && data.companyRepresentatives.length > 0
                            ? `${data.companyRepresentatives[0].firstName || ""} ${data.companyRepresentatives[0].lastName || ""}`.trim()
                            : "");

                    const resolvedAltEmail =
                        data.secondaryEmail ||
                        data.altEmail ||
                        (Array.isArray(data.companyRepresentatives) && data.companyRepresentatives.length > 0
                            ? data.companyRepresentatives[0].email || ""
                            : "");

                    const primaryPhone = toPhoneInputValue(data.phoneNumber || data.phone || "");
                    const rawBusinessPhone = data.businessPhoneNumber || data.businessPhone || "";
                    const resolvedBusinessPhone = isCompletePhoneNumber(rawBusinessPhone)
                        ? toPhoneInputValue(rawBusinessPhone)
                        : primaryPhone;

                    let resolvedCountry = data.businessCountry || data.headquartersCountry || data.country || "";
                    if (!resolvedCountry && Array.isArray(data.countries) && data.countries.length > 0) {
                        resolvedCountry = data.countries[0];
                    }
                    if (!resolvedCountry && Array.isArray(data.selectedCountries) && data.selectedCountries.length > 0) {
                        resolvedCountry = data.selectedCountries[0];
                    }
                    if (!resolvedCountry && data.businessAddress) {
                        const matched = SERVICE_COUNTRIES.find((c) =>
                            new RegExp(`\\b${c}\\b`, "i").test(data.businessAddress)
                        );
                        if (matched) resolvedCountry = matched;
                    }
                    if (!resolvedCountry && primaryPhone) {
                        resolvedCountry = getServiceCountryFromPhone(primaryPhone) || "";
                    }

                    setProfileForm({
                        firstName: data.firstName || fName || "",
                        lastName: data.lastName || (lNames.length > 0 ? lNames.join(" ") : ""),
                        email: data.primaryEmail || data.email || user.email || "",
                        phone: primaryPhone,
                        altName: resolvedAltName,
                        altEmail: resolvedAltEmail,
                        companyName: data.businessName || data.companyName || "",
                        companyWebsite: data.companyWebsite || data.website || "",
                        businessPhone: resolvedBusinessPhone,
                        linkedin: data.linkedInProfileLink || data.linkedinProfile || data.linkedin || "",
                        companyProfile: data.companyProfileText || data.profileHtml || data.companyProfile || data.description || "",
                        businessAddress: data.businessAddress || data.address || "",
                        businessCountry: resolvedCountry,
                        billingEmail: data.billingEmailAddress || data.billingEmail || "",
                        businessId: data.VAT_ABN_EIN_businessId || data.businessId || "",
                        companyLogoUrl: data.companyLogoUrl || data.logoUrl || "",
                    });

                    const sortAndDedupeOfferings = (items: any[]) => {
                        const mergedByListing = new Map<string, any>();
                        for (const entry of items) {
                            const key = `${entry.__col}:${entry.id}`;
                            const existing = mergedByListing.get(key);
                            if (!existing) {
                                mergedByListing.set(key, entry);
                                continue;
                            }
                            const preferGlobal = entry.__col !== "businessOfferingsCollection";
                            if (preferGlobal) {
                                if (existing.__source !== "global" && entry.__source === "global") {
                                    mergedByListing.set(key, entry);
                                }
                            } else if (existing.__source !== "partner" && entry.__source === "partner") {
                                mergedByListing.set(key, entry);
                            }
                        }
                        return Array.from(mergedByListing.values()).sort((a: any, b: any) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
                    };

                    const attachSnapshot = (col: string, source: "partner" | "global", refQuery: any) => {
                        const sourceKey = `${source}:${col}`;
                        return onSnapshot(
                            refQuery,
                            (snap: any) => {
                                setOfferings(prev => {
                                    const withoutThisSource = prev.filter(item => item.__sourceKey !== sourceKey);
                                    const newItems = snap.docs.map((d: any) => ({
                                        id: d.id,
                                        ...d.data(),
                                        __col: col,
                                        __source: source,
                                        __sourceKey: sourceKey,
                                    }));
                                    return sortAndDedupeOfferings([...withoutThisSource, ...newItems]);
                                });
                            },
                            (err) => {
                                console.warn(`Dashboard listings snapshot (${sourceKey}):`, err?.message || err);
                            },
                        );
                    };

                    // Keep partner-scoped snapshots for backward compatibility.
                    const partnerEmbeddedCollections = ["businessOfferingsCollection", "consultingServicesCollection", "consultingCollection", "eventsCollection", "jobsCollection"];
                    // Some listing groups are stored as top-level collections keyed by partnerId.
                    const globalCollections = ["consultingServicesCollection", "consultingCollection", "eventsCollection", "jobsCollection"];

                    const allUnsubs = [
                        ...partnerEmbeddedCollections.map((col) => attachSnapshot(col, "partner", query(collection(docRef, col)))),
                        ...globalCollections.map((col) => attachSnapshot(col, "global", query(collection(db, col), where("partnerId", "==", user.uid)))),
                    ];
                    unsubOff = () => allUnsubs.forEach(u => u());

                    // Fetch transactions (plans & features)
                    const transQ = query(collection(db, "transactionsCollection"), where("partnerId", "==", user.uid));
                    onSnapshot(
                        transQ,
                        (snap) => {
                            setTransactions(snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a: any, b: any) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0)));
                        },
                        (err) => console.warn("Dashboard transactions snapshot:", err?.message || err),
                    );

                    // Fetch active plans from planCollection
                    const plansQ = query(collection(docRef, "planCollection"));
                    onSnapshot(
                        plansQ,
                        (snap) => {
                            const loadedPlans = snap.docs.map(d => ({ id: d.id, ...d.data() }));

                            // Trial/admin-grant expiry runs server-side (expireAdminGrantedAccess Cloud Function).

                            setActivePlans(loadedPlans.sort((a: any, b: any) => (b.startDate?.seconds || 0) - (a.startDate?.seconds || 0)));
                        },
                        (err) => console.warn("Dashboard plans snapshot:", err?.message || err),
                    );

                    const featuresQ = collection(docRef, "featuresCollection");
                    onSnapshot(
                        featuresQ,
                        (snap) => {
                            setPartnerFeatures(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
                        },
                        (err) => console.warn("Dashboard features snapshot:", err?.message || err),
                    );
                } else {
                    navigate("/all-categories");
                }
                setLoading(false);
            } else {
                navigate("/login");
            }
        });

        return () => {
            unsubscribe();
            if (typeof unsubOff === 'function') unsubOff();
        };
    }, [navigate]);

    const formattedTransactions = useMemo(
        () =>
            transactions
                .map((t) => formatPartnerTransaction({ id: t.id, ...t }))
                .sort(sortPartnerTransactionsNewestFirst),
        [transactions]
    );

    const handleExportTransactions = useCallback(
        (format: "csv" | "xlsx" | "pdf") => {
            if (formattedTransactions.length === 0) return;
            if (format === "csv") downloadPartnerTransactionsCsv(formattedTransactions);
            else if (format === "xlsx") downloadPartnerTransactionsExcel(formattedTransactions);
            else downloadPartnerTransactionsPdf(formattedTransactions);
        },
        [formattedTransactions]
    );

    const handleAddPlan = (type: string = "offerings") => {
        if (type === "offerings" && businessOfferingLock.blocked) {
            const nextDate = businessOfferingLock.blockedUntil?.toLocaleDateString();
            alert(nextDate
                ? `You can add a new Business Offering after ${nextDate}.`
                : "You can only have one active Business Offering plan at a time.");
            return;
        }
        if (type === "consulting" && consultingLock.blocked) {
            const nextDate = consultingLock.blockedUntil?.toLocaleDateString();
            alert(nextDate
                ? `You can add a new Consulting Service after ${nextDate}.`
                : "You can only have one active Consulting Service plan at a time.");
            return;
        }
        navigate(`/partner/add-listing/${type}`);
    };

    const handleDeletePendingListing = async (offering: any) => {
        if (!auth.currentUser) return;
        try {
            setActionProcessing(true);
            const col = offering.__col || "businessOfferingsCollection";
            const source = offering.__source || "partner";
            if (source === "partner" || col === "businessOfferingsCollection") {
                await deleteDoc(doc(db, "partnersCollection", auth.currentUser.uid, col, offering.id));
            } else {
                await deleteDoc(doc(db, col, offering.id));
            }
            try {
                await deleteDoc(doc(db, "partnersCollection", auth.currentUser.uid, col, offering.id));
            } catch (_) {}
            try {
                await deleteDoc(doc(db, col, offering.id));
            } catch (_) {}

            setOfferings(prev => prev.filter(o => o.id !== offering.id));
        } catch (err) {
            console.error("Error deleting pending listing draft:", err);
        } finally {
            setActionProcessing(false);
        }
    };

    const handleClearAllPendingListings = async (pendingList: any[]) => {
        if (!auth.currentUser || !pendingList || pendingList.length === 0) return;
        try {
            setActionProcessing(true);
            for (const offering of pendingList) {
                const col = offering.__col || "businessOfferingsCollection";
                const source = offering.__source || "partner";
                try {
                    if (source === "partner" || col === "businessOfferingsCollection") {
                        await deleteDoc(doc(db, "partnersCollection", auth.currentUser.uid, col, offering.id));
                    } else {
                        await deleteDoc(doc(db, col, offering.id));
                    }
                } catch (_) {}
                try {
                    await deleteDoc(doc(db, "partnersCollection", auth.currentUser.uid, col, offering.id));
                } catch (_) {}
                try {
                    await deleteDoc(doc(db, col, offering.id));
                } catch (_) {}
            }
            const deletedIds = new Set(pendingList.map(o => o.id));
            setOfferings(prev => prev.filter(o => !deletedIds.has(o.id)));
        } catch (err) {
            console.error("Error clearing pending listing drafts:", err);
        } finally {
            setActionProcessing(false);
        }
    };

    /** Open Stripe's billing page, where the card is entered. */
    const handleUpdatePaymentMethod = async () => {
        setActionProcessing(true);
        try {
            const { url } = await postWithLogin("/api/billing-page");
            window.location.href = url;
        } catch (err: any) {
            setBillingNotice({ tone: "error", text: err.message });
            setActionProcessing(false);
        }
    };

    /** Buy the same plan again for a listing that is on hold. A new billing period starts today. */
    const handleReactivatePlan = (plan: any) =>
        handleResumePendingPayment({
            id: plan.listingId,
            planId: plan.planId,
            selectedGroup: inferPlanGroup(plan),
            __col: plan.collectionName,
        });

    const handleResumePendingPayment = async (offering: any) => {
        if (!auth.currentUser) return;
        try {
            setActionProcessing(true);
            const planId = offering.selectedPlan || offering.planId;
            const group = inferListingGroup(offering);
            const origin = window.location.origin;
            const collectionName = offering.__col || (group === "business_offerings" ? "businessOfferingsCollection" : group === "consulting" ? "consultingServicesCollection" : group === "events" ? "eventsCollection" : "jobsCollection");

            if (!planId) {
                navigate(`/partner/add-listing/${group === "business_offerings" ? "offerings" : group}`);
                return;
            }

            const resp = await authedFetch(`${API_BASE_URL}/api/create-checkout-session`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    planId,
                    group,
                    partnerId: auth.currentUser.uid,
                    partnerEmail: auth.currentUser.email,
                    listingId: offering.id,
                    collectionName,
                    successUrl: `${origin}/partner/dashboard?payment=success&session_id={CHECKOUT_SESSION_ID}`,
                    cancelUrl: `${origin}/partner/dashboard?payment=cancelled`,
                }),
            });

            if (!resp.ok) {
                const errData = await resp.json().catch(() => ({}));
                throw new Error(errData.error || "Failed to create checkout session");
            }

            const data = await resp.json();
            if (data.url) {
                window.location.href = data.url;
            }
        } catch (err: any) {
            console.error("Resume payment error:", err);
            alert(err.message || "Failed to resume checkout. Please try again.");
        } finally {
            setActionProcessing(false);
        }
    };

    const handleProfileSave = async () => {
        setProfileSaving(true);
        setProfileMsg("");
        setCompanyLogoError("");

        if (!profileForm.firstName?.trim()) {
            setProfileMsg("Please enter your first name.");
            setProfileSaving(false);
            return;
        }
        if (!profileForm.lastName?.trim()) {
            setProfileMsg("Please enter your last name.");
            setProfileSaving(false);
            return;
        }
        if (!profileForm.email?.trim()) {
            setProfileMsg("Please enter your email address.");
            setProfileSaving(false);
            return;
        }
        if (!profileForm.phone?.trim()) {
            setProfileMsg("Please enter your phone number.");
            setProfileSaving(false);
            return;
        }
        if (profileForm.altEmail?.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(profileForm.altEmail.trim())) {
            setProfileMsg("Please enter a valid alternate contact email address.");
            setProfileSaving(false);
            return;
        }
        if (!profileForm.companyName?.trim()) {
            setProfileMsg("Please enter your company name.");
            setProfileSaving(false);
            return;
        }
        if (!profileForm.companyWebsite?.trim()) {
            setProfileMsg("Please enter your company website.");
            setProfileSaving(false);
            return;
        }
        if (!profileForm.businessPhone?.trim()) {
            setProfileMsg("Please enter your business phone number.");
            setProfileSaving(false);
            return;
        }
        if (!profileForm.companyProfile?.trim()) {
            setProfileMsg("Please enter your company profile text.");
            setProfileSaving(false);
            return;
        }
        if (!profileForm.businessCountry) {
            setProfileMsg("Please select your business headquarters country.");
            setProfileSaving(false);
            return;
        }
        if (!profileForm.businessAddress?.trim()) {
            setProfileMsg("Please enter your business address.");
            setProfileSaving(false);
            return;
        }
        if (!isValidBusinessAddress(profileForm.businessAddress)) {
            setProfileMsg("Please enter a valid business address (include street number and street name).");
            setProfileSaving(false);
            return;
        }
        try {
            if (auth.currentUser) {
                const nextEmail = (profileForm.email || "").trim();
                const currentEmail = auth.currentUser.email || "";
                let emailChanged = false;
                let emailVerificationSent: boolean | null = null;
                if (nextEmail && nextEmail.toLowerCase() !== currentEmail.toLowerCase()) {
                    if (!profileEmailReauthPassword.trim()) {
                        setProfileMsg("Enter your current account password below to change your email.");
                        setProfileSaving(false);
                        return;
                    }
                    try {
                        const cred = EmailAuthProvider.credential(currentEmail, profileEmailReauthPassword);
                        await reauthenticateWithCredential(auth.currentUser, cred);
                        const emailResult = await changePartnerPrimaryEmail(nextEmail);
                        setProfileEmailReauthPassword("");
                        await reload(auth.currentUser);
                        emailChanged = !emailResult.unchanged;
                        emailVerificationSent = emailResult.verificationSent !== false;
                    } catch (emailError: any) {
                        if (emailError?.code === "auth/requires-recent-login") {
                            setProfileMsg("Please logout and log back in before changing your email.");
                            setProfileSaving(false);
                            return;
                        }
                        if (emailError?.code === "auth/wrong-password" || emailError?.code === "auth/invalid-credential") {
                            setProfileMsg("Current password is incorrect. Email was not changed.");
                            setProfileSaving(false);
                            return;
                        }
                        const code = String(emailError?.code || "");
                        const msg = String(emailError?.message || "");
                        if (code.includes("already-exists") || /already in use/i.test(msg)) {
                            setProfileMsg("This email is already in use by another account.");
                            setProfileSaving(false);
                            return;
                        }
                        if (code.includes("invalid-argument") || /valid email/i.test(msg)) {
                            setProfileMsg("Enter a valid email address.");
                            setProfileSaving(false);
                            return;
                        }
                        setProfileMsg(msg || "Could not update your login email. Check your password and try again.");
                        setProfileSaving(false);
                        return;
                    }
                }

                let finalLogoUrl = profileForm.companyLogoUrl || "";
                if (companyLogoFile) {
                    try {
                        finalLogoUrl = await uploadCompanyLogo(auth.currentUser.uid, companyLogoFile);
                    } catch (err: any) {
                        setCompanyLogoError(err.message || "Failed to upload logo.");
                        setProfileSaving(false);
                        return;
                    }
                }

                const docRef = doc(db, "partnersCollection", auth.currentUser.uid);
                const [altFName, ...altLNames] = (profileForm.altName || "").trim().split(/\s+/);
                await updateDoc(docRef, {
                    firstName: profileForm.firstName.trim(),
                    lastName: profileForm.lastName.trim(),
                    primaryName: `${profileForm.firstName} ${profileForm.lastName}`.trim(),
                    primaryEmail: nextEmail,
                    phoneNumber: profileForm.phone,
                    secondaryName: (profileForm.altName || "").trim(),
                    secondaryFirstName: altFName || "",
                    secondaryLastName: altLNames.join(" ") || "",
                    secondaryEmail: (profileForm.altEmail || "").trim(),
                    businessName: (profileForm.companyName || "").trim(),
                    companyWebsite: (profileForm.companyWebsite || "").trim(),
                    businessPhoneNumber: profileForm.businessPhone,
                    linkedInProfileLink: (profileForm.linkedin || "").trim(),
                    linkedinProfile: (profileForm.linkedin || "").trim(),
                    linkedin: (profileForm.linkedin || "").trim(),
                    companyProfileText: (profileForm.companyProfile || "").slice(0, COMPANY_PROFILE_MAX_LENGTH),
                    businessAddress: (profileForm.businessAddress || "").trim(),
                    businessCountry: profileForm.businessCountry || "",
                    billingEmailAddress: (profileForm.billingEmail || "").trim(),
                    VAT_ABN_EIN_businessId: (profileForm.businessId || "").trim(),
                    companyLogoUrl: finalLogoUrl,
                    // Older partner docs still have a legacy logoUrl; keep it in sync.
                    ...(finalLogoUrl ? { logoUrl: finalLogoUrl } : {}),
                });

                const newBusinessName = (profileForm.companyName || "").trim();
                const prevBusinessName = (partnerData?.businessName || "").trim();
                const profileListingPatch = {
                    companyProfileText: (profileForm.companyProfile || "").slice(0, COMPANY_PROFILE_MAX_LENGTH),
                    businessAddress: profileForm.businessAddress,
                    businessCountry: profileForm.businessCountry || "",
                    companyLogoUrl: finalLogoUrl,
                    // Listings keep their own copy of these, and listing pages read the listing's copy first.
                    companyWebsite: (profileForm.companyWebsite || "").trim(),
                    ...(finalLogoUrl ? { logoUrl: finalLogoUrl } : {}),
                    updatedAt: new Date(),
                };
                if (auth.currentUser) {
                    const uid = auth.currentUser.uid;
                    const batch = writeBatch(db);
                    const partnerRefPath = doc(db, "partnersCollection", uid);
                    const embeddedSnap = await getDocs(collection(partnerRefPath, "businessOfferingsCollection"));
                    embeddedSnap.docs.forEach((d) => {
                        batch.update(d.ref, {
                            ...(newBusinessName && newBusinessName !== prevBusinessName ? { businessName: newBusinessName } : {}),
                            ...profileListingPatch,
                        });
                    });
                    const topCols = ["businessOfferingsCollection", "consultingServicesCollection", "consultingCollection", "eventsCollection", "jobsCollection"] as const;
                    for (const col of topCols) {
                        const qSnap = await getDocs(query(collection(db, col), where("partnerId", "==", uid)));
                        qSnap.docs.forEach((d) => {
                            batch.update(d.ref, {
                                ...(newBusinessName && newBusinessName !== prevBusinessName ? { businessName: newBusinessName } : {}),
                                ...profileListingPatch,
                            });
                        });
                    }
                    await batch.commit();
                }

                if (auth.currentUser) await reload(auth.currentUser);

                const nextFirstName = profileForm.firstName.trim();
                const nextLastName = profileForm.lastName.trim();
                const nextPrimaryName = `${nextFirstName} ${nextLastName}`.trim();
                const nextPhone = profileForm.phone || "";
                const nextAltName = (profileForm.altName || "").trim();
                const nextAltEmail = (profileForm.altEmail || "").trim();
                const nextCompanyName = (profileForm.companyName || "").trim();
                const nextWebsite = (profileForm.companyWebsite || "").trim();
                const nextBusinessPhone = profileForm.businessPhone || "";
                const nextLinkedin = (profileForm.linkedin || "").trim();
                const nextCompanyProfile = (profileForm.companyProfile || "").slice(0, COMPANY_PROFILE_MAX_LENGTH);
                const nextAddress = (profileForm.businessAddress || "").trim();
                const nextCountry = profileForm.businessCountry || "";
                const nextBillingEmail = (profileForm.billingEmail || "").trim();
                const nextBusinessId = (profileForm.businessId || "").trim();

                const changes: string[] = [];
                const updatedFieldNames: string[] = [];
                const recordDiff = (fieldKey: string, label: string, oldVal: string, newVal: string, summarizeValue = false) => {
                    const a = (oldVal || "").trim();
                    const b = (newVal || "").trim();
                    if (a === b) return;
                    updatedFieldNames.push(fieldKey);
                    if (summarizeValue) {
                        changes.push(`${label} ${a ? (b ? "updated" : "cleared") : "added"}`);
                    } else if (!a && b) {
                        changes.push(`${label} set to "${b}"`);
                    } else if (a && !b) {
                        changes.push(`${label} cleared (was "${a}")`);
                    } else {
                        changes.push(`${label} changed from "${a}" to "${b}"`);
                    }
                };

                const oldLogoUrl = (partnerData.companyLogoUrl || partnerData.logoUrl || "").trim();
                if (finalLogoUrl.trim() !== oldLogoUrl) {
                    updatedFieldNames.push("companyLogoUrl");
                    if (!oldLogoUrl && finalLogoUrl) {
                        changes.push("Logo uploaded");
                    } else if (oldLogoUrl && !finalLogoUrl) {
                        changes.push("Logo removed");
                    } else {
                        changes.push("Logo updated");
                    }
                }

                const [oldFirstFallback, ...oldRestFallback] = (partnerData.primaryName || "").trim().split(/\s+/);
                const oldFirstName = (partnerData.firstName || oldFirstFallback || "").trim();
                const oldLastName = (partnerData.lastName || oldRestFallback.join(" ") || "").trim();
                recordDiff("firstName", "First name", oldFirstName, nextFirstName);
                recordDiff("lastName", "Last name", oldLastName, nextLastName);
                recordDiff("primaryEmail", "Primary email", partnerData.primaryEmail || partnerData.email || "", nextEmail);
                recordDiff("phoneNumber", "Phone", partnerData.phoneNumber || partnerData.phone || "", nextPhone);
                recordDiff("secondaryName", "Alternate contact", partnerData.secondaryName || partnerData.altContactName || "", nextAltName);
                recordDiff("secondaryEmail", "Alternate email", partnerData.secondaryEmail || partnerData.altEmail || "", nextAltEmail);
                if ((partnerData.businessName || partnerData.companyName || "").trim() !== nextCompanyName) {
                    updatedFieldNames.push("businessName");
                    changes.push(`Company name updated from "${(partnerData.businessName || partnerData.companyName || "").trim()}" to "${nextCompanyName}"`);
                }
                if ((partnerData.companyWebsite || partnerData.website || "").trim() !== nextWebsite) {
                    updatedFieldNames.push("companyWebsite");
                    changes.push(`Company URL changed from "${(partnerData.companyWebsite || partnerData.website || "").trim()}" to "${nextWebsite}"`);
                }
                recordDiff("businessPhoneNumber", "Business phone", partnerData.businessPhoneNumber || partnerData.businessPhone || "", nextBusinessPhone);
                recordDiff("linkedInProfileLink", "LinkedIn profile", partnerData.linkedInProfileLink || partnerData.linkedin || "", nextLinkedin);
                recordDiff("billingEmailAddress", "Billing email", partnerData.billingEmailAddress || partnerData.billingEmail || "", nextBillingEmail);
                recordDiff("VAT_ABN_EIN_businessId", "Business ID", partnerData.VAT_ABN_EIN_businessId || partnerData.businessId || "", nextBusinessId);
                recordDiff("companyProfileText", "Company profile", partnerData.companyProfileText || partnerData.profileHtml || partnerData.companyProfile || partnerData.description || "", nextCompanyProfile, true);
                recordDiff("businessCountry", "Business headquarters", partnerData.businessCountry || "", nextCountry);
                recordDiff("businessAddress", "Business address", partnerData.businessAddress || partnerData.address || "", nextAddress, true);

                setCompanyLogoFile(null);
                setCompanyLogoPreview("");
                setProfileForm((prev: any) => ({ ...prev, companyLogoUrl: finalLogoUrl }));

                setPartnerData({
                    ...partnerData,
                    firstName: nextFirstName,
                    lastName: nextLastName,
                    primaryName: nextPrimaryName,
                    primaryEmail: nextEmail,
                    phoneNumber: nextPhone,
                    secondaryName: nextAltName,
                    secondaryEmail: nextAltEmail,
                    businessName: nextCompanyName,
                    companyWebsite: nextWebsite,
                    businessPhoneNumber: nextBusinessPhone,
                    linkedInProfileLink: nextLinkedin,
                    linkedinProfile: nextLinkedin,
                    linkedin: nextLinkedin,
                    companyProfileText: nextCompanyProfile,
                    businessAddress: nextAddress,
                    businessCountry: nextCountry,
                    billingEmailAddress: nextBillingEmail,
                    VAT_ABN_EIN_businessId: nextBusinessId,
                    companyLogoUrl: finalLogoUrl,
                });

                const changeDetails = changes.length > 0
                    ? `Partner profile updated by Partner: ${changes.join(". ")}.`
                    : "Partner profile updated by partner.";

                // Log to Audit Trail
                await logActivity({
                    partnerId: auth.currentUser.uid,
                    partnerName: nextCompanyName || partnerData.businessName || "Unnamed Business",
                    action: "ACCOUNT_UPDATED",
                    details: changeDetails,
                    category: "account",
                    performedBy: "partner",
                    metadata: {
                        performedBy: "partner",
                        changes,
                        updatedFields: updatedFieldNames,
                    }
                });

                setProfileMsg(
                    emailChanged
                        ? emailVerificationSent
                            ? "A verification email has been sent to the new email address. Use this email as your login email going forward."
                            : "Profile updated and email replaced, but the verification email could not be sent. Contact support if you need a new link."
                        : "Profile updated successfully!"
                );
                setTimeout(() => setProfileMsg(""), 5000);
            }
        } catch (err: any) {
            console.error("Failed to update profile", err);
            const code = err?.code || "";
            if (code === "auth/email-already-in-use") {
                setProfileMsg("This email is already in use by another account.");
            } else if (code === "auth/invalid-email") {
                setProfileMsg("Enter a valid email address.");
            } else if (code === "auth/requires-recent-login") {
                setProfileMsg("For security, logout and log back in before changing your email.");
            } else if (code === "auth/wrong-password" || code === "auth/invalid-credential") {
                setProfileMsg("Current password is incorrect. Your profile was not saved.");
            } else {
                setProfileMsg(getFriendlyErrorMessage(err, "Failed to update profile. Please try again."));
            }
        } finally {
            setProfileSaving(false);
        }
    };

    const handlePasswordChange = async () => {
        setPasswordSaving(true);
        setPasswordMsg({ type: "", text: "" });
        if (passwordForm.newPassword !== passwordForm.confirmPassword) {
            setPasswordMsg({ type: "error", text: "New passwords do not match." }); setPasswordSaving(false); return;
        }
        if (!isPasswordPolicyValid(passwordForm.newPassword)) {
            setPasswordMsg({ type: "error", text: PASSWORD_POLICY_ERROR_MESSAGE }); setPasswordSaving(false); return;
        }
        try {
            const user = auth.currentUser;
            if (user && user.email) {
                const credential = EmailAuthProvider.credential(user.email, passwordForm.currentPassword);
                await reauthenticateWithCredential(user, credential);
                await updatePassword(user, passwordForm.newPassword);

                try {
                    await notifyPasswordChanged();
                } catch (mailErr) {
                    console.warn("Password changed but confirmation email failed:", mailErr);
                }

                // Log to Audit Trail
                await logActivity({
                    partnerId: user.uid,
                    partnerName: partnerData?.businessName || "Unnamed Business",
                    action: "PASSWORD_UPDATED",
                    details: `Partner password changed.`,
                    category: "account"
                });

                setPasswordMsg({ type: "success", text: "Password changed successfully!" });
                alert("Password changed successfully!");
                setPasswordForm({ currentPassword: "", newPassword: "", confirmPassword: "" });
            }
        } catch (err: any) {
            if (err.code === "auth/wrong-password" || err.code === "auth/invalid-credential") {
                setPasswordMsg({ type: "error", text: "Current password is incorrect." });
            } else {
                setPasswordMsg({ type: "error", text: getFriendlyErrorMessage(err, "Failed to change password.") });
            }
        } finally {
            setPasswordSaving(false);
        }
    };

    const handlePurchaseFeature = async () => {
        setFeatureProcessing(true);
        try {
            if (auth.currentUser && selectedFeaturePlan) {
                const activeListingPlan = activePlans.filter(isPlanBillingLive).find(isFeatureEligiblePlan);
                if (!activeListingPlan) {
                    throw new Error("You need a paid and active listing before buying a feature add-on.");
                }
                const linkedListing = getLinkedListingForPlan(activeListingPlan);
                if (isSpotlightCancelPendingForPlan(activeListingPlan, linkedListing)) {
                    throw new Error(
                        "This feature add-on is already scheduled to end. You can purchase again after the current paid period ends.",
                    );
                }
                const origin = window.location.origin;
                const resp = await authedFetch(`${API_BASE_URL}/api/create-feature-checkout`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        featureId: selectedFeaturePlan,
                        partnerId: auth.currentUser.uid,
                        partnerEmail: auth.currentUser.email,
                        listingId: activeListingPlan.listingId,
                        collectionName: activeListingPlan.collectionName,
                        group: activeListingPlan.group || "",
                        successUrl: `${origin}/partner/dashboard?feature=success&session_id={CHECKOUT_SESSION_ID}`,
                        cancelUrl: `${origin}/partner/dashboard?feature=cancelled`,
                    }),
                });
                if (!resp.ok) {
                    let errMessage = "Server error occurred.";
                    try {
                        const errData = await resp.json();
                        errMessage = errData.error || errMessage;
                    } catch {
                        errMessage = `API offline: Please ensure backend server is running.`;
                    }
                    throw new Error(errMessage);
                }
                const data = await resp.json();
                if (data.upgraded && !data.noCheckoutRequired) {
                    throw new Error(data.message || "Unexpected upgrade response. Please refresh and try again.");
                }
                if (data.success && data.noCheckoutRequired) {
                    setFeatureProcessing(false);
                    window.location.reload();
                    return;
                }
                if (!data.url) {
                    throw new Error(data.error || "No checkout URL returned from server.");
                }
                window.location.href = data.url;
                return;
            }
        } catch (err: any) {
            console.error("Failed to add feature plan", err);
            alert(getFriendlyErrorMessage(err, "Failed to add feature plan."));
            setFeatureProcessing(false);
        }
    };

    const handleSignOut = async () => {
        await signOut(auth);
        navigate("/login");
    };

    const startUpgradeCheckout = async (
        newPlanId: string,
        eventDates?: { startDate: string; endDate: string } | null,
        planOverride?: any
    ) => {
        const planForCheckout = planOverride || selectedPlanForAction || upgradeCheckoutContextRef.current?.planForCheckout;
        if (!auth.currentUser || !planForCheckout) {
            throw new Error("Upgrade session expired. Please select upgrade again.");
        }
        assertPlanUnlockedForChanges(planForCheckout);
        const datesForCheckout =
            eventDates ??
            pendingEventUpgradeDates ??
            upgradeCheckoutContextRef.current?.eventDates ??
            null;
        const origin = window.location.origin;
        const linkedListing = getLinkedListingForPlan(planForCheckout);
        const listingSpotlightSubId = String(
            linkedListing?.featureSpotlightStripeSubscriptionId || "",
        ).trim();
        let planSubscriptionId = String(planForCheckout.stripeSubscriptionId || "").trim() || null;
        // Never send the spotlight add-on subscription as the plan subscription to upgrade.
        if (planSubscriptionId && listingSpotlightSubId && planSubscriptionId === listingSpotlightSubId) {
            planSubscriptionId = String(linkedListing?.stripeSubscriptionId || "").trim() || null;
            if (planSubscriptionId === listingSpotlightSubId) {
                planSubscriptionId = null;
            }
        }
        const resp = await authedFetch(`${API_BASE_URL}/api/upgrade-subscription`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                subscriptionId: planSubscriptionId,
                newPlanId,
                currentPlanId: planForCheckout.planId || null,
                partnerId: auth.currentUser.uid,
                partnerEmail: auth.currentUser.email,
                listingId: planForCheckout.listingId,
                collectionName: planForCheckout.collectionName,
                group: planForCheckout.group || "",
                successUrl: `${origin}/partner/dashboard?payment=success&session_id={CHECKOUT_SESSION_ID}&upgrade=true`,
                cancelUrl: `${origin}/partner/dashboard?upgrade=cancelled`,
                ...(datesForCheckout
                    ? {
                        pendingEventStartDate: datesForCheckout.startDate,
                        pendingEventEndDate: datesForCheckout.endDate,
                    }
                    : {}),
            }),
        });
        if (!resp.ok) {
            let errMessage = "Server error occurred.";
            try {
                const errData = await resp.json();
                errMessage = errData.error || errMessage;
            } catch {
                errMessage = "API offline: Please ensure backend server is running.";
            }
            throw new Error(errMessage);
        }
        const data = await resp.json();
        if (data.alreadyOnPlan) {
            throw new Error(data.message || "This listing is already on the selected plan. Refresh the dashboard and try again.");
        }
        if (data.url) {
            window.location.href = data.url;
            return { redirecting: true as const };
        }
        if (data.success && data.noCheckoutRequired) {
            upgradeCheckoutContextRef.current = null;
            setPendingUpgradePlanId(null);
            setPendingEventUpgradeDates(null);
            setShowUpgradeModal(false);
            setShowEditListingModal(false);
            setSelectedPlanForAction(null);
            setSelectedListingForEdit(null);
            window.location.reload();
            return { redirecting: false as const };
        }
        throw new Error(data.error || "Stripe did not return a payment page. Please try the upgrade again.");
    };

    // Handle saving listing edits (all editable fields)
    const handleSaveListingEdit = async (updatedData: any) => {
        setActionProcessing(true);
        let redirectingToStripe = false;
        const upgradePlanId =
            pendingUpgradePlanId ?? upgradeCheckoutContextRef.current?.targetPlanId ?? null;
        const planForUpgrade =
            selectedPlanForAction ?? upgradeCheckoutContextRef.current?.planForCheckout ?? null;
        try {
            if (auth.currentUser && selectedListingForEdit) {
                const planForEdit =
                    selectedPlanForAction ||
                    activePlans.find(
                        (p) =>
                            p.listingId === selectedListingForEdit.id &&
                            (!p.collectionName || p.collectionName === selectedListingForEdit.__col),
                    );
                if (planForEdit) {
                    assertPlanUnlockedForChanges(planForEdit);
                }

                const isEmbedded = selectedListingForEdit.__source === "partner" || selectedListingForEdit.__col === "businessOfferingsCollection";
                const listingRef = isEmbedded
                    ? doc(
                        db,
                        "partnersCollection",
                        auth.currentUser.uid,
                        selectedListingForEdit.__col,
                        selectedListingForEdit.id
                    )
                    : doc(db, selectedListingForEdit.__col, selectedListingForEdit.id);

                const listingGroup =
                    selectedListingForEdit.selectedGroup ||
                    inferListingGroup(selectedListingForEdit);

                const updateObj: Record<string, any> = {
                    updatedAt: new Date(),
                };

                if (listingGroup === "business_offerings" || listingGroup === "consulting") {
                    if (updatedData.serviceCountries !== undefined) {
                        updateObj.serviceCountries = updatedData.serviceCountries;
                    }
                    if (updatedData.serviceRegions !== undefined) {
                        updateObj.serviceRegions = updatedData.serviceRegions;
                    }
                    if (updatedData.bioSafetyLevel !== undefined) {
                        updateObj.bioSafetyLevel = updatedData.bioSafetyLevel;
                    }
                    if (updatedData.certifications !== undefined) {
                        updateObj.certifications = updatedData.certifications;
                    }
                }

                const deferEventDatesForUpgrade =
                    listingGroup === "events" &&
                    Boolean(upgradePlanId) &&
                    upgradePlanId !== "basic_event" &&
                    Boolean(updatedData.startDate) &&
                    Boolean(updatedData.endDate) &&
                    updatedData.endDate !== updatedData.startDate;

                const deferredEventDates = deferEventDatesForUpgrade
                    ? { startDate: updatedData.startDate, endDate: updatedData.endDate }
                    : null;

                setPendingEventUpgradeDates(deferredEventDates);
                if (upgradeCheckoutContextRef.current) {
                    upgradeCheckoutContextRef.current = {
                        ...upgradeCheckoutContextRef.current,
                        eventDates: deferredEventDates,
                    };
                }
                if (deferEventDatesForUpgrade && deferredEventDates && upgradePlanId) {
                    updateObj.pendingUpgradeEventDates = {
                        startDate: deferredEventDates.startDate,
                        endDate: deferredEventDates.endDate,
                        targetPlanId: upgradePlanId,
                    };
                }

                if (listingGroup === "events") {
                    if (updatedData.eventName !== undefined) updateObj.eventName = updatedData.eventName;
                    if (updatedData.eventLink !== undefined) updateObj.eventLink = updatedData.eventLink;
                    if (updatedData.startDate !== undefined && !deferEventDatesForUpgrade) {
                        updateObj.startDate = updatedData.startDate;
                    }
                    if (updatedData.endDate !== undefined && !deferEventDatesForUpgrade) {
                        updateObj.endDate = updatedData.endDate;
                    }
                    if (updatedData.eventCountry !== undefined) updateObj.eventCountry = updatedData.eventCountry;
                    if (updatedData.location !== undefined) updateObj.location = updatedData.location;
                    if (updatedData.eventProfile !== undefined) updateObj.eventProfile = updatedData.eventProfile;
                    if (updatedData.agendaHighlights !== undefined) {
                        updateObj.agendaHighlights = updatedData.agendaHighlights;
                        updateObj.agenda = updatedData.agendaHighlights;
                    }
                    if (updatedData.agendaPdfUrl !== undefined) updateObj.agendaPdfUrl = updatedData.agendaPdfUrl;
                    if (updatedData.agenda !== undefined && updatedData.agendaHighlights === undefined) {
                        updateObj.agenda = updatedData.agenda;
                    }
                    if (updatedData.stateRegion !== undefined) updateObj.stateRegion = updatedData.stateRegion;
                    if (updatedData.city !== undefined) updateObj.city = updatedData.city;
                }

                if (listingGroup === "jobs") {
                    if (updatedData.jobTitle !== undefined) updateObj.jobTitle = updatedData.jobTitle;
                    if (updatedData.jobSummary !== undefined) updateObj.jobSummary = updatedData.jobSummary;
                    if (updatedData.industry !== undefined) updateObj.industry = updatedData.industry;
                    if (updatedData.jobtype !== undefined) updateObj.jobtype = updatedData.jobtype;
                    if (updatedData.positionType !== undefined) updateObj.positionType = updatedData.positionType;
                    if (updatedData.experienceLevel !== undefined) updateObj.experienceLevel = updatedData.experienceLevel;
                    if (updatedData.workModel !== undefined) updateObj.workModel = updatedData.workModel;
                    if (updatedData.positionLink !== undefined) updateObj.positionLink = updatedData.positionLink;
                    if (updatedData.jobCountry !== undefined) updateObj.jobCountry = updatedData.jobCountry;
                    if (updatedData.stateRegion !== undefined) updateObj.stateRegion = updatedData.stateRegion;
                    if (updatedData.city !== undefined) updateObj.city = updatedData.city;
                    if (updatedData.location !== undefined) updateObj.location = updatedData.location;
                    if (updatedData.education !== undefined) updateObj.education = updatedData.education;
                    if (updatedData.applicationDeadline !== undefined) updateObj.applicationDeadline = updatedData.applicationDeadline;
                    if (updatedData.jobDescriptionPdfUrl !== undefined) updateObj.jobDescriptionPdfUrl = updatedData.jobDescriptionPdfUrl;
                    if (updatedData.companyWebsiteLink !== undefined) updateObj.companyWebsiteLink = updatedData.companyWebsiteLink;
                    if (updatedData.linkedInJob !== undefined) updateObj.linkedInJob = updatedData.linkedInJob;
                }

                if (updatedData.selectedCategories !== undefined) {
                    updateObj.selectedCategories = updatedData.selectedCategories;
                }
                if (updatedData.selectedSubcategories !== undefined) {
                    updateObj.selectedSubcategories = updatedData.selectedSubcategories;
                }
                if (updatedData.selectedSubSubcategories !== undefined) {
                    updateObj.selectedSubSubcategories = updatedData.selectedSubSubcategories;
                }
                if (updatedData.selectedCategoriesDisplay !== undefined) {
                    updateObj.selectedCategoriesDisplay = updatedData.selectedCategoriesDisplay;
                }
                if (updatedData.selectedSubcategoriesDisplay !== undefined) {
                    updateObj.selectedSubcategoriesDisplay = updatedData.selectedSubcategoriesDisplay;
                }

                if (updatedData.companyRepresentatives !== undefined) {
                    updateObj.companyRepresentatives = updatedData.companyRepresentatives;
                }

                await updateDoc(listingRef, updateObj);

                if (listingGroup === "jobs" || selectedListingForEdit.__col === "jobsCollection") {
                    if (isEmbedded) {
                        try {
                            await updateDoc(doc(db, "jobsCollection", selectedListingForEdit.id), updateObj);
                        } catch (_) {}
                    } else if (auth.currentUser?.uid) {
                        try {
                            await updateDoc(doc(db, "partnersCollection", auth.currentUser.uid, "jobsCollection", selectedListingForEdit.id), updateObj);
                        } catch (_) {}
                    }
                    if (auth.currentUser?.uid) {
                        try {
                            const pDocUpdates: Record<string, any> = {};
                            if (updateObj.industry !== undefined) pDocUpdates.industry = updateObj.industry;
                            if (updateObj.jobTitle !== undefined) pDocUpdates.jobTitle = updateObj.jobTitle;
                            if (updateObj.jobSummary !== undefined) pDocUpdates.jobSummary = updateObj.jobSummary;
                            if (updateObj.positionType !== undefined) {
                                pDocUpdates.positionType = updateObj.positionType;
                                pDocUpdates.jobtype = updateObj.positionType;
                            }
                            if (Object.keys(pDocUpdates).length > 0) {
                                await updateDoc(doc(db, "partnersCollection", auth.currentUser.uid), pDocUpdates);
                            }
                        } catch (_) {}
                    }
                }

                setOfferings((prev) =>
                    prev.map((o) => (o.id === selectedListingForEdit.id ? { ...o, ...updateObj } : o))
                );

                if (upgradePlanId) {
                    const checkoutResult = await startUpgradeCheckout(
                        upgradePlanId,
                        deferredEventDates,
                        planForUpgrade
                    );
                    if (checkoutResult?.redirecting) {
                        redirectingToStripe = true;
                    }
                    return;
                }

                setShowEditListingModal(false);
                setSelectedListingForEdit(null);
                setSelectedPlanForAction(null);
            }
        } catch (err: any) {
            console.error("Failed to update listing:", err);
            alert(getFriendlyErrorMessage(err, "Failed to update listing. Please try again."));
        } finally {
            if (!redirectingToStripe) {
                setActionProcessing(false);
            }
        }
    };

    // Handle plan upgrade - edit details first, then Stripe upgrade flow
    const handleUpgradePlan = async (newPlanId: string) => {
        if (!selectedPlanForAction) return;
        try {
            assertPlanUnlockedForChanges(selectedPlanForAction);
        } catch (err: any) {
            alert(err.message || "This plan cannot be upgraded.");
            return;
        }
        const linkedListing = getLinkedListingForPlan(selectedPlanForAction);

        upgradeCheckoutContextRef.current = {
            targetPlanId: newPlanId,
            planForCheckout: selectedPlanForAction,
            eventDates: null,
        };

        if (linkedListing) {
            setPendingUpgradePlanId(newPlanId);
            setSelectedListingForEdit(linkedListing);
            setShowUpgradeModal(false);
            setShowEditListingModal(true);
            return;
        }

        setActionProcessing(true);
        let redirectingToStripe = false;
        try {
            const checkoutResult = await startUpgradeCheckout(newPlanId, null, selectedPlanForAction);
            if (checkoutResult?.redirecting) {
                redirectingToStripe = true;
            }
        } catch (err: any) {
            console.error("Failed to upgrade plan:", err);
            alert(getFriendlyErrorMessage(err, "Failed to upgrade plan."));
        } finally {
            if (!redirectingToStripe) {
                setActionProcessing(false);
            }
        }
    };

    const handleCancelPlan = async (cancelScope: CancelScope) => {
        setActionProcessing(true);
        setCancelModalError("");
        try {
            if (auth.currentUser && selectedPlanForAction) {
                if (cancelScope === "feature") {
                    const linked = getLinkedListingForPlan(selectedPlanForAction);
                    const featureRecord = getStandaloneFeatureRecordForPlan(selectedPlanForAction, linked);
                    if (
                        isSpotlightCancelPending(linked) ||
                        featureRecord?.cancelPending ||
                        selectedPlanForAction.cancelAtPeriodEnd
                    ) {
                        setShowCancelModal(false);
                        setSelectedPlanForAction(null);
                        alert(
                            selectedPlanForAction.cancelAtPeriodEnd
                                ? "This feature ends with the plan. It is already scheduled to end."
                                : "This feature add-on is already scheduled to end.",
                        );
                        window.location.reload();
                        return;
                    }
                }
                if (cancelScope !== "feature" && selectedPlanForAction.cancelAtPeriodEnd) {
                    setShowCancelModal(false);
                    setSelectedPlanForAction(null);
                    alert("This plan is already scheduled to end.");
                    window.location.reload();
                    return;
                }
                const response = await authedFetch(`${API_BASE_URL}/api/cancel-plan`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        partnerId: auth.currentUser.uid,
                        planDocId: selectedPlanForAction.id,
                        cancelScope,
                    }),
                });
                let payload: any = null;
                try {
                    payload = await response.json();
                } catch {
                    payload = null;
                }
                if (!response.ok || !payload?.success) {
                    const apiError = payload?.error;
                    if (
                        cancelScope === "feature" &&
                        response.status === 409 &&
                        typeof apiError === "string" &&
                        apiError.toLowerCase().includes("already scheduled")
                    ) {
                        setShowCancelModal(false);
                        setSelectedPlanForAction(null);
                        setPendingUpgradePlanId(null);
                        window.location.reload();
                        return;
                    }
                    if (!apiError && !response.ok) {
                        throw new Error(
                            response.status === 502
                                ? "Billing service error. Ensure the API server is running and Stripe is configured."
                                : `Cancellation failed (${response.status}). Check that the API server is reachable.`,
                        );
                    }
                    throw new Error(apiError || "Cancellation request failed.");
                }

                if (cancelScope === "feature" && payload?.cancelledFeature === false) {
                    throw new Error("The feature add-on could not be cancelled. Nothing was changed. Please try again or contact support.");
                }

                const successText = payload?.endedNow
                    ? "Your plan has ended and the overdue payment will not be charged."
                    : cancelScope === "feature"
                        ? "Feature add-on scheduled to end at the close of your paid period. It will not renew."
                        : "Your plan and any linked feature are scheduled to end at the close of your billing period.";
                setPendingUpgradePlanId(null);
                setShowCancelModal(false);
                setSelectedPlanForAction(null);
                alert(successText);
                window.location.reload();
            }
        } catch (err: any) {
            console.error("Failed to cancel plan:", err);
            const message = getFriendlyErrorMessage(err, "Failed to cancel subscription. Please try again.");
            setCancelModalError(message);
        } finally {
            setActionProcessing(false);
        }
    };

    // Handle feature plan purchase
    const handlePurchaseFeaturePlan = async (featureId: string) => {
        setActionProcessing(true);
        try {
            if (auth.currentUser && selectedPlanForAction) {
                if (!isFeatureEligiblePlan(selectedPlanForAction) || !isPlanBillingLive(selectedPlanForAction)) {
                    throw new Error("Feature add-ons require a paid and active listing-backed plan.");
                }
                const linkedListing = getLinkedListingForPlan(selectedPlanForAction);
                if (linkedListing && isSpotlightCancelPendingForPlan(selectedPlanForAction, linkedListing)) {
                    throw new Error(
                        "This feature add-on is already scheduled to end. You can purchase again after the current paid period ends.",
                    );
                }
                const origin = window.location.origin;
                const resp = await authedFetch(`${API_BASE_URL}/api/create-feature-checkout`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        featureId,
                        partnerId: auth.currentUser.uid,
                        partnerEmail: auth.currentUser.email,
                        listingId: selectedPlanForAction.listingId,
                        collectionName: selectedPlanForAction.collectionName,
                        group: selectedPlanForAction.group || "",
                        successUrl: `${origin}/partner/dashboard?feature=success&session_id={CHECKOUT_SESSION_ID}`,
                        cancelUrl: `${origin}/partner/dashboard?feature=cancelled`,
                    }),
                });
                if (!resp.ok) {
                    let errMessage = "Server error occurred.";
                    try {
                        const errData = await resp.json();
                        errMessage = errData.error || errMessage;
                    } catch {
                        errMessage = `API offline: Please ensure backend server is running.`;
                    }
                    throw new Error(errMessage);
                }
                const data = await resp.json();
                if (data.upgraded && !data.noCheckoutRequired) {
                    throw new Error(data.message || "Unexpected upgrade response. Please refresh and try again.");
                }
                if (data.success && data.noCheckoutRequired) {
                    setActionProcessing(false);
                    window.location.reload();
                    return;
                }
                if (!data.url) {
                    throw new Error(data.error || "No checkout URL returned from server.");
                }
                window.location.href = data.url;
                return;
            }
        } catch (err: any) {
            console.error("Failed to purchase feature:", err);
            setActionProcessing(false);
            alert(getFriendlyErrorMessage(err, "Failed to purchase feature plan."));
        }
    };

    if (loading) {
        return (
            <div className="min-h-screen bg-background flex items-center justify-center">
                <div className="flex flex-col items-center gap-4">
                    <div className="w-10 h-10 border-3 border-primary border-t-transparent rounded-full animate-spin" />
                    <p className="text-muted-foreground">Loading dashboard...</p>
                </div>
            </div>
        );
    }

    if (!partnerData) return null;

    const planRecency = (plan: any): number =>
        getPlanPeriodEndDate(plan)?.getTime()
        || toDateValue(plan?.billingPeriodStart)?.getTime()
        || toDateValue(plan?.startDate)?.getTime()
        || 0;
    const preferPlan = (current: any, candidate: any) => {
        const currentLive = isPlanBillingLive(current);
        const candidateLive = isPlanBillingLive(candidate);
        if (currentLive !== candidateLive) return candidateLive ? candidate : current;
        return planRecency(candidate) > planRecency(current) ? candidate : current;
    };
    // One card per subscription, then one card per listing. A dead duplicate must not sit beside the live plan.
    const plansForCards = (() => {
        const bySubscription = new Map<string, any>();
        const withoutSubscription: any[] = [];
        for (const plan of activePlans) {
            const subId = String(plan?.stripeSubscriptionId || "").trim();
            if (!subId) {
                withoutSubscription.push(plan);
                continue;
            }
            const existing = bySubscription.get(subId);
            bySubscription.set(subId, existing ? preferPlan(existing, plan) : plan);
        }
        const byListing = new Map<string, any>();
        const solo: any[] = [];
        for (const plan of [...bySubscription.values(), ...withoutSubscription]) {
            if (!plan?.listingId || !plan?.collectionName) {
                solo.push(plan);
                continue;
            }
            const key = `${plan.collectionName}:${plan.listingId}`;
            const existing = byListing.get(key);
            byListing.set(key, existing ? preferPlan(existing, plan) : plan);
        }

        // Include any approved active listing that does not have an active plan mapped
        for (const offering of offerings) {
            if (offering.status !== "Approved" || offering.active === false) continue;
            const listingGroup = inferListingGroup(offering);
            const col = offering.__col || (listingGroup === "business_offerings" ? "businessOfferingsCollection" : listingGroup === "consulting" ? "consultingServicesCollection" : listingGroup === "events" ? "eventsCollection" : "jobsCollection");
            const key = `${col}:${offering.id}`;
            if (!byListing.has(key)) {
                const planId = offering.selectedPlan || offering.planId || offering.tier;
                if (planId) {
                    const synthPlan = {
                        id: `listing_synth_${offering.id}`,
                        planId,
                        active: true,
                        listingId: offering.id,
                        collectionName: col,
                        selectedGroup: listingGroup,
                        billingPeriodEnd: offering.billingPeriodEnd || offering.paidThrough || null,
                        stripeSubscriptionId: offering.stripeSubscriptionId || null,
                    };
                    byListing.set(key, synthPlan);
                }
            }
        }

        return [...byListing.values(), ...solo];
    })();
    const livePlans = plansForCards.filter(isPlanBillingLive);
    const livePlansSorted = [...livePlans].sort((a, b) => {
        if (Boolean(a.cancelAtPeriodEnd) === Boolean(b.cancelAtPeriodEnd)) return 0;
        return a.cancelAtPeriodEnd ? 1 : -1;
    });
    const expiredPlans = plansForCards.filter((p) => !isPlanBillingLive(p) && (p.planId || p.planName));
    const overduePlans = livePlans.filter(isInPaymentGrace);
    const overdueFeature = partnerFeatures.find(
        (f: any) => f.source === "spotlight_addon" && f.active !== false && isInPaymentGrace(f),
    );
    const overdueUntil = [...overduePlans, ...(overdueFeature ? [overdueFeature] : [])]
        .map((item: any) => toDateValue(item.paymentGraceUntil))
        .filter((date): date is Date => Boolean(date))
        .sort((a, b) => a.getTime() - b.getTime())[0];
    // Once the listing has been bought again it is no longer on hold.
    const onHoldPlans = expiredPlans.filter(
        (p) => p.endedForNonpayment && p.paymentOnHoldAt && p.listingId
            && !livePlans.some((live) => live.listingId === p.listingId),
    );

    const isApproved = partnerData.partnerStatus !== "Disabled";
    const displayName = partnerData.primaryName || "Partner";
    const businessOfferingLock = getGroupPlanLock(activePlans, "business_offerings");
    const consultingLock = getGroupPlanLock(activePlans, "consulting");

    const liveListingPlanForFeatures = livePlans.find(isFeatureEligiblePlan);
    const listingForGlobalFeatureModal = liveListingPlanForFeatures
        ? getLinkedListingForPlan(liveListingPlanForFeatures)
        : null;
    const globalModalAddonTier = getEffectiveSpotlightFeatureId(
        listingForGlobalFeatureModal,
        liveListingPlanForFeatures?.planId,
    );
    const globalModalUpgradeTargets = getFeatureUpgradeTargets(
        globalModalAddonTier,
        liveListingPlanForFeatures?.planId,
        listingForGlobalFeatureModal,
    );
    const globalModalPurchaseTargets = getFeaturePurchaseTargets(
        liveListingPlanForFeatures?.planId,
        listingForGlobalFeatureModal,
    );

    const representativeOptions = (() => {
        const [altFName, ...altLNames] = ((partnerData?.secondaryName || "") as string).split(" ");
        const altRep = normalizeRepresentative({
            firstName: partnerData?.secondaryFirstName || altFName || "",
            lastName: partnerData?.secondaryLastName || altLNames.join(" ") || "",
            email: partnerData?.secondaryEmail || "",
        });
        const fromListings = offerings
            .flatMap((listing) => Array.isArray(listing.companyRepresentatives) ? listing.companyRepresentatives : [])
            .map(normalizeRepresentative)
            .filter(Boolean) as Array<{ firstName: string; lastName: string; email: string }>;
        const fromPartner = Array.isArray(partnerData?.companyRepresentatives)
            ? partnerData.companyRepresentatives.map(normalizeRepresentative).filter(Boolean) as Array<{ firstName: string; lastName: string; email: string }>
            : [];
        const combined = [...fromPartner, ...fromListings, ...(altRep ? [altRep] : [])];
        const seen = new Set<string>();
        return combined.filter((rep) => {
            const key = representativeKey(rep);
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
    })();

    const sidebarItems: { id: TabType | "logout"; label: string; icon: any }[] = [
        { id: "dashboard", label: "Dashboard", icon: LayoutDashboard },
        { id: "profile", label: "Profile", icon: User },
        { id: "password", label: "Change Password", icon: KeyRound },
        { id: "transactions", label: "Transactions", icon: Receipt },
        { id: "logout", label: "Logout", icon: LogOut },
    ];

    return (
        <div className="min-h-screen w-full bg-background flex">
            {/* Mobile nav overlay */}
            {mobileNavOpen && (
                <div className="fixed inset-0 z-40 bg-black/40 lg:hidden" onClick={() => setMobileNavOpen(false)} aria-hidden="true" />
            )}
            {/* Sidebar */}
            <aside className={`w-[220px] bg-[#1e293b] flex flex-col shrink-0 fixed top-0 left-0 bottom-0 z-50 lg:z-30 transition-transform duration-200 lg:translate-x-0 ${mobileNavOpen ? "translate-x-0 shadow-xl" : "-translate-x-full"}`}>
                <nav className="flex-1 py-6">
                    {sidebarItems.map((item) => {
                        const Icon = item.icon;
                        const isActive = item.id === activeTab;
                        const isLogout = item.id === "logout";
                        return (
                            <button key={item.id} onClick={() => {
                                if (isLogout) handleSignOut();
                                else setActiveTab(item.id as TabType);
                            }} className={`w-full flex items-center gap-3 px-5 py-3 text-[14px] font-medium transition-all duration-200 ${isActive ? "bg-primary text-white" : isLogout ? "text-white/60 hover:text-red-400 hover:bg-red-500/10" : "text-white/60 hover:text-white hover:bg-white/5"}`}>
                                <Icon className="w-4.5 h-4.5" />
                                {item.label}
                            </button>
                        );
                    })}
                </nav>
            </aside>

            {/* Main Content */}
            <main className="flex-1 min-w-0 lg:ml-[220px] overflow-y-auto min-h-screen">
                {/* Top Bar */}
                <div className="sticky top-0 z-20 bg-background/80 backdrop-blur-md border-b border-foreground/10 px-4 lg:px-8 py-3 flex items-center justify-between lg:justify-end">
                    <button type="button" onClick={() => setMobileNavOpen(true)} className="lg:hidden -ml-1 p-2 rounded-md text-foreground hover:bg-foreground/5" aria-label="Open menu">
                        <Menu className="h-5 w-5" />
                    </button>
                    <div className="text-sm text-foreground">
                        <span>{displayName}</span>
                    </div>
                </div>



                {/* Feature Plan Modal */}
                {showFeatureModal && (
                    <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
                        <div className="bg-background rounded-2xl border border-foreground/10 w-full max-w-2xl shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-300">
                            {featureProcessing ? (
                                <div className="p-12 flex flex-col items-center text-center">
                                    <div className="w-16 h-16 border-4 border-primary border-t-transparent rounded-full animate-spin mb-6" />
                                    <h2 className="text-2xl font-bold text-foreground mb-2">Processing Payment...</h2>
                                    <p className="text-muted-foreground">Securely processing via Stripe</p>
                                </div>
                            ) : (
                                <>
                                    <div className="px-6 py-5 border-b border-foreground/10 flex items-center justify-between">
                                        <h2 className="text-xl font-bold text-foreground">
                                            {globalModalUpgradeTargets.length > 0 ? "Upgrade feature" : "Add Feature Plan"}
                                        </h2>
                                        <button type="button" onClick={() => { setShowFeatureModal(false); setSelectedFeaturePlan(""); }} className="text-muted-foreground hover:text-foreground p-1"><X className="w-5 h-5" /></button>
                                    </div>
                                    <div className="p-6 space-y-4">
                                        <p className="text-muted-foreground text-sm mb-2">
                                            {globalModalUpgradeTargets.length > 0
                                                ? "Move up to a higher feature tier. You pay only the difference in price."
                                                : "Get extra visibility by being featured on the category page or the home page. Select a plan below:"}
                                        </p>
                                        {dynamicFeaturePlans.filter((fp) =>
                                            globalModalUpgradeTargets.length > 0
                                                ? globalModalUpgradeTargets.includes(fp.id)
                                                : globalModalPurchaseTargets.includes(fp.id),
                                        ).map(fp => {
                                            const isSelected = selectedFeaturePlan === fp.id;
                                            const alreadyHasExact =
                                                getEffectiveSpotlightTier(listingForGlobalFeatureModal, liveListingPlanForFeatures?.planId) >=
                                                (FEATURE_SPOTLIGHT_TIER[fp.id] || 0) &&
                                                getEffectiveSpotlightTier(listingForGlobalFeatureModal, liveListingPlanForFeatures?.planId) > 0;
                                            const isValidUpgradeChoice = globalModalUpgradeTargets.includes(fp.id);
                                            const inUpgradeMode = globalModalUpgradeTargets.length > 0;
                                            const disabled =
                                                featureProcessing ||
                                                alreadyHasExact ||
                                                (inUpgradeMode && !isValidUpgradeChoice);
                                            return (
                                                <button key={fp.id} type="button" disabled={disabled} onClick={() => setSelectedFeaturePlan(fp.id)}
                                                    className={`w-full text-left p-4 rounded-xl border-2 transition-all ${disabled ? "border-foreground/10 opacity-50 cursor-not-allowed" : isSelected ? "border-primary bg-primary/5" : "border-foreground/10 hover:border-foreground/20 bg-foreground/5"}`}>
                                                    <div className="flex items-center justify-between gap-4">
                                                        <div>
                                                            <p className="font-semibold text-foreground flex items-center gap-2">
                                                                {fp.label}
                                                                {alreadyHasExact && <Badge variant="outline" className="bg-green-500/10 text-green-700 border-green-500/30 text-[10px]">Active</Badge>}
                                                                {isValidUpgradeChoice && globalModalAddonTier && (
                                                                    <Badge variant="outline" className="text-[10px] border-primary/40 text-primary">Upgrade</Badge>
                                                                )}
                                                            </p>
                                                            {(fp as any).description && (
                                                                <p className="text-xs text-muted-foreground mt-0.5">{(fp as any).description}</p>
                                                            )}
                                                            <div className="flex items-center gap-3 mt-1.5 text-xs text-muted-foreground">
                                                                {(fp as any).durationDays && (
                                                                    <span className="inline-flex items-center gap-1 font-medium text-foreground/80">
                                                                        <Calendar className="w-3.5 h-3.5 text-primary" />
                                                                        Duration: {(fp as any).durationDays} days
                                                                    </span>
                                                                )}
                                                            </div>
                                                        </div>
                                                        <div className="text-right shrink-0">
                                                            {inUpgradeMode && isValidUpgradeChoice && globalModalAddonTier ? (
                                                                <>
                                                                    <p className="text-lg font-bold text-foreground">
                                                                        {fp.price}<span className="text-sm font-normal text-muted-foreground">/month</span>
                                                                    </p>
                                                                    <p className="text-xs text-muted-foreground mt-1">
                                                                        Prorated charge at checkout
                                                                    </p>
                                                                </>
                                                            ) : (
                                                                <p className="text-lg font-bold text-foreground">
                                                                    {fp.price}<span className="text-sm font-normal text-muted-foreground">/month</span>
                                                                </p>
                                                            )}
                                                        </div>
                                                    </div>
                                                </button>
                                            );
                                        })}
                                    </div>
                                    <div className="px-6 py-4 border-t border-foreground/10 flex justify-end gap-3">
                                        <Button variant="ghost" onClick={() => { setShowFeatureModal(false); setSelectedFeaturePlan(""); }}>Cancel</Button>
                                        <Button disabled={!selectedFeaturePlan || featureProcessing} onClick={handlePurchaseFeature} className="px-8 flex items-center">
                                            <CreditCard className="w-4 h-4 mr-2" />
                                            {featureProcessing ? "Processing..." : globalModalUpgradeTargets.length > 0 ? "Continue to Payment" : "Purchase Feature Plan"}
                                        </Button>
                                    </div>
                                </>
                            )}
                        </div>
                    </div>
                )}



                {/* Edit Listing Modal */}
                {showEditListingModal && selectedListingForEdit && (
                    <EditListingModal
                        listing={selectedListingForEdit}
                        plan={selectedPlanForAction}
                        planConfig={dynamicPlanConfigs[(pendingUpgradePlanId || selectedListingForEdit?.selectedPlan || selectedPlanForAction?.planId) as string] || PLAN_CONFIGS[(pendingUpgradePlanId || selectedListingForEdit?.selectedPlan || selectedPlanForAction?.planId) as string]}
                        isUpgradeFlow={Boolean(pendingUpgradePlanId)}
                        targetEventPlanId={pendingUpgradePlanId || undefined}
                        representativeOptions={representativeOptions}
                        onClose={() => {
                            setShowEditListingModal(false);
                            setSelectedListingForEdit(null);
                            setSelectedPlanForAction(null);
                            setPendingUpgradePlanId(null);
                            setPendingEventUpgradeDates(null);
                            upgradeCheckoutContextRef.current = null;
                        }}
                        onSave={handleSaveListingEdit}
                        processing={actionProcessing}
                    />
                )}

                {/* Upgrade Plan Modal */}
                {showUpgradeModal && selectedPlanForAction && (
                    <UpgradePlanModal
                        currentPlan={selectedPlanForAction}
                        currentPlanConfig={dynamicPlanConfigs[selectedPlanForAction?.planId] || PLAN_CONFIGS[selectedPlanForAction?.planId]}
                        allPlans={dynamicPlanConfigs}
                        onClose={() => {
                            setShowUpgradeModal(false);
                            setSelectedPlanForAction(null);
                            setPendingUpgradePlanId(null);
                            setPendingEventUpgradeDates(null);
                            upgradeCheckoutContextRef.current = null;
                        }}
                        onUpgrade={handleUpgradePlan}
                        processing={actionProcessing}
                    />
                )}

                {/* Cancel Plan / Feature Modal */}
                {showCancelModal && selectedPlanForAction && (
                    <CancelPlanModal
                        key={`${selectedPlanForAction.id}-${cancelModalScope}`}
                        plan={selectedPlanForAction}
                        planConfig={dynamicPlanConfigs[selectedPlanForAction?.planId] || PLAN_CONFIGS[selectedPlanForAction?.planId]}
                        linkedListing={getLinkedListingForPlan(selectedPlanForAction)}
                        cancelScope={cancelModalScope}
                        cancelError={cancelModalError}
                        onClose={() => {
                            setShowCancelModal(false);
                            setSelectedPlanForAction(null);
                            setPendingUpgradePlanId(null);
                            setCancelModalError("");
                            setCancelModalScope("plan");
                        }}
                        onCancel={handleCancelPlan}
                        processing={actionProcessing}
                    />
                )}

                {/* Add Feature Plan Modal */}
                {showAddFeatureModal && selectedPlanForAction && (
                    <AddFeaturePlanModal
                        plan={selectedPlanForAction}
                        listing={selectedListingForEdit}
                        featurePlans={dynamicFeaturePlans.filter((fp) =>
                            getFeaturePurchaseTargets(selectedPlanForAction.planId, selectedListingForEdit).includes(fp.id),
                        )}
                        onClose={() => {
                            setShowAddFeatureModal(false);
                            setShowUpgradeFeatureModal(false);
                            setSelectedPlanForAction(null);
                            setSelectedListingForEdit(null);
                        }}
                        onPurchase={handlePurchaseFeaturePlan}
                        processing={actionProcessing}
                    />
                )}

                {showUpgradeFeatureModal && selectedPlanForAction && selectedListingForEdit && (
                    <UpgradeFeaturePlanModal
                        currentAddonId={
                            getEffectiveSpotlightFeatureId(selectedListingForEdit, selectedPlanForAction.planId) || ""
                        }
                        planId={selectedPlanForAction.planId}
                        listing={selectedListingForEdit}
                        featurePlans={dynamicFeaturePlans}
                        onClose={() => {
                            setShowUpgradeFeatureModal(false);
                            setSelectedPlanForAction(null);
                            setSelectedListingForEdit(null);
                        }}
                        onPurchase={handlePurchaseFeaturePlan}
                        processing={actionProcessing}
                    />
                )}

                {/* Content Area */}
                <div className="p-4 sm:p-6 lg:p-10">
                    {activeTab === "dashboard" && renderDashboard()}
                    {activeTab === "profile" && renderProfile()}
                    {activeTab === "password" && renderChangePassword()}
                    {activeTab === "transactions" && renderTransactions(formattedTransactions)}
                </div>
            </main>
        </div>
    );

    // ─── DASHBOARD TAB ───
    function renderDashboard() {
        const renderPlanSubscriptionCard = (plan: any, mode: "active" | "past" = "active") => {
            const isPast = mode === "past";
            const planConfig = dynamicPlanConfigs[plan.planId] || PLAN_CONFIGS[plan.planId];
            const periodStart =
                toDateValue(plan.billingPeriodStart) ||
                toDateValue(plan.startDate);
            const periodEnd = toDateValue(plan.billingPeriodEnd) || toDateValue(plan.cancelAt);
            const renewalDate = getRenewalDate(periodEnd);
            const nonpayment = plan.endedForNonpayment
                ? resolveNonpaymentPeriods(plan, latestCompletedPlanPaymentAt(plan, formattedTransactions))
                : null;
            const displayPeriodStart = nonpayment?.paidStart || periodStart;
            const displayPeriodEnd = nonpayment?.paidEnd || periodEnd;
            // A past plan can end before its paid period does (upgrade, admin cancel, nonpayment):
            // show the date access actually ended, not the original billing period end.
            const actualEndedAt = isPast
                ? toDateValue(plan.expiredAt) || toDateValue(plan.endedAt) || toDateValue(plan.deactivatedAt)
                : null;
            const lastPaidDay =
                actualEndedAt && (!displayPeriodEnd || actualEndedAt.getTime() < displayPeriodEnd.getTime())
                    ? actualEndedAt
                    : getInclusivePeriodLastDay(displayPeriodEnd);
            const cancelledAt = toDateValue(plan.cancelledAt);
            const linkedListing = getLinkedListingForPlan(plan);
            const spotlightRenewalPending = isSpotlightRenewalPending(linkedListing);
            const spotlightAccessEnded = isSpotlightAccessEnded(linkedListing);
            const hasFeature = !spotlightAccessEnded && linkedListing?.selectedAddon && linkedListing?.selectedAddon !== "" && linkedListing?.selectedAddon !== "none";
            const includedPlanFeature = planConfig?.featurePlan;
            const effectiveSpotlightId = getEffectiveSpotlightFeatureId(linkedListing, plan.planId);
            const effectiveSpotlightTier = getEffectiveSpotlightTier(linkedListing, plan.planId);
            const spotlightCancelPending = isSpotlightCancelPendingForPlan(plan, linkedListing);
            const hasStandaloneAddon = hasStandaloneSpotlightAddon(linkedListing, plan.planId);
            const standaloneSpotlightId = getStandaloneSpotlightFeatureId(linkedListing, plan.planId);
            const standaloneSpotlightPlan = dynamicFeaturePlans.find((f) => f.id === standaloneSpotlightId);
            // Prefer billing-period start (preserved across prorated upgrades), same as plans.
            // If an upgrade incorrectly stamped payment day as period start, align to plan period when renewal matches.
            const planPeriodStart =
                toDateValue(plan.billingPeriodStart) ||
                toDateValue(plan.startDate);
            const storedFeatureStart = toDateValue(linkedListing?.featureSpotlightBillingPeriodStart);
            const lastFeaturePay = toDateValue(linkedListing?.lastFeaturePaymentReceivedAt);
            let standaloneSpotlightStart = storedFeatureStart || lastFeaturePay || null;
            const featurePaidThrough = toDateValue(linkedListing?.featureSpotlightPaidThrough);
            const featureAccessEnd = toDateValue(linkedListing?.featureSpotlightAccessEnd);
            // Duration stays on the paid window. Ends On uses the stop date, which can be earlier.
            const featurePeriodEnd = featurePaidThrough || featureAccessEnd;
            if (
                planPeriodStart &&
                standaloneSpotlightStart &&
                lastFeaturePay &&
                !spotlightCancelPending &&
                Math.abs(standaloneSpotlightStart.getTime() - lastFeaturePay.getTime()) < 36e5 &&
                standaloneSpotlightStart.getTime() > planPeriodStart.getTime() &&
                featurePeriodEnd &&
                toDateValue(plan.billingPeriodEnd) &&
                Math.abs(featurePeriodEnd.getTime() - toDateValue(plan.billingPeriodEnd)!.getTime()) < 86400000 * 2
            ) {
                standaloneSpotlightStart = planPeriodStart;
            }
            const purchaseTargets = getFeaturePurchaseTargets(plan.planId, linkedListing);
            const upgradeTargets = getFeatureUpgradeTargets(effectiveSpotlightId, plan.planId, linkedListing);
            const canAddFeature =
                purchaseTargets.length > 0 &&
                isFeatureEligiblePlan(plan) &&
                effectiveSpotlightTier === 0 &&
                !spotlightCancelPending &&
                !spotlightRenewalPending;
            const canUpgradeFeature =
                upgradeTargets.length > 0 &&
                isFeatureEligiblePlan(plan) &&
                effectiveSpotlightTier > 0 &&
                !spotlightCancelPending;
            const isEnding = Boolean(plan.cancelAtPeriodEnd) && !isPast;
            const paymentOverdue = !isPast && isInPaymentGrace(plan);
            const isOnHold = isPast && onHoldPlans.some((held) => held.id === plan.id);

            const rawListingAddon = getSpotlightAddonTierId(linkedListing);
            const listingDocId = plan.listingId || linkedListing?.id;
            const pastFeatureDoc = listingDocId
                ? partnerFeatures
                    .filter((f: any) =>
                        f.listingId === listingDocId &&
                        f.featureId &&
                        (!plan.collectionName || !f.collectionName || f.collectionName === plan.collectionName)
                    )
                    .sort((a: any, b: any) => (toDateValue(b.accessThrough)?.getTime() || 0) - (toDateValue(a.accessThrough)?.getTime() || 0))[0]
                : null;
            const pastFeatureTx = listingDocId
                ? formattedTransactions.find((t: any) => t.listingId === listingDocId && (t.featureId || t.type === "feature"))
                : null;

            const resolvedSpotlightId =
                standaloneSpotlightId ||
                effectiveSpotlightId ||
                plan.spotlightFeatureId ||
                plan.featurePlan ||
                plan.featureId ||
                plan.selectedAddon ||
                includedPlanFeature ||
                rawListingAddon ||
                linkedListing?.selectedAddon ||
                linkedListing?.featuredPlacement ||
                linkedListing?.lastSelectedAddon ||
                linkedListing?.featureSpotlightId ||
                pastFeatureDoc?.featureId ||
                pastFeatureTx?.featureId ||
                null;

            const spotlightLabel = (() => {
                const s = String(
                    resolvedSpotlightId ||
                    (pastFeatureTx?.planDisplay ? pastFeatureTx.planDisplay.toLowerCase() : "")
                ).toLowerCase().trim();
                if (s === "home_page" || s.includes("home page")) return "Home Page Feature";
                if (s === "landing_page" || s.includes("landing page")) return "Landing Page Feature";
                if (s === "both" || s.includes("both")) return "Feature (Landing & Home Page)";
                const matched = dynamicFeaturePlans.find((f: any) => f.id === s) || FEATURE_PLANS.find((f: any) => f.id === s);
                if (matched?.label) return matched.label;
                if (s && s !== "spotlight" && s !== "feature") {
                    return s.replace(/_/g, " ").replace(/\b\w/g, (c: string) => c.toUpperCase()) + " Feature";
                }
                return "Feature";
            })();

            const hadLinkedFeature = Boolean(
                resolvedSpotlightId ||
                plan.spotlightEndsWithPlan ||
                includedPlanFeature ||
                hasFeature ||
                hasStandaloneAddon ||
                spotlightCancelPending ||
                (linkedListing?.selectedAddon && linkedListing.selectedAddon !== "none") ||
                pastFeatureDoc ||
                pastFeatureTx
            );
            // Stop date is the feature's own end, shortened only when the plan ends sooner.
            let featureStop = (spotlightCancelPending || isPast)
                ? (featureAccessEnd || featurePaidThrough)
                : featurePeriodEnd;
            if (
                renewalDate &&
                featureStop &&
                featureStop.getTime() > renewalDate.getTime() &&
                (isEnding || isPast || plan.cancelAtPeriodEnd)
            ) {
                featureStop = renewalDate;
            }
            const displayFeatureDurationEnd = featurePeriodEnd || featureStop;
            const displayFeatureEndsOn = featureStop;
            const featureLastPaidDay = getInclusivePeriodLastDay(displayFeatureDurationEnd);
            const featureStopLastPaidDay = getInclusivePeriodLastDay(displayFeatureEndsOn);
            const featureEndsWithPlan = Boolean(
                hadLinkedFeature && sameCalendarDay(displayFeatureEndsOn, renewalDate) && (isEnding || isPast),
            );
            const planActionsLocked = isPast || arePlanActionsLocked(plan, linkedListing);
            const featureActionsLocked = isPast || paymentOverdue || areFeatureActionsLocked(plan, linkedListing);
            const canListingPlanUpgradeAction =
                !isPast && getAvailablePlanUpgradeIds(plan.planId, plan.collectionName).length > 0 && !planActionsLocked && !paymentOverdue;
            const isAdminCreated = Boolean(
                partnerData?.createdByAdmin ||
                (linkedListing as any)?.createdByAdmin ||
                plan?.createdByAdmin ||
                plan?.source === "admin_granted"
            );
            const cardShell = isPast
                ? "rounded-xl border border-slate-200/90 bg-slate-50 dark:bg-slate-900/40 dark:border-slate-800 p-5 shadow-xs"
                : isEnding
                ? "rounded-xl border border-amber-300/80 bg-amber-50/50 dark:border-amber-800/40 dark:bg-amber-950/20 p-5 shadow-sm"
                : "rounded-xl border border-blue-200/90 bg-blue-50/50 dark:border-blue-800/40 dark:bg-blue-950/20 p-5 shadow-sm";
            const planGroupLabel = formatPlanGroupLabel(inferPlanGroup(plan));
            const listingName = getListingDisplayName(linkedListing, plan);
            const planTierLabel = formatPlanTierLabel(plan, planConfig);
            const planSummaryParts = [planGroupLabel, planTierLabel].filter(Boolean);

            return (
                <div key={plan.id} className={cardShell}>
                    <div className="flex flex-col gap-4">
                        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                            <div className="flex-1">
                                <div className="flex items-center gap-3 mb-1 flex-wrap">
                                    <h4 className="text-lg font-bold text-foreground">
                                        {listingName || planSummaryParts.join(" · ") || planTierLabel}
                                    </h4>
                                </div>
                                {listingName && planSummaryParts.length > 0 && (
                                    <p className="text-sm text-muted-foreground mb-1">{planSummaryParts.join(" · ")}</p>
                                )}
                                {paymentOverdue && (
                                    <p className="text-sm mt-1 mb-1 text-destructive">
                                        Payment did not go through. This listing stays up until {toDateValue(plan.paymentGraceUntil)?.toLocaleDateString()}.
                                    </p>
                                )}
                                {!isPast && !isEnding && !isAdminCreated && !paymentOverdue && periodEnd && periodEnd.getTime() < Date.now() && (
                                    <p className="text-xs mt-1 mb-1 text-muted-foreground">
                                        Renewal is processing. These dates update when billing confirms the next period. This plan was not cancelled.
                                    </p>
                                )}
                                {isEnding && !isPast && !isAdminCreated && (
                                    <p className="text-xs mt-1 mb-1" style={{ color: '#78350f' }}>
                                        {featureEndsWithPlan
                                            ? `Plan and ${spotlightLabel.toLowerCase().includes("feature") || spotlightLabel.toLowerCase().includes("both") ? spotlightLabel : `${spotlightLabel} feature`} end on ${lastPaidDay ? lastPaidDay.toLocaleDateString() : "the plan end date"}.`
                                            : `Plan scheduled to end on ${lastPaidDay ? lastPaidDay.toLocaleDateString() : "the end of your billing period"}. It will not renew.`}
                                    </p>
                                )}
                                {(() => {
                                    let featureOwnedEnd =
                                        featureAccessEnd ||
                                        featurePaidThrough ||
                                        toDateValue(pastFeatureDoc?.accessThrough);
                                    // A feature that was cancelled and ended on its own before the plan's
                                    // failed renewal keeps its own end date (it did not run until the plan ended).
                                    const featureDeactivatedAt = toDateValue(pastFeatureDoc?.deactivatedAt);
                                    const featureDocEnd = toDateValue(pastFeatureDoc?.accessThrough);
                                    const featureEndedBeforeFailure = Boolean(
                                        nonpayment?.failedStart &&
                                        featureDeactivatedAt &&
                                        featureDeactivatedAt.getTime() < nonpayment.failedStart.getTime() - 60 * 1000 &&
                                        pastFeatureDoc?.source !== "included_plan"
                                    );
                                    if (featureEndedBeforeFailure) {
                                        const ownEnd = featureDocEnd && featureDocEnd.getTime() <= featureDeactivatedAt!.getTime() + 36e5
                                            ? featureDocEnd
                                            : featureDeactivatedAt;
                                        if (!featureOwnedEnd || ownEnd!.getTime() < featureOwnedEnd.getTime()) {
                                            featureOwnedEnd = ownEnd;
                                        }
                                    }
                                    if (
                                        !featureEndedBeforeFailure &&
                                        nonpayment?.failedStart &&
                                        nonpayment.paidEnd &&
                                        featureOwnedEnd &&
                                        featureOwnedEnd.getTime() > nonpayment.failedStart.getTime() + 60 * 1000
                                    ) {
                                        featureOwnedEnd = nonpayment.paidEnd;
                                    }
                                    const featureOwnedLastDay = getInclusivePeriodLastDay(featureOwnedEnd);
                                    const listingHadThisFeature = Boolean(
                                        rawListingAddon ||
                                        pastFeatureDoc ||
                                        linkedListing?.featureSpotlightStripeSubscriptionId
                                    );
                                    if (
                                        !featureOwnedLastDay ||
                                        !listingHadThisFeature ||
                                        hasStandaloneAddon ||
                                        spotlightRenewalPending ||
                                        (!isPast && !spotlightAccessEnded)
                                    ) {
                                        return null;
                                    }
                                    return (
                                        <p className="text-sm text-muted-foreground mt-2">
                                            {spotlightLabel} ended on {featureOwnedLastDay.toLocaleDateString()}.
                                        </p>
                                    );
                                })()}
                                <div className="flex flex-wrap items-start gap-x-8 gap-y-3 mt-3">
                                    <div className="min-w-[180px]">
                                        <p className="text-xs text-muted-foreground tracking-wider font-bold mb-1 whitespace-nowrap">
                                            {isPast ? "Last Plan Duration" : "Plan Duration"}
                                        </p>
                                        <p className="text-sm text-foreground font-medium">
                                            {formatPlanDuration(displayPeriodStart, displayPeriodEnd)}
                                        </p>
                                    </div>
                                    {!isAdminCreated && (
                                        <div className="min-w-[140px]">
                                            <p className="text-xs text-muted-foreground tracking-wider font-bold mb-1 whitespace-nowrap">
                                                {isPast ? "Ended On" : isEnding ? "Ends On" : "Renewal Date"}
                                            </p>
                                            <p className="text-sm text-foreground font-medium">
                                                {lastPaidDay ? lastPaidDay.toLocaleDateString() : "N/A"}
                                            </p>
                                        </div>
                                    )}
                                    {isPast && (
                                        <div className="min-w-[140px]">
                                            <p className="text-xs text-muted-foreground tracking-wider font-bold mb-1 whitespace-nowrap">Cancelled On</p>
                                            <p className="text-sm text-foreground font-medium">
                                                {nonpayment ? "N/A" : (cancelledAt ? cancelledAt.toLocaleDateString() : "N/A")}
                                            </p>
                                        </div>
                                    )}
                                    {isPast && nonpayment && (
                                        <div className="min-w-[180px]">
                                            <p className="text-xs text-muted-foreground tracking-wider font-bold mb-1 whitespace-nowrap">Next period</p>
                                            <p className="text-sm text-foreground font-medium">
                                                {nonpayment.failedStart
                                                    ? `${formatBillingDate(nonpayment.failedStart)} — Failed Payment`
                                                    : "Failed Payment"}
                                            </p>
                                        </div>
                                    )}
                                    {!isAdminCreated && (
                                        <div className="min-w-[120px]">
                                            <p className="text-xs text-muted-foreground tracking-wider font-bold mb-1 whitespace-nowrap">Price</p>
                                            <p className="text-sm text-foreground font-medium">{planConfig?.price || "N/A"}{planConfig?.period}</p>
                                        </div>
                                    )}
                                </div>
                                {!isPast && hasStandaloneAddon && (
                                    <div className="mt-4 pt-4 border-t border-foreground/10">
                                        <div className="flex items-center gap-3 mb-1 flex-wrap">
                                            <h5 className="text-lg font-bold text-foreground">
                                                {standaloneSpotlightPlan?.label || spotlightLabel || "Feature add-on"}
                                            </h5>
                                        </div>
                                        <p className="text-sm text-muted-foreground mb-1">
                                            Feature Add-on Subscription
                                        </p>
                                        {spotlightCancelPending && !featureEndsWithPlan && (
                                            <p className="text-xs mt-1 mb-2" style={{ color: '#78350f' }}>
                                                {spotlightLabel || "Feature add-on"} scheduled to end on {featureStopLastPaidDay?.toLocaleDateString() || "the end of your paid period"}. It will not renew.
                                            </p>
                                        )}
                                        <div className="flex flex-wrap items-start gap-x-8 gap-y-3 mt-3">
                                            <div className="min-w-[180px]">
                                                <p className="text-xs text-muted-foreground tracking-wider font-bold mb-1 whitespace-nowrap">Plan Duration</p>
                                                <p className="text-sm text-foreground font-medium">
                                                    {formatPlanDuration(standaloneSpotlightStart, displayFeatureDurationEnd)}
                                                </p>
                                            </div>
                                            {!isAdminCreated && (
                                                <div className="min-w-[140px]">
                                                    <p className="text-xs text-muted-foreground tracking-wider font-bold mb-1 whitespace-nowrap">
                                                        {spotlightCancelPending ? "Ends On" : "Renewal Date"}
                                                    </p>
                                                    <p className="text-sm text-foreground font-medium">
                                                        {featureLastPaidDay ? featureLastPaidDay.toLocaleDateString() : "N/A"}
                                                    </p>
                                                </div>
                                            )}
                                            {!isAdminCreated && (
                                                <div className="min-w-[120px]">
                                                    <p className="text-xs text-muted-foreground tracking-wider font-bold mb-1 whitespace-nowrap">Price</p>
                                                    <p className="text-sm text-foreground font-medium">
                                                        {standaloneSpotlightPlan?.price || "N/A"}/month
                                                    </p>
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                )}
                            </div>
                            {isOnHold && (
                                <Button size="sm" disabled={actionProcessing} onClick={() => handleReactivatePlan(plan)}>
                                    Reactivate
                                </Button>
                            )}
                            {!isPast && !isAdminCreated && (
                            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                                {linkedListing && (
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        className="h-8 px-2.5 text-xs border-foreground/20 text-foreground/80 hover:bg-foreground/5"
                                        disabled={planActionsLocked}
                                        title={
                                            planActionsLocked
                                                ? plan.cancelAtPeriodEnd
                                                    ? "Editing is unavailable while this plan is scheduled to end."
                                                    : "Editing is unavailable while this plan is cancelled or ended."
                                                : undefined
                                        }
                                        onClick={() => {
                                            setSelectedListingForEdit(linkedListing);
                                            setSelectedPlanForAction(plan);
                                            setPendingUpgradePlanId(null);
                                            setShowEditListingModal(true);
                                        }}
                                    >
                                        Edit listing
                                    </Button>
                                )}
                                <Button
                                    variant="outline"
                                    size="sm"
                                    className={`h-8 px-2.5 text-xs border-primary/40 ${canListingPlanUpgradeAction ? "text-primary hover:bg-primary/10" : "text-muted-foreground border-foreground/15 opacity-60 cursor-not-allowed"}`}
                                    disabled={planActionsLocked || !canListingPlanUpgradeAction}
                                    title={
                                        planActionsLocked
                                            ? "Upgrades are unavailable while this plan is scheduled to end."
                                            : paymentOverdue
                                                ? "Update your payment method before upgrading."
                                            : !canListingPlanUpgradeAction
                                                ? "No higher plan available."
                                                : undefined
                                    }
                                    onClick={() => {
                                        setSelectedPlanForAction(plan);
                                        setPendingUpgradePlanId(null);
                                        setShowUpgradeModal(true);
                                    }}
                                >
                                    Upgrade plan
                                </Button>
                                {canAddFeature && (
                                    <Button
                                        size="sm"
                                        className="h-8 px-2.5 text-xs bg-primary text-primary-foreground hover:bg-primary/90 shadow-sm font-semibold disabled:opacity-50"
                                        disabled={featureActionsLocked}
                                        onClick={() => {
                                            setSelectedPlanForAction(plan);
                                            setSelectedListingForEdit(linkedListing);
                                            setPendingUpgradePlanId(null);
                                            setShowUpgradeFeatureModal(false);
                                            setShowAddFeatureModal(true);
                                        }}
                                    >
                                        Add feature
                                    </Button>
                                )}
                                {canUpgradeFeature && linkedListing && (
                                    <Button
                                        size="sm"
                                        className="h-8 px-2.5 text-xs bg-primary text-primary-foreground hover:bg-primary/90 shadow-sm font-semibold disabled:opacity-50"
                                        disabled={featureActionsLocked}
                                        onClick={() => {
                                            setSelectedPlanForAction(plan);
                                            setSelectedListingForEdit(linkedListing);
                                            setPendingUpgradePlanId(null);
                                            setShowAddFeatureModal(false);
                                            setShowUpgradeFeatureModal(true);
                                        }}
                                    >
                                        Upgrade feature
                                    </Button>
                                )}
                                {(() => {
                                    const canCancelPlan = !isEnding && !plan.cancelAtPeriodEnd;
                                    const canCancelFeature = hasStandaloneAddon && !spotlightCancelPending && !isEnding;
                                    const cancelDisabled = !canCancelPlan && !canCancelFeature;
                                    return (
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        disabled={cancelDisabled}
                                        title={cancelDisabled ? "Already scheduled to end." : undefined}
                                        className={`h-8 px-2.5 text-xs ${cancelDisabled ? "text-muted-foreground opacity-40 cursor-not-allowed hover:bg-transparent" : "text-foreground/80 hover:text-foreground hover:bg-foreground/10"}`}
                                        onClick={() => {
                                            if (cancelDisabled) return;
                                            setSelectedPlanForAction(plan);
                                            setPendingUpgradePlanId(null);
                                            setCancelModalScope(canCancelPlan ? "plan" : "feature");
                                            setCancelModalError("");
                                            setShowCancelModal(true);
                                        }}
                                    >
                                        Cancel
                                    </Button>
                                    );
                                })()}
                            </div>
                            )}
                        </div>
                        {!isPast && (includedPlanFeature || hasFeature) && (
                            <div className="pt-3 border-t border-foreground/10">
                                <p className="text-sm text-foreground">
                                    {includedPlanFeature && !hasStandaloneAddon
                                        ? `Included: ${includedPlanFeature === "home_page" ? "Home page" : "Landing page"} feature`
                                        : `${featureEndsWithPlan || spotlightCancelPending ? "Feature" : "Active feature"}: ${dynamicFeaturePlans.find((f) => f.id === (effectiveSpotlightId || linkedListing?.selectedAddon))?.label || (effectiveSpotlightId === "home_page" ? "Home Page Feature" : effectiveSpotlightId === "landing_page" ? "Landing Page Feature" : "Feature add-on")}`}
                                </p>
                                {spotlightCancelPending && !featureEndsWithPlan && displayFeatureEndsOn && (
                                    <p className="text-xs mt-1" style={{ color: '#78350f' }}>
                                        Feature add-on scheduled to end on {featureStopLastPaidDay?.toLocaleDateString() || "the end of your paid period"}.
                                        It will not renew; you can purchase again after that date.
                                    </p>
                                )}
                                {spotlightRenewalPending && !spotlightCancelPending && (
                                    <p className="text-xs mt-1 text-muted-foreground">
                                        Renewal is processing. This feature was not cancelled, and Add feature stays unavailable until billing confirms the next period.
                                    </p>
                                )}
                            </div>
                        )}
                    </div>
                </div>
            );
        };

        const activePlanListingIds = new Set(
            activePlans.filter((p) => p.active !== false && p.listingId).map((p) => p.listingId)
        );
        const hasActiveBusinessPlan = activePlans.some((p) => p.active !== false && inferPlanGroup(p) === "business_offerings");
        const hasActiveConsultingPlan = activePlans.some((p) => p.active !== false && inferPlanGroup(p) === "consulting");

        const pendingPaymentListings = offerings.filter((o) => {
            if (o.status !== "pending_payment") return false;
            if (activePlanListingIds.has(o.id)) return false;
            const group = inferListingGroup(o);
            if (group === "business_offerings" && (hasActiveBusinessPlan || businessOfferingLock.blocked)) return false;
            if (group === "consulting" && (hasActiveConsultingPlan || consultingLock.blocked)) return false;
            return true;
        });
        const pendingPaymentDisplayLimit = showAllPending ? pendingPaymentListings.length : 3;
        const visiblePendingPaymentListings = pendingPaymentListings.slice(0, pendingPaymentDisplayLimit);
        const hiddenPendingPaymentCount = pendingPaymentListings.length - visiblePendingPaymentListings.length;
        const renderAddListingDropdown = (buttonClassName?: string) => (
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <Button className={buttonClassName || "bg-[#0c368d] text-white hover:bg-[#092a70] border border-[#1243ab]/50 shadow-sm"}>
                        <PlusCircle className="w-4 h-4 mr-2" /> Add Listing
                    </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="bg-background border-foreground/10">
                    <DropdownMenuItem
                        onClick={() => handleAddPlan("offerings")}
                        disabled={businessOfferingLock.blocked}
                        className="cursor-pointer"
                    >
                        Business Offering {businessOfferingLock.blocked ? "(limit reached)" : ""}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                        onClick={() => handleAddPlan("consulting")}
                        disabled={consultingLock.blocked}
                        className="cursor-pointer"
                    >
                        Consulting Service {consultingLock.blocked ? "(limit reached)" : ""}
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => handleAddPlan("events")} className="cursor-pointer">Event Listing</DropdownMenuItem>
                    <DropdownMenuItem onClick={() => handleAddPlan("jobs")} className="cursor-pointer">Job Listing</DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
        );

        return (
            <div className="max-w-5xl space-y-8">
                <h1 className="text-3xl md:text-4xl font-bold tracking-tight text-foreground">Company Dashboard</h1>

                {!isApproved && (
                    <div className="bg-yellow-500/10 border border-yellow-500/30 p-6 rounded-xl flex items-start flex-col sm:flex-row gap-4 relative overflow-hidden">
                        <Clock className="w-8 h-8 text-yellow-500 shrink-0 mt-1 relative z-10" />
                        <div className="relative z-10">
                            <h3 className="text-xl font-bold text-yellow-500">Account Disabled</h3>
                            <p className="text-foreground/80 mt-2 leading-relaxed max-w-2xl">Your account is currently disabled. Contact support to reactivate your listings.</p>
                        </div>
                    </div>
                )}

                {(overduePlans.length > 0 || overdueFeature) && (
                    <div role="alert" className="bg-destructive/10 border border-destructive/30 p-4 sm:p-6 rounded-xl flex flex-col sm:flex-row sm:items-center gap-4">
                        <AlertTriangle className="w-8 h-8 text-destructive shrink-0" />
                        <div className="flex-1">
                            <h3 className="text-xl font-bold text-destructive">Payment did not process</h3>
                            <p className="text-foreground/80 mt-1">
                                {overduePlans.length > 0
                                    ? `Update your payment method by ${overdueUntil?.toLocaleDateString()} to keep your listing up.`
                                    : `Update your payment method by ${overdueUntil?.toLocaleDateString()} to keep your feature add-on. Your listing is not affected.`}
                            </p>
                        </div>
                        <Button onClick={handleUpdatePaymentMethod} disabled={actionProcessing}>Update payment method</Button>
                    </div>
                )}

                {onHoldPlans.length > 0 && (
                    <div role="alert" className="bg-destructive/10 border border-destructive/30 p-4 sm:p-6 rounded-xl flex flex-col sm:flex-row sm:items-center gap-4">
                        <AlertTriangle className="w-8 h-8 text-destructive shrink-0" />
                        <div className="flex-1">
                            <h3 className="text-xl font-bold text-destructive">Account on hold</h3>
                            <p className="text-foreground/80 mt-1">
                                {onHoldPlans.length === 1 ? "Your listing is" : `${onHoldPlans.length} listings are`} hidden because a payment was not received. Reactivate to start a new billing period today. The missed payment is not charged.
                            </p>
                        </div>
                        {onHoldPlans.length === 1 && (
                            <Button onClick={() => handleReactivatePlan(onHoldPlans[0])} disabled={actionProcessing}>Reactivate</Button>
                        )}
                    </div>
                )}

                {billingNotice && (
                    <p
                        role="status"
                        className={`rounded-xl border p-4 text-sm ${
                            billingNotice.tone === "error"
                                ? "border-destructive/30 bg-destructive/10 text-destructive"
                                : "border-primary/30 bg-primary/10 text-foreground"
                        }`}
                    >
                        {billingNotice.text}
                    </p>
                )}

                {isApproved && (
                    <div className="bg-primary/10 border border-primary/30 p-6 rounded-xl flex items-center gap-4 relative overflow-hidden">
                        <CheckCircle2 className="w-8 h-8 text-primary shrink-0 relative z-10" />
                        <div className="relative z-10">
                            <h3 className="text-xl font-bold text-primary">Profile Active</h3>
                        </div>
                    </div>
                )}

                {/* Plan & Business Info */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-8 mt-6">
                    {/* Business Information */}
                    <Card className="bg-foreground/5 border-foreground/10 backdrop-blur-md shadow-xl">
                        <CardHeader className="pb-4 border-b border-foreground/10">
                            <CardTitle className="text-xl flex items-center gap-2"><Building className="w-5 h-5 text-primary" /> {partnerData.businessName || "Business Information"}</CardTitle>
                        </CardHeader>
                        <CardContent className="space-y-4 pt-6">
                            {livePlansSorted.length > 0 && (
                            <div className="grid grid-cols-1 gap-2 bg-muted/40 p-4 rounded-lg border border-foreground/10">
                                <div className="grid grid-cols-2 gap-6">
                                    <p className="text-xs font-semibold text-muted-foreground tracking-wider">Group</p>
                                    <p className="text-xs font-semibold text-muted-foreground tracking-wider">Plan</p>
                                </div>
                                {livePlansSorted.map((plan) => {
                                    const planConfig = dynamicPlanConfigs[plan.planId] || PLAN_CONFIGS[plan.planId];
                                    const groupLabel = formatPlanGroupLabel(inferPlanGroup(plan));
                                    const tierLabel = formatPlanTierLabel(plan, planConfig);
                                    return (
                                        <div key={plan.id} className="grid grid-cols-2 gap-6">
                                            <p className="text-foreground font-medium capitalize">{groupLabel || "N/A"}</p>
                                            <p className="text-foreground font-medium">{tierLabel || "N/A"}</p>
                                        </div>
                                    );
                                })}
                            </div>
                            )}
                            <div className="bg-muted/40 p-4 rounded-lg border border-foreground/10">
                                <p className="text-xs font-semibold text-muted-foreground tracking-wider flex items-center gap-1.5 flex-wrap">
                                    <FileText className="w-3.5 h-3.5 text-muted-foreground" /> Business Tax ID
                                    {partnerData.VAT_ABN_EIN_businessId ? (
                                        <span className="text-foreground font-medium tracking-normal ml-1">{partnerData.VAT_ABN_EIN_businessId}</span>
                                    ) : (
                                        <span className="font-normal text-muted-foreground">(to be added)</span>
                                    )}
                                </p>
                            </div>
                        </CardContent>
                    </Card>

                    {/* Contact Details */}
                    <Card className="bg-foreground/5 border-foreground/10 backdrop-blur-md shadow-xl">
                        <CardHeader className="pb-4 border-b border-foreground/10">
                            <CardTitle className="text-xl flex items-center gap-2"><Mail className="w-5 h-5 text-secondary" /> Contact Details</CardTitle>
                        </CardHeader>
                        <CardContent className="space-y-4 pt-6">
                            <div>
                                <p className="text-xs font-medium text-muted-foreground tracking-wider mb-1">Primary Representative</p>
                                <p className="text-base text-foreground font-normal">
                                    {partnerData.primaryName || `${partnerData.firstName || ""} ${partnerData.lastName || ""}`.trim() || partnerData.name || "N/A"}
                                </p>
                            </div>
                            <div className="space-y-4">
                                <div className="flex items-center gap-3">
                                    <div className="w-10 h-10 rounded-full bg-muted/40 border border-foreground/10 flex items-center justify-center"><Mail className="w-4 h-4 text-foreground" /></div>
                                    <div>
                                        <p className="text-xs font-medium text-muted-foreground tracking-wider">Email</p>
                                        <p className="text-foreground font-medium">
                                            {partnerData.primaryEmail || partnerData.email || partnerData.billingEmail || "N/A"}
                                        </p>
                                    </div>
                                </div>
                                <div className="flex items-center gap-3">
                                    <div className="w-10 h-10 rounded-full bg-muted/40 border border-foreground/10 flex items-center justify-center"><Phone className="w-4 h-4 text-foreground" /></div>
                                    <div>
                                        <p className="text-xs font-medium text-muted-foreground tracking-wider">Phone</p>
                                        <p className="text-foreground font-medium">
                                            {partnerData.phoneNumber || partnerData.businessPhoneNumber || partnerData.phone || "N/A"}
                                        </p>
                                    </div>
                                </div>
                            </div>
                        </CardContent>
                    </Card>
                </div>

                {/* Plans & Billing */}
                {(livePlans.length > 0 || expiredPlans.length > 0 || pendingPaymentListings.length > 0 || isApproved) && (
                    <div className="space-y-4">
                        {isApproved && (
                            <div className="flex justify-end">
                                {renderAddListingDropdown()}
                            </div>
                        )}
                        <Card className="bg-foreground/5 border-foreground/10 backdrop-blur-md shadow-xl">
                            <CardHeader className="pb-4 border-b border-foreground/10">
                                <div className="flex flex-wrap items-center justify-between gap-3">
                                    <CardTitle className="text-xl flex items-center gap-2">
                                        <CreditCard className="w-5 h-5 text-primary" /> Plans &amp; Billing
                                    </CardTitle>
                                    {partnerData.stripeCustomerId && (
                                        <Button variant="outline" size="sm" onClick={handleUpdatePaymentMethod} disabled={actionProcessing}>
                                            Update payment method
                                        </Button>
                                    )}
                                </div>
                            </CardHeader>
                            <CardContent className="pt-6 space-y-10">
                                {livePlansSorted.length > 0 && (
                                    <div className="space-y-3">
                                        <h3 className="text-sm font-bold tracking-wider text-muted-foreground">Active</h3>
                                        <div className="space-y-4">{livePlansSorted.map((plan) => renderPlanSubscriptionCard(plan, "active"))}</div>
                                </div>
                            )}
                            {expiredPlans.length > 0 && !partnerData.createdByAdmin && (
                                <div className="space-y-3">
                                    <h3 className="text-sm font-bold tracking-wider text-muted-foreground">Past Plans</h3>

                                    <div className="space-y-4">
                                        {expiredPlans.map((plan) => renderPlanSubscriptionCard(plan, "past"))}
                                    </div>
                                </div>
                            )}
                            {pendingPaymentListings.length > 0 && (
                                <div className="space-y-3 pt-2">
                                    <div className="flex items-center justify-between gap-3 flex-wrap">
                                        <h3 className="text-sm font-bold tracking-wider text-muted-foreground flex items-center gap-2">
                                            <Clock className="w-4 h-4 text-yellow-500" />
                                            Pending Payment ({pendingPaymentListings.length})
                                        </h3>
                                        <div className="flex items-center gap-2">
                                            {pendingPaymentListings.length > 3 && (
                                                <Button
                                                    variant="ghost"
                                                    size="sm"
                                                    className="text-xs h-7 px-2 text-muted-foreground hover:text-foreground"
                                                    onClick={() => setShowAllPending(prev => !prev)}
                                                >
                                                    {showAllPending ? "Show less" : `View all (${pendingPaymentListings.length})`}
                                                </Button>
                                            )}
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                className="text-xs h-7 px-2 text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                                                onClick={() => handleClearAllPendingListings(pendingPaymentListings)}
                                                disabled={actionProcessing}
                                            >
                                                <Trash2 className="w-3.5 h-3.5 mr-1" /> Discard all drafts
                                            </Button>
                                        </div>
                                    </div>
                                    <div className="space-y-3">
                                        {visiblePendingPaymentListings.map((offering) => {
                                            const listingGroup = inferListingGroup(offering);
                                            const listingName = getListingDisplayName(offering);
                                            const groupLabel = formatPlanGroupLabel(listingGroup);
                                            const tierLabel = formatPlanTierLabel(offering, dynamicPlanConfigs[offering.selectedPlan || offering.planId] || PLAN_CONFIGS[offering.selectedPlan || offering.planId]);
                                            const isGroupAlreadyActive =
                                                (listingGroup === "business_offerings" && businessOfferingLock.blocked) ||
                                                (listingGroup === "consulting" && consultingLock.blocked);

                                            return (
                                                <div key={offering.id} className="rounded-xl border border-yellow-500/20 bg-yellow-500/5 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                                                    <div>
                                                        <div className="flex items-center gap-2 flex-wrap">
                                                            <p className="font-semibold text-foreground">{listingName || groupLabel}</p>
                                                            {isGroupAlreadyActive && (
                                                                <Badge variant="outline" className="border-foreground/20 text-[10px] text-muted-foreground">
                                                                    Active plan exists
                                                                </Badge>
                                                            )}
                                                        </div>
                                                        <p className="text-sm text-muted-foreground mt-0.5">{[groupLabel, tierLabel].filter(Boolean).join(" · ")}</p>
                                                    </div>
                                                    <div className="flex items-center gap-2 shrink-0">
                                                        <Button
                                                            variant="ghost"
                                                            size="sm"
                                                            className="h-8 px-2.5 text-xs text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                                                            onClick={() => handleDeletePendingListing(offering)}
                                                            disabled={actionProcessing}
                                                            title="Discard unneeded draft"
                                                        >
                                                            <Trash2 className="w-3.5 h-3.5 mr-1" /> Discard
                                                        </Button>
                                                        {!isGroupAlreadyActive && (
                                                            <Button
                                                                size="sm"
                                                                className="h-8 px-3 text-xs bg-primary text-primary-foreground hover:bg-primary/90 shadow-sm"
                                                                onClick={() => handleResumePendingPayment(offering)}
                                                                disabled={actionProcessing}
                                                            >
                                                                Complete payment
                                                            </Button>
                                                        )}
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                    {hiddenPendingPaymentCount > 0 && !showAllPending && (
                                        <button
                                            type="button"
                                            onClick={() => setShowAllPending(true)}
                                            className="text-xs text-muted-foreground hover:text-foreground underline block cursor-pointer"
                                        >
                                            + {hiddenPendingPaymentCount} more pending {hiddenPendingPaymentCount === 1 ? "draft" : "drafts"} (click to show all)
                                        </button>
                                    )}
                                </div>
                            )}
                        </CardContent>
                    </Card>
                    </div>
                )}
            </div>
        );
    }

    // ─── PROFILE TAB ───
    function renderProfile() {
        const isPartnerProfileValid = Boolean(
            profileForm.firstName?.trim() &&
            profileForm.lastName?.trim() &&
            profileForm.email?.trim() &&
            profileForm.phone?.trim() &&
            profileForm.companyName?.trim() &&
            profileForm.companyWebsite?.trim() &&
            profileForm.businessPhone?.trim() &&
            profileForm.companyProfile?.trim() &&
            profileForm.businessCountry?.trim() &&
            profileForm.businessAddress?.trim() &&
            isValidBusinessAddress(profileForm.businessAddress) &&
            ((profileForm.email || "").trim() === (auth.currentUser?.email || "") || profileEmailReauthPassword.trim())
        );

        return (
            <div className="max-w-5xl space-y-8">
                <div className="flex items-center justify-between">
                    <div>
                        <h1 className="text-2xl font-bold tracking-tight text-foreground">Partner Information</h1>
                        {!isPartnerProfileValid && (
                            <p className="text-xs text-amber-600 dark:text-amber-400 font-medium mt-1">
                                All required fields marked with * must be filled out before saving changes.
                            </p>
                        )}
                    </div>
                    <Button 
                        onClick={handleProfileSave} 
                        disabled={profileSaving || !isPartnerProfileValid} 
                        className="bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                        <Save className="w-4 h-4 mr-2" />{profileSaving ? "Saving..." : "Save Changes"}
                    </Button>
                </div>
                {profileMsg && (
                    <div className={`p-3 rounded-lg text-sm font-medium ${/success|updated|replaced/i.test(profileMsg) && !/could not|incorrect|failed|already in use|valid email|logout|password/i.test(profileMsg) ? "bg-green-500/10 border border-green-500/30 text-green-700" : "bg-destructive/10 border border-destructive/30 text-destructive"}`}>{profileMsg}</div>
                )}

                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                    <div className="space-y-2">
                        <Label className="text-foreground/80">First Name <span className="text-blue-500">*</span></Label>
                        <Input value={profileForm.firstName} onChange={e => setProfileForm({ ...profileForm, firstName: e.target.value })} className="bg-foreground/5 border-foreground/10 h-11" />
                    </div>
                    <div className="space-y-2">
                        <Label className="text-foreground/80">Last Name <span className="text-blue-500">*</span></Label>
                        <Input value={profileForm.lastName} onChange={e => setProfileForm({ ...profileForm, lastName: e.target.value })} className="bg-foreground/5 border-foreground/10 h-11" />
                    </div>
                    <div className="space-y-2 md:col-span-2">
                        <Label className="text-foreground/80">Email <span className="text-blue-500">*</span></Label>
                        <Input type="email" value={profileForm.email} onChange={e => setProfileForm({ ...profileForm, email: e.target.value })} className="bg-foreground/5 border-foreground/10 h-11" />
                        {(profileForm.email || "").trim() !== (auth.currentUser?.email || "") && (
                            <div className="mt-3 space-y-2 rounded-lg border border-foreground/10 bg-muted/30 p-3">
                                <Label className="text-foreground/80 text-sm">Current Password (Required to Change Email)</Label>
                                <div className="relative">
                                    <Input
                                        type={showReauthPw ? "text" : "password"}
                                        autoComplete="current-password"
                                        value={profileEmailReauthPassword}
                                        onChange={(e) => setProfileEmailReauthPassword(e.target.value)}
                                        className="bg-foreground/5 border-foreground/10 h-11 pr-10"
                                        placeholder="Enter your login password"
                                    />
                                    <button
                                        type="button"
                                        onClick={() => setShowReauthPw(!showReauthPw)}
                                        className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                                        aria-label={showReauthPw ? "Hide password" : "Show password"}
                                    >
                                        {showReauthPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                                    </button>
                                </div>
                            </div>
                        )}
                    </div>
                    <div className="space-y-2 md:col-span-2">
                        <Label className="text-foreground/80">Phone <span className="text-blue-500">*</span></Label>
                        <PhoneInput defaultCountry="US" value={toPhoneInputValue(profileForm.phone) || undefined} onChange={(value) => setProfileForm((prev: any) => ({ ...prev, phone: value || '' }))} className="flex h-11 w-full rounded-md border border-foreground/10 bg-foreground/5 px-3 py-2 text-sm text-foreground" />
                        <p className="text-xs text-muted-foreground mt-1">Choose a country before adding your phone number</p>
                    </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-2 border-t border-foreground/10">
                    <div className="space-y-2">
                        <Label className="text-foreground/80">Alternate Contact First & Last Name</Label>
                        <Input value={profileForm.altName} onChange={e => setProfileForm({ ...profileForm, altName: e.target.value })} className="bg-foreground/5 border-foreground/10 h-11" placeholder="Optional backup contact" />
                    </div>
                    <div className="space-y-2">
                        <Label className="text-foreground/80">Alternate Email Address</Label>
                        <Input value={profileForm.altEmail} onChange={e => setProfileForm({ ...profileForm, altEmail: e.target.value })} className="bg-foreground/5 border-foreground/10 h-11" placeholder="Optional backup email" />
                    </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-2 border-t border-foreground/10">
                    <div className="space-y-2">
                        <Label className="text-foreground/80">Company Name <span className="text-blue-500">*</span></Label>
                        <Input value={profileForm.companyName} onChange={e => setProfileForm({ ...profileForm, companyName: e.target.value })} className="bg-foreground/5 border-foreground/10 h-11" />
                        <p className="text-xs text-muted-foreground mt-1">Original capitalization preserved.</p>
                    </div>
                    <div className="space-y-2">
                        <Label className="text-foreground/80">Company Website <span className="text-blue-500">*</span></Label>
                        <Input value={profileForm.companyWebsite} onChange={e => setProfileForm({ ...profileForm, companyWebsite: e.target.value })} className="bg-foreground/5 border-foreground/10 h-11" placeholder="https://" />
                    </div>
                    <div className="space-y-2">
                        <Label className="text-foreground/80">Business Phone <span className="text-blue-500">*</span></Label>
                        <PhoneInput defaultCountry="US" value={toPhoneInputValue(profileForm.businessPhone) || undefined} onChange={(value) => setProfileForm((prev: any) => ({ ...prev, businessPhone: value || '' }))} className="flex h-11 w-full rounded-md border border-foreground/10 bg-foreground/5 px-3 py-2 text-sm text-foreground" />
                        <p className="text-xs text-muted-foreground mt-1">Choose a country before adding your phone number</p>
                    </div>
                    <div className="space-y-2">
                        <Label className="text-foreground/80">LinkedIn Profile</Label>
                        <Input value={profileForm.linkedin} onChange={e => setProfileForm({ ...profileForm, linkedin: e.target.value })} className="bg-foreground/5 border-foreground/10 h-11" placeholder="https://linkedin.com/company/..." />
                    </div>
                    <div className="space-y-2">
                        <Label className="text-foreground/80">Billing / Finance Email Address</Label>
                        <Input type="email" value={profileForm.billingEmail} onChange={e => setProfileForm({ ...profileForm, billingEmail: e.target.value })} className="bg-foreground/5 border-foreground/10 h-11" />
                    </div>
                    <div className="space-y-2">
                        <Label className="text-foreground/80">VAT / ABN / EIN / Business ID</Label>
                        <Input value={profileForm.businessId} onChange={e => setProfileForm({ ...profileForm, businessId: e.target.value })} className="bg-foreground/5 border-foreground/10 h-11" placeholder="Recommended for invoicing and taxes" />
                    </div>
                </div>

                <div className="pt-2 border-t border-foreground/10">
                    <Label className="text-foreground/80 mb-3 block">Logo</Label>
                    <div className="flex items-center gap-4">
                        <div className="relative h-16 w-16 flex-shrink-0 bg-foreground/5 rounded-lg border border-dashed border-foreground/20 flex items-center justify-center text-muted-foreground overflow-hidden">
                            {companyLogoPreview || profileForm.companyLogoUrl ? (
                                <>
                                    <img src={companyLogoPreview || profileForm.companyLogoUrl} alt="Logo" className="w-full h-full object-cover" />
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setCompanyLogoFile(null);
                                            setCompanyLogoPreview("");
                                            setProfileForm((prev: any) => ({ ...prev, companyLogoUrl: "" }));
                                            if (logoInputRef.current) logoInputRef.current.value = "";
                                        }}
                                        className="absolute -top-1 -right-1 bg-destructive text-destructive-foreground rounded-full p-0.5 shadow hover:bg-destructive/90"
                                        title="Remove logo"
                                    >
                                        <X className="w-3 h-3" />
                                    </button>
                                </>
                            ) : (
                                <UploadCloud className="h-5 w-5" />
                            )}
                        </div>
                        <div className="flex-1">
                            <div className="flex items-center gap-2">
                                <Input 
                                    ref={logoInputRef}
                                    type="file" 
                                    className="bg-foreground/5 border-foreground/10 text-sm h-10 pt-2 cursor-pointer" 
                                    accept="image/jpeg, image/png, image/jpg, image/webp" 
                                    onChange={(e) => {
                                        const file = e.target.files?.[0];
                                        if (file) {
                                            const err = validateCompanyLogo(file);
                                            if (err) {
                                                setCompanyLogoError(err);
                                                e.target.value = '';
                                                return;
                                            }
                                            setCompanyLogoFile(file);
                                            setCompanyLogoPreview(URL.createObjectURL(file));
                                            setCompanyLogoError("");
                                        } else {
                                            setCompanyLogoFile(null);
                                            setCompanyLogoPreview("");
                                        }
                                    }}
                                />
                                {(companyLogoFile || companyLogoPreview || profileForm.companyLogoUrl) && (
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        onClick={() => {
                                            setCompanyLogoFile(null);
                                            setCompanyLogoPreview("");
                                            setProfileForm((prev: any) => ({ ...prev, companyLogoUrl: "" }));
                                            if (logoInputRef.current) logoInputRef.current.value = "";
                                        }}
                                        className="h-10 px-2.5 text-muted-foreground hover:text-destructive shrink-0"
                                        title="Remove logo"
                                    >
                                        <X className="w-4 h-4 mr-1" /> Remove
                                    </Button>
                                )}
                            </div>
                            <p className="text-xs text-muted-foreground mt-1.5">Formats: JPG, JPEG, PNG, WebP | Max size: 1MB (Auto-optimized)</p>
                            {companyLogoError && <p className="text-xs text-red-500 mt-1">{companyLogoError}</p>}
                        </div>
                    </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-2 border-t border-foreground/10">
                    <div className="space-y-2">
                        <Label className="text-foreground/80">Company Profile <span className="text-blue-500">*</span></Label>
                        <Textarea
                            value={profileForm.companyProfile}
                            onChange={e => setProfileForm({ ...profileForm, companyProfile: e.target.value.slice(0, COMPANY_PROFILE_MAX_LENGTH) })}
                            className={`h-40 bg-foreground/5 resize-none text-sm border-foreground/10`}
                            placeholder="Briefly describe your company's mission and offerings..."
                        />
                        <p className={`text-xs text-right text-muted-foreground`}>{(profileForm.companyProfile || "").length}/{COMPANY_PROFILE_MAX_LENGTH}</p>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                        <div className="space-y-2">
                            <Label className="text-foreground/80">Business Headquarters (Country) <span className="text-blue-500">*</span></Label>
                            <Select value={profileForm.businessCountry} onValueChange={(val) => setProfileForm({ ...profileForm, businessCountry: val })}>
                                <SelectTrigger className="w-full bg-foreground/5 border-foreground/10 h-10 text-sm">
                                    <SelectValue placeholder="Select country" />
                                </SelectTrigger>
                                <SelectContent className="max-h-60">
                                    {SERVICE_COUNTRIES.map(country => (
                                        <SelectItem key={country} value={country}>{country}</SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>
                        <div className="space-y-2">
                            <Label className="text-foreground/80">Full Business Address <span className="text-blue-500">*</span></Label>
                            <Textarea
                                value={profileForm.businessAddress}
                                onChange={e => setProfileForm({ ...profileForm, businessAddress: e.target.value })}
                                className="h-[104px] bg-foreground/5 border-foreground/10 resize-none text-sm font-normal"
                                placeholder={"123 Science Way\nSuite 100\nSan Francisco, CA 94107"}
                            />
                        </div>
                    </div>
                </div>
            </div>
        );
    }

    // ─── CHANGE PASSWORD TAB ───
    function renderChangePassword() {
        const newPwChecks = getPasswordPolicyChecks(passwordForm.newPassword);
        return (
            <div className="max-w-lg space-y-8">
                <h1 className="text-2xl font-bold tracking-tight text-foreground">Change Password</h1>
                <p className="text-muted-foreground text-sm">Update your password to keep your account secure.</p>
                {passwordMsg.text && (
                    <div className={`p-3 rounded-lg text-sm font-medium ${passwordMsg.type === "success" ? "bg-green-500/10 border border-green-500/30 text-green-700" : "bg-destructive/10 border border-destructive/30 text-destructive"}`}>{passwordMsg.text}</div>
                )}
                <div className="space-y-5">
                    <div className="space-y-2">
                        <Label className="text-foreground/80">Current Password</Label>
                        <div className="relative">
                            <Input type={showCurrentPw ? "text" : "password"} value={passwordForm.currentPassword} onChange={e => setPasswordForm({ ...passwordForm, currentPassword: e.target.value })} className="bg-foreground/5 border-foreground/10 h-11 pr-10" />
                            <button type="button" onClick={() => setShowCurrentPw(!showCurrentPw)} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground">{showCurrentPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}</button>
                        </div>
                    </div>
                    <div className="space-y-2">
                        <Label className="text-foreground/80">New Password</Label>
                        <div className="relative">
                            <Input type={showNewPw ? "text" : "password"} value={passwordForm.newPassword} onChange={e => setPasswordForm({ ...passwordForm, newPassword: e.target.value })} className="bg-foreground/5 border-foreground/10 h-11 pr-10" />
                            <button type="button" onClick={() => setShowNewPw(!showNewPw)} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground">{showNewPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}</button>
                        </div>
                        <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
                            <li className={newPwChecks.minLength ? "text-green-500" : ""}>At least 8 characters</li>
                            <li className={newPwChecks.uppercase ? "text-green-500" : ""}>At least 1 uppercase letter</li>
                            <li className={newPwChecks.lowercase ? "text-green-500" : ""}>At least 1 lowercase letter</li>
                            <li className={newPwChecks.special ? "text-green-500" : ""}>At least 1 special character</li>
                        </ul>
                    </div>
                    <div className="space-y-2">
                        <Label className="text-foreground/80">Confirm New Password</Label>
                        <div className="relative">
                            <Input type={showConfirmPw ? "text" : "password"} value={passwordForm.confirmPassword} onChange={e => setPasswordForm({ ...passwordForm, confirmPassword: e.target.value })} className="bg-foreground/5 border-foreground/10 h-11 pr-10" />
                            <button type="button" onClick={() => setShowConfirmPw(!showConfirmPw)} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground">{showConfirmPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}</button>
                        </div>
                    </div>
                    <Button onClick={handlePasswordChange} disabled={passwordSaving || !passwordForm.currentPassword || !passwordForm.newPassword || !passwordForm.confirmPassword} className="w-full h-11 mt-2">
                        <KeyRound className="w-4 h-4 mr-2" />{passwordSaving ? "Updating..." : "Update Password"}
                    </Button>
                </div>
            </div>
        );
    }

    // ─── TRANSACTIONS TAB ───
    function renderTransactions(txns: PartnerTransactionRow[]) {
        const detail = transactionDetailRow;
        const statusBadgeClass =
            detail?.statusRaw === "succeeded"
                ? "bg-green-500/10 text-green-700 border-green-500/30"
                : "bg-foreground/10 text-foreground border-foreground/20";

        const filteredTxns = txns.filter(t => {
            const q = txnSearch.trim().toLowerCase();
            const linkedListing = t.listingId
                ? offerings.find((o) => o.id === t.listingId)
                : t.stripeSubscriptionId
                    ? offerings.find(
                        (o) =>
                            o.stripeSubscriptionId === t.stripeSubscriptionId ||
                            o.featureSpotlightStripeSubscriptionId === t.stripeSubscriptionId
                    )
                    : undefined;
            const listingTitle = linkedListing
                ? String(linkedListing.eventName || linkedListing.jobTitle || linkedListing.title || linkedListing.businessName || "").toLowerCase()
                : "";
            const matchesSearch = !q ||
                t.description.toLowerCase().includes(q) ||
                (t.planDisplay || "").toLowerCase().includes(q) ||
                (t.group || "").toLowerCase().includes(q) ||
                t.typeLabel.toLowerCase().includes(q) ||
                (t.targetTitle || "").toLowerCase().includes(q) ||
                (t.upgradeFor || "").toLowerCase().includes(q) ||
                listingTitle.includes(q);
            
            let matchesMonth = true;
            if (txnMonth !== "all") {
                const [year, month] = txnMonth.split("-");
                if (t.createdAtIso) {
                    const d = new Date(t.createdAtIso);
                    matchesMonth = d.getFullYear() === parseInt(year) && (d.getMonth() + 1) === parseInt(month);
                } else {
                    matchesMonth = false;
                }
            }
            return matchesSearch && matchesMonth;
        });

        const monthOptions = Array.from(new Set(txns.map(t => {
            if (!t.createdAtIso) return "";
            const d = new Date(t.createdAtIso);
            return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
        }))).filter(Boolean).sort().reverse();

        return (
            <div className="max-w-6xl space-y-6 pr-2">
                <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                    <div>
                        <h1 className="text-2xl font-bold tracking-tight text-foreground">Transactions</h1>
                    </div>
                    <div className="flex items-center gap-2">
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <Button variant="outline" size="sm" className="border-foreground/20 shrink-0" disabled={txns.length === 0}>
                                    <Download className="w-4 h-4 mr-2" />
                                    Export
                                </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-52">
                                <DropdownMenuItem onClick={() => handleExportTransactions("csv")}>
                                    <FileText className="w-4 h-4 mr-2" />
                                    Download as CSV
                                </DropdownMenuItem>
                                <DropdownMenuItem onClick={() => handleExportTransactions("xlsx")}>
                                    <FileSpreadsheet className="w-4 h-4 mr-2" />
                                    Download as Excel
                                </DropdownMenuItem>
                                <DropdownMenuItem onClick={() => handleExportTransactions("pdf")}>
                                    <FileText className="w-4 h-4 mr-2" />
                                    Download as PDF
                                </DropdownMenuItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                    </div>
                </div>

                {txns.length > 0 && (
                    <div className="flex flex-col sm:flex-row gap-4 items-center bg-foreground/[0.02] p-3 rounded-lg border border-foreground/10">
                        <div className="relative w-full sm:w-72 shrink-0">
                            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                            <Input
                                placeholder="Search transactions..."
                                value={txnSearch}
                                onChange={(e) => setTxnSearch(e.target.value)}
                                className="pl-9 bg-background"
                            />
                        </div>
                        <Select value={txnMonth} onValueChange={setTxnMonth}>
                            <SelectTrigger className="w-full sm:w-48 bg-background">
                                <SelectValue placeholder="All time" />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value="all">All time</SelectItem>
                                {monthOptions.map(m => {
                                    const [y, mo] = m.split("-");
                                    const date = new Date(parseInt(y), parseInt(mo) - 1);
                                    return (
                                        <SelectItem key={m} value={m}>
                                            {date.toLocaleString('default', { month: 'short', year: 'numeric' })}
                                        </SelectItem>
                                    );
                                })}
                            </SelectContent>
                        </Select>
                    </div>
                )}

                {txns.length === 0 ? (
                    <div className="bg-foreground/5 border border-foreground/10 p-12 rounded-xl text-center">
                        <Receipt className="w-10 h-10 text-muted-foreground mx-auto mb-4" />
                        <p className="text-muted-foreground">No transactions yet.</p>
                    </div>
                ) : (
                    <div className="rounded-lg border border-foreground/15 bg-foreground/[0.02] overflow-hidden shadow-sm">
                        <div className="overflow-x-auto">
                            <table className="w-full text-sm border-collapse min-w-[780px]">
                                <thead>
                                    <tr className="bg-muted/60 border-b border-foreground/15">
                                        <th className="text-left font-semibold text-foreground/80 tracking-wide text-xs px-3 py-2.5 border-r border-foreground/10 whitespace-nowrap">
                                            Date
                                        </th>
                                        <th className="text-left font-semibold text-foreground/80 tracking-wide text-xs px-3 py-2.5 border-r border-foreground/10 whitespace-nowrap">
                                            Type
                                        </th>
                                        <th className="text-left font-semibold text-foreground/80 tracking-wide text-xs px-3 py-2.5 border-r border-foreground/10 whitespace-nowrap">
                                            Group
                                        </th>
                                        <th className="text-left font-semibold text-foreground/80 tracking-wide text-xs px-3 py-2.5 border-r border-foreground/10">
                                            Plan
                                        </th>
                                        <th className="text-left font-semibold text-foreground/80 tracking-wide text-xs px-3 py-2.5 border-r border-foreground/10 whitespace-nowrap">
                                            Event
                                        </th>
                                        <th className="text-right font-semibold text-foreground/80 tracking-wide text-xs px-3 py-2.5 border-r border-foreground/10 whitespace-nowrap">
                                            Amount
                                        </th>
                                        <th className="text-left font-semibold text-foreground/80 tracking-wide text-xs px-3 py-2.5 border-r border-foreground/10 whitespace-nowrap">
                                            Status
                                        </th>
                                        <th className="text-center font-semibold text-foreground/80 tracking-wide text-xs px-3 py-2.5 whitespace-nowrap w-[150px]">
                                            Details
                                        </th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {filteredTxns.length === 0 ? (
                                        <tr>
                                            <td colSpan={8} className="text-center py-8 text-muted-foreground">
                                                No transactions found matching your filters.
                                            </td>
                                        </tr>
                                    ) : (
                                        filteredTxns.map((txn, idx) => (
                                            <tr
                                                key={txn.id}
                                                className={`border-b border-foreground/10 hover:bg-muted/40 transition-colors ${idx % 2 === 1 ? "bg-foreground/[0.02]" : ""}`}
                                            >
                                                <td className="px-3 py-2 border-r border-foreground/10 text-foreground/90 whitespace-nowrap align-top">
                                                    {txn.dateDisplay}
                                                </td>
                                                <td className="px-3 py-2 border-r border-foreground/10 text-foreground/90 whitespace-nowrap align-top">
                                                    {txn.typeLabel}
                                                </td>
                                                <td className="px-3 py-2 border-r border-foreground/10 text-muted-foreground capitalize align-top whitespace-nowrap">
                                                    {txn.group || "—"}
                                                </td>
                                                <td className="px-3 py-2 border-r border-foreground/10 text-foreground font-medium align-top max-w-[200px]">
                                                    <span className="line-clamp-2" title={txn.planDisplay || txn.description}>
                                                        {txn.planDisplay || txn.description}
                                                    </span>
                                                </td>
                                                <td className="px-3 py-2 border-r border-foreground/10 text-foreground/90 align-top whitespace-nowrap">
                                                    <span className={txn.eventDisplay?.toLowerCase().includes("upgrade") ? "text-primary font-medium" : ""}>
                                                        {txn.eventDisplay || "Initial"}
                                                    </span>
                                                </td>
                                                <td className="px-3 py-2 border-r border-foreground/10 text-right font-semibold tabular-nums text-foreground align-top whitespace-nowrap">
                                                    {txn.amountDisplay}
                                                </td>
                                                <td className="px-3 py-2 border-r border-foreground/10 align-top whitespace-nowrap text-foreground/90 font-medium">
                                                    {txn.statusLabel}
                                                </td>
                                                <td className="px-2 py-1.5 text-center align-top whitespace-nowrap">
                                                    <div className="flex items-center justify-center gap-1">
                                                        <Button
                                                            type="button"
                                                            variant="ghost"
                                                            size="sm"
                                                            className="h-8 px-2 text-primary hover:text-primary hover:bg-primary/10"
                                                            onClick={() => setTransactionDetailRow(txn)}
                                                            title="View Details"
                                                        >
                                                            <Info className="w-4 h-4 mr-1" />
                                                            View
                                                        </Button>
                                                        <Button
                                                            type="button"
                                                            variant="ghost"
                                                            size="sm"
                                                            className="h-8 px-2 text-foreground/80 hover:text-foreground hover:bg-foreground/10"
                                                            onClick={() =>
                                                                downloadSingleTransactionInvoicePdf(txn, {
                                                                    companyName: profileForm?.companyName || partnerData?.businessName || txn.businessName || "",
                                                                    email: partnerData?.email || auth.currentUser?.email || txn.customerEmail || "",
                                                                    businessId: profileForm?.businessId || partnerData?.VAT_ABN_EIN_businessId || txn.taxId || "",
                                                                    VAT_ABN_EIN_businessId: partnerData?.VAT_ABN_EIN_businessId || profileForm?.businessId || txn.taxId || "",
                                                                })
                                                            }
                                                            title="Download Invoice PDF"
                                                        >
                                                            <Download className="w-3.5 h-3.5 mr-1" />
                                                            Invoice
                                                        </Button>
                                                    </div>
                                                </td>
                                            </tr>
                                        ))
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </div>
                )}

                {detail && (
                    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm">
                        <div
                            role="dialog"
                            aria-modal="true"
                            aria-labelledby="txn-detail-title"
                            className="bg-background rounded-xl border border-foreground/15 shadow-2xl w-full max-w-lg max-h-[90vh] overflow-y-auto"
                        >
                            <div className="px-5 py-4 border-b border-foreground/10 flex items-start justify-between gap-3 sticky top-0 bg-background z-10">
                                <div>
                                    <h2 id="txn-detail-title" className="text-lg font-bold text-foreground flex items-center gap-2">
                                        <CreditCard className="w-5 h-5 text-primary shrink-0" />
                                        Invoice & Transaction Details
                                    </h2>
                                    <p className="text-xs text-muted-foreground mt-1">{detail.dateDisplay} · {detail.paymentMethod}</p>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => setTransactionDetailRow(null)}
                                    className="text-muted-foreground hover:text-foreground p-1 rounded-md shrink-0"
                                    aria-label="Close"
                                >
                                    <X className="w-5 h-5" />
                                </button>
                            </div>
                            <div className="px-5 py-4 space-y-4 text-sm">
                                <div className="flex flex-wrap items-center gap-2">
                                    <Badge variant="secondary" className="font-medium">{detail.typeLabel}</Badge>
                                    <Badge className={statusBadgeClass}>{detail.statusLabel}</Badge>
                                    <span className="text-lg font-bold text-foreground tabular-nums">{detail.amountDisplay}</span>
                                    <span className="text-muted-foreground">{detail.currency}</span>
                                </div>
                                <dl className="space-y-3 border-t border-foreground/10 pt-4">
                                    <div>
                                        <dt className="text-xs font-semibold tracking-wide text-muted-foreground">Business Name</dt>
                                        <dd className="text-foreground mt-0.5 font-medium">{detail.businessName || partnerData?.businessName || profileForm?.companyName || "—"}</dd>
                                    </div>
                                    <div>
                                        <dt className="text-xs font-semibold tracking-wide text-muted-foreground">Group</dt>
                                        <dd className="text-foreground mt-0.5 capitalize">{detail.group || "—"}</dd>
                                    </div>
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                        <div>
                                            <dt className="text-xs font-semibold tracking-wide text-muted-foreground">Plan</dt>
                                            <dd className="text-foreground mt-0.5 font-medium">{detail.planDisplay || detail.description || "—"}</dd>
                                        </div>
                                        <div>
                                            <dt className="text-xs font-semibold tracking-wide text-muted-foreground">Event</dt>
                                            <dd className="text-foreground mt-0.5 font-medium">{detail.eventDisplay || "Initial"}</dd>
                                        </div>
                                    </div>
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                        <div>
                                            <dt className="text-xs font-semibold tracking-wide text-muted-foreground">Invoice Number</dt>
                                            <dd className="text-foreground mt-0.5 font-mono text-xs break-all">
                                                {detail.invoiceId || (detail.sessionId ? `INV-${detail.sessionId.slice(-8).toUpperCase()}` : `INV-${detail.id.slice(0, 8).toUpperCase()}`)}
                                            </dd>
                                        </div>
                                        <div>
                                            <dt className="text-xs font-semibold tracking-wide text-muted-foreground">Invoice Date</dt>
                                            <dd className="text-foreground mt-0.5 text-xs">{detail.dateDisplay}</dd>
                                        </div>
                                    </div>
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                        <div>
                                            <dt className="text-xs font-semibold tracking-wide text-muted-foreground">Customer Email</dt>
                                            <dd className="text-foreground mt-0.5 break-all text-xs">{detail.customerEmail || partnerData?.email || auth.currentUser?.email || "—"}</dd>
                                        </div>
                                        <div>
                                            <dt className="text-xs font-semibold tracking-wide text-muted-foreground">VAT / Business / Tax ID</dt>
                                            <dd className="text-foreground mt-0.5 text-xs font-mono">{detail.taxId || partnerData?.VAT_ABN_EIN_businessId || profileForm?.businessId || "—"}</dd>
                                        </div>
                                    </div>
                                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-muted/40 p-3 rounded-lg border border-foreground/10">
                                        <div>
                                            <dt className="text-xs font-medium text-muted-foreground">Subtotal</dt>
                                            <dd className="text-foreground font-semibold mt-0.5">{detail.subtotalDisplay} {detail.currency}</dd>
                                        </div>
                                        <div>
                                            <dt className="text-xs font-medium text-muted-foreground">Taxes (if appl.)</dt>
                                            <dd className="text-foreground font-semibold mt-0.5">{detail.taxAmountDisplay} {detail.currency}</dd>
                                        </div>
                                        <div>
                                            <dt className="text-xs font-medium text-muted-foreground">Total</dt>
                                            <dd className="text-foreground font-bold mt-0.5 text-primary">{detail.amountDisplay} {detail.currency}</dd>
                                        </div>
                                    </div>
                                    <div>
                                        <dt className="text-xs font-semibold tracking-wide text-muted-foreground">Payment Method</dt>
                                        <dd className="text-foreground mt-0.5 text-xs">{detail.paymentMethod}</dd>
                                    </div>
                                    {detail.planId && (
                                        <div>
                                            <dt className="text-xs font-semibold tracking-wide text-muted-foreground">Plan ID</dt>
                                            <dd className="text-foreground mt-0.5 font-mono text-xs break-all">{detail.planId}</dd>
                                        </div>
                                    )}
                                    {detail.featureId && (
                                        <div>
                                            <dt className="text-xs font-semibold tracking-wide text-muted-foreground">Feature ID</dt>
                                            <dd className="text-foreground mt-0.5 font-mono text-xs break-all">{detail.featureId}</dd>
                                        </div>
                                    )}
                                    {(detail.listingId || detail.collectionName) && (
                                        <div>
                                            <dt className="text-xs font-semibold tracking-wide text-muted-foreground">Listing Reference</dt>
                                            <dd className="text-foreground mt-0.5 font-mono text-xs break-all">
                                                {detail.collectionName && <span>{detail.collectionName}</span>}
                                                {detail.collectionName && detail.listingId && " / "}
                                                {detail.listingId && <span>{detail.listingId}</span>}
                                                {!detail.listingId && !detail.collectionName && "—"}
                                            </dd>
                                        </div>
                                    )}
                                    {detail.sessionId && (
                                        <div>
                                            <dt className="text-xs font-semibold tracking-wide text-muted-foreground">Stripe Session ID</dt>
                                            <dd className="text-foreground mt-0.5 font-mono text-xs break-all">{detail.sessionId}</dd>
                                        </div>
                                    )}

                                </dl>
                            </div>
                            <div className="px-5 py-3 border-t border-foreground/10 flex items-center justify-between bg-muted/30">
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    onClick={() =>
                                        downloadSingleTransactionInvoicePdf(detail, {
                                            companyName: profileForm?.companyName || partnerData?.businessName || detail.businessName || "",
                                            email: partnerData?.email || auth.currentUser?.email || detail.customerEmail || "",
                                            businessId: profileForm?.businessId || partnerData?.VAT_ABN_EIN_businessId || detail.taxId || "",
                                            VAT_ABN_EIN_businessId: partnerData?.VAT_ABN_EIN_businessId || profileForm?.businessId || detail.taxId || "",
                                        })
                                    }
                                    className="border-foreground/20 text-foreground/80 hover:text-foreground"
                                >
                                    <Download className="w-4 h-4 mr-2" />
                                    Download Invoice (PDF)
                                </Button>
                                <Button type="button" variant="secondary" onClick={() => setTransactionDetailRow(null)}>
                                    Close
                                </Button>
                            </div>
                        </div>
                    </div>
                )}
            </div>
        );
    }
}

// ─── CONSTANTS FOR EDIT MODAL ───
const BSL_LEVELS = ["1", "2", "3", "4"];
const CERTIFICATIONS = ["CE", "GMP", "ISO 9001", "ISO 13485", "Others"];
const OTHER_CERT_OPTION = "Others";



const getSubLabel = (entry: SubcategoryEntry): string =>
    typeof entry === "string" ? entry : entry.label;

const hasSubSub = (entry: SubcategoryEntry): entry is { label: string; subSubcategories: string[] } =>
    typeof entry !== "string";

// ─── MODAL COMPONENTS ───

interface EditListingModalProps {
    listing: any;
    plan: any;
    planConfig: any;
    isUpgradeFlow?: boolean;
    targetEventPlanId?: string;
    representativeOptions: Array<{ firstName: string; lastName: string; email: string }>;
    onClose: () => void;
    onSave: (data: any) => void;
    processing: boolean;
}

function EditListingModal({ listing, planConfig, isUpgradeFlow = false, targetEventPlanId, representativeOptions, onClose, onSave, processing }: EditListingModalProps) {
    // Form state
    const listingGroup = listing.selectedGroup
        || (listing.__col === "businessOfferingsCollection" ? "business_offerings"
            : listing.__col === "consultingServicesCollection" ? "consulting"
                : listing.__col === "eventsCollection" ? "events"
                    : listing.__col === "jobsCollection" ? "jobs"
                        : "");
    const [selectedCategories, setSelectedCategories] = useState<string[]>(listing.selectedCategories || []);
    const [selectedSubcategories, setSelectedSubcategories] = useState<string[]>(listing.selectedSubcategories || []);
    const [selectedSubSubcategories, setSelectedSubSubcategories] = useState<string[]>(listing.selectedSubSubcategories || []);
    const [expandedCategories, setExpandedCategories] = useState<string[]>(listing.selectedCategories || []);
    const [expandedSubcategories, setExpandedSubcategories] = useState<string[]>(listing.selectedSubcategories || []);
    const existingCertifications = Array.isArray(listing.certifications) ? listing.certifications : [];
    const customExisting = existingCertifications
        .flatMap((cert: string) => cert.replace(/^other:\s*/i, "").split(","))
        .map((cert: string) => cert.trim())
        .filter((cert: string) => cert && !CERTIFICATIONS.includes(cert) && cert !== OTHER_CERT_OPTION);
    const parsedOtherCert = customExisting.join(", ");
    const [countries, setCountries] = useState<string[]>(() => normalizeServiceCountriesToArray(listing.serviceCountries));
    const [regions, setRegions] = useState<string[]>(listing.serviceRegions || []);
    const [bslLevels, setBslLevels] = useState<string[]>(listing.bioSafetyLevel || []);
    const [certifications, setCertifications] = useState<string[]>([
        ...Array.from<string>(
            new Set(
                existingCertifications
                    .flatMap((cert: string) => cert.replace(/^other:\s*/i, "").split(","))
                    .map((cert: string) => cert.trim().replace(/^other:\s*/i, ""))
                    .filter((cert: string) => cert && cert !== OTHER_CERT_OPTION)
            )
        ),
    ]);
    const [otherCertText, setOtherCertText] = useState(parsedOtherCert);
    const [showOtherCertInput, setShowOtherCertInput] = useState(Boolean(customExisting.length > 0 || existingCertifications.includes(OTHER_CERT_OPTION)));
    const [representatives, setRepresentatives] = useState<Array<{ firstName: string; lastName: string; email: string }>>(
        Array.isArray(listing.companyRepresentatives) && listing.companyRepresentatives.length > 0
            ? listing.companyRepresentatives.map((rep: any) => ({
                firstName: rep.firstName || "",
                lastName: rep.lastName || "",
                email: rep.email || "",
            }))
            : []
    );
    const availableRepresentativeOptions = useMemo(() => {
        const combined = [
            ...(representativeOptions || []),
            ...(Array.isArray(listing.companyRepresentatives) ? listing.companyRepresentatives.map(normalizeRepresentative).filter(Boolean) : []),
        ] as Array<{ firstName: string; lastName: string; email: string }>;
        const seen = new Set<string>();
        return combined.filter((rep) => {
            const key = representativeKey(rep);
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
    }, [listing.companyRepresentatives, representativeOptions]);

    // Dropdown open states
    const [countriesOpen, setCountriesOpen] = useState(false);
    const [countrySearch, setCountrySearch] = useState("");

    const maxCategories = typeof planConfig?.maxCategories === "number" ? planConfig.maxCategories : -1;
    const maxCountries = typeof planConfig?.maxCountries === "number" ? planConfig.maxCountries : -1;
    const canUseRegionHelper = maxCountries === -1;


    const categoryCount = useMemo(() => {
        const selectedUnits = new Set<string>();
        selectedCategories.forEach((cat) => selectedUnits.add(`cat:${cat}`));
        selectedSubcategories.forEach((sub) => selectedUnits.add(`sub:${sub}`));
        selectedSubSubcategories.forEach((subSub) => selectedUnits.add(`subsub:${subSub}`));
        return selectedUnits.size;
    }, [selectedCategories, selectedSubcategories, selectedSubSubcategories]);
    const isCategoryLimitReached = maxCategories !== -1 && categoryCount >= maxCategories;
    const { getCategoriesForGroup } = useDirectoryCategories();
    // Rewrite older parent-less values into full paths so the right boxes show as ticked.
    // Categories that no longer exist are left out of the form but stay saved on the listing.
    const editCatDict = getCategoriesForGroup(listingGroup);
    const retiredCategoriesRef = useRef({
        selectedCategories: [] as string[],
        selectedSubcategories: [] as string[],
        selectedSubSubcategories: [] as string[],
    });
    useEffect(() => {
        if (!editCatDict) return;
        const held = retiredCategoriesRef.current;
        const { current, retired } = splitCurrentSelections(
            editCatDict as any,
            [...selectedCategories, ...held.selectedCategories],
            [...selectedSubcategories, ...held.selectedSubcategories],
            [...selectedSubSubcategories, ...held.selectedSubSubcategories],
        );
        retiredCategoriesRef.current = retired;
        setSelectedCategories(current.selectedCategories);
        setSelectedSubcategories(current.selectedSubcategories);
        setSelectedSubSubcategories(current.selectedSubSubcategories);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [editCatDict]);

    // Filter countries based on search
    const filteredCountries = SERVICE_COUNTRIES.filter(c =>
        c.toLowerCase().includes(countrySearch.toLowerCase())
    );

    const toggleExpandCategory = (cat: string) => {
        setExpandedCategories(prev => prev.includes(cat) ? prev.filter(c => c !== cat) : [...prev, cat]);
    };
    const toggleExpandSubcategory = (sub: string) => {
        setExpandedSubcategories(prev => prev.includes(sub) ? prev.filter(s => s !== sub) : [...prev, sub]);
    };

    const toggleCategorySelection = (cat: string, hasSubs: boolean) => {
        if (hasSubs) {
            setSelectedCategories(prev => prev.filter(c => c !== cat));
            toggleExpandCategory(cat);
            return;
        }
        if (selectedCategories.includes(cat)) {
            setSelectedCategories(prev => prev.filter(c => c !== cat));
        } else {
            if (isCategoryLimitReached) return;
            setSelectedCategories(prev => [...prev, cat]);
        }
    };
    const toggleSubcategorySelection = (cat: string, sub: string, hasSubSubs: boolean) => {
        const compositeKey = `${cat} > ${sub}`;
        if (hasSubSubs) {
            setSelectedSubcategories(prev => prev.filter(s => s !== compositeKey && s !== sub));
            toggleExpandSubcategory(compositeKey);
            return;
        }
        const isChecked = selectedSubcategories.includes(compositeKey);
        if (isChecked) {
            setSelectedSubcategories(prev => prev.filter(s => s !== compositeKey && s !== sub));
        } else {
            if (isCategoryLimitReached) return;
            setSelectedSubcategories(prev => [...prev, compositeKey]);
        }
    };
    const toggleSubSubcategorySelection = (cat: string, sub: string, subSub: string) => {
        const compositeKey = `${cat} > ${sub} > ${subSub}`;
        const isChecked = selectedSubSubcategories.includes(compositeKey);
        if (isChecked) {
            setSelectedSubSubcategories(prev => prev.filter(s => s !== compositeKey && s !== subSub));
        } else {
            if (isCategoryLimitReached) return;
            setSelectedSubSubcategories(prev => [...prev, compositeKey]);
        }
    };

    const toggleCountry = (country: string) => {
        if (countries.includes(country)) {
            setCountries(countries.filter(c => c !== country));
        } else if (maxCountries === -1 || countries.length < maxCountries) {
            setCountries([...countries, country]);
        }
    };

    const toggleRegion = (region: string) => {
        if (!canUseRegionHelper) return;
        const regionCountries = REGION_COUNTRY_MAP[region] || [];
        if (regions.includes(region)) {
            setRegions(regions.filter(r => r !== region));
            setCountries(prev => prev.filter(country => !regionCountries.includes(country)));
        } else {
            setRegions([...regions, region]);
            setCountries(prev => [...new Set([...prev, ...regionCountries])]);
        }
    };

    const toggleBSL = (level: string) => {
        if (bslLevels.includes(level)) {
            setBslLevels(bslLevels.filter(l => l !== level));
        } else {
            setBslLevels([...bslLevels, level]);
        }
    };

    const dismissOtherCertInput = () => {
        const customValues = (otherCertText || "").split(',').map((s: string) => s.trim().replace(/^other:\s*/i, "")).filter(Boolean);
        setShowOtherCertInput(false);
        setOtherCertText("");
        if (customValues.length > 0) {
            setCertifications(prev => prev.filter((c: string) => !customValues.some((cv: string) => cv.toLowerCase() === c.toLowerCase()) && c !== OTHER_CERT_OPTION && !c.toLowerCase().startsWith("other:")));
        } else {
            setCertifications(prev => prev.filter((c: string) => c !== OTHER_CERT_OPTION && !c.toLowerCase().startsWith("other:")));
        }
    };

    const toggleCert = (cert: string) => {
        if (cert === OTHER_CERT_OPTION) {
            if (showOtherCertInput) {
                dismissOtherCertInput();
            } else {
                setShowOtherCertInput(true);
            }
            return;
        }
        const cleanCert = cert.trim().replace(/^other:\s*/i, "");
        setCertifications(prev => {
            if (prev.some((c: string) => c.toLowerCase() === cleanCert.toLowerCase())) {
                const next = prev.filter((c: string) => c.toLowerCase() !== cleanCert.toLowerCase());
                const currentOtherList = (otherCertText || "").split(',').map((s: string) => s.trim().replace(/^other:\s*/i, "")).filter(Boolean);
                const matchIdx = currentOtherList.findIndex((s: string) => s.toLowerCase() === cleanCert.toLowerCase());
                if (matchIdx !== -1) {
                    const remainingOthers = currentOtherList.filter((_: string, i: number) => i !== matchIdx);
                    setOtherCertText(remainingOthers.join(", "));
                    if (remainingOthers.length === 0) {
                        setShowOtherCertInput(false);
                    }
                }
                return next;
            }
            return [...prev, cleanCert];
        });
    };
    const handleOtherCertTextChange = (value: string) => {
        const previousCustomValues = (otherCertText || "").split(',').map((s: string) => s.trim().replace(/^other:\s*/i, "")).filter(Boolean);
        const nextCustomValues = value.split(',').map((s: string) => s.trim().replace(/^other:\s*/i, "")).filter(Boolean);
        setOtherCertText(value);
        setCertifications(prev => {
            const withoutPreviousCustom = prev.filter((cert: string) =>
                !previousCustomValues.some((pc: string) => pc.toLowerCase() === cert.toLowerCase()) &&
                cert !== OTHER_CERT_OPTION &&
                !cert.toLowerCase().startsWith("other:")
            );
            if (nextCustomValues.length === 0) return withoutPreviousCustom;
            return Array.from<string>(new Set([...withoutPreviousCustom, ...nextCustomValues]));
        });
    };
    function renderCategoryTree() {
        const catDict = getCategoriesForGroup(listingGroup);
        if (!catDict) return null;
        return Object.entries(catDict).sort(([a], [b]) => a.localeCompare(b, undefined, { sensitivity: "base" })).map(([cat, subs]) => {
            const hasSubs = subs.length > 0;
            const isExpanded = expandedCategories.includes(cat);
            const isParentSelected = selectedCategories.includes(cat);

            const isAnySubSelected = hasSubs && subs.some((entry) => {
                const subLabel = getSubLabel(entry);
                const isNested = hasSubSub(entry);
                const compositeSubKey = `${cat} > ${subLabel}`;
                if (selectedSubcategories.includes(compositeSubKey)) return true;
                if (isNested && entry.subSubcategories) {
                    return entry.subSubcategories.some((ss) => {
                        const compositeSsKey = `${cat} > ${subLabel} > ${ss}`;
                        return selectedSubSubcategories.includes(compositeSsKey);
                    });
                }
                return false;
            });

            return (
                <div key={cat} className="flex flex-col">
                    <div className="flex items-start gap-2 py-1">
                        {hasSubs ? (
                            <button type="button" onClick={() => toggleExpandCategory(cat)} className="mt-0.5 flex-shrink-0 text-foreground hover:text-primary">
                                {isExpanded ? <ChevronDown className="w-4 h-4" strokeWidth={2.75} /> : <ChevronRight className="w-4 h-4" strokeWidth={2.75} />}
                            </button>
                        ) : <span className="w-4 h-4 flex-shrink-0" />}
                        <div className="flex items-center gap-2">
                            <Checkbox
                                id={`edit-cat-${cat}`}
                                checked={hasSubs ? isAnySubSelected : isParentSelected}
                                onCheckedChange={() => toggleCategorySelection(cat, hasSubs)}
                                disabled={!hasSubs && !isParentSelected && isCategoryLimitReached}
                                className={hasSubs && isAnySubSelected ? "border-green-500 data-[state=checked]:bg-green-600 data-[state=checked]:border-green-600" : ""}
                            />
                            <label htmlFor={`edit-cat-${cat}`} className={`text-sm leading-none cursor-pointer ${"font-normal text-foreground/80"}`}>{cat}</label>
                        </div>
                    </div>
                    {hasSubs && isExpanded && (
                        <div className="ml-8 pl-3 border-l-2 border-green-500/30 space-y-1 mb-2">
                            {[...(subs || [])].sort((a, b) => getSubLabel(a).localeCompare(getSubLabel(b), undefined, { sensitivity: "base" })).map((entry: SubcategoryEntry) => {
                                const subLabel = getSubLabel(entry);
                                const isNested = hasSubSub(entry);
                                const compositeSubKey = `${cat} > ${subLabel}`;
                                const isSubChecked = selectedSubcategories.includes(compositeSubKey);
                                const isSubExpanded = expandedSubcategories.includes(compositeSubKey) || expandedSubcategories.includes(subLabel);
                                return (
                                    <div key={subLabel} className="flex flex-col">
                                        <div className="flex items-center gap-1.5 py-0.5">
                                            {isNested ? (
                                                <button type="button" onClick={() => toggleExpandSubcategory(compositeSubKey)} className="flex-shrink-0 text-foreground hover:text-primary">
                                                    {isSubExpanded ? <ChevronDown className="w-3.5 h-3.5" strokeWidth={2.75} /> : <ChevronRight className="w-3.5 h-3.5" strokeWidth={2.75} />}
                                                </button>
                                            ) : <span className="w-3.5 h-3.5 flex-shrink-0" />}
                                            <Checkbox
                                                id={`edit-sub-${cat}-${subLabel}`}
                                                checked={isNested ? isSubChecked || (entry.subSubcategories || []).some((ss: string) => selectedSubSubcategories.includes(`${cat} > ${subLabel} > ${ss}`)) : isSubChecked}
                                                onCheckedChange={() => toggleSubcategorySelection(cat, subLabel, isNested || false)}
                                                disabled={!isNested && !isSubChecked && isCategoryLimitReached}
                                                className={isSubChecked ? "data-[state=checked]:bg-green-600 data-[state=checked]:border-green-600" : ""}
                                            />
                                            <label htmlFor={`edit-sub-${cat}-${subLabel}`} className="text-sm text-green-700 cursor-pointer">{subLabel}</label>
                                        </div>
                                        {isNested && isSubExpanded && hasSubSub(entry) && (
                                            <div className="ml-8 pl-3 border-l-2 border-primary/30 space-y-1 mb-1">
                                                {[...(entry.subSubcategories || [])].sort((a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base" })).map((ssLabel: string) => {
                                                    const compositeSsKey = `${cat} > ${subLabel} > ${ssLabel}`;
                                                    const isSSChecked = selectedSubSubcategories.includes(compositeSsKey);
                                                    return (
                                                        <div key={ssLabel} className="flex items-center gap-1.5 py-0.5">
                                                            <span className="w-3 h-3 flex-shrink-0" />
                                                            <Checkbox
                                                                id={`edit-subsub-${cat}-${subLabel}-${ssLabel}`}
                                                                checked={isSSChecked}
                                                                onCheckedChange={() => toggleSubSubcategorySelection(cat, subLabel, ssLabel)}
                                                                disabled={!isSSChecked && isCategoryLimitReached}
                                                                className={isSSChecked ? "data-[state=checked]:bg-primary data-[state=checked]:border-primary" : ""}
                                                            />
                                                            <label htmlFor={`edit-subsub-${cat}-${subLabel}-${ssLabel}`} className="text-sm text-primary cursor-pointer">{ssLabel}</label>
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            );
        });
    }

    const addRepresentative = () => {
        setRepresentatives(prev => [...prev, { firstName: "", lastName: "", email: "" }]);
    };
    const addRepresentativeFromSaved = (rep: { firstName: string; lastName: string; email: string }) => {
        setRepresentatives(prev => {
            const exists = prev.some((existing) => representativeKey({
                firstName: existing.firstName.trim(),
                lastName: existing.lastName.trim(),
                email: existing.email.trim(),
            }) === representativeKey(rep));
            if (exists) return prev;
            return [...prev, { ...rep }];
        });
    };
    const removeRepresentative = (index: number) => {
        setRepresentatives(prev => prev.filter((_, i) => i !== index));
    };
    const updateRepresentative = (index: number, field: "firstName" | "lastName" | "email", value: string) => {
        setRepresentatives(prev => prev.map((rep, i) => (i === index ? { ...rep, [field]: value } : rep)));
    };

    const isBusinessOffering = listing.__col === "businessOfferingsCollection" || listing.selectedGroup === "business_offerings";
    const showServiceLocations = listingGroup === "business_offerings" || listingGroup === "consulting";

    const [eventName, setEventName] = useState(listing.eventName || "");
    const [eventLink, setEventLink] = useState(listing.eventLink || "");
    const [startDate, setStartDate] = useState(listing.startDate || "");
    const [endDate, setEndDate] = useState(listing.endDate || "");
    const [eventCountry, setEventCountry] = useState(listing.eventCountry || "");

    const [eventProfile, setEventProfile] = useState(listing.eventProfile || "");
    const [agendaHighlights, setAgendaHighlights] = useState(
        (listing.agendaHighlights || listing.agenda || "") as string
    );
    const [agendaPdfUrl, setAgendaPdfUrl] = useState(listing.agendaPdfUrl || "");
    const [eventAgendaPdfFile, setEventAgendaPdfFile] = useState<File | null>(null);
    const [eventAgendaPdfUploadError, setEventAgendaPdfUploadError] = useState("");
    const [eventAgendaPdfUploading, setEventAgendaPdfUploading] = useState(false);
    const [eventStateRegion, setEventStateRegion] = useState(listing.stateRegion || "");
    const [eventCity, setEventCity] = useState(listing.city || "");
    const eventListingPlanId = listing.selectedPlan || "";
    const effectiveEventPlanId =
        isUpgradeFlow && targetEventPlanId ? targetEventPlanId : eventListingPlanId;
    const isSingleDayEventPlan = effectiveEventPlanId === "basic_event";
    const isUpgradingFromBasicToMultiDay =
        isUpgradeFlow &&
        eventListingPlanId === "basic_event" &&
        Boolean(targetEventPlanId) &&
        targetEventPlanId !== "basic_event";

    useEffect(() => {
        if (listingGroup !== "events" || !isSingleDayEventPlan || !startDate) return;
        setEndDate((prev: string) => (prev === startDate ? prev : startDate));
    }, [listingGroup, isSingleDayEventPlan, startDate]);

    const [jobTitle, setJobTitle] = useState(listing.jobTitle || "");
    const [jobSummary, setJobSummary] = useState(listing.jobSummary || "");
    const [industry, setIndustry] = useState(listing.industry || (listing as any).jobIndustry || "");
    const [jobType, setJobType] = useState(listing.jobtype || listing.positionType || "");
    const [experienceLevel, setExperienceLevel] = useState(listing.experienceLevel || "");
    const [workModel, setWorkModel] = useState(listing.workModel || "");
    const [positionLink, setPositionLink] = useState(listing.positionLink || "");
    const [jobCountry, setJobCountry] = useState(listing.jobCountry || "");
    const [jobStateRegion, setJobStateRegion] = useState(listing.stateRegion || "");
    const [jobCity, setJobCity] = useState(listing.city || "");

    const [education, setEducation] = useState(listing.education || "");
    const [applicationDeadline, setApplicationDeadline] = useState(
        typeof listing.applicationDeadline === "string" ? listing.applicationDeadline : ""
    );
    const [jobDescriptionPdfUrl, setJobDescriptionPdfUrl] = useState(listing.jobDescriptionPdfUrl || "");
    const [jobPdfFile, setJobPdfFile] = useState<File | null>(null);
    const [jobPdfUploadError, setJobPdfUploadError] = useState("");
    const [jobPdfUploading, setJobPdfUploading] = useState(false);


    return (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
            <div className="bg-background rounded-2xl border border-foreground/10 w-full max-w-3xl shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
                <div className="px-6 py-5 border-b border-foreground/10 flex items-center justify-between shrink-0">
                    <h2 className="text-xl font-bold text-foreground flex items-center gap-2">
                        <Edit3 className="w-5 h-5 text-primary" /> {isUpgradeFlow ? "Update Listing for Upgrade" : "Edit Listing"}
                    </h2>
                    <button onClick={onClose} className="text-muted-foreground hover:text-foreground p-1">
                        <X className="w-5 h-5" />
                    </button>
                </div>
                <div className="p-6 space-y-6 overflow-y-auto flex-1">

                    {listingGroup === "events" && (
                        <div className="space-y-4 border border-foreground/10 rounded-lg p-4 bg-foreground/5">
                            <h3 className="text-sm font-bold text-foreground">Event Details</h3>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                <div className="md:col-span-2">
                                    <Label>Event Name <span className="text-blue-500">*</span></Label>
                                    <Input value={eventName} onChange={(e) => setEventName(e.target.value)} className="bg-foreground/5 border-foreground/10 mt-1 h-11" />
                                    <p className="text-xs text-muted-foreground mt-1">Original capitalization preserved.</p>
                                </div>
                                <div className="md:col-span-2">
                                    <Label>Event Link <span className="text-blue-500">*</span></Label>
                                    <Input type="url" value={eventLink} onChange={(e) => setEventLink(e.target.value)} className="bg-foreground/5 border-foreground/10 mt-1 h-11" />
                                </div>
                                <div>
                                    <Label>Start Date <span className="text-blue-500">*</span></Label>
                                    <Input
                                        type="date"
                                        value={startDate}
                                        onChange={(e) => {
                                            const v = e.target.value;
                                            if (isSingleDayEventPlan) {
                                                setStartDate(v);
                                                setEndDate(v);
                                            } else {
                                                setStartDate(v);
                                                setEndDate((prev: string) => (prev && v && prev < v ? v : prev));
                                            }
                                        }}
                                        className="bg-foreground/5 border-foreground/10 mt-1 h-11"
                                    />
                                </div>
                                <div>
                                    <Label>End Date <span className="text-blue-500">*</span></Label>
                                    <Input
                                        type="date"
                                        value={endDate}
                                        min={startDate || undefined}
                                        onChange={(e) => {
                                            const v = e.target.value;
                                            if (startDate && v < startDate) setEndDate(startDate);
                                            else setEndDate(v);
                                        }}
                                        disabled={isSingleDayEventPlan}
                                        className="bg-foreground/5 border-foreground/10 mt-1 h-11"
                                    />
                                    {isSingleDayEventPlan && (
                                        <p className="text-xs text-muted-foreground mt-1">Basic events are single day; end date matches the start date.</p>
                                    )}
                                    {isUpgradingFromBasicToMultiDay && (
                                        <p className="text-xs text-muted-foreground mt-1">
                                            Set an end date to extend your event for the upgraded plan. Dates apply after upgrade payment completes.
                                        </p>
                                    )}
                                </div>
                                <div>
                                    <Label>Country <span className="text-blue-500">*</span></Label>
                                    <Select value={eventCountry} onValueChange={setEventCountry}>
                                        <SelectTrigger className="bg-foreground/5 border-foreground/10 mt-1 h-11"><SelectValue placeholder="Select country" /></SelectTrigger>
                                        <SelectContent className="max-h-60">
                                            {SERVICE_COUNTRIES.map((c) => (
                                                <SelectItem key={c} value={c}>{c}</SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                </div>
                                <div>
                                    <Label>State / Province / Region <span className="text-blue-500">*</span></Label>
                                    <Input value={eventStateRegion} onChange={(e) => setEventStateRegion(e.target.value)} className="bg-foreground/5 border-foreground/10 mt-1 h-11" />
                                </div>
                                <div>
                                    <Label>City / Town <span className="text-blue-500">*</span></Label>
                                    <Input value={eventCity} onChange={(e) => setEventCity(e.target.value)} className="bg-foreground/5 border-foreground/10 mt-1 h-11" />
                                </div>
                                <div className="md:col-span-2 grid grid-cols-1 lg:grid-cols-2 gap-4">
                                    <div>
                                        <Label>Agenda Highlights <span className="text-blue-500">*</span></Label>
                                        <Textarea
                                            value={agendaHighlights}
                                            onChange={(e) => setAgendaHighlights(e.target.value.slice(0, AGENDA_HIGHLIGHTS_MAX))}
                                            className="bg-foreground/5 border-foreground/10 mt-1 min-h-[100px]"
                                        />
                                        <p className={`text-xs text-right mt-1 text-muted-foreground`}>{agendaHighlights.length}/{AGENDA_HIGHLIGHTS_MAX}</p>
                                    </div>
                                    <div className="space-y-2">
                                        <Label>Full Agenda (PDF) <span className="text-blue-500">*</span></Label>
                                        {!eventAgendaPdfFile && !agendaPdfUrl && (
                                            <Input
                                                type="file"
                                                accept=".pdf,application/pdf"
                                                className="bg-foreground/5 border-foreground/10 mt-1 cursor-pointer"
                                                onChange={(e) => {
                                                    const f = e.target.files?.[0] || null;
                                                    setEventAgendaPdfFile(f);
                                                    setEventAgendaPdfUploadError("");
                                                    if (f) setAgendaPdfUrl("");
                                                }}
                                            />
                                        )}
                                        {eventAgendaPdfFile && (
                                            <div className="flex items-center gap-2 mt-2 bg-foreground/5 p-2 rounded border border-foreground/10 w-fit">
                                                <span className="text-xs text-foreground flex items-center gap-1">
                                                    <FileText className="w-4 h-4" /> {eventAgendaPdfFile.name}
                                                </span>
                                                <button type="button" onClick={() => setEventAgendaPdfFile(null)} className="text-muted-foreground hover:text-red-500 transition-colors" title="Remove file">
                                                    <X className="w-4 h-4" />
                                                </button>
                                            </div>
                                        )}
                                        {agendaPdfUrl && !eventAgendaPdfFile && (
                                            <div className="flex items-center gap-2 mt-2 bg-foreground/5 p-2 rounded border border-foreground/10 w-fit">
                                                <a href={agendaPdfUrl} target="_blank" rel="noopener noreferrer" className="text-xs text-blue-500 hover:underline flex items-center gap-1">
                                                    <FileText className="w-4 h-4" /> View existing PDF
                                                </a>
                                                <button type="button" onClick={() => setAgendaPdfUrl("")} className="text-muted-foreground hover:text-red-500 transition-colors" title="Remove file">
                                                    <X className="w-4 h-4" />
                                                </button>
                                            </div>
                                        )}
                                        {eventAgendaPdfUploadError && <p className="text-xs text-red-500 mt-1">{eventAgendaPdfUploadError}</p>}
                                    </div>
                                </div>
                                <div className="md:col-span-2">
                                    <Label>Event Profile <span className="text-blue-500">*</span></Label>
                                    <Textarea value={eventProfile} onChange={(e) => setEventProfile(clampAtWord(e.target.value, EVENT_PROFILE_MAX))} className="bg-foreground/5 border-foreground/10 mt-1 min-h-[80px]" />
                                    <p className={`text-xs text-right mt-1 ${limitCounterClass(eventProfile.length, EVENT_PROFILE_MAX)}`}>{eventProfile.length}/{EVENT_PROFILE_MAX}{eventProfile.length >= EVENT_PROFILE_MAX ? " (limit reached)" : ""}</p>
                                </div>
                            </div>
                        </div>
                    )}
                    {listingGroup === "jobs" && (
                        <div className="space-y-4 border border-foreground/10 rounded-lg p-4 bg-foreground/5">
                            <h3 className="text-sm font-bold text-foreground">Job Details</h3>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                <div className="md:col-span-2">
                                    <Label>Job Title <span className="text-blue-500">*</span></Label>
                                    <Input value={jobTitle} onChange={(e) => setJobTitle(e.target.value)} className="bg-foreground/5 border-foreground/10 mt-1" />
                                    <p className="text-xs text-muted-foreground mt-1">Original capitalization preserved.</p>
                                </div>
                                <div className="md:col-span-2">
                                    <Label>Job Summary <span className="text-blue-500">*</span></Label>
                                    <Textarea value={jobSummary} onChange={(e) => setJobSummary(clampAtWord(e.target.value))} className="bg-foreground/5 border-foreground/10 mt-1 min-h-[80px]" />
                                    <p className={`text-xs text-right mt-1 ${limitCounterClass(jobSummary.length)}`}>{jobSummary.length}/{LISTING_DESCRIPTION_MAX}{jobSummary.length >= LISTING_DESCRIPTION_MAX ? " (limit reached)" : ""}</p>
                                </div>
                                <div className="md:col-span-2 space-y-2">
                                    <Label>Full Job Description (PDF) <span className="text-blue-500">*</span></Label>
                                    {!jobPdfFile && !jobDescriptionPdfUrl && (
                                        <Input
                                            type="file"
                                            accept=".pdf,application/pdf"
                                            className="bg-foreground/5 border-foreground/10 mt-1 cursor-pointer"
                                            onChange={(e) => {
                                                const f = e.target.files?.[0] || null;
                                                setJobPdfFile(f);
                                                setJobPdfUploadError("");
                                                if (f) setJobDescriptionPdfUrl("");
                                            }}
                                        />
                                    )}
                                    {jobPdfFile && (
                                        <div className="flex items-center gap-2 mt-2 bg-foreground/5 p-2 rounded border border-foreground/10 w-fit">
                                            <span className="text-xs text-foreground flex items-center gap-1">
                                                <FileText className="w-4 h-4" /> {jobPdfFile.name}
                                            </span>
                                            <button type="button" onClick={() => setJobPdfFile(null)} className="text-muted-foreground hover:text-red-500 transition-colors" title="Remove file">
                                                <X className="w-4 h-4" />
                                            </button>
                                        </div>
                                    )}
                                    {jobDescriptionPdfUrl && !jobPdfFile && (
                                        <div className="flex items-center gap-2 mt-2 bg-foreground/5 p-2 rounded border border-foreground/10 w-fit">
                                            <a href={jobDescriptionPdfUrl} target="_blank" rel="noopener noreferrer" className="text-xs text-blue-500 hover:underline flex items-center gap-1">
                                                <FileText className="w-4 h-4" /> View existing PDF
                                            </a>
                                            <button type="button" onClick={() => setJobDescriptionPdfUrl("")} className="text-muted-foreground hover:text-red-500 transition-colors" title="Remove file">
                                                <X className="w-4 h-4" />
                                            </button>
                                        </div>
                                    )}
                                    {jobPdfUploadError && <p className="text-xs text-red-500">{jobPdfUploadError}</p>}
                                </div>
                                <div><Label>Industry <span className="text-blue-500">*</span></Label>
                                    <Select value={industry} onValueChange={setIndustry}>
                                        <SelectTrigger className="bg-foreground/5 border-foreground/10 mt-1"><SelectValue placeholder="Select industry" /></SelectTrigger>
                                        <SelectContent>
                                            {Array.from(new Set([...JOB_INDUSTRY_OPTIONS, ...(industry ? [industry] : []), ...(listing.industry ? [listing.industry] : [])])).map(o => <SelectItem key={o} value={o}>{o}</SelectItem>)}
                                        </SelectContent>
                                    </Select>
                                </div>
                                <div><Label>Job Type <span className="text-blue-500">*</span></Label>
                                    <Select value={jobType} onValueChange={setJobType}>
                                        <SelectTrigger className="bg-foreground/5 border-foreground/10 mt-1"><SelectValue placeholder="Select type" /></SelectTrigger>
                                        <SelectContent>
                                            {["Full-time", "Part-time", "Contract", "Internship", "Temporary", "Freelance"].map(o => <SelectItem key={o} value={o}>{o}</SelectItem>)}
                                        </SelectContent>
                                    </Select>
                                </div>
                                <div><Label>Country <span className="text-blue-500">*</span></Label>
                                    <Select value={jobCountry} onValueChange={setJobCountry}>
                                        <SelectTrigger className="bg-foreground/5 border-foreground/10 mt-1"><SelectValue placeholder="Select country" /></SelectTrigger>
                                        <SelectContent>
                                            {SERVICE_COUNTRIES.map(c => <SelectItem key={c} value={c}>{c}</SelectItem>)}
                                        </SelectContent>
                                    </Select>
                                </div>
                                <div><Label>State / Province / Region <span className="text-blue-500">*</span></Label><Input value={jobStateRegion} onChange={(e) => setJobStateRegion(e.target.value)} className="bg-foreground/5 border-foreground/10 mt-1" /></div>
                                <div><Label>City / Town <span className="text-blue-500">*</span></Label><Input value={jobCity} onChange={(e) => setJobCity(e.target.value)} className="bg-foreground/5 border-foreground/10 mt-1" /></div>
                                <div><Label>Education</Label>
                                    <Select value={education} onValueChange={setEducation}>
                                        <SelectTrigger className="bg-foreground/5 border-foreground/10 mt-1"><SelectValue placeholder="Select" /></SelectTrigger>
                                        <SelectContent>
                                            {["High school or equivalent", "Associate degree", "Bachelors degree", "Masters degree", "Doctorate/PhD/MD", "Other"].map((o) => (
                                                <SelectItem key={o} value={o}>{o}</SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                </div>
                                <div><Label>Experience Level <span className="text-blue-500">*</span></Label>
                                    <Select value={experienceLevel} onValueChange={setExperienceLevel}>
                                        <SelectTrigger className="bg-foreground/5 border-foreground/10 mt-1"><SelectValue placeholder="Select" /></SelectTrigger>
                                        <SelectContent>
                                            {["Entry level", "Associate level", "Mid-level", "Lead/Principal", "Director", "VP/executive"].map((o) => (
                                                <SelectItem key={o} value={o}>{o}</SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                </div>
                                <div><Label>Work Model <span className="text-blue-500">*</span></Label>
                                    <Select value={workModel} onValueChange={setWorkModel}>
                                        <SelectTrigger className="bg-foreground/5 border-foreground/10 mt-1"><SelectValue placeholder="Select" /></SelectTrigger>
                                        <SelectContent>
                                            {["Hybrid", "Remote", "On-site"].map((o) => (
                                                <SelectItem key={o} value={o}>{o}</SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                </div>
                                <div className="md:col-span-2"><Label>Position Link (Apply URL) <span className="text-blue-500">*</span></Label><Input type="url" value={positionLink} onChange={(e) => setPositionLink(e.target.value)} className="bg-foreground/5 border-foreground/10 mt-1" /></div>
                                <div><Label>Application Deadline</Label><Input type="date" value={applicationDeadline} onChange={(e) => setApplicationDeadline(e.target.value)} className="bg-foreground/5 border-foreground/10 mt-1" /></div>
                            </div>
                        </div>
                    )}
                    {/* Categories */}
                    <div>
                        <div className="flex items-center justify-between mb-2">
                            <Label className="text-foreground/80 flex items-center gap-2">
                                <Tag className="w-4 h-4" /> Categories
                                {maxCategories !== -1 && <span className="text-xs text-muted-foreground">({categoryCount}/{maxCategories} max)</span>}
                            </Label>
                        </div>
                        <div className="max-h-[500px] overflow-y-auto border border-foreground/10 rounded-lg p-3 bg-foreground/5">
                            {renderCategoryTree()}
                        </div>
                    </div>

                    {/* Service Regions - Premium Plus only */}
                    {showServiceLocations && canUseRegionHelper && (
                        <div>
                            <Label className="text-foreground/80 flex items-center gap-2 mb-3">
                                <Globe className="w-4 h-4" /> Service Regions
                            </Label>
                            <div className="flex flex-wrap gap-2">
                                {SERVICE_REGIONS.map(region => (
                                    <button
                                        key={region}
                                        type="button"
                                        onClick={() => toggleRegion(region)}
                                        className={`px-3 py-2 rounded-lg text-sm border transition-all ${regions.includes(region)
                                            ? "bg-primary/20 border-primary/50 text-primary font-medium"
                                            : "bg-foreground/5 border-foreground/10 text-foreground/70 hover:border-foreground/30 hover:bg-foreground/10"
                                            }`}
                                    >
                                        {regions.includes(region) && <Check className="w-3 h-3 inline mr-1.5" />}
                                        {region}
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Service Countries - Multi-select dropdown with search */}
                    {showServiceLocations && (
                        <div>
                            <Label className="text-foreground/80 flex items-center gap-2 mb-3">
                                <MapPin className="w-4 h-4" /> Service Countries
                                {maxCountries !== -1 && <span className="text-xs text-muted-foreground">({countries.length}/{maxCountries} max)</span>}
                            </Label>
                            <div className="relative">
                                <button
                                    type="button"
                                    onClick={() => setCountriesOpen(!countriesOpen)}
                                    className="w-full h-11 px-3 text-left text-sm bg-foreground/5 border border-foreground/10 rounded-lg flex items-center justify-between hover:border-primary/50 transition-colors"
                                >
                                    <span className="text-muted-foreground">
                                        {countries.length > 0 ? `${countries.length} countries selected` : "Select countries (multi-select enabled)"}
                                    </span>
                                    <ChevronDown className={`w-4 h-4 text-muted-foreground transition-transform ${countriesOpen ? "rotate-180" : ""}`} />
                                </button>
                                {countriesOpen && (
                                    <div className="absolute z-50 w-full mt-1 bg-background border border-foreground/10 rounded-lg shadow-xl max-h-64 overflow-hidden">
                                        <div className="p-2 border-b border-foreground/10 sticky top-0 bg-background">
                                            <Input
                                                placeholder="Search countries..."
                                                value={countrySearch}
                                                onChange={e => setCountrySearch(e.target.value)}
                                                className="h-9 text-sm bg-foreground/5 border-foreground/10"
                                                autoFocus
                                            />
                                        </div>
                                        <div className="max-h-48 overflow-y-auto">
                                            {filteredCountries.map(country => {
                                                const isSelected = countries.includes(country);
                                                const isDisabled = !isSelected && maxCountries !== -1 && countries.length >= maxCountries;
                                                return (
                                                    <button
                                                        key={country}
                                                        type="button"
                                                        onClick={() => !isDisabled && toggleCountry(country)}
                                                        disabled={isDisabled}
                                                        className={`w-full px-3 py-2 text-left text-sm flex items-center gap-2 transition-colors ${isDisabled ? "opacity-40 cursor-not-allowed" : "hover:bg-primary/10 cursor-pointer"
                                                            }`}
                                                    >
                                                        <div className={`w-4 h-4 rounded border flex items-center justify-center text-xs transition-colors ${isSelected ? "bg-primary border-primary text-primary-foreground" : "border-foreground/20"
                                                            }`}>
                                                            {isSelected && <Check className="w-3 h-3" />}
                                                        </div>
                                                        {country}
                                                    </button>
                                                );
                                            })}
                                        </div>
                                    </div>
                                )}
                            </div>
                            {countries.length > 0 && (
                                <div className="flex flex-wrap gap-1.5 mt-2">
                                    {[...countries].sort((a, b) => a.localeCompare(b)).map(country => (
                                        <span
                                            key={country}
                                            onClick={() => toggleCountry(country)}
                                            className="inline-flex items-center gap-1 px-2 py-1 bg-primary/10 text-primary text-xs rounded-full cursor-pointer hover:bg-primary/20 transition-colors"
                                        >
                                            {country} <X className="w-3 h-3" />
                                        </span>
                                    ))}
                                </div>
                            )}
                        </div>
                    )}

                    {/* Bio Safety Levels - Only for business offerings */}
                    {isBusinessOffering && (
                        <div>
                            <Label className="text-foreground/80 flex items-center gap-2 mb-3">
                                Bio Safety Level (BSL) <span className="text-xs text-muted-foreground">(optional)</span>
                            </Label>
                            <div className="flex flex-wrap gap-2">
                                {BSL_LEVELS.map(level => (
                                    <button
                                        key={level}
                                        type="button"
                                        onClick={() => toggleBSL(level)}
                                        className={`px-4 py-2 rounded-lg text-sm border transition-all ${bslLevels.includes(level)
                                            ? "bg-primary/20 border-primary/50 text-primary font-medium"
                                            : "bg-foreground/5 border-foreground/10 text-foreground/70 hover:border-foreground/30"
                                            }`}
                                    >
                                        {bslLevels.includes(level) && <Check className="w-3 h-3 inline mr-1.5" />}
                                        BSL-{level}
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Certifications - Only for business offerings */}
                    {isBusinessOffering && (
                        <div>
                            <Label className="text-foreground/80 flex items-center gap-2 mb-3">
                                Certifications <span className="text-xs text-muted-foreground">(optional)</span>
                            </Label>
                            <div className="flex flex-wrap gap-2">
                                {CERTIFICATIONS.map(cert => (
                                    <button
                                        key={cert}
                                        type="button"
                                        onClick={() => toggleCert(cert)}
                                        className={`px-3 py-2 rounded-lg text-sm border transition-all ${(cert === OTHER_CERT_OPTION ? showOtherCertInput : certifications.includes(cert))
                                            ? "bg-primary/20 border-primary/50 text-primary font-medium"
                                            : "bg-foreground/5 border-foreground/10 text-foreground/70 hover:border-foreground/30"
                                            }`}
                                    >
                                        {(cert === OTHER_CERT_OPTION ? showOtherCertInput : certifications.includes(cert)) && <Check className="w-3 h-3 inline mr-1.5" />}
                                        {cert}
                                    </button>
                                ))}
                            </div>
                            {showOtherCertInput && (
                                <div className="mt-3 relative">
                                    <Input
                                        autoFocus
                                        value={otherCertText}
                                        onChange={(e) => handleOtherCertTextChange(e.target.value)}
                                        placeholder='Enter "other" certification (e.g. ISO 27001)'
                                        className="bg-foreground/5 border-foreground/10 pr-9"
                                    />
                                    <button
                                        type="button"
                                        onClick={dismissOtherCertInput}
                                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground p-1 rounded-md transition-colors"
                                        title="Remove other certification"
                                    >
                                        <X className="w-4 h-4" />
                                    </button>
                                </div>
                            )}
                            {certifications.length > 0 && (
                                <div className="flex flex-wrap gap-1.5 mt-2">
                                    {[...certifications].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true })).map(v => (
                                        <span key={v} onClick={() => toggleCert(v)} className="inline-flex items-center gap-1 px-2 py-0.5 bg-primary/10 text-primary text-xs rounded-full cursor-pointer hover:bg-primary/20 transition-colors">
                                            {v} <X className="w-3 h-3" />
                                        </span>
                                    ))}
                                </div>
                            )}
                        </div>
                    )}

                    <div>
                        <div className="flex items-center justify-between mb-3">
                            <Label className="text-foreground/80">Company Representative(s)</Label>
                            <Button type="button" variant="outline" size="sm" onClick={addRepresentative}>Add Representative</Button>
                        </div>
                        {availableRepresentativeOptions.length > 0 && (
                            <div className="space-y-2 mb-3">
                                <div className="flex flex-wrap gap-2">
                                    {availableRepresentativeOptions.map((rep) => (
                                        <Button
                                            key={representativeKey(rep)}
                                            type="button"
                                            variant="outline"
                                            size="sm"
                                            onClick={() => addRepresentativeFromSaved(rep)}
                                        >
                                            {rep.firstName} {rep.lastName} - {rep.email}
                                        </Button>
                                    ))}
                                </div>
                            </div>
                        )}

                        <div className="space-y-2.5">
                            {representatives.map((rep, index) => (
                                <div key={index} className="grid grid-cols-1 md:grid-cols-3 gap-2">
                                    <Input
                                        value={rep.firstName}
                                        onChange={(e) => updateRepresentative(index, "firstName", e.target.value)}
                                        placeholder="First Name"
                                        className="bg-foreground/5 border-foreground/10"
                                    />
                                    <Input
                                        value={rep.lastName}
                                        onChange={(e) => updateRepresentative(index, "lastName", e.target.value)}
                                        placeholder="Last Name"
                                        className="bg-foreground/5 border-foreground/10"
                                    />
                                    <div className="flex gap-2">
                                        <Input
                                            type="email"
                                            value={rep.email}
                                            onChange={(e) => updateRepresentative(index, "email", e.target.value)}
                                            placeholder="Email"
                                            className="bg-foreground/5 border-foreground/10"
                                        />
                                        <Button type="button" variant="ghost" size="sm" onClick={() => removeRepresentative(index)} className="shrink-0">
                                            <X className="w-4 h-4" />
                                        </Button>
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>
                </div>
                <div className="px-6 py-4 border-t border-foreground/10 flex justify-end gap-3 shrink-0">
                    <Button variant="ghost" onClick={onClose}>Cancel</Button>
                    <Button
                        onClick={async () => {
                            let jobPdfUrlOut = jobDescriptionPdfUrl.trim();
                            let eventAgendaPdfOut = agendaPdfUrl.trim();
                            if (listingGroup === "events") {
                                if (eventAgendaPdfFile) {
                                    if (!auth.currentUser) {
                                        setEventAgendaPdfUploadError("You must be signed in to upload.");
                                        return;
                                    }
                                    const v = validateJobDescriptionPdf(eventAgendaPdfFile);
                                    if (v) {
                                        setEventAgendaPdfUploadError(v);
                                        return;
                                    }
                                    setEventAgendaPdfUploadError("");
                                    try {
                                        setEventAgendaPdfUploading(true);
                                        eventAgendaPdfOut = await uploadEventAgendaPdf(auth.currentUser.uid, eventAgendaPdfFile, listing.id);
                                    } catch (err: any) {
                                        setEventAgendaPdfUploadError(err?.message || "PDF upload failed.");
                                        return;
                                    } finally {
                                        setEventAgendaPdfUploading(false);
                                    }
                                } else if (!eventAgendaPdfOut) {
                                    setEventAgendaPdfUploadError("Add an agenda PDF file or a hosted PDF URL.");
                                    return;
                                }
                                setEventAgendaPdfUploadError("");
                            }
                            if (listingGroup === "jobs") {
                                if (
                                    !industry.trim() ||
                                    !experienceLevel.trim() ||
                                    !jobTitle.trim() ||
                                    !jobSummary.trim() ||
                                    !jobType.trim() ||
                                    !jobCountry.trim() ||
                                    !jobStateRegion.trim() ||
                                    !jobCity.trim() ||
                                    !workModel.trim() ||
                                    !positionLink.trim()
                                ) {
                                    return;
                                }
                                if (jobPdfFile) {
                                    if (!auth.currentUser) {
                                        setJobPdfUploadError("You must be signed in to upload.");
                                        return;
                                    }
                                    const v = validateJobDescriptionPdf(jobPdfFile);
                                    if (v) {
                                        setJobPdfUploadError(v);
                                        return;
                                    }
                                    setJobPdfUploadError("");
                                    try {
                                        setJobPdfUploading(true);
                                        jobPdfUrlOut = await uploadJobDescriptionPdf(auth.currentUser.uid, jobPdfFile, listing.id);
                                    } catch (err: any) {
                                        setJobPdfUploadError(err?.message || "PDF upload failed.");
                                        return;
                                    } finally {
                                        setJobPdfUploading(false);
                                    }
                                } else if (!jobPdfUrlOut) {
                                    setJobPdfUploadError("Add a PDF file or a hosted PDF URL.");
                                    return;
                                }
                                setJobPdfUploadError("");
                            }

                            const sanitizedSelections = sanitizeLowestLevelSelections(
                                getCategoriesForGroup(listingGroup) as any,
                                [...selectedCategories, ...retiredCategoriesRef.current.selectedCategories],
                                [...selectedSubcategories, ...retiredCategoriesRef.current.selectedSubcategories],
                                [...selectedSubSubcategories, ...retiredCategoriesRef.current.selectedSubSubcategories]
                            );
                            const categoryDisplayFields = buildDisplayCategoryFields(
                                getCategoriesForGroup(listingGroup) as any,
                                sanitizedSelections.selectedCategories,
                                sanitizedSelections.selectedSubcategories,
                                sanitizedSelections.selectedSubSubcategories
                            );
                            await onSave({
                                selectedCategories: sanitizedSelections.selectedCategories,
                                selectedSubcategories: sanitizedSelections.selectedSubcategories,
                                selectedSubSubcategories: sanitizedSelections.selectedSubSubcategories,
                                ...categoryDisplayFields,
                                ...(showServiceLocations
                                    ? {
                                        serviceCountries: countries,
                                        serviceRegions: canUseRegionHelper ? regions : [],
                                    }
                                    : {}),
                                bioSafetyLevel: bslLevels,
                                certifications: Array.from(
                                    new Set(
                                        certifications
                                            .map((cert) => cert.trim().replace(/^other:\s*/i, ""))
                                            .filter((cert) => cert && cert !== OTHER_CERT_OPTION)
                                    )
                                ).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true })),
                                companyRepresentatives: representatives
                                    .map((rep) => ({
                                        firstName: rep.firstName.trim(),
                                        lastName: rep.lastName.trim(),
                                        email: rep.email.trim(),
                                    }))
                                    .filter((rep) => rep.firstName || rep.lastName || rep.email),
                                ...(listingGroup === "events"
                                    ? {
                                        eventName,
                                        eventLink,
                                        startDate,
                                        endDate,
                                        eventCountry,

                                        eventProfile,
                                        agendaHighlights: agendaHighlights.trim(),
                                        agenda: agendaHighlights.trim(),
                                        agendaPdfUrl: eventAgendaPdfOut,
                                        stateRegion: eventStateRegion,
                                        city: eventCity,
                                    }
                                    : {}),
                                ...(listingGroup === "jobs"
                                    ? {
                                        jobTitle,
                                        jobSummary,
                                        industry,
                                        jobtype: jobType,
                                        positionType: jobType,
                                        experienceLevel,
                                        workModel,
                                        positionLink,
                                        jobCountry,
                                        stateRegion: jobStateRegion,
                                        city: jobCity,

                                        education,
                                        applicationDeadline,
                                        jobDescriptionPdfUrl: jobPdfUrlOut,

                                    }
                                    : {}),
                            });
                        }}
                        disabled={
                            processing ||
                            jobPdfUploading ||
                            eventAgendaPdfUploading ||
                            representatives
                                .map((rep) => ({
                                    firstName: rep.firstName.trim(),
                                    lastName: rep.lastName.trim(),
                                    email: rep.email.trim(),
                                }))
                                .some((rep) => (rep.firstName || rep.lastName || rep.email) && (!rep.firstName || !rep.lastName || !rep.email)) ||
                            (listingGroup === "events" &&
                                (!eventName.trim() ||
                                    !eventLink.trim() ||
                                    !startDate ||
                                    !endDate ||
                                    !eventCountry.trim() ||
                                    !eventStateRegion.trim() ||
                                    !eventCity.trim() ||

                                    !agendaHighlights.trim() ||
                                    (!agendaPdfUrl.trim() && !eventAgendaPdfFile) ||
                                    !eventProfile.trim() ||
                                    categoryCount === 0 ||
                                    (startDate && endDate && endDate < startDate) ||
                                    (isSingleDayEventPlan && startDate && endDate !== startDate))) ||
                            (listingGroup === "jobs" &&
                                (!jobTitle.trim() ||
                                    !jobSummary.trim() ||
                                    (!jobDescriptionPdfUrl.trim() && !jobPdfFile) ||
                                    !jobType.trim() ||
                                    !industry.trim() ||
                                    !experienceLevel.trim() ||
                                    !education.trim() ||
                                    !jobCountry.trim() ||
                                    !jobStateRegion.trim() ||
                                    !jobCity.trim() ||
                                    !workModel.trim() ||
                                    !positionLink.trim() ||
                                    categoryCount === 0)) ||
                            (showServiceLocations && countries.length === 0)
                        }
                    >
                        {jobPdfUploading || eventAgendaPdfUploading ? "Uploading PDF…" : processing ? "Saving..." : isUpgradeFlow ? "Save & Continue" : "Save Changes"}
                    </Button>
                </div>
            </div>
        </div>
    );
}

interface UpgradePlanModalProps {
    currentPlan: any;
    currentPlanConfig: any;
    allPlans: Record<string, any>;
    onClose: () => void;
    onUpgrade: (planId: string) => void;
    processing: boolean;
}

function UpgradePlanModal({ currentPlan, currentPlanConfig, allPlans, onClose, onUpgrade, processing }: UpgradePlanModalProps) {
    const [selectedPlan, setSelectedPlan] = useState<string>("");

    const isEventOrJob =
        currentPlan?.collectionName === "eventsCollection" ||
        currentPlan?.collectionName === "jobsCollection" ||
        String(currentPlan?.planId || "").includes("event") ||
        String(currentPlan?.planId || "").includes("job");

    const upgradePlanIds = getAvailablePlanUpgradeIds(currentPlan.planId, currentPlan.collectionName);
    const upgradePlans = upgradePlanIds
        .map((id) => {
            const rawConfig = allPlans[id];
            if (!rawConfig) return [id, null] as const;
            if (isEventOrJob) {
                return [
                    id,
                    {
                        ...rawConfig,
                        label: rawConfig.label.replace(/\s*\(Yearly\)/i, ""),
                        period: "/month",
                    },
                ] as const;
            }
            return [id, rawConfig] as const;
        })
        .filter(([, config]) => Boolean(config))
        .sort((a, b) => {
            const ta = PLAN_UPGRADE_TIER_ORDER[a[0]] || 0;
            const tb = PLAN_UPGRADE_TIER_ORDER[b[0]] || 0;
            if (ta !== tb) return ta - tb;
            if (a[0].includes("_mo") && b[0].includes("_yr")) return -1;
            if (a[0].includes("_yr") && b[0].includes("_mo")) return 1;
            return 0;
        });

    return (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
            <div className="bg-background rounded-2xl border border-foreground/10 w-full max-w-2xl shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
                <div className="px-6 py-5 border-b border-foreground/10 flex items-center justify-between shrink-0">
                    <h2 className="text-xl font-bold text-foreground">Upgrade Plan</h2>
                    <button onClick={onClose} className="text-muted-foreground hover:text-foreground p-1">
                        <X className="w-5 h-5" />
                    </button>
                </div>
                <div className="p-6 space-y-4 overflow-y-auto flex-1">
                    <div className="bg-foreground/5 border border-foreground/10 rounded-lg p-4">
                        <p className="text-sm text-muted-foreground">Current plan</p>
                        <p className="text-lg font-bold text-foreground">{currentPlanConfig?.label}</p>
                        <p className="text-sm text-foreground/80">{currentPlanConfig?.price}{currentPlanConfig?.period}</p>
                    </div>

                    {upgradePlans.length === 0 ? (
                        <div className="text-center py-8">
                            <p className="text-foreground font-medium">You're on the highest tier!</p>
                            <p className="text-sm text-muted-foreground mt-1">There are no higher plans available for upgrade.</p>
                        </div>
                    ) : (
                        <>
                            <p className="text-sm font-medium text-foreground">Select a plan to upgrade to:</p>
                            <div className="space-y-3">
                                {upgradePlans.map(([id, config]) => {
                                    return (
                                        <button
                                            key={id}
                                            onClick={() => setSelectedPlan(id)}
                                            className={`w-full text-left p-4 rounded-xl border-2 transition-all ${selectedPlan === id
                                                ? "border-primary bg-primary/5"
                                                : "border-foreground/10 hover:border-foreground/20 bg-foreground/5"
                                                }`}
                                        >
                                            <div className="flex items-center justify-between">
                                                <div>
                                                    <p className="font-semibold text-foreground flex items-center gap-2">
                                                        {config.label}
                                                        {config.featurePlan && (
                                                            <Badge className="bg-primary/20 text-primary border-primary/30 text-[10px]">
                                                                Includes {config.featurePlan === "home_page" ? "Home Page" : "Landing Page"} Feature
                                                            </Badge>
                                                        )}
                                                    </p>
                                                    <p className="text-xs text-muted-foreground mt-0.5">{config.subtitle}</p>
                                                </div>
                                                <div className="text-right">
                                                    <p className="text-lg font-bold text-foreground">{config.price}<span className="text-sm font-normal text-muted-foreground">{config.period}</span></p>
                                                    <p className="text-xs text-muted-foreground mt-1">
                                                        Prorated charge at checkout
                                                    </p>
                                                </div>
                                            </div>
                                            {selectedPlan === id && config.features && config.features.length > 0 && (
                                                <div className="mt-3 pt-3 border-t border-primary/20 space-y-1.5">
                                                    <p className="text-[11px] font-bold uppercase tracking-wider text-primary">Included Features</p>
                                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1">
                                                        {config.features.map((feat: string, fi: number) => (
                                                            <div key={fi} className="flex items-center gap-1.5 text-xs text-foreground/90">
                                                                <Check className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                                                                <span className="truncate" title={feat}>{feat}</span>
                                                            </div>
                                                        ))}
                                                    </div>
                                                </div>
                                            )}
                                        </button>
                                    );
                                })}
                            </div>
                        </>
                    )}
                </div>

                <div className="px-6 py-4 border-t border-foreground/10 flex justify-end gap-3 shrink-0">
                    <Button variant="ghost" onClick={onClose}>Cancel</Button>
                    <Button onClick={() => onUpgrade(selectedPlan)} disabled={!selectedPlan || processing || upgradePlans.length === 0}>
                        {processing ? "Processing..." : selectedPlan ? "Continue" : "Select a Plan"}
                    </Button>
                </div>
            </div>
        </div>
    );
}

interface CancelPlanModalProps {
    plan: any;
    planConfig: any;
    linkedListing?: any;
    /** Which subscription this modal is cancelling — no combined choice. */
    cancelScope: CancelScope;
    cancelError?: string;
    onClose: () => void;
    onCancel: (scope: CancelScope) => void;
    processing: boolean;
}

function CancelPlanModal({
    plan,
    planConfig,
    linkedListing,
    cancelScope,
    cancelError,
    onClose,
    onCancel,
    processing,
}: CancelPlanModalProps) {
    const featureAlreadyScheduled = isSpotlightCancelPending(linkedListing);
    const hasCancellableFeature =
        hasStandaloneSpotlightAddon(linkedListing, plan?.planId) && !featureAlreadyScheduled;
    const canCancelPlan = !Boolean(plan?.cancelAtPeriodEnd);
    // Only offer the dual choice when both plan and feature can still be cancelled.
    const hasBoth = hasCancellableFeature && canCancelPlan;
    const [selectedScope, setSelectedScope] = useState<CancelScope>(
        cancelScope === "feature" ? "feature" : "plan"
    );

    const resolvedScope: CancelScope = hasBoth ? selectedScope : (canCancelPlan ? "plan" : cancelScope);
    const isFeatureCancel = resolvedScope === "feature" && hasCancellableFeature;
    const actionUnavailable =
        (resolvedScope === "feature" && !hasCancellableFeature) ||
        (resolvedScope !== "feature" && !canCancelPlan);

    const spotlightLabel =
        FEATURE_PLANS.find(
            (f) =>
                f.id ===
                String(
                    linkedListing?.selectedAddon ||
                    linkedListing?.featuredPlacement ||
                    ""
                ).trim()
        )?.label || "Feature add-on";

    const isJobOrEvent =
        isEventOrJobListing(plan?.planId, linkedListing) ||
        plan?.collectionName === "jobsCollection" ||
        plan?.collectionName === "eventsCollection" ||
        linkedListing?.selectedGroup === "events" ||
        linkedListing?.selectedGroup === "jobs";
    const hasPurchasedFeatureAddon = Boolean(
        !isJobOrEvent &&
        hasStandaloneSpotlightAddon(linkedListing, plan?.planId) &&
        !isSpotlightAccessEnded(linkedListing)
    );

    return (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
            <div className="bg-background rounded-2xl border border-foreground/10 w-full max-w-md shadow-2xl overflow-hidden">
                <div className="px-6 pt-5 pb-2 flex items-center justify-end">
                    <button
                        type="button"
                        onClick={onClose}
                        className="text-muted-foreground hover:text-foreground p-1"
                        aria-label="Close"
                    >
                        <X className="w-5 h-5" />
                    </button>
                </div>
                <div className="px-6 pb-6 space-y-4">
                    {hasBoth ? (
                        <>
                            <p className="text-sm text-foreground">
                                You have an active <span className="font-semibold">feature add-on</span> on this listing, plus your <span className="font-semibold">{planConfig?.label || "Standard"}</span> plan. Choose what to cancel.
                            </p>

                            <div className="space-y-3 pt-1">
                                <button
                                    type="button"
                                    onClick={() => setSelectedScope("feature")}
                                    className={`w-full text-left p-4 rounded-xl border-2 transition-all ${
                                        selectedScope === "feature"
                                            ? "border-primary bg-primary/5"
                                            : "border-foreground/10 hover:border-foreground/20 bg-foreground/5"
                                    }`}
                                >
                                    <p className="font-semibold text-foreground text-sm">
                                        Cancel Feature Add-on Only
                                    </p>
                                    <p className="text-xs text-muted-foreground mt-0.5">
                                        Your plan keeps billing until you cancel it separately.
                                    </p>
                                </button>

                                <button
                                    type="button"
                                    onClick={() => setSelectedScope("plan")}
                                    className={`w-full text-left p-4 rounded-xl border-2 transition-all ${
                                        selectedScope === "plan"
                                            ? "border-primary bg-primary/5"
                                            : "border-foreground/10 hover:border-foreground/20 bg-foreground/5"
                                    }`}
                                >
                                    <p className="font-semibold text-foreground text-sm">
                                        Cancel Plan
                                    </p>
                                    <p className="text-xs text-muted-foreground mt-0.5">
                                        Also ends any associated feature. If feature renewal date is after the plan, it will end on the plan date.
                                    </p>
                                </button>
                            </div>
                        </>
                    ) : (
                        <p className="text-base text-foreground">
                            Cancel your <span className="font-semibold">{isFeatureCancel ? spotlightLabel : (planConfig?.label || "listing")}</span> {isFeatureCancel ? "feature add-on" : "plan subscription"}?
                            {!isFeatureCancel && hasPurchasedFeatureAddon && (
                                <> Also ends any associated feature. If feature renewal date is after the plan, it will end on the plan date.</>
                            )}
                        </p>
                    )}

                    <div className="bg-foreground/5 border border-foreground/10 rounded-lg p-4">
                        <p className="text-sm text-foreground">
                            {!isFeatureCancel && isInPaymentGrace(plan) ? (
                                <>Your last payment did not go through, so this plan ends now. You will not be charged for it.</>
                            ) : isFeatureCancel ? (
                                <>Your feature stays active until the end of the paid period, after that it won&apos;t renew.</>
                            ) : hasPurchasedFeatureAddon ? (
                                <>Your plan stays active until the end of the paid period. Any associated feature also ends and will not renew.</>
                            ) : (
                                <>Your plan stays active until the end of the paid period. After that, access tied to this plan ends unless you purchase again.</>
                            )}
                        </p>
                    </div>

                    {actionUnavailable && (
                        <p className="text-sm text-muted-foreground">
                            This is already scheduled to end. There is nothing further to cancel.
                        </p>
                    )}

                    {cancelError && (
                        <p className="text-sm text-destructive">{cancelError}</p>
                    )}
                </div>
                <div className="px-6 py-4 border-t border-foreground/10 flex justify-end gap-3">
                    <Button variant="ghost" onClick={onClose}>
                        Keep
                    </Button>
                    <Button
                        variant="destructive"
                        onClick={() => onCancel(isFeatureCancel ? "feature" : "plan")}
                        disabled={processing || actionUnavailable}
                    >
                        {processing
                            ? "Cancelling..."
                            : isFeatureCancel
                                ? "Cancel Feature"
                                : "Cancel Plan"}
                    </Button>
                </div>
            </div>
        </div>
    );
}

interface UpgradeFeaturePlanModalProps {
    currentAddonId: string;
    planId?: string;
    listing?: any;
    featurePlans?: any[];
    onClose: () => void;
    onPurchase: (featureId: string) => void;
    processing: boolean;
}

function UpgradeFeaturePlanModal({ currentAddonId, planId, listing, featurePlans, onClose, onPurchase, processing }: UpgradeFeaturePlanModalProps) {
    const [selectedFeature, setSelectedFeature] = useState<string>("");
    const availablePlans = featurePlans || FEATURE_PLANS;
    const targets = availablePlans.filter((fp) =>
        getFeatureUpgradeTargets(currentAddonId, planId, listing).includes(fp.id),
    );

    return (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
            <div className="bg-background rounded-2xl border border-foreground/10 w-full max-w-2xl shadow-2xl overflow-hidden">
                <div className="px-6 py-5 border-b border-foreground/10 flex items-center justify-between">
                    <div>
                        <h2 className="text-xl font-bold text-foreground">
                            Upgrade Feature
                        </h2>
                    </div>
                    <button type="button" onClick={onClose} className="text-muted-foreground hover:text-foreground p-1">
                        <X className="w-5 h-5" />
                    </button>
                </div>
                <div className="p-6 space-y-4">
                    <p className="text-muted-foreground text-sm">
                        Choose a higher tier. You are charged only the difference in list price (handled at checkout).
                        {currentAddonId === "landing_page" ? (
                            <>
                                {" "}
                                <span className="text-foreground/80">
                                    Home Page replaces Landing Page (module Featured is removed). Choose Both if you want to keep Landing and add Home.
                                </span>
                            </>
                        ) : null}
                    </p>
                    {targets.length === 0 ? (
                        <p className="text-sm text-muted-foreground">You are already on the highest feature tier.</p>
                    ) : (
                        <div className="space-y-3">
                            {targets.map((fp) => {
                                const isSelected = selectedFeature === fp.id;
                                return (
                                    <button
                                        key={fp.id}
                                        type="button"
                                        onClick={() => setSelectedFeature(fp.id)}
                                        className={`w-full text-left p-4 rounded-xl border-2 transition-all ${isSelected
                                            ? "border-primary bg-primary/5"
                                            : "border-foreground/10 hover:border-foreground/20 bg-foreground/5"
                                            }`}
                                    >
                                        <div className="flex items-center justify-between gap-4">
                                            <div>
                                                <p className="font-semibold text-foreground text-base">{fp.label}</p>
                                                {fp.description && (
                                                    <p className="text-xs text-muted-foreground mt-0.5">{fp.description}</p>
                                                )}
                                                <div className="flex items-center gap-3 mt-1.5 text-xs text-muted-foreground">
                                                    {fp.durationDays && (
                                                        <span className="inline-flex items-center gap-1 font-medium text-foreground/80">
                                                            <Calendar className="w-3.5 h-3.5 text-primary" />
                                                            Duration: {fp.durationDays} days
                                                        </span>
                                                    )}
                                                </div>
                                            </div>
                                            <div className="text-right shrink-0">
                                                <p className="text-lg font-bold text-foreground">
                                                    {fp.price}<span className="text-xs font-normal text-muted-foreground">/month</span>
                                                </p>
                                                <p className="text-xs text-muted-foreground mt-1">
                                                    Prorated charge at checkout
                                                </p>
                                            </div>
                                        </div>
                                    </button>
                                );
                            })}
                        </div>
                    )}
                </div>
                <div className="px-6 py-4 border-t border-foreground/10 flex justify-end gap-3">
                    <Button variant="ghost" onClick={onClose}>Cancel</Button>
                    <Button onClick={() => onPurchase(selectedFeature)} disabled={!selectedFeature || processing || targets.length === 0}>
                        {processing ? "Processing..." : "Continue to Payment"}
                    </Button>
                </div>
            </div>
        </div>
    );
}

interface AddFeaturePlanModalProps {
    plan: any;
    listing: any;
    featurePlans: any[];
    onClose: () => void;
    onPurchase: (featureId: string) => void;
    processing: boolean;
}

function AddFeaturePlanModal({ featurePlans, onClose, onPurchase, processing }: AddFeaturePlanModalProps) {
    const [selectedFeature, setSelectedFeature] = useState<string>("");

    return (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
            <div className="bg-background rounded-2xl border border-foreground/10 w-full max-w-2xl shadow-2xl overflow-hidden">
                <div className="px-6 py-5 border-b border-foreground/10 flex items-center justify-between">
                    <div>
                        <h2 className="text-xl font-bold text-foreground">
                            Add Feature Plan
                        </h2>
                    </div>
                    <button onClick={onClose} className="text-muted-foreground hover:text-foreground p-1">
                        <X className="w-5 h-5" />
                    </button>
                </div>
                <div className="p-6 space-y-4">
                    <p className="text-muted-foreground text-sm">
                        Boost your visibility by featuring your listing on the landing page or home page.
                    </p>
                    <div className="space-y-3">
                        {featurePlans.map(fp => {
                            const isSelected = selectedFeature === fp.id;
                            return (
                                <button
                                    key={fp.id}
                                    onClick={() => setSelectedFeature(fp.id)}
                                    className={`w-full text-left p-4 rounded-xl border-2 transition-all ${isSelected
                                        ? "border-primary bg-primary/5"
                                        : "border-foreground/10 hover:border-foreground/20 bg-foreground/5"
                                        }`}
                                >
                                    <div className="flex items-center justify-between gap-4">
                                        <div>
                                            <p className="font-semibold text-foreground text-base">{fp.label}</p>
                                            {fp.description && (
                                                <p className="text-xs text-muted-foreground mt-0.5">{fp.description}</p>
                                            )}
                                            <div className="flex items-center gap-3 mt-1.5 text-xs text-muted-foreground">
                                                {fp.durationDays && (
                                                    <span className="inline-flex items-center gap-1 font-medium text-foreground/80">
                                                        <Calendar className="w-3.5 h-3.5 text-primary" />
                                                        Duration: {fp.durationDays} days
                                                    </span>
                                                )}
                                            </div>
                                        </div>
                                        <div className="text-right shrink-0">
                                            <p className="text-lg font-bold text-foreground">
                                                {fp.price}<span className="text-xs font-normal text-muted-foreground">/month</span>
                                            </p>
                                        </div>
                                    </div>
                                </button>
                            );
                        })}
                    </div>
                </div>
                <div className="px-6 py-4 border-t border-foreground/10 flex justify-end gap-3">
                    <Button variant="ghost" onClick={onClose}>Cancel</Button>
                    <Button onClick={() => onPurchase(selectedFeature)} disabled={!selectedFeature || processing}>
                        {processing ? "Processing..." : "Purchase Feature"}
                    </Button>
                </div>
            </div>
        </div>
    );
}
