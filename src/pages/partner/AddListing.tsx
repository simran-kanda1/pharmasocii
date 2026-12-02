import { useState, useEffect, useMemo } from "react";
import { authedFetch } from "@/lib/authedFetch";
import { clampAtWord, limitCounterClass, LISTING_DESCRIPTION_MAX } from "@/lib/textLimits";
import { useNavigate, useParams } from "react-router-dom";
import { Building2, ArrowLeft, ArrowRight, ChevronRight, ChevronDown, Check, X, Info, Calendar, Briefcase, Users , FileText} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import {
    Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { auth, db } from "@/firebase";
import { doc, getDoc, collection, addDoc, serverTimestamp, getDocs, query, where } from "firebase/firestore";
import { logActivity } from "@/lib/auditLogger";
import { API_BASE_URL } from "@/apiConfig";
import { buildDisplayCategoryFields, sanitizeLowestLevelSelections } from "@/lib/categorySelection";
import { uploadJobDescriptionPdf, uploadEventAgendaPdf, validateJobDescriptionPdf } from "@/lib/jobDescriptionUpload";


import {
    useDirectoryCategories,
} from "@/hooks/useDirectoryCategories";
import type {
    SubcategoryEntry,
} from "@/lib/defaultDirectoryCategories";
import { REGION_COUNTRY_MAP, SERVICE_COUNTRIES, SERVICE_REGIONS } from "@/constants/regions";
import { getFriendlyErrorMessage } from "@/lib/errorHandler";
import { usePlansConfig } from "@/hooks/usePlansConfig";

// ─── Group config ───
const GROUP_CONFIG: Record<string, { label: string; icon: any; dbGroup: string; collectionName: string }> = {
    offerings: { label: "Business Offering", icon: Building2, dbGroup: "business_offerings", collectionName: "businessOfferingsCollection" },
    consulting: { label: "Consulting Service", icon: Users, dbGroup: "consulting", collectionName: "consultingServicesCollection" },
    events: { label: "Event Listing", icon: Calendar, dbGroup: "events", collectionName: "eventsCollection" },
    jobs: { label: "Job Listing", icon: Briefcase, dbGroup: "jobs", collectionName: "jobsCollection" },
};

// ─── Company Representative ───
interface CompanyRepresentative { firstName: string; lastName: string; email: string; }

const normalizeRepresentative = (rep: any): CompanyRepresentative | null => {
    const firstName = (rep?.firstName || "").trim();
    const lastName = (rep?.lastName || "").trim();
    const email = (rep?.email || "").trim();
    if (!firstName || !lastName || !email) return null;
    return { firstName, lastName, email };
};

const representativeKey = (rep: CompanyRepresentative): string =>
    `${rep.firstName.toLowerCase()}|${rep.lastName.toLowerCase()}|${rep.email.toLowerCase()}`;



const AGENDA_HIGHLIGHTS_MAX = 500;

const BSL_LEVELS = ["1", "2", "3", "4"];
const CERTIFICATIONS = ["CE", "GMP", "ISO 9001", "ISO 13485", "Others"];
const OTHER_CERT_OPTION = "Others";

const getSubLabel = (entry: SubcategoryEntry): string => typeof entry === "string" ? entry : entry.label;
const hasSubSub = (entry: SubcategoryEntry): entry is { label: string; subSubcategories: string[] } => typeof entry !== "string";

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

const isPlanBillingLive = (plan: any): boolean => {
    if (plan?.active === false) return false;
    const end = getPlanPeriodEndDate(plan);
    if (end && end.getTime() < Date.now()) return false;
    return true;
};

const inferPlanGroup = (plan: any): string => {
    if (plan?.group) return plan.group;
    if (plan?.collectionName === "businessOfferingsCollection") return "business_offerings";
    if (plan?.collectionName === "consultingServicesCollection" || plan?.collectionName === "consultingCollection") return "consulting";
    if (plan?.collectionName === "eventsCollection") return "events";
    if (plan?.collectionName === "jobsCollection") return "jobs";
    return "";
};

const getGroupPurchaseLock = (plans: any[], group: "business_offerings" | "consulting") => {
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

// ─── Reusable MultiSelect Dropdown ───
function MultiSelectDropdown({ label, items, selected, onToggle, open, onToggleOpen, disabled, search, setSearch, filteredItems }: {
    label: string; items?: string[]; selected: string[]; onToggle: (v: string) => void;
    open: boolean; onToggleOpen: () => void; disabled?: (item: string) => boolean;
    search?: string; setSearch?: (v: string) => void; filteredItems?: string[];
}) {
    const displayItems = filteredItems || items || [];
    return (
        <div className="relative">
            <button type="button" onClick={onToggleOpen}
                className="w-full h-10 px-3 text-left text-sm bg-muted/40 border border-foreground/10 rounded-md flex items-center justify-between hover:border-primary/50 transition-colors">
                <span className="text-muted-foreground truncate">
                    {selected.length > 0 ? `${selected.length} selected` : `Choose your ${label.toUpperCase() === 'BSL' ? 'BSL' : label} (multi-select enabled)${label.toLowerCase() === 'service regions' ? ' - Premium plus plans only' : ''}`}
                </span>
                <ChevronDown className={`w-4 h-4 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`} />
            </button>
            {open && (
                <div className="absolute z-50 w-full mt-1 bg-background border border-foreground/10 rounded-lg shadow-xl max-h-60 overflow-y-auto">
                    {setSearch && (
                        <div className="p-2 border-b border-foreground/10">
                            <Input placeholder="Search..." value={search} onChange={e => setSearch(e.target.value)} className="h-8 text-sm bg-muted/30 border-foreground/10" autoFocus />
                        </div>
                    )}
                    {displayItems.map(item => (
                        <button key={item} type="button" onClick={() => onToggle(item)}
                            disabled={disabled ? disabled(item) : false}
                            className={`w-full px-3 py-2 text-left text-sm flex items-center gap-2 hover:bg-primary/10 transition-colors ${disabled?.(item) ? "opacity-40 cursor-not-allowed" : "cursor-pointer"}`}>
                            <div className={`w-4 h-4 rounded border flex items-center justify-center text-xs transition-colors ${selected.includes(item) ? "bg-primary border-primary text-primary-foreground" : "border-foreground/20"}`}>
                                {selected.includes(item) && <Check className="w-3 h-3" />}
                            </div>
                            {label.toUpperCase() === 'BSL' && !item.startsWith('BSL') ? `BSL-${item}` : item}
                        </button>
                    ))}
                </div>
            )}
            {selected.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mt-2">
                    {[...selected].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true })).map(v => (
                        <span key={v} onClick={() => onToggle(v)} className="inline-flex items-center gap-1 px-2 py-0.5 bg-primary/10 text-primary text-xs rounded-full cursor-pointer hover:bg-primary/20 transition-colors">
                            {v} <X className="w-3 h-3" />
                        </span>
                    ))}
                </div>
            )}
        </div>
    );
}

export default function AddListing() {
    const navigate = useNavigate();
    const { getCategoriesForGroup } = useDirectoryCategories();
    const { type } = useParams<{ type: string }>();
    const groupKey = type || "offerings";
    const config = GROUP_CONFIG[groupKey];
    const dbGroup = config?.dbGroup || "business_offerings";

    const [isLoading, setIsLoading] = useState(false);
    const [error, setError] = useState("");
    const [groupPurchaseLock, setGroupPurchaseLock] = useState<{ blocked: boolean; blockedUntil: Date | null }>({ blocked: false, blockedUntil: null });
    const [showPlanDetails, setShowPlanDetails] = useState(false);
    const { config: plansConfig, getLimitsForPlanId, getFeaturesForPlanId } = usePlansConfig();

    // ─── Plan selection ───
    const [plan, setPlan] = useState("");


    // ─── Company info (pre-filled from partner doc) ───
    const [companyName, setCompanyName] = useState("");
    const [companyProfile, setCompanyProfile] = useState("");
    const [businessAddress, setBusinessAddress] = useState("");
    const [businessCountry, setBusinessCountry] = useState("");
    const [companyWebsite, setCompanyWebsite] = useState("");

    // ─── Business Offerings fields ───
    const [selectedBSL, setSelectedBSL] = useState<string[]>([]);
    const [selectedCerts, setSelectedCerts] = useState<string[]>([]);
    const [otherCertText, setOtherCertText] = useState("");
    const [showOtherCertInput, setShowOtherCertInput] = useState(false);
    const [selectedRegions, setSelectedRegions] = useState<string[]>([]);
    const [selectedCountries, setSelectedCountries] = useState<string[]>([]);
    const [companyRepresentatives, setCompanyRepresentatives] = useState<CompanyRepresentative[]>([]);
    const [availableRepresentatives, setAvailableRepresentatives] = useState<CompanyRepresentative[]>([]);

    // ─── Event fields ───
    const [eventData, setEventData] = useState({
        eventName: "", eventLink: "", startDate: "", endDate: "", eventCountry: "", stateRegion: "", city: "", eventProfile: "", agendaHighlights: "", agendaPdfUrl: ""
    });

    // ─── Job fields ───
    const [jobData, setJobData] = useState({
        jobTitle: "", industry: "", positionType: "", experienceLevel: "",
        positionLink: "", jobCountry: "", stateRegion: "", city: "", location: "", jobSummary: "",
        education: "", workModel: "", applicationDeadline: "", jobDescriptionPdfUrl: "",
        companyWebsiteLink: "", linkedInJob: "",
    });

    // ─── Category tree state ───
    const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
    const [selectedSubcategories, setSelectedSubcategories] = useState<string[]>([]);
    const [selectedSubSubcategories, setSelectedSubSubcategories] = useState<string[]>([]);
    const [expandedCategories, setExpandedCategories] = useState<string[]>([]);
    const [expandedSubcategories, setExpandedSubcategories] = useState<string[]>([]);

    // ─── Multiselect UI toggles ───
    const [showBSLDropdown, setShowBSLDropdown] = useState(false);
    const [showCertsDropdown, setShowCertsDropdown] = useState(false);
    const [showRegionsDropdown, setShowRegionsDropdown] = useState(false);
    const [showCountriesDropdown, setShowCountriesDropdown] = useState(false);
    const [countrySearch, setCountrySearch] = useState("");
    const [jobPdfFile, setJobPdfFile] = useState<File | null>(null);
    const [eventAgendaPdfFile, setEventAgendaPdfFile] = useState<File | null>(null);

    // Load partner data
    useEffect(() => {
        const fetchPartner = async () => {
            if (auth.currentUser) {
                const docSnap = await getDoc(doc(db, "partnersCollection", auth.currentUser.uid));
                if (docSnap.exists()) {
                    const d = docSnap.data();
                    setCompanyName(d.businessName || "");
                    setCompanyProfile(d.companyProfileText || "");
                    setBusinessAddress(d.businessAddress || "");
                    setBusinessCountry(d.businessCountry || "");
                    setCompanyWebsite(d.companyWebsite || d.website || "");
                    const [altFName, ...altLNames] = ((d.secondaryName || "") as string).split(" ");
                    const altRep = normalizeRepresentative({
                        firstName: d.secondaryFirstName || altFName || "",
                        lastName: d.secondaryLastName || altLNames.join(" ") || "",
                        email: d.secondaryEmail || "",
                    });
                    const partnerDocReps = Array.isArray(d.companyRepresentatives)
                        ? d.companyRepresentatives.map(normalizeRepresentative).filter(Boolean) as CompanyRepresentative[]
                        : [];

                    const listingResults = await Promise.allSettled([
                        getDocs(collection(doc(db, "partnersCollection", auth.currentUser.uid), "businessOfferingsCollection")),
                        getDocs(query(collection(db, "consultingServicesCollection"), where("partnerId", "==", auth.currentUser.uid))),
                        getDocs(query(collection(db, "eventsCollection"), where("partnerId", "==", auth.currentUser.uid))),
                        getDocs(query(collection(db, "jobsCollection"), where("partnerId", "==", auth.currentUser.uid))),
                    ]);
                    const listingReps = listingResults
                        .filter((result): result is PromiseFulfilledResult<any> => result.status === "fulfilled")
                        .flatMap((result) => result.value.docs.map((docItem: any) => docItem.data()))
                        .flatMap((listingData: any) => Array.isArray(listingData.companyRepresentatives) ? listingData.companyRepresentatives : [])
                        .map(normalizeRepresentative)
                        .filter(Boolean) as CompanyRepresentative[];

                    const allSuggestions = [...partnerDocReps, ...listingReps, ...(altRep ? [altRep] : [])];
                    const seen = new Set<string>();
                    const uniqueSuggestions = allSuggestions.filter((rep) => {
                        const key = representativeKey(rep);
                        if (seen.has(key)) return false;
                        seen.add(key);
                        return true;
                    });
                    setAvailableRepresentatives(uniqueSuggestions);

                    // Pre-populate with partner's representatives if available
                    if (partnerDocReps.length > 0) {
                        setCompanyRepresentatives(partnerDocReps);
                    } else if (uniqueSuggestions.length > 0) {
                        setCompanyRepresentatives(uniqueSuggestions);
                    }
                }

                if (dbGroup === "business_offerings" || dbGroup === "consulting") {
                    const plansSnap = await getDocs(collection(doc(db, "partnersCollection", auth.currentUser.uid), "planCollection"));
                    const plans = plansSnap.docs.map((d) => d.data());
                    const lock = getGroupPurchaseLock(plans, dbGroup);
                    setGroupPurchaseLock(lock);
                    if (lock.blocked) {
                        const nextDate = lock.blockedUntil?.toLocaleDateString();
                        setError(
                            nextDate
                                ? `You can add another ${dbGroup === "business_offerings" ? "Business Offering" : "Consulting Service"} after ${nextDate}.`
                                : `You can only have one active ${dbGroup === "business_offerings" ? "Business Offering" : "Consulting Service"} at a time.`
                        );
                    }
                } else {
                    setGroupPurchaseLock({ blocked: false, blockedUntil: null });
                }
            }
        };
        fetchPartner();
    }, [dbGroup]);

    useEffect(() => {
        if (plan !== "basic_event" || !eventData.startDate) return;
        setEventData((prev) => (prev.endDate === prev.startDate ? prev : { ...prev, endDate: prev.startDate }));
    }, [plan, eventData.startDate]);

    // ─── Plan limits ───
    const currentLimits = plan ? getLimitsForPlanId(plan) : { maxCategories: 0, maxCountries: 0 };
    const canUseRegionHelper = currentLimits.maxCountries === -1;

    // ─── Category count ───
    // Count directly from current selections so repeated labels in taxonomy
    // (common in consulting categories) do not get counted multiple times.
    const categoryCount = useMemo(() => {
        const selectedUnits = new Set<string>();
        selectedCategories.forEach((cat) => selectedUnits.add(`cat:${cat}`));
        selectedSubcategories.forEach((sub) => selectedUnits.add(`sub:${sub}`));
        selectedSubSubcategories.forEach((subSub) => selectedUnits.add(`subsub:${subSub}`));
        return selectedUnits.size;
    }, [selectedCategories, selectedSubcategories, selectedSubSubcategories]);

    const isCategoryLimitReached = currentLimits.maxCategories !== -1 && categoryCount >= currentLimits.maxCategories;
    const isCountryLimitReached = currentLimits.maxCountries !== -1 && selectedCountries.length >= currentLimits.maxCountries;




    const toggleExpandCategory = (cat: string) => setExpandedCategories(prev => prev.includes(cat) ? prev.filter(c => c !== cat) : [...prev, cat]);
    const toggleExpandSubcategory = (sub: string) => setExpandedSubcategories(prev => prev.includes(sub) ? prev.filter(s => s !== sub) : [...prev, sub]);

    const toggleCategorySelection = (cat: string, hasSubs: boolean) => {
        if (hasSubs) { setSelectedCategories(prev => prev.filter(c => c !== cat)); toggleExpandCategory(cat); return; }
        if (selectedCategories.includes(cat)) setSelectedCategories(prev => prev.filter(c => c !== cat));
        else { if (!isCategoryLimitReached) setSelectedCategories(prev => [...prev, cat]); }
    };

    const toggleSubcategorySelection = (cat: string, sub: string, hasSubSubs: boolean) => {
        const compositeKey = `${cat} > ${sub}`;
        if (hasSubSubs) { setSelectedSubcategories(prev => prev.filter(s => s !== compositeKey && s !== sub)); toggleExpandSubcategory(compositeKey); return; }
        const isChecked = selectedSubcategories.includes(compositeKey) || selectedSubcategories.includes(sub);
        if (isChecked) setSelectedSubcategories(prev => prev.filter(s => s !== compositeKey && s !== sub));
        else { if (!isCategoryLimitReached) setSelectedSubcategories(prev => [...prev, compositeKey]); }
    };

    const toggleSubSubcategorySelection = (cat: string, sub: string, subSub: string) => {
        const compositeKey = `${cat} > ${sub} > ${subSub}`;
        const isChecked = selectedSubSubcategories.includes(compositeKey) || selectedSubSubcategories.includes(subSub);
        if (isChecked) setSelectedSubSubcategories(prev => prev.filter(s => s !== compositeKey && s !== subSub));
        else { if (!isCategoryLimitReached) setSelectedSubSubcategories(prev => [...prev, compositeKey]); }
    };

    const toggleBSL = (val: string) => setSelectedBSL(prev => prev.includes(val) ? prev.filter(v => v !== val) : [...prev, val]);
    const dismissOtherCertInput = () => {
        const customValues = otherCertText.split(',').map(s => s.trim().replace(/^other:\s*/i, "")).filter(Boolean);
        setShowOtherCertInput(false);
        setOtherCertText("");
        if (customValues.length > 0) {
            setSelectedCerts(prev => prev.filter(cert => !customValues.some(cv => cv.toLowerCase() === cert.toLowerCase()) && cert !== OTHER_CERT_OPTION && !cert.toLowerCase().startsWith("other:")));
        } else {
            setSelectedCerts(prev => prev.filter(cert => cert !== OTHER_CERT_OPTION && !cert.toLowerCase().startsWith("other:")));
        }
    };
    const toggleCert = (val: string) => {
        if (val === OTHER_CERT_OPTION) {
            setShowCertsDropdown(false);
            if (showOtherCertInput) {
                dismissOtherCertInput();
            } else {
                setShowOtherCertInput(true);
            }
            return;
        }
        const cleanCert = val.trim().replace(/^other:\s*/i, "");
        setSelectedCerts(prev => {
            if (prev.some(c => c.toLowerCase() === cleanCert.toLowerCase())) {
                const next = prev.filter(v => v.toLowerCase() !== cleanCert.toLowerCase());
                const currentOtherList = otherCertText.split(',').map(s => s.trim().replace(/^other:\s*/i, "")).filter(Boolean);
                const matchIdx = currentOtherList.findIndex(s => s.toLowerCase() === cleanCert.toLowerCase());
                if (matchIdx !== -1) {
                    const remainingOthers = currentOtherList.filter((_, i) => i !== matchIdx);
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
        const previousCustomValues = otherCertText.split(',').map(s => s.trim().replace(/^other:\s*/i, "")).filter(Boolean);
        const nextCustomValues = value.split(',').map(s => s.trim().replace(/^other:\s*/i, "")).filter(Boolean);
        setOtherCertText(value);
        setSelectedCerts(prev => {
            const withoutPreviousCustom = prev.filter(cert =>
                !previousCustomValues.some(pc => pc.toLowerCase() === cert.toLowerCase()) &&
                cert !== OTHER_CERT_OPTION &&
                !cert.toLowerCase().startsWith("other:")
            );
            if (nextCustomValues.length === 0) return withoutPreviousCustom;
            return Array.from(new Set([...withoutPreviousCustom, ...nextCustomValues]));
        });
    };
    const toggleRegion = (val: string) => {
        if (!canUseRegionHelper) return;
        const regionCountries = REGION_COUNTRY_MAP[val] || [];
        if (selectedRegions.includes(val)) {
            setSelectedRegions(prev => prev.filter(v => v !== val));
            setSelectedCountries(prev => prev.filter(country => !regionCountries.includes(country)));
            return;
        }
        setSelectedRegions(prev => [...prev, val]);
        setSelectedCountries(prev => [...new Set([...prev, ...regionCountries])]);
    };
    const toggleCountry = (val: string) => {
        if (selectedCountries.includes(val)) setSelectedCountries(prev => prev.filter(v => v !== val));
        else { if (!isCountryLimitReached) setSelectedCountries(prev => [...prev, val]); }
    };

    const addRepresentative = () => {
        setCompanyRepresentatives(prev => [...prev, { firstName: "", lastName: "", email: "" }]);
    };
    const addRepresentativeFromSaved = (rep: CompanyRepresentative) => {
        setCompanyRepresentatives(prev => {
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
        setCompanyRepresentatives(prev => prev.filter((_, i) => i !== index));
    };
    const updateRepresentative = (index: number, field: keyof CompanyRepresentative, value: string) => {
        setCompanyRepresentatives(prev => prev.map((rep, i) => (i === index ? { ...rep, [field]: value } : rep)));
    };

    const getPlansForGroup = () => {
        if (!plansConfig) return [];
        const groupId = dbGroup === "consulting" ? "business_offerings" : dbGroup;
        const groupConfig = plansConfig.groups.find(g => g.id === groupId);
        if (!groupConfig) return [];

        const options = [];
        for (const p of groupConfig.plans) {
            if (p.stripeMonthlyId) {
                options.push({
                    value: p.stripeMonthlyId,
                    label: `${p.badge}${groupConfig.hasAnnualToggle ? " (Monthly)" : ""} - $${p.monthlyPrice.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${groupConfig.hasAnnualToggle ? "" : "/mo"}`
                });
            }
            if (p.stripeYearlyId && groupConfig.hasAnnualToggle) {
                options.push({
                    value: p.stripeYearlyId,
                    label: `${p.badge} (Yearly) - $${p.yearlyTotalPrice.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                });
            }
        }
        return options;
    };



    const getPlanDetailsText = (planId: string): string[] => {
        return getFeaturesForPlanId(planId);
    };

    const filteredCountries = SERVICE_COUNTRIES.filter(c => c.toLowerCase().includes(countrySearch.toLowerCase()));

    // ─── Submit: save listing + redirect to Stripe ───
    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setError("");

        if (groupPurchaseLock.blocked) {
            const nextDate = groupPurchaseLock.blockedUntil?.toLocaleDateString();
            setError(
                nextDate
                    ? `You can add another ${dbGroup === "business_offerings" ? "Business Offering" : "Consulting Service"} after ${nextDate}.`
                    : `You can only have one active ${dbGroup === "business_offerings" ? "Business Offering" : "Consulting Service"} at a time.`
            );
            return;
        }

        if (!plan) { setError("Please select a plan before continuing."); return; }
        const normalizedRepresentatives = companyRepresentatives
            .map((rep) => ({
                firstName: rep.firstName.trim(),
                lastName: rep.lastName.trim(),
                email: rep.email.trim(),
            }))
            .filter((rep) => rep.firstName || rep.lastName || rep.email);
        const hasInvalidRepresentative = normalizedRepresentatives.some(
            (rep) => !rep.firstName || !rep.lastName || !rep.email
        );
        if (hasInvalidRepresentative) {
            setError("Each company representative must include first name, last name, and email.");
            return;
        }

        if (dbGroup === "business_offerings" || dbGroup === "consulting") {
            if (categoryCount === 0) {
                setError("Select at least one category.");
                return;
            }
            if (selectedCountries.length === 0) {
                setError("Select at least one service country.");
                return;
            }
            if (currentLimits.maxCountries !== -1 && selectedCountries.length > currentLimits.maxCountries) {
                setError(`Your plan allows at most ${currentLimits.maxCountries} service countr${currentLimits.maxCountries === 1 ? "y" : "ies"}.`);
                return;
            }
            if (currentLimits.maxCategories !== -1 && categoryCount > currentLimits.maxCategories) {
                setError(`Your plan allows at most ${currentLimits.maxCategories} area${currentLimits.maxCategories === 1 ? "" : "s"}.`);
                return;
            }
            if (!companyProfile.trim()) {
                setError("Please enter your company profile.");
                return;
            }
        }

        if (dbGroup === "events") {
            const { eventName, eventLink, startDate, endDate, eventCountry, stateRegion, city, eventProfile, agendaHighlights, agendaPdfUrl } = eventData;
            const highlights = agendaHighlights.trim();
            const hasAgendaPdf = !!eventAgendaPdfFile || agendaPdfUrl.trim().length > 0;
            if (
                !eventName.trim() ||
                !eventLink.trim() ||
                !startDate ||
                !endDate ||
                !eventCountry ||
                !stateRegion.trim() ||
                !city.trim() ||
                !eventProfile.trim() ||
                !highlights ||
                !hasAgendaPdf
            ) {
                setError("Please complete all required event fields (highlights, agenda PDF upload or URL, and categories).");
                return;
            }
            if (highlights.length > AGENDA_HIGHLIGHTS_MAX) {
                setError(`Agenda highlights must be ${AGENDA_HIGHLIGHTS_MAX} characters or fewer.`);
                return;
            }
            if (categoryCount === 0) {
                setError("Select at least one event category.");
                return;
            }
            if (endDate < startDate) {
                setError("End date cannot be before the start date.");
                return;
            }
            if (plan === "basic_event" && endDate !== startDate) {
                setError("Basic events are single-day: end date must match the start date.");
                return;
            }
            if (eventAgendaPdfFile) {
                const pdfErr = validateJobDescriptionPdf(eventAgendaPdfFile);
                if (pdfErr) {
                    setError(pdfErr);
                    return;
                }
            }
        }

        if (dbGroup === "jobs") {
            const j = jobData;
            const hasPdf = !!jobPdfFile || j.jobDescriptionPdfUrl.trim().length > 0;
            if (
                !j.jobTitle.trim() ||
                !j.jobSummary.trim() ||
                !hasPdf ||
                !j.positionType.trim() ||
                !j.industry.trim() ||
                !j.experienceLevel.trim() ||
                !j.jobCountry.trim() ||
                !j.stateRegion?.trim() ||
                !j.city?.trim() ||
                !j.workModel.trim() ||
                !j.positionLink.trim() ||
                !j.education.trim()
            ) {
                setError("Please complete all required job fields (including industry, experience, education, categories, summary, PDF, job type, country, region, city, work model, and apply link).");
                return;
            }
            if (categoryCount === 0) {
                setError("Select at least one job category.");
                return;
            }
            if (jobPdfFile) {
                const pdfErr = validateJobDescriptionPdf(jobPdfFile);
                if (pdfErr) {
                    setError(pdfErr);
                    return;
                }
            }
        }

        try {
            if (!auth.currentUser) throw new Error("No authenticated user found. Please login.");
            setIsLoading(true);

            // Build listing data
            const normalizedCertifications = Array.from(
                new Set(
                    selectedCerts
                        .map(cert => cert.trim().replace(/^other:\s*/i, ""))
                        .filter(cert => cert && cert !== OTHER_CERT_OPTION)
                )
            ).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }));
            const sanitizedSelections = sanitizeLowestLevelSelections(
                getCategoriesForGroup(dbGroup) as any,
                selectedCategories,
                selectedSubcategories,
                selectedSubSubcategories
            );
            const categoryDisplayFields = buildDisplayCategoryFields(
                getCategoriesForGroup(dbGroup) as any,
                sanitizedSelections.selectedCategories,
                sanitizedSelections.selectedSubcategories,
                sanitizedSelections.selectedSubSubcategories
            );
            let jobDescriptionPdfResolved = jobData.jobDescriptionPdfUrl.trim();
            if (dbGroup === "jobs" && jobPdfFile && auth.currentUser) {
                jobDescriptionPdfResolved = await uploadJobDescriptionPdf(auth.currentUser.uid, jobPdfFile, null);
            }
            let eventAgendaPdfResolved = eventData.agendaPdfUrl.trim();
            if (dbGroup === "events" && eventAgendaPdfFile && auth.currentUser) {
                eventAgendaPdfResolved = await uploadEventAgendaPdf(auth.currentUser.uid, eventAgendaPdfFile, null);
            }

            const listingData: Record<string, any> = {
                partnerId: auth.currentUser.uid,
                businessName: companyName,
                companyWebsite: companyWebsite,
                selectedGroup: dbGroup,
                selectedPlan: plan,
                // Feature add-ons can only be purchased after the base plan is paid.
                selectedAddon: "",
                selectedCategories: sanitizedSelections.selectedCategories,
                selectedSubcategories: sanitizedSelections.selectedSubcategories,
                selectedSubSubcategories: sanitizedSelections.selectedSubSubcategories,
                ...categoryDisplayFields,
                companyRepresentatives: normalizedRepresentatives,
                status: "pending_payment",
                createdAt: serverTimestamp(),
            };

            // Group-specific fields
            if (dbGroup === "business_offerings") {
                Object.assign(listingData, {
                    bioSafetyLevel: selectedBSL, certifications: normalizedCertifications,
                    serviceRegions: selectedRegions, serviceCountries: selectedCountries,
                    companyProfileText: companyProfile, businessAddress, businessCountry,
                });
            } else if (dbGroup === "consulting") {
                Object.assign(listingData, {
                    serviceRegions: selectedRegions, serviceCountries: selectedCountries,
                    companyProfileText: companyProfile, businessAddress, businessCountry,
                });
            } else if (dbGroup === "events") {
                const highlights = eventData.agendaHighlights.trim();
                Object.assign(listingData, {
                    eventName: eventData.eventName,
                    eventLink: eventData.eventLink,
                    startDate: eventData.startDate,
                    endDate: eventData.endDate,
                    eventCountry: eventData.eventCountry,
                    stateRegion: eventData.stateRegion,
                    city: eventData.city,

                    eventProfile: eventData.eventProfile,
                    agendaHighlights: highlights,
                    agendaPdfUrl: eventAgendaPdfResolved,
                    agenda: highlights,
                });
            } else if (dbGroup === "jobs") {
                Object.assign(listingData, {
                    ...jobData,
                    jobDescriptionPdfUrl: jobDescriptionPdfResolved,
                    jobtype: jobData.positionType,
                });
            }

            // Persist listings where the app expects to read them:
            // only business offerings live under partnersCollection/{partnerId}.
            const partnerRef = doc(db, "partnersCollection", auth.currentUser.uid);
            const listingsRef = dbGroup === "business_offerings"
                ? collection(partnerRef, config.collectionName)
                : collection(db, config.collectionName);
            const listingDoc = await addDoc(listingsRef, listingData);

            // Log to Audit Trail (Pending Payment until Stripe Checkout completes)
            const createdListingName =
                eventData.eventName ||
                jobData.jobTitle ||
                companyName ||
                "Unnamed Business";
            await logActivity({
                partnerId: auth.currentUser.uid,
                partnerName: companyName || "Unnamed Business",
                action: "PAYMENT_PENDING",
                details: "Pending checkout payment",
                category: "billing",
                performedBy: "partner",
                metadata: {
                    listingId: listingDoc.id,
                    listingName: createdListingName,
                    group: dbGroup,
                    type: dbGroup,
                    planId: plan,
                    plan,
                    paymentStatus: "Pending",
                    performedBy: "partner",
                }
            });

            // Create Stripe Checkout Session
            const origin = window.location.origin;
            const resp = await authedFetch(`${API_BASE_URL}/api/create-checkout-session`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    planId: plan,
                    group: dbGroup,
                    partnerId: auth.currentUser.uid,
                    partnerEmail: auth.currentUser.email,
                    listingId: listingDoc.id,
                    collectionName: config.collectionName,
                    successUrl: `${origin}/partner/dashboard?payment=success&session_id={CHECKOUT_SESSION_ID}`,
                    cancelUrl: `${origin}/partner/add-listing/${groupKey}?payment=cancelled`,
                }),
            });

            if (!resp.ok) {
                let errMessage = "Failed to communicate with the payment server.";
                try {
                    const errData = await resp.json();
                    errMessage = errData.error || errMessage;
                } catch {
                    // Could not parse JSON, likely a proxy error (backend down)
                    errMessage = `Server error ${resp.status}: The backend API might be offline. Please ensure the server is running.`;
                }
                throw new Error(errMessage);
            }

            const data = await resp.json();

            // Redirect to Stripe Checkout
            window.location.href = data.url;

        } catch (err: any) {
            console.error(err);
            setError(getFriendlyErrorMessage(err, "An error occurred. Please try again."));
            setIsLoading(false);
        }
    };

    // ─── Render category tree ───
    function renderCategoryTree() {
        const catDict = getCategoriesForGroup(dbGroup);
        if (!catDict) return null;
        const isBusinessGroup = dbGroup === "business_offerings";

        return Object.entries(catDict).sort(([a], [b]) => a.localeCompare(b, undefined, { sensitivity: "base" })).map(([cat, subs]) => {
            const hasSubs = subs.length > 0;
            const isExpanded = expandedCategories.includes(cat);
            const isParentSelected = selectedCategories.includes(cat);

            const isAnySubSelected = hasSubs && subs.some((entry) => {
                const subLabel = getSubLabel(entry);
                const isNested = isBusinessGroup && hasSubSub(entry);
                const compositeSubKey = `${cat} > ${subLabel}`;
                if (selectedSubcategories.includes(compositeSubKey) || selectedSubcategories.includes(subLabel)) return true;
                if (isNested && entry.subSubcategories) {
                    return entry.subSubcategories.some((ss) => {
                        const compositeSsKey = `${cat} > ${subLabel} > ${ss}`;
                        return selectedSubSubcategories.includes(compositeSsKey) || selectedSubSubcategories.includes(ss);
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
                            <Checkbox id={`cat-${cat}`} checked={hasSubs ? isAnySubSelected : isParentSelected}
                                onCheckedChange={() => toggleCategorySelection(cat, hasSubs)}
                                disabled={!hasSubs && !isParentSelected && isCategoryLimitReached}
                                className={hasSubs && isAnySubSelected ? "border-green-500 data-[state=checked]:bg-green-600 data-[state=checked]:border-green-600" : ""} />
                            <label htmlFor={`cat-${cat}`} className={`text-sm leading-none cursor-pointer ${"font-normal text-foreground/80"}`}>{cat}</label>
                        </div>
                    </div>
                    {hasSubs && isExpanded && (
                        <div className="ml-8 pl-3 border-l-2 border-green-500/30 space-y-1 mb-2">
                            {[...(subs || [])].sort((a, b) => getSubLabel(a).localeCompare(getSubLabel(b), undefined, { sensitivity: "base" })).map((entry: SubcategoryEntry) => {
                                const subLabel = getSubLabel(entry);
                                const isNested = isBusinessGroup && hasSubSub(entry);
                                const compositeSubKey = `${cat} > ${subLabel}`;
                                const isSubChecked = selectedSubcategories.includes(compositeSubKey) || selectedSubcategories.includes(subLabel);
                                const isSubExpanded = expandedSubcategories.includes(compositeSubKey) || expandedSubcategories.includes(subLabel);
                                return (
                                    <div key={subLabel} className="flex flex-col">
                                        <div className="flex items-center gap-1.5 py-0.5">
                                            {isNested ? (
                                                <button type="button" onClick={() => toggleExpandSubcategory(compositeSubKey)} className="flex-shrink-0 text-foreground hover:text-primary">
                                                    {isSubExpanded ? <ChevronDown className="w-3.5 h-3.5" strokeWidth={2.75} /> : <ChevronRight className="w-3.5 h-3.5" strokeWidth={2.75} />}
                                                </button>
                                            ) : <span className="w-3.5 h-3.5 flex-shrink-0" />}
                                            <Checkbox id={`sub-${cat}-${subLabel}`} checked={isNested ? isSubExpanded : isSubChecked}
                                                onCheckedChange={() => toggleSubcategorySelection(cat, subLabel, isNested || false)}
                                                disabled={!isNested && !isSubChecked && isCategoryLimitReached}
                                                className={`${isSubChecked ? "data-[state=checked]:bg-green-600 data-[state=checked]:border-green-600" : ""}`} />
                                            <label htmlFor={`sub-${cat}-${subLabel}`} className="text-sm text-green-700 dark:text-green-400 cursor-pointer">{subLabel}</label>
                                        </div>
                                        {isNested && isSubExpanded && hasSubSub(entry) && (
                                            <div className="ml-8 pl-3 border-l-2 border-primary/30 space-y-1 mb-1">
                                                {[...(entry.subSubcategories || [])].sort((a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base" })).map((ssLabel: string) => {
                                                    const compositeSsKey = `${cat} > ${subLabel} > ${ssLabel}`;
                                                    const isSSChecked = selectedSubSubcategories.includes(compositeSsKey) || selectedSubSubcategories.includes(ssLabel);
                                                    return (
                                                        <div key={ssLabel} className="flex items-center gap-1.5 py-0.5">
                                                            <span className="w-3 h-3 flex-shrink-0" />
                                                            <Checkbox id={`subsub-${ssLabel}`} checked={isSSChecked}
                                                                onCheckedChange={() => toggleSubSubcategorySelection(cat, subLabel, ssLabel)}
                                                                disabled={!isSSChecked && isCategoryLimitReached}
                                                                className={`${isSSChecked ? "data-[state=checked]:bg-primary data-[state=checked]:border-primary" : ""}`} />
                                                            <label htmlFor={`subsub-${ssLabel}`} className="text-sm text-primary cursor-pointer">{ssLabel}</label>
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



    if (!config) {
        return (
            <div className="flex-1 flex items-center justify-center p-16">
                <p className="text-muted-foreground">Invalid listing type.</p>
            </div>
        );
    }

    const IconComp = config.icon;

    return (
        <div className="flex-1 w-full min-h-screen bg-gradient-to-br from-background via-background to-primary/5">
            <div className="max-w-5xl mx-auto p-6 md:p-10 lg:p-14">
                <Button variant="ghost" className="text-muted-foreground hover:text-foreground mb-6 -ml-4" onClick={() => navigate("/partner/dashboard")}>
                    <ArrowLeft className="w-4 h-4 mr-2" /> Back to Dashboard
                </Button>

                <form onSubmit={handleSubmit} className="space-y-8">
                    {/* Header */}
                    <div className="flex items-center gap-4">
                        <div className="bg-primary/20 p-3 rounded-xl border border-primary/30 text-primary">
                            <IconComp className="w-7 h-7" />
                        </div>
                        <div>
                            <h1 className="text-3xl font-bold text-foreground">Add {config.label}</h1>
                            <p className="text-muted-foreground">Select a plan and configure your new listing below</p>
                        </div>
                    </div>

                    {error && (
                        <div className="bg-red-500/10 border border-red-500/30 text-red-500 px-5 py-3 rounded-xl text-sm">{error}</div>
                    )}

                    {/* ─── Plan Selection Card ─── */}
                    <Card className="bg-foreground/5 border-foreground/10 backdrop-blur-md">
                        <CardHeader className="border-b border-foreground/10 pb-4">
                            <CardTitle className="text-xl">Choose Your Plan</CardTitle>
                            <CardDescription>Select a subscription plan for this listing</CardDescription>
                        </CardHeader>
                        <CardContent className="p-6 space-y-6">
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                                <div className="space-y-3">
                                    <Label>Payment Plan <span className="text-blue-500">*</span></Label>
                                    <Select value={plan} onValueChange={val => {
                                        setPlan(val);
                                        setSelectedCategories([]); setSelectedSubcategories([]); setSelectedSubSubcategories([]);
                                        setSelectedCountries([]); setSelectedRegions([]);
                                        setEventAgendaPdfFile(null);
                                    }}>
                                        <SelectTrigger className="w-full h-12 bg-muted/40 border-foreground/10"><SelectValue placeholder="Select plan" /></SelectTrigger>
                                        <SelectContent className="bg-background border-foreground/10">
                                            {getPlansForGroup().map(p => (
                                                <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                    {plan && (
                                        <button type="button" onClick={() => setShowPlanDetails(!showPlanDetails)} className="text-primary text-sm font-semibold hover:underline flex items-center gap-1">
                                            <Info className="w-3.5 h-3.5" /> Click here to check plan details
                                        </button>
                                    )}
                                </div>
                            </div>

                            {showPlanDetails && plan && (
                                <div className="bg-muted/40 border border-foreground/10 rounded-xl p-5 space-y-2">
                                    <h4 className="font-bold text-foreground text-sm tracking-wider mb-3">Plan Features</h4>
                                    {getPlanDetailsText(plan).map((f, i) => (
                                        <div key={i} className="flex items-start gap-2 text-sm text-foreground/80">
                                            <Check className={`w-4 h-4 shrink-0 mt-0.5 ${f.includes("Extra Feature") ? "text-primary" : "text-green-500"}`} />
                                            <span className={f.includes("Extra Feature") ? "text-primary font-medium" : ""}>{f}</span>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </CardContent>
                    </Card>

                    {/* ─── Group-Specific Details (only after plan selected) ─── */}
                    {plan && (
                        <Card className="bg-foreground/5 border-foreground/10 backdrop-blur-md">
                            <CardHeader className="border-b border-foreground/10 pb-4">
                                <CardTitle className="text-xl">
                                    {dbGroup === "business_offerings" ? "Business Details" :
                                        dbGroup === "consulting" ? "Service Details" :
                                            dbGroup === "events" ? "Event Details" : "Job Details"}
                                </CardTitle>
                            </CardHeader>
                            <CardContent className="p-6 space-y-6">

                                {/* BUSINESS OFFERINGS */}
                                {dbGroup === "business_offerings" && (
                                    <>
                                        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                                            <div className="space-y-2" onClick={e => e.stopPropagation()}>
                                                <Label>Bio Safety Level (BSL)</Label>
                                                <MultiSelectDropdown label="BSL" items={BSL_LEVELS} selected={selectedBSL} onToggle={toggleBSL} open={showBSLDropdown}
                                                    onToggleOpen={() => { setShowBSLDropdown(!showBSLDropdown); setShowCertsDropdown(false); setShowRegionsDropdown(false); setShowCountriesDropdown(false); }} />
                                            </div>
                                            <div className="space-y-2" onClick={e => e.stopPropagation()}>
                                                <Label>Certifications</Label>
                                                <MultiSelectDropdown label="certifications" items={CERTIFICATIONS} selected={selectedCerts} onToggle={toggleCert} open={showCertsDropdown}
                                                    onToggleOpen={() => { setShowCertsDropdown(!showCertsDropdown); setShowBSLDropdown(false); setShowRegionsDropdown(false); setShowCountriesDropdown(false); }} />
                                                {showOtherCertInput && (
                                                    <div className="relative mt-2">
                                                        <Input
                                                            autoFocus
                                                            value={otherCertText}
                                                            onChange={(e) => handleOtherCertTextChange(e.target.value)}
                                                            placeholder='Enter "other" certification (e.g. ISO 27001)'
                                                            className="bg-muted/40 border-foreground/10 pr-9"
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
                                            </div>
                                        </div>
                                        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                                            <div className="space-y-2" onClick={e => e.stopPropagation()}>
                                                <Label>Service Region(s)</Label>
                                                <MultiSelectDropdown label="service regions" items={SERVICE_REGIONS} selected={selectedRegions} onToggle={toggleRegion} open={showRegionsDropdown}
                                                    onToggleOpen={() => {
                                                        if (!canUseRegionHelper) return;
                                                        setShowRegionsDropdown(!showRegionsDropdown);
                                                        setShowBSLDropdown(false);
                                                        setShowCertsDropdown(false);
                                                        setShowCountriesDropdown(false);
                                                    }} />
                                            </div>
                                            <div className="space-y-2" onClick={e => e.stopPropagation()}>
                                                <Label>
                                                    Service Country(ies) <span className="text-blue-500">*</span> :
                                                    <span className="ml-2 text-sm font-normal text-muted-foreground">
                                                        Selected {selectedCountries.length} of {currentLimits.maxCountries === -1 ? "Unlimited" : currentLimits.maxCountries}
                                                    </span>
                                                </Label>
                                                <MultiSelectDropdown label="countries" selected={selectedCountries} onToggle={toggleCountry} open={showCountriesDropdown}
                                                    onToggleOpen={() => { setShowCountriesDropdown(!showCountriesDropdown); setShowBSLDropdown(false); setShowCertsDropdown(false); setShowRegionsDropdown(false); }}
                                                    disabled={(c) => !selectedCountries.includes(c) && isCountryLimitReached}
                                                    search={countrySearch} setSearch={setCountrySearch} filteredItems={filteredCountries} />
                                            </div>
                                        </div>
                                    </>
                                )}

                                {/* CONSULTING */}
                                {dbGroup === "consulting" && (
                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                                        <div className="space-y-2" onClick={e => e.stopPropagation()}>
                                            <Label>Region(s)</Label>
                                            <MultiSelectDropdown label="service regions" items={SERVICE_REGIONS} selected={selectedRegions} onToggle={toggleRegion} open={showRegionsDropdown}
                                                onToggleOpen={() => {
                                                    if (!canUseRegionHelper) return;
                                                    setShowRegionsDropdown(!showRegionsDropdown);
                                                    setShowCountriesDropdown(false);
                                                }} />
                                        </div>
                                        <div className="space-y-2" onClick={e => e.stopPropagation()}>
                                            <Label>
                                                Country(ies) <span className="text-blue-500">*</span> :
                                                <span className="ml-2 text-sm font-normal text-muted-foreground">
                                                    Selected {selectedCountries.length} of {currentLimits.maxCountries === -1 ? "Unlimited" : currentLimits.maxCountries}
                                                </span>
                                            </Label>
                                            <MultiSelectDropdown label="countries" selected={selectedCountries} onToggle={toggleCountry} open={showCountriesDropdown}
                                                onToggleOpen={() => { setShowCountriesDropdown(!showCountriesDropdown); setShowRegionsDropdown(false); }}
                                                disabled={(c) => !selectedCountries.includes(c) && isCountryLimitReached}
                                                search={countrySearch} setSearch={setCountrySearch} filteredItems={filteredCountries} />
                                        </div>
                                    </div>
                                )}

                                {/* EVENTS */}
                                {dbGroup === "events" && (
                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                                        <div className="space-y-2 md:col-span-2">
                                            <Label>Event Name <span className="text-blue-500">*</span></Label>
                                            <Input value={eventData.eventName} onChange={e => setEventData(prev => ({ ...prev, eventName: e.target.value }))} required className="h-12 bg-muted/40 border-foreground/10" />
                                            <p className="text-xs text-muted-foreground mt-1">Original capitalization preserved.</p>
                                        </div>
                                        <div className="space-y-2 md:col-span-2">
                                            <Label>Event Link <span className="text-blue-500">*</span></Label>
                                            <Input type="url" placeholder="https://" value={eventData.eventLink} onChange={e => setEventData(prev => ({ ...prev, eventLink: e.target.value }))} required className="h-12 bg-muted/40 border-foreground/10" />
                                        </div>
                                        <div className="space-y-2">
                                            <Label>Start Date <span className="text-blue-500">*</span></Label>
                                            <Input
                                                type="date"
                                                value={eventData.startDate}
                                                onChange={e => {
                                                    const v = e.target.value;
                                                    setEventData(prev => {
                                                        let end = prev.endDate;
                                                        if (plan === "basic_event") end = v;
                                                        else if (end && v && end < v) end = v;
                                                        return { ...prev, startDate: v, endDate: end };
                                                    });
                                                }}
                                                required
                                                className="h-12 bg-muted/40 border-foreground/10"
                                            />
                                        </div>
                                        <div className="space-y-2">
                                            <Label>{plan === "basic_event" ? "Event Date" : "End Date"} <span className="text-blue-500">*</span></Label>
                                            <Input
                                                type="date"
                                                value={eventData.endDate}
                                                min={plan === "basic_event" ? eventData.startDate : eventData.startDate || undefined}
                                                onChange={e => {
                                                    const v = e.target.value;
                                                    setEventData(prev => {
                                                        if (prev.startDate && v && v < prev.startDate) {
                                                            return { ...prev, endDate: prev.startDate };
                                                        }
                                                        return { ...prev, endDate: v };
                                                    });
                                                }}
                                                required
                                                disabled={plan === "basic_event"}
                                                className="h-12 bg-muted/40 border-foreground/10"
                                            />
                                            {plan === "basic_event" && (
                                                <p className="text-xs text-muted-foreground">Basic plan covers a single day; end date matches start date.</p>
                                            )}
                                        </div>
                                        <div className="space-y-2">
                                            <Label>Country <span className="text-blue-500">*</span></Label>
                                            <Select value={eventData.eventCountry} onValueChange={val => setEventData(prev => ({ ...prev, eventCountry: val }))}>
                                                <SelectTrigger className="w-full h-12 bg-muted/40 border-foreground/10"><SelectValue placeholder="Select country" /></SelectTrigger>
                                                <SelectContent className="bg-background border-foreground/10 max-h-60">
                                                    {SERVICE_COUNTRIES.map(c => (<SelectItem key={c} value={c}>{c}</SelectItem>))}
                                                </SelectContent>
                                            </Select>
                                        </div>
                                        <div className="space-y-2">
                                            <Label>State / Province / Region <span className="text-blue-500">*</span></Label>
                                            <Input value={eventData.stateRegion} onChange={e => setEventData(prev => ({ ...prev, stateRegion: e.target.value }))} required className="h-12 bg-muted/40 border-foreground/10" />
                                        </div>
                                        <div className="space-y-2">
                                            <Label>City / Town <span className="text-blue-500">*</span></Label>
                                            <Input value={eventData.city} onChange={e => setEventData(prev => ({ ...prev, city: e.target.value }))} required className="h-12 bg-muted/40 border-foreground/10" />
                                        </div>
                                        <div className="space-y-2 md:col-span-2">
                                            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                                                <div className="space-y-2">
                                                    <Label>Agenda Highlights <span className="text-blue-500">*</span> </Label>
                                                    <Textarea
                                                        value={eventData.agendaHighlights}
                                                        onChange={e => setEventData(prev => ({ ...prev, agendaHighlights: e.target.value.slice(0, AGENDA_HIGHLIGHTS_MAX) }))}
                                                        required
                                                        className="min-h-[120px] bg-muted/40 border-foreground/10 resize-none text-sm"
                                                        placeholder="Short summary of sessions, themes, and speakers…"
                                                    />
                                                    <p className={`text-xs text-right ${eventData.agendaHighlights.length >= AGENDA_HIGHLIGHTS_MAX ? 'text-blue-500 font-bold' : 'text-muted-foreground'}`}>{eventData.agendaHighlights.length}/{AGENDA_HIGHLIGHTS_MAX}</p>
                                                </div>
                                                <div className="space-y-2">
                                                    <Label>Full Agenda (PDF) <span className="text-blue-500">*</span></Label>
                                                    {!eventAgendaPdfFile && !eventData.agendaPdfUrl && (
                                                            <Input
                                                                type="file"
                                                                accept=".pdf,application/pdf"
                                                                className="h-12 bg-muted/40 border-foreground/10 cursor-pointer"
                                                                onChange={(e) => {
                                                                    const f = e.target.files?.[0] || null;
                                                                    setEventAgendaPdfFile(f);
                                                                    if (f) setEventData(prev => ({ ...prev, agendaPdfUrl: "" }));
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
                                                        {eventData.agendaPdfUrl && !eventAgendaPdfFile && (
                                                            <div className="flex items-center gap-2 mt-2 bg-foreground/5 p-2 rounded border border-foreground/10 w-fit">
                                                                <a href={eventData.agendaPdfUrl} target="_blank" rel="noopener noreferrer" className="text-xs text-blue-500 hover:underline flex items-center gap-1">
                                                                    <FileText className="w-4 h-4" /> View existing PDF
                                                                </a>
                                                                <button type="button" onClick={() => setEventData(prev => ({ ...prev, agendaPdfUrl: "" }))} className="text-muted-foreground hover:text-red-500 transition-colors" title="Remove file">
                                                                    <X className="w-4 h-4" />
                                                                </button>
                                                            </div>
                                                        )}
                                                </div>
                                            </div>
                                        </div>
                                        <div className="space-y-2 md:col-span-2">
                                            <Label>Event Profile <span className="text-blue-500">*</span></Label>
                                            <Textarea value={eventData.eventProfile} onChange={e => setEventData(prev => ({ ...prev, eventProfile: clampAtWord(e.target.value) }))} required className="min-h-[160px] bg-muted/40 border-foreground/10 resize-none text-sm" placeholder="Describe the event and audience…" />
                                            <p className={`text-xs text-right mt-1 ${limitCounterClass(eventData.eventProfile.length)}`}>{eventData.eventProfile.length}/{LISTING_DESCRIPTION_MAX}{eventData.eventProfile.length >= LISTING_DESCRIPTION_MAX ? " (limit reached)" : ""}</p>
                                        </div>
                                    </div>
                                )}

                                {/* JOBS */}
                                {dbGroup === "jobs" && (
                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                                        <div className="space-y-2 md:col-span-2">
                                            <Label>Job Title <span className="text-blue-500">*</span></Label>
                                            <Input value={jobData.jobTitle} onChange={e => setJobData(prev => ({ ...prev, jobTitle: e.target.value }))} required className="bg-muted/40 border-foreground/10" />
                                            <p className="text-xs text-muted-foreground mt-1">Original capitalization preserved.</p>
                                        </div>
                                        <div className="space-y-2 md:col-span-2">
                                            <Label>Job Summary <span className="text-blue-500">*</span></Label>
                                            <Textarea value={jobData.jobSummary} onChange={e => setJobData(prev => ({ ...prev, jobSummary: clampAtWord(e.target.value) }))} required className="h-28 bg-muted/40 border-foreground/10 resize-none text-sm" />
                                            <p className={`text-xs text-right ${limitCounterClass(jobData.jobSummary.length)}`}>{jobData.jobSummary.length}/{LISTING_DESCRIPTION_MAX}{jobData.jobSummary.length >= LISTING_DESCRIPTION_MAX ? " (limit reached)" : ""}</p>
                                        </div>
                                        <div className="space-y-2 md:col-span-2">
                                            <Label>Full Job Description (PDF) <span className="text-blue-500">*</span></Label>
                                            {!jobPdfFile && !jobData.jobDescriptionPdfUrl && (
                                                    <Input
                                                        type="file"
                                                        accept=".pdf,application/pdf"
                                                        className="bg-muted/40 border-foreground/10 cursor-pointer"
                                                        onChange={(e) => {
                                                            const f = e.target.files?.[0] || null;
                                                            setJobPdfFile(f);
                                                            if (f) setJobData((prev) => ({ ...prev, jobDescriptionPdfUrl: "" }));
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
                                                {jobData.jobDescriptionPdfUrl && !jobPdfFile && (
                                                    <div className="flex items-center gap-2 mt-2 bg-foreground/5 p-2 rounded border border-foreground/10 w-fit">
                                                        <a href={jobData.jobDescriptionPdfUrl} target="_blank" rel="noopener noreferrer" className="text-xs text-blue-500 hover:underline flex items-center gap-1">
                                                            <FileText className="w-4 h-4" /> View existing PDF
                                                        </a>
                                                        <button type="button" onClick={() => setJobData(prev => ({ ...prev, jobDescriptionPdfUrl: "" }))} className="text-muted-foreground hover:text-red-500 transition-colors" title="Remove file">
                                                            <X className="w-4 h-4" />
                                                        </button>
                                                    </div>
                                                )}
                                        </div>
                                        <div className="space-y-2">
                                            <Label>Industry <span className="text-blue-500">*</span></Label>
                                            <Select value={jobData.industry} onValueChange={val => setJobData(prev => ({ ...prev, industry: val }))}>
                                                <SelectTrigger className="w-full h-12 bg-muted/40 border-foreground/10"><SelectValue placeholder="Select industry" /></SelectTrigger>
                                                <SelectContent className="bg-background border-foreground/10 max-h-60">
                                                    {Array.from(new Set(["Biotechnology", "Pharmaceutical", "Medical Devices", "Clinical Research", "Diagnostics", "Digital Health", "Life Sciences", "Healthcare", "Radiopharmaceuticals", "Information Technology", "Other", ...(jobData.industry ? [jobData.industry] : [])])).map(i => (
                                                        <SelectItem key={i} value={i}>{i}</SelectItem>
                                                    ))}
                                                </SelectContent>
                                            </Select>
                                        </div>
                                        <div className="space-y-2">
                                            <Label>Job Type <span className="text-blue-500">*</span></Label>
                                            <Select value={jobData.positionType} onValueChange={val => setJobData(prev => ({ ...prev, positionType: val }))}>
                                                <SelectTrigger className="w-full h-12 bg-muted/40 border-foreground/10"><SelectValue placeholder="Select job type" /></SelectTrigger>
                                                <SelectContent className="bg-background border-foreground/10">
                                                    {["Full-time", "Part-time", "Contract", "Freelance", "Internship", "Temporary"].map(t => (
                                                        <SelectItem key={t} value={t}>{t}</SelectItem>
                                                    ))}
                                                </SelectContent>
                                            </Select>
                                        </div>
                                        <div className="space-y-2">
                                            <Label>Experience Level <span className="text-blue-500">*</span></Label>
                                            <Select value={jobData.experienceLevel} onValueChange={val => setJobData(prev => ({ ...prev, experienceLevel: val }))}>
                                                <SelectTrigger className="w-full h-12 bg-muted/40 border-foreground/10"><SelectValue placeholder="Select experience level" /></SelectTrigger>
                                                <SelectContent className="bg-background border-foreground/10">
                                                    {["Entry level", "Associate level", "Mid-level", "Lead/Principal", "Director", "VP/executive"].map(l => (
                                                        <SelectItem key={l} value={l}>{l}</SelectItem>
                                                    ))}
                                                </SelectContent>
                                            </Select>
                                        </div>
                                        <div className="space-y-2">
                                            <Label>Work Model <span className="text-blue-500">*</span></Label>
                                            <Select value={jobData.workModel} onValueChange={val => setJobData(prev => ({ ...prev, workModel: val }))}>
                                                <SelectTrigger className="w-full h-12 bg-muted/40 border-foreground/10"><SelectValue placeholder="Select work model" /></SelectTrigger>
                                                <SelectContent className="bg-background border-foreground/10">
                                                    {["Hybrid", "Remote", "On-site"].map(t => (
                                                        <SelectItem key={t} value={t}>{t}</SelectItem>
                                                    ))}
                                                </SelectContent>
                                            </Select>
                                        </div>
                                        <div className="space-y-2">
                                            <Label>Education <span className="text-blue-500">*</span></Label>
                                            <Select value={jobData.education} onValueChange={val => setJobData(prev => ({ ...prev, education: val }))}>
                                                <SelectTrigger className="w-full h-12 bg-muted/40 border-foreground/10"><SelectValue placeholder="Select education" /></SelectTrigger>
                                                <SelectContent className="bg-background border-foreground/10">
                                                    {["High school or equivalent", "Associate degree", "Bachelors degree", "Masters degree", "Doctorate/PhD/MD", "Other"].map(t => (
                                                        <SelectItem key={t} value={t}>{t}</SelectItem>
                                                    ))}
                                                </SelectContent>
                                            </Select>
                                        </div>
                                        <div className="space-y-2">
                                            <Label>Application Deadline</Label>
                                            <Input type="date" value={jobData.applicationDeadline} onChange={e => setJobData(prev => ({ ...prev, applicationDeadline: e.target.value }))} className="bg-muted/40 border-foreground/10" />
                                        </div>
                                        <div className="space-y-2 md:col-span-2">
                                            <Label>Position Link (Apply) <span className="text-blue-500">*</span></Label>
                                            <Input type="url" placeholder="https://" value={jobData.positionLink} onChange={e => setJobData(prev => ({ ...prev, positionLink: e.target.value }))} required className="bg-muted/40 border-foreground/10" />
                                        </div>
                                        <div className="space-y-2">
                                            <Label>Country <span className="text-blue-500">*</span></Label>
                                            <Select value={jobData.jobCountry} onValueChange={val => setJobData(prev => ({ ...prev, jobCountry: val }))}>
                                                <SelectTrigger className="w-full h-12 bg-muted/40 border-foreground/10"><SelectValue placeholder="Select country" /></SelectTrigger>
                                                <SelectContent className="bg-background border-foreground/10 max-h-60">
                                                    {SERVICE_COUNTRIES.map(c => (<SelectItem key={c} value={c}>{c}</SelectItem>))}
                                                </SelectContent>
                                            </Select>
                                        </div>
                                        <div className="space-y-2">
                                            <Label>State / Province / Region <span className="text-blue-500">*</span></Label>
                                            <Input value={jobData.stateRegion} onChange={e => setJobData(prev => ({ ...prev, stateRegion: e.target.value }))} required className="bg-muted/40 border-foreground/10" />
                                        </div>
                                        <div className="space-y-2">
                                            <Label>City / Town <span className="text-blue-500">*</span></Label>
                                            <Input value={jobData.city} onChange={e => setJobData(prev => ({ ...prev, city: e.target.value }))} required className="bg-muted/40 border-foreground/10" />
                                        </div>
                                    </div>
                                )}

                                {/* CATEGORY TREE (shared) */}
                                <div className="pt-6 border-t border-foreground/10">
                                    <div className="flex items-center justify-between mb-4">
                                        <div>
                                            <Label className="text-sm font-medium">Categories <span className="text-blue-500">*</span></Label>
                                        </div>
                                        <div className="flex items-center gap-2">
                                            <div className={`text-sm font-bold px-3 py-1.5 rounded-full border ${isCategoryLimitReached ? "bg-red-500/10 border-red-500/30 text-red-400" : "bg-green-500/10 border-green-500/30 text-green-400"}`}>
                                                {currentLimits.maxCategories === -1 ? "Unlimited" : `${categoryCount} / ${currentLimits.maxCategories}`}
                                            </div>
                                        </div>
                                    </div>
                                    <div className="max-h-[500px] overflow-y-auto border border-foreground/10 rounded-xl bg-background p-4 space-y-0.5 custom-scrollbar">
                                        {renderCategoryTree()}
                                    </div>
                                </div>

                                <div className="bg-muted/20 p-5 md:p-6 rounded-2xl border border-foreground/10 space-y-4">
                                    <div className="flex items-center justify-between border-b pb-3 border-foreground/10">
                                        <Label className="text-base md:text-lg font-bold text-foreground">Company Representative(s)</Label>
                                        <Button type="button" variant="outline" size="sm" onClick={addRepresentative}>Add Representative</Button>
                                    </div>
                                    {companyRepresentatives.length === 0 && (
                                        <p className="text-xs text-muted-foreground">Optional: Add representatives who can be contacted directly.</p>
                                    )}
                                    {availableRepresentatives.length > 0 && (
                                        <div className="space-y-1.5">
                                            {availableRepresentatives.some(rep => !companyRepresentatives.some(c => representativeKey(c) === representativeKey(rep))) && (
                                                <>
                                                    <p className="text-xs text-muted-foreground font-medium">Saved representatives (click to add):</p>
                                                    <div className="flex flex-wrap gap-2">
                                                        {availableRepresentatives.map((rep) => {
                                                            const isAlreadyAdded = companyRepresentatives.some(
                                                                (c) => representativeKey(c) === representativeKey(rep)
                                                            );
                                                            if (isAlreadyAdded) return null;
                                                            return (
                                                                <Button
                                                                    key={representativeKey(rep)}
                                                                    type="button"
                                                                    variant="outline"
                                                                    size="sm"
                                                                    className="h-8 text-xs bg-background/80 hover:bg-background border-foreground/15 shadow-sm"
                                                                    onClick={() => addRepresentativeFromSaved(rep)}
                                                                >
                                                                    + {rep.firstName} {rep.lastName} ({rep.email})
                                                                </Button>
                                                            );
                                                        })}
                                                    </div>
                                                </>
                                            )}
                                        </div>
                                    )}

                                    <div className="space-y-3">
                                        {companyRepresentatives.map((rep, index) => (
                                            <div key={index} className="grid grid-cols-1 md:grid-cols-3 gap-3 items-center bg-background p-3 rounded-xl border border-foreground/10 shadow-sm">
                                                <Input
                                                    value={rep.firstName}
                                                    onChange={(e) => updateRepresentative(index, "firstName", e.target.value)}
                                                    placeholder="First name"
                                                    className="bg-muted/30 border-foreground/10"
                                                />
                                                <Input
                                                    value={rep.lastName}
                                                    onChange={(e) => updateRepresentative(index, "lastName", e.target.value)}
                                                    placeholder="Last name"
                                                    className="bg-muted/30 border-foreground/10"
                                                />
                                                <div className="flex gap-2 items-center">
                                                    <Input
                                                        type="email"
                                                        value={rep.email}
                                                        onChange={(e) => updateRepresentative(index, "email", e.target.value)}
                                                        placeholder="Email"
                                                        className="bg-muted/30 border-foreground/10 flex-1"
                                                    />
                                                    <Button
                                                        type="button"
                                                        variant="ghost"
                                                        size="sm"
                                                        onClick={() => removeRepresentative(index)}
                                                        className="shrink-0 text-red-500 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-950/30 h-9 w-9 p-0"
                                                    >
                                                        <X className="w-4 h-4" />
                                                    </Button>
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            </CardContent>
                        </Card>
                    )}

                    {/* Submit */}
                    <div className="flex justify-end pt-4 pb-20">
                        <Button type="button" variant="outline" className="mr-4 border-foreground/10" onClick={() => navigate("/partner/dashboard")}>Cancel</Button>
                        <Button type="submit" size="lg" className="h-14 px-10 shadow-lg shadow-primary/20 text-lg" disabled={isLoading || !plan || groupPurchaseLock.blocked}>
                            {isLoading ? (
                                <span className="flex items-center gap-2">
                                    <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                                    Redirecting...
                                </span>
                            ) : (
                                <><ArrowRight className="mr-2 h-5 w-5" /> Continue to Payment</>
                            )}
                        </Button>
                    </div>
                </form>
            </div>
        </div>
    );
}
