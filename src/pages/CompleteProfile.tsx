import { useState, useEffect, useMemo, useRef } from "react";
import { authedFetch } from "@/lib/authedFetch";
import { clampAtWord, limitCounterClass, LISTING_DESCRIPTION_MAX, EVENT_PROFILE_MAX } from "@/lib/textLimits";
import { Globe, Building, Linkedin, Receipt, UploadCloud, ArrowRight, ChevronRight, ChevronDown, Check, X, Info , FileText} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { auth, db } from "@/firebase";
import { doc, getDoc, updateDoc, collection, addDoc, serverTimestamp, getDocs, query, where } from "firebase/firestore";
import { logActivity } from "@/lib/auditLogger";
import { API_BASE_URL } from "@/apiConfig";
import { buildDisplayCategoryFields, sanitizeLowestLevelSelections } from "@/lib/categorySelection";
import { uploadJobDescriptionPdf, uploadEventAgendaPdf, validateJobDescriptionPdf } from "@/lib/jobDescriptionUpload";
import { uploadCompanyLogo, validateCompanyLogo } from "@/lib/companyLogoUpload";
import { isValidBusinessAddress } from "@/lib/addressValidation";
import { REGION_COUNTRY_MAP, SERVICE_COUNTRIES, SERVICE_REGIONS } from "@/constants/regions";
import { getFriendlyErrorMessage } from "@/lib/errorHandler";
import PhoneInput from 'react-phone-number-input'
import { toPhoneInputValue } from '@/lib/phone'
import { usePlansConfig } from "@/hooks/usePlansConfig";
import 'react-phone-number-input/style.css'

import {
    useDirectoryCategories,
} from "@/hooks/useDirectoryCategories";
import type {
    SubcategoryEntry,
} from "@/lib/defaultDirectoryCategories";

interface CompanyRepresentative {
    firstName: string;
    lastName: string;
    email: string;
}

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

// ─── BSL Levels ───
const BSL_LEVELS = ["1", "2", "3", "4"];

// ─── Certifications ───
const CERTIFICATIONS = ["CE", "GMP", "ISO 9001", "ISO 13485", "Others"];
const OTHER_CERT_OPTION = "Others";
const COMPANY_PROFILE_MAX_LENGTH = 1000;

// ─── Helper: get subcategory label ───
const getSubLabel = (entry: SubcategoryEntry): string =>
    typeof entry === "string" ? entry : entry.label;

const hasSubSub = (entry: SubcategoryEntry): entry is { label: string; subSubcategories: string[] } =>
    typeof entry !== "string";

export default function CompleteProfile() {
    const { config, getLimitsForPlanId, getFeaturesForPlanId } = usePlansConfig();
    const { getCategoriesForGroup } = useDirectoryCategories();
    const [isLoading, setIsLoading] = useState(false);
    const [error, setError] = useState("");
    const [success, setSuccess] = useState("");

    // Plan details popover
    const [showPlanDetails, setShowPlanDetails] = useState(false);

    // Form state
    const [formData, setFormData] = useState({
        firstName: "", lastName: "", email: "", phone: "",
        altFirstName: "", altLastName: "", altEmail: "",
        companyName: "", companyWebsite: "", businessPhone: "", linkedin: "",
        billingEmail: "", businessId: "",
        companyProfile: "", businessAddress: "", businessCountry: "",
        group: "", plan: "", addon: "none",
    });

    // ─── Business details state ───
    const [selectedBSL, setSelectedBSL] = useState<string[]>([]);
    const [selectedCerts, setSelectedCerts] = useState<string[]>([]);
    const [otherCertText, setOtherCertText] = useState("");
    const [showOtherCertInput, setShowOtherCertInput] = useState(false);
    const [selectedRegions, setSelectedRegions] = useState<string[]>([]);
    const [selectedCountries, setSelectedCountries] = useState<string[]>([]);
    const [companyRepresentatives, setCompanyRepresentatives] = useState<CompanyRepresentative[]>([]);
    const [availableRepresentatives, setAvailableRepresentatives] = useState<CompanyRepresentative[]>([]);

    // ─── Event details state ───
    const [eventData, setEventData] = useState({
        eventName: "", eventLink: "", startDate: "", endDate: "",
        eventCountry: "", stateRegion: "", city: "", location: "", eventProfile: "", agendaHighlights: "", agendaPdfUrl: "",
    });

    // ─── Job details state ───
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
    const [companyLogoFile, setCompanyLogoFile] = useState<File | null>(null);
    const [companyLogoPreview, setCompanyLogoPreview] = useState<string>("");
    const [companyLogoError, setCompanyLogoError] = useState("");
    const logoInputRef = useRef<HTMLInputElement>(null);

    // Load existing data
    useEffect(() => {
        const fetchUserData = async () => {
            if (auth.currentUser) {
                const docRef = doc(db, "partnersCollection", auth.currentUser.uid);
                const docSnap = await getDoc(docRef);
                if (docSnap.exists()) {
                    const data = docSnap.data();
                    const [fName, ...lNames] = (data.primaryName || "").split(" ");
                    const [altFName, ...altLNames] = (
                        data.secondaryName || ""
                    ).split(" ");
                    setFormData(prev => ({
                        ...prev,
                        firstName: fName || "", lastName: lNames.join(" ") || "",
                        email: data.primaryEmail || "", companyName: data.businessName || "",
                        phone: toPhoneInputValue(data.phoneNumber || ""),
                        businessPhone: toPhoneInputValue(data.businessPhoneNumber || ""),
                        companyWebsite: data.companyWebsite || "",
                        altFirstName: data.secondaryFirstName || altFName || "",
                        altLastName: data.secondaryLastName || altLNames.join(" ") || "",
                        altEmail: data.secondaryEmail || "", billingEmail: data.billingEmailAddress || "",
                        linkedin: data.linkedInProfileLink || data.linkedinProfile || data.linkedin || prev.linkedin || "",
                        businessId: data.VAT_ABN_EIN_businessId || prev.businessId || "",
                        companyProfile: data.companyProfileText || data.profileHtml || prev.companyProfile || "",
                        businessAddress: data.businessAddress || prev.businessAddress || "",
                        businessCountry: data.businessCountry || prev.businessCountry || "",
                    }));
                    if (data.companyLogoUrl) {
                        setCompanyLogoPreview(data.companyLogoUrl);
                    }
                    const altRep = normalizeRepresentative({
                        firstName: data.secondaryFirstName || altFName || "",
                        lastName: data.secondaryLastName || altLNames.join(" ") || "",
                        email: data.secondaryEmail || "",
                    });
                    const partnerDocReps = Array.isArray(data.companyRepresentatives)
                        ? data.companyRepresentatives.map(normalizeRepresentative).filter(Boolean) as CompanyRepresentative[]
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

                    if (partnerDocReps.length > 0) {
                        setCompanyRepresentatives(partnerDocReps);
                    } else if (uniqueSuggestions.length > 0) {
                        setCompanyRepresentatives(uniqueSuggestions);
                    }
                }
            }
        };
        fetchUserData();
    }, []);

    const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        setFormData(prev => ({ ...prev, [e.target.id]: e.target.value }));
    };

    const handleSelectChange = (field: string, value: string) => {
        if (field === "group") {
            setFormData(prev => ({ ...prev, group: value, plan: "", addon: "none" }));
            // Reset business details when group changes
            setSelectedBSL([]); setSelectedCerts([]); setSelectedRegions([]);
            setOtherCertText(""); setShowOtherCertInput(false);
            setSelectedCountries([]); setSelectedCategories([]);
            setSelectedSubcategories([]); setSelectedSubSubcategories([]);
            setExpandedCategories([]); setExpandedSubcategories([]);
        } else if (field === "plan") {
            setFormData(prev => ({ ...prev, plan: value }));
            setEventAgendaPdfFile(null);
            // Reset categories/countries when plan changes (limits might differ)
            setSelectedCategories([]); setSelectedSubcategories([]); setSelectedSubSubcategories([]);
            setSelectedCountries([]); setSelectedRegions([]);
        } else {
            setFormData(prev => ({ ...prev, [field]: value }));
        }
    };

    // ─── Current plan limits ───
    const currentLimits = formData.plan ? getLimitsForPlanId(formData.plan) : { maxCategories: 0, maxCountries: 0 };
    const canUseRegionHelper = currentLimits.maxCountries === -1;

    // ─── Count selected categories from lowest level ───
    // Count directly from selected arrays so repeated labels in taxonomy
    // (common in consulting/business structures) don't inflate the total.
    const categoryCount = useMemo(() => {
        const selectedUnits = new Set<string>();
        selectedCategories.forEach((cat) => selectedUnits.add(`cat:${cat}`));
        selectedSubcategories.forEach((sub) => selectedUnits.add(`sub:${sub}`));
        selectedSubSubcategories.forEach((subSub) => selectedUnits.add(`subsub:${subSub}`));
        return selectedUnits.size;
    }, [selectedCategories, selectedSubcategories, selectedSubSubcategories]);

    useEffect(() => {
        if (formData.plan !== "basic_event" || !eventData.startDate) return;
        setEventData((prev) => (prev.endDate === prev.startDate ? prev : { ...prev, endDate: prev.startDate }));
    }, [formData.plan, eventData.startDate]);

    const isCategoryLimitReached = currentLimits.maxCategories !== -1 && categoryCount >= currentLimits.maxCategories;
    const isCountryLimitReached = currentLimits.maxCountries !== -1 && selectedCountries.length >= currentLimits.maxCountries;



    const toggleExpandCategory = (cat: string) => {
        setExpandedCategories(prev => prev.includes(cat) ? prev.filter(c => c !== cat) : [...prev, cat]);
    };
    const toggleExpandSubcategory = (sub: string) => {
        setExpandedSubcategories(prev => prev.includes(sub) ? prev.filter(s => s !== sub) : [...prev, sub]);
    };

    // Toggle a leaf-level category (or parent if no subs)
    const toggleCategorySelection = (cat: string, hasSubs: boolean) => {
        if (hasSubs) {
            // Just expand/collapse — parent with subs doesn't count
            setSelectedCategories(prev => prev.filter(c => c !== cat));
            toggleExpandCategory(cat);
            return;
        }
        // Parent with no subs — counts as 1
        if (selectedCategories.includes(cat)) {
            setSelectedCategories(prev => prev.filter(c => c !== cat));
        } else {
            if (isCategoryLimitReached) return; // respect limit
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

    // ─── Multi-select toggle handlers ───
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
        if (selectedCountries.includes(val)) {
            setSelectedCountries(prev => prev.filter(v => v !== val));
        } else {
            if (isCountryLimitReached) return;
            setSelectedCountries(prev => [...prev, val]);
        }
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

    const getPlansForGroup = (group: string) => {
        if (!config) return [];
        const groupId = group === "consulting" ? "business_offerings" : group;
        const groupConfig = config.groups.find(g => g.id === groupId);
        if (!groupConfig) return [];

        const options = [];
        for (const plan of groupConfig.plans) {
            if (plan.stripeMonthlyId) {
                options.push({
                    value: plan.stripeMonthlyId,
                    label: `${plan.badge}${groupConfig.hasAnnualToggle ? " (Monthly)" : ""} - $${plan.monthlyPrice.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${groupConfig.hasAnnualToggle ? "" : "/mo"}`
                });
            }
            if (plan.stripeYearlyId && groupConfig.hasAnnualToggle) {
                options.push({
                    value: plan.stripeYearlyId,
                    label: `${plan.badge} (Yearly) - $${plan.yearlyTotalPrice.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                });
            }
        }
        return options;
    };

    // ─── Plan details text ───
    const getPlanDetailsText = (planId: string): string[] => {
        return getFeaturesForPlanId(planId);
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setError(""); setSuccess("");

        if (!formData.firstName?.trim()) {
            setError("Please enter your first name.");
            return;
        }
        if (!formData.lastName?.trim()) {
            setError("Please enter your last name.");
            return;
        }
        if (!formData.email?.trim()) {
            setError("Please enter your email address.");
            return;
        }
        if (!formData.phone?.trim()) {
            setError("Please enter your phone number.");
            return;
        }
        if (!formData.altFirstName?.trim()) {
            setError("Please enter the alternate contact first name.");
            return;
        }
        if (!formData.altLastName?.trim()) {
            setError("Please enter the alternate contact last name.");
            return;
        }
        if (!formData.altEmail?.trim()) {
            setError("Please enter the alternate contact email address.");
            return;
        }
        if (!formData.companyName?.trim()) {
            setError("Please enter your company name.");
            return;
        }
        if (!formData.companyWebsite?.trim()) {
            setError("Please enter your company website.");
            return;
        }
        if (!formData.businessPhone?.trim()) {
            setError("Please enter your business phone number.");
            return;
        }
        if (!formData.businessCountry) {
            setError("Please select your business headquarters country.");
            return;
        }
        if (!formData.businessAddress.trim()) {
            setError("Please enter your business address.");
            return;
        }
        if (!isValidBusinessAddress(formData.businessAddress)) {
            setError("Please enter a valid business address (include street number and street name).");
            return;
        }

        if (!formData.group || !formData.plan) {
            setError("Please select a group and plan before continuing.");
            return;
        }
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

        if (formData.group === "business_offerings" || formData.group === "consulting") {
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
                setError(`Your plan allows at most ${currentLimits.maxCategories} categor${currentLimits.maxCategories === 1 ? "y" : "ies"}.`);
                return;
            }
            if (!(formData.companyProfile || "").trim()) {
                setError("Please enter your company profile.");
                return;
            }
        }

        if (formData.group === "events") {
            const ev = eventData;
            const highlights = ev.agendaHighlights.trim();
            const hasAgendaPdf = !!eventAgendaPdfFile || ev.agendaPdfUrl.trim().length > 0;
            if (
                !ev.eventName.trim() ||
                !ev.eventLink.trim() ||
                !ev.startDate ||
                !ev.endDate ||
                !ev.eventCountry ||
                !ev.stateRegion.trim() ||
                !ev.city.trim() ||
                !ev.eventProfile.trim() ||
                !highlights ||
                !hasAgendaPdf
            ) {
                setError("Please complete all required event fields (highlights, agenda PDF, categories).");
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
            if (ev.endDate < ev.startDate) {
                setError("End date cannot be before the start date.");
                return;
            }
            if (formData.plan === "basic_event" && ev.endDate !== ev.startDate) {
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

        if (formData.group === "jobs") {
            const j = jobData;
            const hasPdf = !!jobPdfFile || j.jobDescriptionPdfUrl.trim().length > 0;
            if (
                !j.jobTitle.trim() ||
                !j.jobSummary.trim() ||
                !hasPdf ||
                !j.positionType.trim() ||
                !j.industry.trim() ||
                !j.experienceLevel.trim() ||
                !j.education.trim() ||
                !j.jobCountry.trim() ||
                !j.stateRegion?.trim() ||
                !j.city?.trim() ||
                !j.workModel.trim() ||
                !j.positionLink.trim()
            ) {
                setError("Please complete all required job fields (including industry, experience, education, categories).");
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

            // Bypassing email verification for testing phase
            // await auth.currentUser.reload();
            // if (!auth.currentUser.emailVerified) {
            //     throw new Error("Your email address has not been verified yet. Please check your inbox and verify before continuing.");
            // }

            setIsLoading(true);

            let jobDescriptionPdfResolved = jobData.jobDescriptionPdfUrl.trim();
            if (formData.group === "jobs" && jobPdfFile && auth.currentUser) {
                jobDescriptionPdfResolved = await uploadJobDescriptionPdf(auth.currentUser.uid, jobPdfFile, null);
            }
            let eventAgendaPdfResolved = eventData.agendaPdfUrl.trim();
            if (formData.group === "events" && eventAgendaPdfFile && auth.currentUser) {
                eventAgendaPdfResolved = await uploadEventAgendaPdf(auth.currentUser.uid, eventAgendaPdfFile, null);
            }
            let logoUrlResolved = (companyLogoPreview && companyLogoPreview.startsWith("http")) ? companyLogoPreview : "";
            if (companyLogoFile && auth.currentUser) {
                logoUrlResolved = await uploadCompanyLogo(auth.currentUser.uid, companyLogoFile);
            }

            // Save profile + business details to Firestore
            const partnerRef = doc(db, "partnersCollection", auth.currentUser.uid);
            const normalizedCertifications = Array.from(
                new Set(
                    selectedCerts
                        .map(cert => cert.trim().replace(/^other:\s*/i, ""))
                        .filter(cert => cert && cert !== OTHER_CERT_OPTION)
                )
            ).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }));
            const sanitizedSelections = sanitizeLowestLevelSelections(
                getCategoriesForGroup(formData.group) as any,
                selectedCategories,
                selectedSubcategories,
                selectedSubSubcategories
            );
            const updateData: Record<string, any> = {
                primaryName: `${formData.firstName} ${formData.lastName}`.trim(),
                primaryEmail: formData.email,
                phoneNumber: formData.phone,
                secondaryName: `${formData.altFirstName} ${formData.altLastName}`.trim(),
                secondaryFirstName: formData.altFirstName,
                secondaryLastName: formData.altLastName,
                secondaryEmail: formData.altEmail,
                businessName: formData.companyName,
                companyWebsite: formData.companyWebsite,
                businessPhoneNumber: formData.businessPhone,
                linkedInProfileLink: formData.linkedin,
                billingEmailAddress: formData.billingEmail,
                VAT_ABN_EIN_businessId: formData.businessId,
                companyProfileText: (formData.companyProfile || "").slice(0, COMPANY_PROFILE_MAX_LENGTH),
                businessAddress: formData.businessAddress.trim(),
                businessCountry: formData.businessCountry || "",
                companyLogoUrl: logoUrlResolved || "",
                selectedGroup: formData.group,
                selectedPlan: formData.plan,
                // Feature add-ons can only be purchased after base plan payment.
                selectedAddon: "",
                selectedCategories: sanitizedSelections.selectedCategories,
                selectedSubcategories: sanitizedSelections.selectedSubcategories,
                selectedSubSubcategories: sanitizedSelections.selectedSubSubcategories,
                companyRepresentatives: normalizedRepresentatives,
            };
            const categoryDisplayFields = buildDisplayCategoryFields(
                getCategoriesForGroup(formData.group) as any,
                sanitizedSelections.selectedCategories,
                sanitizedSelections.selectedSubcategories,
                sanitizedSelections.selectedSubSubcategories
            );
            Object.assign(updateData, categoryDisplayFields);

            const collectionMap: Record<string, string> = {
                "business_offerings": "businessOfferingsCollection",
                "consulting": "consultingServicesCollection",
                "events": "eventsCollection",
                "jobs": "jobsCollection"
            };
            const collectionName = collectionMap[formData.group];

            const listingData: Record<string, any> = {
                partnerId: auth.currentUser.uid,
                businessName: formData.companyName,
                companyWebsite: formData.companyWebsite || "",
                companyLogoUrl: logoUrlResolved || "",
                selectedGroup: formData.group,
                selectedPlan: formData.plan,
                // Feature add-ons can only be purchased after base plan payment.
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
            if (formData.group === "business_offerings") {
                Object.assign(updateData, { bioSafetyLevel: selectedBSL, certifications: normalizedCertifications, serviceRegions: selectedRegions, serviceCountries: selectedCountries });
                Object.assign(listingData, {
                    bioSafetyLevel: selectedBSL, certifications: normalizedCertifications,
                    serviceRegions: selectedRegions, serviceCountries: selectedCountries,
                    companyProfileText: (formData.companyProfile || "").slice(0, COMPANY_PROFILE_MAX_LENGTH),
                    businessAddress: formData.businessAddress.trim(),
                    businessCountry: formData.businessCountry || "",
                });
            } else if (formData.group === "consulting") {
                Object.assign(updateData, { serviceRegions: selectedRegions, serviceCountries: selectedCountries });
                Object.assign(listingData, {
                    serviceRegions: selectedRegions, serviceCountries: selectedCountries,
                    companyProfileText: (formData.companyProfile || "").slice(0, COMPANY_PROFILE_MAX_LENGTH),
                    businessAddress: formData.businessAddress.trim(),
                    businessCountry: formData.businessCountry || "",
                });
            } else if (formData.group === "events") {
                const highlights = eventData.agendaHighlights.trim();
                const eventPayload = {
                    eventName: eventData.eventName,
                    eventLink: eventData.eventLink,
                    startDate: eventData.startDate,
                    endDate: eventData.endDate,
                    eventCountry: eventData.eventCountry,
                    stateRegion: eventData.stateRegion,
                    city: eventData.city,
                    location: eventData.location,
                    eventProfile: eventData.eventProfile,
                    agendaHighlights: highlights,
                    agendaPdfUrl: eventAgendaPdfResolved,
                    agenda: highlights,
                };
                Object.assign(updateData, eventPayload);
                Object.assign(listingData, eventPayload);
            } else if (formData.group === "jobs") {
                const jobPayload = {
                    ...jobData,
                    jobDescriptionPdfUrl: jobDescriptionPdfResolved,
                    jobtype: jobData.positionType,
                };
                Object.assign(updateData, jobPayload);
                Object.assign(listingData, jobPayload);
            }

            await updateDoc(partnerRef, updateData);

            // Only business offerings are embedded under partner.
            const listingsRef = formData.group === "business_offerings"
                ? collection(partnerRef, collectionName)
                : collection(db, collectionName);
            const listingDoc = await addDoc(listingsRef, listingData);

            // Log to Audit Trail (Initial Profile Creation)
            await logActivity({
                partnerId: auth.currentUser.uid,
                partnerName: formData.companyName,
                action: "ACCOUNT_UPDATED",
                details: `Partner profile created for "${formData.companyName}". Group: ${formData.group.replace(/_/g, " ")}, Plan: ${formData.plan.replace(/_/g, " ")}${logoUrlResolved ? " (logo uploaded)" : ""}.`,
                category: "account",
                performedBy: "partner",
                metadata: {
                    profileCreated: true,
                    group: formData.group,
                    plan: formData.plan,
                    categoriesCount: categoryCount,
                    listingId: listingDoc.id,
                    hasLogo: Boolean(logoUrlResolved),
                    businessCountry: formData.businessCountry || "",
                }
            });

            const initialListingName =
                eventData.eventName ||
                jobData.jobTitle ||
                formData.companyName ||
                "Unnamed Business";
            await logActivity({
                partnerId: auth.currentUser.uid,
                partnerName: formData.companyName,
                action: "PAYMENT_PENDING",
                details: "Pending checkout payment",
                category: "billing",
                performedBy: "partner",
                metadata: {
                    listingId: listingDoc.id,
                    listingName: initialListingName,
                    group: formData.group,
                    type: formData.group,
                    planId: formData.plan,
                    plan: formData.plan,
                    paymentStatus: "Pending",
                    performedBy: "partner",
                }
            });

            // Call backend to create Stripe Checkout Session
            const origin = window.location.origin;
            const resp = await authedFetch(`${API_BASE_URL}/api/create-checkout-session`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    planId: formData.plan,
                    group: formData.group,
                    partnerId: auth.currentUser.uid,
                    partnerEmail: formData.email,
                    listingId: listingDoc.id,
                    collectionName: collectionName,
                    successUrl: `${origin}/partner/dashboard?payment=success&session_id={CHECKOUT_SESSION_ID}`,
                    cancelUrl: `${origin}/partner/complete-profile?payment=cancelled`,
                }),
            });

            const data = await resp.json();

            if (!resp.ok) {
                throw new Error(data.error || "Failed to create checkout session");
            }

            // Redirect to Stripe Checkout
            window.location.href = data.url;

        } catch (err: any) {
            console.error(err);
            setError(getFriendlyErrorMessage(err, "An error occurred while saving your profile."));
            setIsLoading(false);
        }
    };

    const filteredCountries = SERVICE_COUNTRIES.filter(c => c.toLowerCase().includes(countrySearch.toLowerCase()));

    // ─── Render category tree ───
    function renderCategoryTree() {
        const catDict = getCategoriesForGroup(formData.group);
        if (!catDict) return null;

        const isBusinessGroup = formData.group === "business_offerings";

        return Object.entries(catDict).sort(([a], [b]) => a.localeCompare(b, undefined, { sensitivity: "base" })).map(([cat, subs]) => {
            const hasSubs = subs.length > 0;
            const isExpanded = expandedCategories.includes(cat);
            const isParentSelected = selectedCategories.includes(cat);

            const isAnySubSelected = hasSubs && subs.some((entry) => {
                const subLabel = getSubLabel(entry);
                const isNested = isBusinessGroup && hasSubSub(entry);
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
                                id={`cat-${cat}`}
                                checked={hasSubs ? isAnySubSelected : isParentSelected}
                                onCheckedChange={() => toggleCategorySelection(cat, hasSubs)}
                                disabled={!hasSubs && !isParentSelected && isCategoryLimitReached}
                                className={hasSubs && isAnySubSelected ? "border-green-500 data-[state=checked]:bg-green-600 data-[state=checked]:border-green-600" : ""}
                            />
                            <label htmlFor={`cat-${cat}`} className={`text-sm leading-none cursor-pointer ${"font-normal text-foreground/80"}`}>
                                {cat}
                            </label>
                        </div>
                    </div>

                    {hasSubs && isExpanded && (
                        <div className="ml-8 pl-3 border-l-2 border-green-500/30 space-y-1 mb-2">
                            {[...(subs || [])].sort((a, b) => getSubLabel(a).localeCompare(getSubLabel(b), undefined, { sensitivity: "base" })).map((entry: SubcategoryEntry) => {
                                const subLabel = getSubLabel(entry);
                                const isNested = isBusinessGroup && hasSubSub(entry);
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
                                                id={`sub-${cat}-${subLabel}`}
                                                checked={isNested ? (entry.subSubcategories || []).some((ss: string) => selectedSubSubcategories.includes(`${cat} > ${subLabel} > ${ss}`)) : isSubChecked}
                                                onCheckedChange={() => toggleSubcategorySelection(cat, subLabel, isNested || false)}
                                                disabled={!isNested && !isSubChecked && isCategoryLimitReached}
                                                className={`${isSubChecked ? "data-[state=checked]:bg-green-600 data-[state=checked]:border-green-600" : ""}`}
                                            />
                                            <label htmlFor={`sub-${cat}-${subLabel}`} className="text-sm text-green-700 dark:text-green-400 cursor-pointer">
                                                {subLabel}
                                            </label>
                                        </div>

                                        {isNested && isSubExpanded && hasSubSub(entry) && (
                                            <div className="ml-6 pl-3 border-l border-primary/20 space-y-0.5 mb-1">
                                                {[...(entry.subSubcategories || [])].sort((a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base" })).map(ssLabel => {
                                                    const compositeSsKey = `${cat} > ${subLabel} > ${ssLabel}`;
                                                    const isSsChecked = selectedSubSubcategories.includes(compositeSsKey);
                                                    return (
                                                        <div key={ssLabel} className="flex items-center gap-2 py-0.5">
                                                            <Checkbox
                                                                id={`ssub-${cat}-${subLabel}-${ssLabel}`}
                                                                checked={isSsChecked}
                                                                onCheckedChange={() => toggleSubSubcategorySelection(cat, subLabel, ssLabel)}
                                                                disabled={!isSsChecked && isCategoryLimitReached}
                                                                className={`${isSsChecked ? "data-[state=checked]:bg-green-600 data-[state=checked]:border-green-600" : ""}`}
                                                            />
                                                            <label htmlFor={`ssub-${cat}-${subLabel}-${ssLabel}`} className="text-xs text-muted-foreground cursor-pointer">
                                                                 {ssLabel}
                                                            </label>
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



    // ─── Multi-select dropdown component ───
    function MultiSelectDropdown({ label, items, selected, onToggle, open, onToggleOpen, disabled, search, setSearch, filteredItems }: {
        label: string; items?: string[]; selected: string[]; onToggle: (v: string) => void; open: boolean; onToggleOpen: () => void; disabled?: (v: string) => boolean;
        search?: string; setSearch?: (v: string) => void; filteredItems?: string[];
    }) {
        const displayItems = filteredItems || items || [];
        return (
            <div className="relative">
                <div
                    onClick={onToggleOpen}
                    className="flex min-h-[44px] w-full items-center gap-2 flex-wrap rounded-md border border-foreground/10 bg-background px-3 py-2 text-sm cursor-pointer hover:border-foreground/20 transition-colors"
                >
                    {selected.length === 0 ? (
                        <span className="text-muted-foreground">Choose your {label.toUpperCase() === 'BSL' ? 'BSL' : label.toLowerCase()} (multi-select enabled){label.toLowerCase() === 'service regions' ? ' - Premium plus plans only' : ''}</span>
                    ) : (
                        [...selected].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true })).map(s => (
                            <span key={s} className="inline-flex items-center gap-1 px-2 py-0.5 bg-foreground/10 text-foreground text-xs rounded-md border border-foreground/10">
                                <X className="w-3 h-3 cursor-pointer hover:text-red-500" onClick={(e) => { e.stopPropagation(); onToggle(s); }} />
                                {label.toUpperCase() === 'BSL' && !s.startsWith('BSL') ? `BSL-${s}` : s}
                            </span>
                        ))
                    )}
                </div>
                {open && (
                    <div className="absolute z-30 mt-1 w-full max-h-60 overflow-y-auto bg-background border border-foreground/10 rounded-lg shadow-xl">
                        {setSearch && (
                            <div className="p-2 border-b border-foreground/10 sticky top-0 bg-background">
                                <Input
                                    placeholder="Search..."
                                    value={search || ""}
                                    onChange={e => setSearch(e.target.value)}
                                    className="h-8 text-sm bg-foreground/5 border-foreground/10"
                                    onClick={e => e.stopPropagation()}
                                />
                            </div>
                        )}
                        {displayItems.map(item => {
                            const isSelected = selected.includes(item);
                            const isDisabled = disabled ? disabled(item) : false;
                            return (
                                <div
                                    key={item}
                                    onClick={() => { if (!isDisabled || isSelected) onToggle(item); }}
                                    className={`px-3 py-2 text-sm cursor-pointer flex items-center justify-between transition-colors
                                        ${isSelected ? "bg-primary/10 text-primary font-medium" : isDisabled ? "opacity-40 cursor-not-allowed" : "hover:bg-foreground/5 text-foreground"}`}
                                >
                                    <span>{label.toUpperCase() === 'BSL' && !item.startsWith('BSL') ? `BSL-${item}` : item}</span>
                                    {isSelected && <Check className="w-4 h-4 text-primary" />}
                                </div>
                            );
                        })}
                        {displayItems.length === 0 && (
                            <div className="px-3 py-4 text-sm text-muted-foreground text-center">No results</div>
                        )}
                    </div>
                )}
            </div>
        );
    }

    // Close dropdowns when clicking outside
    useEffect(() => {
        const handleClickOutside = () => {
            setShowBSLDropdown(false);
            setShowCertsDropdown(false);
            setShowRegionsDropdown(false);
            setShowCountriesDropdown(false);
        };
        document.addEventListener("click", handleClickOutside);
        return () => document.removeEventListener("click", handleClickOutside);
    }, []);

    return (
        <div className="flex-1 bg-background text-foreground py-12 px-4 relative overflow-hidden">
            <div className="container max-w-5xl mx-auto relative z-10">

                <div className="mb-10 text-center md:text-left border-b border-foreground/10 pb-6 flex flex-col md:flex-row md:items-end justify-between gap-4">
                    <div>
                        <h1 className="text-3xl font-bold tracking-tight text-foreground mb-2">Complete Your Profile</h1>
                    </div>

                </div>

                {error && <div className="mb-8 p-4 bg-destructive/20 border border-destructive/50 rounded-lg text-destructive-foreground">{error}</div>}
                {success && <div className="mb-8 p-4 bg-primary/20 border border-primary/50 rounded-lg text-primary/80">{success}</div>}

                <form onSubmit={handleSubmit}>
                    <div className="space-y-8">
                        {/* Partner Information */}
                        <Card className="bg-foreground/5 border-foreground/10 backdrop-blur-md">
                            <CardHeader className="border-b border-foreground/10 pb-4">
                                <CardTitle className="text-xl">Partner Information</CardTitle>
                            </CardHeader>
                            <CardContent className="p-6 grid grid-cols-1 md:grid-cols-2 gap-6">
                                <div className="space-y-2">
                                    <Label htmlFor="firstName">First Name <span className="text-blue-500">*</span></Label>
                                    <Input id="firstName" value={formData.firstName} onChange={handleChange} required className="bg-muted/40 border-foreground/10" />
                                </div>
                                <div className="space-y-2">
                                    <Label htmlFor="lastName">Last Name <span className="text-blue-500">*</span></Label>
                                    <Input id="lastName" value={formData.lastName} onChange={handleChange} required className="bg-muted/40 border-foreground/10" />
                                </div>
                                <div className="space-y-2">
                                    <Label htmlFor="email">Email <span className="text-blue-500">*</span></Label>
                                    <Input id="email" type="email" value={formData.email} onChange={handleChange} required className="bg-muted/40 border-foreground/10" disabled={!!auth.currentUser} />
                                </div>
                                <div className="space-y-2">
                                    <Label htmlFor="phone">Phone <span className="text-blue-500">*</span></Label>
                                    <PhoneInput id="phone" defaultCountry="US" value={toPhoneInputValue(formData.phone) || undefined}
                                        onChange={(value) => setFormData(prev => ({ ...prev, phone: value || '' }))}
                                        className="flex h-10 w-full rounded-md border border-foreground/10 bg-muted/40 px-3 py-2 text-sm" />
                                    <p className="text-xs text-muted-foreground mt-1">Choose a country before adding your phone number</p>
                                </div>
                                <div className="space-y-2 pt-4 border-t border-foreground/10 md:col-span-2 grid grid-cols-1 md:grid-cols-2 gap-6">
                                    <div className="space-y-2">
                                        <Label htmlFor="altFirstName">First Name <span className="text-blue-500">*</span></Label>
                                        <Input id="altFirstName" value={formData.altFirstName} onChange={handleChange} required className="bg-muted/40 border-foreground/10" />
                                    </div>
                                    <div className="space-y-2">
                                        <Label htmlFor="altLastName">Last Name <span className="text-blue-500">*</span></Label>
                                        <Input id="altLastName" value={formData.altLastName} onChange={handleChange} required className="bg-muted/40 border-foreground/10" />
                                    </div>
                                    <div className="space-y-2 md:col-span-2">
                                        <Label htmlFor="altEmail">Email <span className="text-blue-500">*</span></Label>
                                        <Input id="altEmail" type="email" value={formData.altEmail} onChange={handleChange} required className="bg-muted/40 border-foreground/10" />
                                    </div>
                                </div>
                            </CardContent>
                        </Card>

                        {/* Business Details */}
                        <Card className="bg-foreground/5 border-foreground/10 backdrop-blur-md">
                            <CardHeader className="border-b border-foreground/10 pb-4">
                                <CardTitle className="text-xl">Business Details</CardTitle>
                            </CardHeader>
                            <CardContent className="p-6 grid grid-cols-1 md:grid-cols-2 gap-6">
                                <div className="space-y-2">
                                    <Label htmlFor="companyName">Company Name <span className="text-blue-500">*</span></Label>
                                    <div className="relative"><Building className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" /><Input id="companyName" value={formData.companyName} onChange={handleChange} required className="pl-9 bg-muted/40 border-foreground/10" /></div>
                                    <p className="text-xs text-muted-foreground mt-1">Original capitalization preserved.</p>
                                </div>
                                <div className="space-y-2">
                                    <Label htmlFor="companyWebsite">Company Website <span className="text-blue-500">*</span></Label>
                                    <div className="relative"><Globe className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" /><Input id="companyWebsite" type="url" placeholder="https://" value={formData.companyWebsite} onChange={handleChange} required className="pl-9 bg-muted/40 border-foreground/10" /></div>
                                </div>
                                <div className="space-y-2">
                                    <Label htmlFor="businessPhone">Business Phone <span className="text-blue-500">*</span></Label>
                                    <PhoneInput id="businessPhone" defaultCountry="US" value={toPhoneInputValue(formData.businessPhone) || undefined}
                                        onChange={(value) => setFormData(prev => ({ ...prev, businessPhone: value || '' }))}
                                        className="flex h-10 w-full rounded-md border border-foreground/10 bg-muted/40 px-3 py-2 text-sm" />
                                    <p className="text-xs text-muted-foreground mt-1">Choose a country before adding your phone number</p>
                                </div>
                                <div className="space-y-2">
                                    <Label htmlFor="linkedin">LinkedIn Profile</Label>
                                    <div className="relative"><Linkedin className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" /><Input id="linkedin" value={formData.linkedin} onChange={handleChange} placeholder="https://linkedin.com/company/..." className="pl-9 bg-muted/40 border-foreground/10" /></div>
                                </div>

                                <div className="space-y-2 md:col-span-2 pt-2">
                                    <Label>Logo</Label>
                                    <div className="flex items-center gap-4">
                                        <div className="relative h-20 w-20 flex-shrink-0 bg-black/60 rounded-xl border border-dashed border-foreground/20 flex items-center justify-center text-muted-foreground overflow-hidden">
                                            {companyLogoPreview ? (
                                                <>
                                                    <img src={companyLogoPreview} alt="Logo" className="w-full h-full object-cover" />
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            setCompanyLogoFile(null);
                                                            setCompanyLogoPreview("");
                                                            if (logoInputRef.current) logoInputRef.current.value = "";
                                                        }}
                                                        className="absolute -top-1 -right-1 bg-destructive text-destructive-foreground rounded-full p-0.5 shadow hover:bg-destructive/90"
                                                        title="Remove logo"
                                                    >
                                                        <X className="w-3.5 h-3.5" />
                                                    </button>
                                                </>
                                            ) : (
                                                <UploadCloud className="h-6 w-6" />
                                            )}
                                        </div>
                                        <div className="flex-1">
                                            <div className="flex items-center gap-2">
                                                <Input
                                                    ref={logoInputRef}
                                                    type="file"
                                                    className="bg-muted/40 border-foreground/10 text-sm h-10 pt-2 cursor-pointer"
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
                                                {(companyLogoFile || companyLogoPreview) && (
                                                    <Button
                                                        type="button"
                                                        variant="ghost"
                                                        size="sm"
                                                        onClick={() => {
                                                            setCompanyLogoFile(null);
                                                            setCompanyLogoPreview("");
                                                            if (logoInputRef.current) logoInputRef.current.value = "";
                                                        }}
                                                        className="h-10 px-2.5 text-muted-foreground hover:text-destructive shrink-0"
                                                        title="Remove selected logo"
                                                    >
                                                        <X className="w-4 h-4 mr-1" /> Remove
                                                    </Button>
                                                )}
                                            </div>
                                            <p className="text-xs text-muted-foreground mt-2">Formats: JPG, JPEG, PNG, WebP | Max size: 1MB (Auto-optimized)</p>
                                            {companyLogoError && <p className="text-xs text-red-500 mt-1">{companyLogoError}</p>}
                                        </div>
                                    </div>
                                </div>

                                <div className="space-y-2 pt-4 border-t border-foreground/10 md:col-span-2 grid grid-cols-1 md:grid-cols-2 gap-6">
                                    <div className="space-y-2">
                                        <Label htmlFor="billingEmail">Billing / Finance Email Address</Label>
                                        <div className="relative"><Receipt className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" /><Input id="billingEmail" type="email" value={formData.billingEmail} onChange={handleChange} className="pl-9 bg-primary/10 border-primary/30" /></div>
                                    </div>
                                    <div className="space-y-2">
                                        <Label htmlFor="businessId">VAT / ABN / EIN / Business ID</Label>
                                        <Input id="businessId" value={formData.businessId} onChange={handleChange} className="bg-primary/10 border-primary/30" placeholder="(recommended for accurate invoicing and taxes)" />
                                    </div>
                                </div>

                                <div className="space-y-2 md:col-span-1">
                                    <Label htmlFor="companyProfile">Company Profile <span className="text-blue-500">*</span></Label>
                                    <Textarea id="companyProfile" value={formData.companyProfile} onChange={handleChange} maxLength={COMPANY_PROFILE_MAX_LENGTH} required className="h-40 bg-muted/40 border-foreground/10 resize-none text-sm" placeholder="Briefly describe your company's mission and offerings..." />
                                    <p className={`text-xs text-right ${formData.companyProfile.length >= COMPANY_PROFILE_MAX_LENGTH ? 'text-blue-500 font-bold' : 'text-muted-foreground'}`}>{formData.companyProfile.length}/{COMPANY_PROFILE_MAX_LENGTH}</p>
                                </div>
                                <div className="space-y-4 md:col-span-1">
                                    <div className="space-y-2">
                                        <Label htmlFor="businessCountry">Business Headquarters (Country) <span className="text-blue-500">*</span></Label>
                                        <Select value={formData.businessCountry} onValueChange={(val) => handleSelectChange("businessCountry", val)} required>
                                            <SelectTrigger className="w-full h-10 bg-muted/40 border-foreground/10 text-sm">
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
                                        <Label htmlFor="businessAddress">Full Business Address <span className="text-blue-500">*</span></Label>
                                        <Textarea id="businessAddress" value={formData.businessAddress} onChange={handleChange} required className="h-[104px] bg-muted/40 border-foreground/10 resize-none text-sm font-normal" placeholder={"123 Science Way\nSuite 100\nSan Francisco, CA 94107"} />
                                    </div>
                                </div>
                            </CardContent>
                        </Card>

                        {/* Group & Plan Selection */}
                        <Card className="bg-foreground/5 border-foreground/10 backdrop-blur-md">
                            <CardContent className="p-6 grid grid-cols-1 md:grid-cols-2 gap-8">
                                <div className="space-y-3">
                                    <Label>Select Group <span className="text-blue-500">*</span></Label>
                                    <Select value={formData.group} onValueChange={(val) => handleSelectChange("group", val)} required>
                                        <SelectTrigger className="w-full h-12 bg-muted/40 border-foreground/10"><SelectValue placeholder="Select group" /></SelectTrigger>
                                        <SelectContent className="bg-background border-foreground/10">
                                            <SelectItem value="business_offerings">Business Offerings</SelectItem>
                                            <SelectItem value="consulting">Consulting Services</SelectItem>
                                            <SelectItem value="events">Events & Conferences</SelectItem>
                                            <SelectItem value="jobs">Jobs</SelectItem>
                                        </SelectContent>
                                    </Select>
                                </div>

                                <div className="space-y-3">
                                    <Label>Payment Plan <span className="text-blue-500">*</span></Label>
                                    <Select value={formData.plan} onValueChange={(val) => handleSelectChange("plan", val)} required disabled={!formData.group}>
                                        <SelectTrigger className="w-full h-12 bg-muted/40 border-foreground/10"><SelectValue placeholder={formData.group ? "Select plan" : "Select a group first"} /></SelectTrigger>
                                        <SelectContent className="bg-background border-foreground/10">
                                            {getPlansForGroup(formData.group).map(plan => (
                                                <SelectItem key={plan.value} value={plan.value}>{plan.label}</SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                    {formData.plan && (
                                        <button type="button" onClick={() => setShowPlanDetails(!showPlanDetails)} className="text-primary text-sm font-semibold hover:underline flex items-center gap-1">
                                            <Info className="w-3.5 h-3.5" /> Click here to check plan details
                                        </button>
                                    )}
                                </div>

                                {/* Plan details popover */}
                                {showPlanDetails && formData.plan && (
                                    <div className="md:col-span-2 bg-muted/40 border border-foreground/10 rounded-xl p-5 space-y-2">
                                        <h4 className="font-bold text-foreground text-sm tracking-wider mb-3">Plan Features</h4>
                                        {getPlanDetailsText(formData.plan).map((f, i) => (
                                            <div key={i} className="flex items-start gap-2 text-sm text-foreground/80">
                                                <Check className={`w-4 h-4 shrink-0 mt-0.5 ${f.includes("Extra Feature") ? "text-primary" : "text-green-500"}`} />
                                                <span className={f.includes("Extra Feature") ? "text-primary font-medium" : ""}>{f}</span>
                                            </div>
                                        ))}
                                    </div>
                                )}

                                {formData.group && (formData.group === "business_offerings" || formData.group === "consulting") && (
                                    <div className="space-y-3 md:col-span-2 pt-4 border-t border-foreground/10">
                                        <Label>Separate Feature Package (Optional Upgrade)</Label>
                                        <Select value={formData.addon || "none"} onValueChange={(val) => handleSelectChange("addon", val)} disabled>
                                            <SelectTrigger className="w-full h-12 bg-muted/40 border-foreground/10 opacity-70 cursor-not-allowed">
                                                <SelectValue placeholder="Available after plan payment" />
                                            </SelectTrigger>
                                            <SelectContent className="bg-background border-foreground/10">
                                                <SelectItem value="none">Available after plan payment</SelectItem>
                                            </SelectContent>
                                        </Select>
                                    </div>
                                )}
                            </CardContent>
                        </Card>

                        {/* ─── GROUP-SPECIFIC DETAILS (only after plan selected) ─── */}
                        {formData.plan && (
                            <Card className="bg-foreground/5 border-foreground/10 backdrop-blur-md">
                                <CardHeader className="border-b border-foreground/10 pb-4">
                                    <CardTitle className="text-xl">
                                        {formData.group === "business_offerings" ? "Business Details" :
                                            formData.group === "consulting" ? "Service Details" :
                                                formData.group === "events" ? "Event Details" : "Job Details"}
                                    </CardTitle>
                                </CardHeader>
                                <CardContent className="p-6 space-y-6">

                                    {/* ═══ BUSINESS OFFERINGS: BSL + Certs + Regions + Countries ═══ */}
                                    {formData.group === "business_offerings" && (
                                        <>
                                            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                                                <div className="space-y-2" onClick={e => e.stopPropagation()}>
                                                    <Label>Bio Safety Level (BSL)</Label>
                                                    <MultiSelectDropdown
                                                        label="BSL" items={BSL_LEVELS} selected={selectedBSL}
                                                        onToggle={toggleBSL} open={showBSLDropdown}
                                                        onToggleOpen={() => { setShowBSLDropdown(!showBSLDropdown); setShowCertsDropdown(false); setShowRegionsDropdown(false); setShowCountriesDropdown(false); }}
                                                    />
                                                </div>
                                                <div className="space-y-2" onClick={e => e.stopPropagation()}>
                                                    <Label>Certifications</Label>
                                                    <MultiSelectDropdown
                                                        label="certifications" items={CERTIFICATIONS} selected={selectedCerts}
                                                        onToggle={toggleCert} open={showCertsDropdown}
                                                        onToggleOpen={() => { setShowCertsDropdown(!showCertsDropdown); setShowBSLDropdown(false); setShowRegionsDropdown(false); setShowCountriesDropdown(false); }}
                                                    />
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
                                                    <MultiSelectDropdown
                                                        label="service regions" items={SERVICE_REGIONS} selected={selectedRegions}
                                                        onToggle={toggleRegion} open={showRegionsDropdown}
                                                        onToggleOpen={() => {
                                                            if (!canUseRegionHelper) return;
                                                            setShowRegionsDropdown(!showRegionsDropdown);
                                                            setShowBSLDropdown(false);
                                                            setShowCertsDropdown(false);
                                                            setShowCountriesDropdown(false);
                                                        }}
                                                    />
                                                </div>
                                                <div className="space-y-2" onClick={e => e.stopPropagation()}>
                                                    <Label>
                                                        Service Country(ies) <span className="text-blue-500">*</span> :
                                                        <span className="ml-2 text-sm font-normal text-muted-foreground">
                                                            Selected {selectedCountries.length} of {currentLimits.maxCountries === -1 ? "Unlimited" : currentLimits.maxCountries}
                                                        </span>
                                                    </Label>
                                                    <MultiSelectDropdown
                                                        label="countries" selected={selectedCountries}
                                                        onToggle={toggleCountry} open={showCountriesDropdown}
                                                        onToggleOpen={() => { setShowCountriesDropdown(!showCountriesDropdown); setShowBSLDropdown(false); setShowCertsDropdown(false); setShowRegionsDropdown(false); }}
                                                        disabled={(c) => !selectedCountries.includes(c) && isCountryLimitReached}
                                                        search={countrySearch} setSearch={setCountrySearch} filteredItems={filteredCountries}
                                                    />
                                                </div>
                                            </div>
                                        </>
                                    )}

                                    {/* ═══ CONSULTING: Regions + Countries ═══ */}
                                    {formData.group === "consulting" && (
                                        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                                            <div className="space-y-2" onClick={e => e.stopPropagation()}>
                                                <Label>Region(s)</Label>
                                                <MultiSelectDropdown
                                                    label="service regions" items={SERVICE_REGIONS} selected={selectedRegions}
                                                    onToggle={toggleRegion} open={showRegionsDropdown}
                                                    onToggleOpen={() => {
                                                        if (!canUseRegionHelper) return;
                                                        setShowRegionsDropdown(!showRegionsDropdown);
                                                        setShowCountriesDropdown(false);
                                                    }}
                                                />
                                            </div>
                                            <div className="space-y-2" onClick={e => e.stopPropagation()}>
                                                <Label>
                                                    Country(ies) <span className="text-blue-500">*</span> :
                                                    <span className="ml-2 text-sm font-normal text-muted-foreground">
                                                        Selected {selectedCountries.length} of {currentLimits.maxCountries === -1 ? "Unlimited" : currentLimits.maxCountries}
                                                    </span>
                                                </Label>
                                                <MultiSelectDropdown
                                                    label="countries" selected={selectedCountries}
                                                    onToggle={toggleCountry} open={showCountriesDropdown}
                                                    onToggleOpen={() => { setShowCountriesDropdown(!showCountriesDropdown); setShowRegionsDropdown(false); }}
                                                    disabled={(c) => !selectedCountries.includes(c) && isCountryLimitReached}
                                                    search={countrySearch} setSearch={setCountrySearch} filteredItems={filteredCountries}
                                                />
                                            </div>
                                        </div>
                                    )}

                                    {/* ═══ EVENTS: Event fields ═══ */}
                                    {formData.group === "events" && (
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
                                                            if (formData.plan === "basic_event") end = v;
                                                            else if (end && v && end < v) end = v;
                                                            return { ...prev, startDate: v, endDate: end };
                                                        });
                                                    }}
                                                    required
                                                    className="h-12 bg-muted/40 border-foreground/10"
                                                />
                                            </div>
                                            <div className="space-y-2">
                                                <Label>{formData.plan === "basic_event" ? "Event Date" : "End Date"} <span className="text-blue-500">*</span></Label>
                                                <Input
                                                    type="date"
                                                    value={eventData.endDate}
                                                    min={formData.plan === "basic_event" ? eventData.startDate : (eventData.startDate || undefined)}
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
                                                    disabled={formData.plan === "basic_event"}
                                                    className="h-12 bg-muted/40 border-foreground/10"
                                                />
                                                {formData.plan === "basic_event" && (
                                                    <p className="text-xs text-muted-foreground">Basic plan is single-day; end date matches start date.</p>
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
                                                <Textarea value={eventData.eventProfile} onChange={e => setEventData(prev => ({ ...prev, eventProfile: clampAtWord(e.target.value, EVENT_PROFILE_MAX) }))} required className="min-h-[160px] bg-muted/40 border-foreground/10 resize-none text-sm" placeholder="Describe the event and audience…" />
                                                <p className={`text-xs text-right mt-1 ${limitCounterClass(eventData.eventProfile.length, EVENT_PROFILE_MAX)}`}>{eventData.eventProfile.length}/{EVENT_PROFILE_MAX}{eventData.eventProfile.length >= EVENT_PROFILE_MAX ? " (limit reached)" : ""}</p>
                                            </div>
                                        </div>
                                    )}

                                    {/* ═══ JOBS: Job fields ═══ */}
                                    {formData.group === "jobs" && (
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

                                    {/* ═══ CATEGORY TREE (shared by all groups) ═══ */}
                                    <div className="pt-6 border-t border-foreground/10">
                                        <div className="flex items-center justify-between mb-4">
                                            <div>
                                                <Label className="text-sm font-medium">
                                                    Category(ies) <span className="text-blue-500">*</span>
                                                </Label>
                                                <p className="text-xs text-muted-foreground mt-1">Select categories from the lowest level. Parent categories expand when clicked.</p>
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

                        {/* Submit Button */}
                        <div className="flex justify-end pt-4 pb-20">
                            <Button type="submit" size="lg" className="h-14 px-10 shadow-lg shadow-primary/20 text-lg sticky bottom-6 z-40" disabled={isLoading}>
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
                    </div>
                </form>
            </div>
        </div>
    );
}
