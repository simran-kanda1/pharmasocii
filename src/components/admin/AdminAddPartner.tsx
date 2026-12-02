import React, { useState, useEffect, useMemo } from "react";
import { auth, db } from "@/firebase";
import { doc, updateDoc } from "firebase/firestore";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { REGION_COUNTRY_MAP, SERVICE_COUNTRIES, SERVICE_REGIONS } from "@/constants/regions";
import { getFriendlyErrorMessage } from "@/lib/errorHandler";
import {
  Eye,
  EyeOff,
  Loader2,
  UploadCloud,
  Check,
  X,
  ChevronRight,
  ChevronDown,
  Info,
  Building2,
  Globe,
  Building,
  Receipt,
  ArrowRight,
  ArrowLeft,
  Calendar,
  Briefcase,
  ShieldCheck,
  FileText,
} from "lucide-react";
import { uploadCompanyLogo } from "@/lib/companyLogoUpload";
import { API_BASE_URL } from "@/apiConfig";
import PhoneInput from 'react-phone-number-input';
import { toPhoneInputValue } from "@/lib/phone";
import 'react-phone-number-input/style.css';
import { isValidBusinessAddress } from "@/lib/addressValidation";
import { buildDisplayCategoryFields, sanitizeLowestLevelSelections } from "@/lib/categorySelection";
import { clampAtWord, limitCounterClass, LISTING_DESCRIPTION_MAX } from "@/lib/textLimits";
import { uploadJobDescriptionPdf, uploadEventAgendaPdf, validateJobDescriptionPdf } from "@/lib/jobDescriptionUpload";
import { usePlansConfig } from "@/hooks/usePlansConfig";
import { useFeaturedPlansConfig } from "@/hooks/useFeaturedPlansConfig";
import { getPasswordPolicyChecks, isPasswordPolicyValid, PASSWORD_POLICY_ERROR_MESSAGE } from "@/lib/passwordPolicy";

import {
  useDirectoryCategories,
} from "@/hooks/useDirectoryCategories";
import type {
  SubcategoryEntry,
  CategoriesDict,
} from "@/lib/defaultDirectoryCategories";

// ─── Plan limits ───
interface PlanLimits {
  maxCategories: number;
  maxCountries: number;
}

interface CompanyRepresentative {
  firstName: string;
  lastName: string;
  email: string;
}

const PLAN_LIMITS: Record<string, PlanLimits> = {
  none: { maxCategories: -1, maxCountries: -1 },
  basic_mo: { maxCategories: 3, maxCountries: 1 },
  standard_mo: { maxCategories: 5, maxCountries: 3 },
  premium_mo: { maxCategories: 15, maxCountries: 15 },
  premium_plus_mo: { maxCategories: -1, maxCountries: -1 },
  basic_yr: { maxCategories: 3, maxCountries: 1 },
  standard_yr: { maxCategories: 5, maxCountries: 3 },
  premium_yr: { maxCategories: 15, maxCountries: 15 },
  premium_plus_yr: { maxCategories: -1, maxCountries: -1 },
  basic_event: { maxCategories: -1, maxCountries: -1 },
  standard_event: { maxCategories: -1, maxCountries: -1 },
  premium_event: { maxCategories: -1, maxCountries: -1 },
  premium_plus_event: { maxCategories: -1, maxCountries: -1 },
  standard_job: { maxCategories: -1, maxCountries: -1 },
  premium_job: { maxCategories: -1, maxCountries: -1 },
  premium_plus_job: { maxCategories: -1, maxCountries: -1 },
};

const EVENT_JOB_PLAN_DETAILS: Record<string, string[]> = {
  basic_event: ["Event profile", "Agenda highlights (500 chars) + full agenda PDF", "Event date (single day)", "Event location", "Select multiple categories for better visibility", "Company profile", "Display your logo for branding", "Direct link to your site for easy sign up", "Add representative(s) for direct communication"],
  standard_event: ["Event profile", "Agenda highlights (500 chars) + full agenda PDF", "Multi-day event dates", "Event location", "Select multiple categories for better visibility", "Company profile", "Display your logo for branding", "Direct link to your site for easy sign up", "Add representative(s) for direct communication"],
  premium_event: ["Extra Feature: Landing page feature for increased visibility", "Event profile", "Agenda highlights (500 chars) + full agenda PDF", "Multi-day event dates", "Event location", "Select multiple categories for better visibility", "Company profile", "Display your logo for branding", "Direct link to your site for easy sign up", "Add representative(s) for direct communication"],
  premium_plus_event: ["Extra Feature: Home page feature for maximum visibility", "Event profile", "Agenda highlights (500 chars) + full agenda PDF", "Multi-day event dates", "Event location", "Select multiple categories", "Company profile", "Display your logo for branding", "Direct link to your site for easy sign up", "Add representative(s) for direct communication"],
  standard_job: ["Position title for quick search", "Job description outlining key responsibilities", "Company profile to showcase your brand and attract top talent", "Direct link to your site for easy applications", "Display your logo for branding", "Location for filtering and relevance", "Industry classification to improve discoverability", "Add representative(s) for direct communication"],
  premium_job: ["Extra Feature: Landing page feature for increased visibility", "Position title for quick search", "Job description outlining key responsibilities", "Company profile to showcase your brand and attract top talent", "Direct link to your site for easy applications", "Display your logo for branding", "Location for filtering and relevance", "Industry classification to improve discoverability", "Add representative(s) for direct communication"],
  premium_plus_job: ["Extra Feature: Home page feature for maximum visibility", "Position title for quick search", "Job description outlining key responsibilities", "Company profile to showcase your brand and attract top talent", "Direct link to your site for easy applications", "Display your logo for branding", "Location for filtering and relevance", "Industry classification to improve discoverability", "Add representative(s) for direct communication"],
};

const BSL_LEVELS = ["1", "2", "3", "4"];
const CERTIFICATIONS = ["GMP", "CE", "ISO 13485", "ISO 9001", "Others"];
const OTHER_CERT_OPTION = "Others";
const COMPANY_PROFILE_MAX_LENGTH = 1000;
const AGENDA_HIGHLIGHTS_MAX = 500;
const EVENT_PROFILE_MAX = LISTING_DESCRIPTION_MAX;
const JOB_SUMMARY_MAX = LISTING_DESCRIPTION_MAX;

const INDUSTRY_OPTIONS = [
  "Biotechnology",
  "Pharmaceutical",
  "Medical Devices",
  "Clinical Research",
  "Diagnostics",
  "Digital Health",
  "Life Sciences",
  "Healthcare",
  "Radiopharmaceuticals",
  "Information Technology",
  "Other",
];

const POSITION_TYPE_OPTIONS = [
  "Full-time",
  "Part-time",
  "Contract",
  "Freelance",
  "Internship",
  "Temporary",
];

const EXPERIENCE_LEVEL_OPTIONS = [
  "Entry level",
  "Associate level",
  "Mid-level",
  "Lead/Principal",
  "Director",
  "VP/executive",
];

const WORK_MODEL_OPTIONS = [
  "Hybrid",
  "Remote",
  "On-site",
];

const EDUCATION_OPTIONS = [
  "High school or equivalent",
  "Associate degree",
  "Bachelors degree",
  "Masters degree",
  "Doctorate/PhD/MD",
  "Other",
];

const getSubLabel = (entry: SubcategoryEntry): string =>
  typeof entry === "string" ? entry : entry.label;

const hasSubSub = (entry: SubcategoryEntry): entry is { label: string; subSubcategories: string[] } =>
  typeof entry !== "string";

const GROUP_OPTIONS = [
  { value: "Business Offerings", label: "Business Offerings" },
  { value: "Consulting Services", label: "Consulting Services" },
  { value: "Events", label: "Events" },
  { value: "Jobs", label: "Jobs" },
];

const TRIAL_PERIOD_OPTIONS = [
  { value: "7_days", label: "7 days" },
  { value: "30_days", label: "30 days" },
  { value: "90_days", label: "90 days" },
];

const FEATURE_OPTIONS = [
  { value: "none", label: "No Feature" },
  { value: "home_page", label: "Home Page Feature" },
  { value: "landing_page", label: "Landing Page Feature" },
  { value: "both", label: "Landing + Home Page Feature" },
];

export function AdminAddPartner({ onCancel, onSuccess }: { onCancel: () => void; onSuccess: () => void }) {
  const { getCategoriesForGroup: getDirectoryCategoriesForGroup } = useDirectoryCategories();
  const [activeStep, setActiveStep] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  // Text Form Data
  const [formData, setFormData] = useState({
    status: "Approved",
    firstName: "",
    lastName: "",
    email: "",
    phone: "",
    altFirstName: "",
    altLastName: "",
    altEmail: "",
    password: "",
    confirmPassword: "",
    companyName: "",
    companyWebsite: "",
    businessPhone: "",
    linkedinProfile: "",
    profileHtml: "",
    addressHtml: "",
    selectedGroup: "Business Offerings",
    selectedPlan: "basic_mo",
    featuredPlan: "none",
    trialPeriod: "30_days",
    billingEmail: "",
    businessId: "",
    businessCountry: "",
  });

  // Files
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [eventAgendaPdfFile, setEventAgendaPdfFile] = useState<File | null>(null);
  const [jobPdfFile, setJobPdfFile] = useState<File | null>(null);

  // ─── Business Offerings / Consulting metadata ───
  const [selectedBSL, setSelectedBSL] = useState<string[]>([]);
  const [selectedCerts, setSelectedCerts] = useState<string[]>([]);
  const [otherCertText, setOtherCertText] = useState("");
  const [showOtherCertInput, setShowOtherCertInput] = useState(false);
  const [selectedRegions, setSelectedRegions] = useState<string[]>([]);
  const [selectedCountries, setSelectedCountries] = useState<string[]>([]);
  const [companyRepresentatives, setCompanyRepresentatives] = useState<CompanyRepresentative[]>([]);

  // ─── Event details state ───
  const [eventData, setEventData] = useState({
    eventName: "", eventLink: "", startDate: "", endDate: "",
    eventCountry: "", stateRegion: "", city: "", location: "", eventProfile: "", agendaHighlights: "",
  });

  // ─── Job details state ───
  const [jobData, setJobData] = useState({
    jobTitle: "", industry: "", positionType: "", experienceLevel: "",
    positionLink: "", jobCountry: "", stateRegion: "", city: "", location: "", jobSummary: "",
    education: "", workModel: "", applicationDeadline: "",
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

  const { config: plansConfig, getFeaturesForPlanId } = usePlansConfig();
  const { config: featuredPlansConfig } = useFeaturedPlansConfig();

  const dynamicFeatureOptions = useMemo(() => {
    const list = [{ value: "none", label: "No Feature" }];
    const activePlans = featuredPlansConfig?.groups?.flatMap(g => g.options.filter(o => o.status !== "Inactive")) || [];
    if (activePlans.length === 0) return FEATURE_OPTIONS;
    activePlans.forEach(opt => {
      list.push({
        value: opt.id,
        label: `${opt.label} ($${Number(opt.price || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })})`,
      });
    });
    return list;
  }, [featuredPlansConfig]);

  // Convert "Business Offerings" -> "business_offerings"
  const getGroupKey = (groupName: string) => {
    switch (groupName) {
      case "Business Offerings": return "business_offerings";
      case "Consulting Services": return "consulting";
      case "Events": return "events";
      case "Jobs": return "jobs";
      default: return groupName;
    }
  };

  const groupKey = getGroupKey(formData.selectedGroup);
  const currentLimits = useMemo(() => {
    if (plansConfig && plansConfig.groups) {
      for (const group of plansConfig.groups) {
        for (const plan of group.plans) {
          if (
            plan.stripeMonthlyId === formData.selectedPlan ||
            plan.stripeYearlyId === formData.selectedPlan ||
            plan.id === formData.selectedPlan ||
            plan.badge?.toLowerCase() === formData.selectedPlan.toLowerCase()
          ) {
            return {
              maxCategories: plan.maxCategories ?? -1,
              maxCountries: plan.maxCountries ?? -1
            };
          }
        }
      }
    }
    return PLAN_LIMITS[formData.selectedPlan] || { maxCategories: 0, maxCountries: 0 };
  }, [plansConfig, formData.selectedPlan]);

  const canUseRegionHelper = currentLimits.maxCountries === -1;

  const categoryCount = useMemo(() => {
    const selectedUnits = new Set<string>();
    selectedCategories.forEach((cat) => selectedUnits.add(`cat:${cat}`));
    selectedSubcategories.forEach((sub) => selectedUnits.add(`sub:${sub}`));
    selectedSubSubcategories.forEach((subSub) => selectedUnits.add(`subsub:${subSub}`));
    return selectedUnits.size;
  }, [selectedCategories, selectedSubcategories, selectedSubSubcategories]);

  const isCategoryLimitReached = currentLimits.maxCategories !== -1 && categoryCount >= currentLimits.maxCategories;
  const isCountryLimitReached = currentLimits.maxCountries !== -1 && selectedCountries.length >= currentLimits.maxCountries;

  const passwordChecks = getPasswordPolicyChecks(formData.password);
  const isPasswordValid = isPasswordPolicyValid(formData.password);
  const passwordsMismatch = formData.confirmPassword.length > 0 && formData.password !== formData.confirmPassword;

  // Sync Event End Date on Single Day Plans
  useEffect(() => {
    if (formData.selectedPlan !== "basic_event" || !eventData.startDate) return;
    setEventData((prev) => (prev.endDate === prev.startDate ? prev : { ...prev, endDate: prev.startDate }));
  }, [formData.selectedPlan, eventData.startDate]);

  // Ensure selectedPlan always has a valid value for the current group
  useEffect(() => {
    const plans = getPlansForGroup(formData.selectedGroup);
    if (plans && plans.length > 0) {
      const isCurrentValid = plans.some(p => p.value === formData.selectedPlan);
      if (!isCurrentValid) {
        // Prefer basic/monthly plan if found, otherwise first available
        const basicOption = plans.find(p => /basic/i.test(p.value) || /basic/i.test(p.label)) || plans[0];
        setFormData(prev => ({
          ...prev,
          selectedPlan: basicOption.value,
        }));
      }
    }
  }, [plansConfig, formData.selectedGroup]);

  const handleChange = (field: string, value: any) => {
    setFormData((prev) => ({ ...prev, [field]: value }));
  };

  const getIncludedFeaturedForPlan = (planId: string, groupKeyName: string): string => {
    if (groupKeyName !== "events" && groupKeyName !== "jobs") return "none";
    const p = String(planId || "").toLowerCase();
    if (p.includes("premium_plus")) return "home_page";
    if (p.includes("premium")) return "landing_page";
    return "none";
  };

  const handleSelectChange = (field: string, value: string) => {
    if (field === "selectedGroup") {
      const plans = getPlansForGroup(value);
      const defaultPlan = plans[0]?.value || "";
      const nextGk = getGroupKey(value);
      setFormData((prev) => ({
        ...prev,
        selectedGroup: value,
        selectedPlan: defaultPlan,
        featuredPlan: getIncludedFeaturedForPlan(defaultPlan, nextGk) || prev.featuredPlan || "none",
        trialPeriod: "30_days",
      }));
      setSelectedBSL([]); setSelectedCerts([]); setSelectedRegions([]);
      setOtherCertText(""); setShowOtherCertInput(false);
      setSelectedCountries([]); setSelectedCategories([]);
      setSelectedSubcategories([]); setSelectedSubSubcategories([]);
      setExpandedCategories([]); setExpandedSubcategories([]);
    } else if (field === "selectedPlan") {
      setFormData((prev) => ({
        ...prev,
        selectedPlan: value,
      }));
      setEventAgendaPdfFile(null);
      setJobPdfFile(null);
      setSelectedCategories([]); setSelectedSubcategories([]); setSelectedSubSubcategories([]);
      setSelectedCountries([]); setSelectedRegions([]);
    } else {
      setFormData((prev) => ({ ...prev, [field]: value }));
    }
  };

  const handleLogoChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      setLogoFile(e.target.files[0]);
    }
  };

  const getPlansForGroup = (groupName: string) => {
    const gk = getGroupKey(groupName);
    const options: { value: string; label: string }[] = [];

    if (plansConfig && plansConfig.groups && plansConfig.groups.length > 0) {
      const groupId = gk === "consulting" ? "business_offerings" : gk;
      const groupConfig = plansConfig.groups.find(g => g.id === groupId);
      if (groupConfig && groupConfig.plans && groupConfig.plans.length > 0) {
        for (const plan of groupConfig.plans) {
          if (gk === "events" || gk === "jobs") {
            const isPremium = /premium/i.test(plan.id || "") || /premium/i.test(plan.badge || "") || /premium/i.test(plan.stripeMonthlyId || "");
            if (isPremium) continue;
          }
          const val = plan.stripeMonthlyId || plan.id;
          if (val) {
            options.push({
              value: val,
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
      }
    }

    switch (gk) {
      case 'business_offerings': case 'consulting':
        return [
          { value: 'basic_mo', label: 'Basic (Monthly) - $100.00' },
          { value: 'standard_mo', label: 'Standard (Monthly) - $200.00' },
          { value: 'premium_mo', label: 'Premium (Monthly) - $400.00' },
          { value: 'premium_plus_mo', label: 'Premium Plus (Monthly) - $1,000.00' },
          { value: 'basic_yr', label: 'Basic (Yearly) - $1,080.00' },
          { value: 'standard_yr', label: 'Standard (Yearly) - $2,184.00' },
          { value: 'premium_yr', label: 'Premium (Yearly) - $4,320.00' },
          { value: 'premium_plus_yr', label: 'Premium Plus (Yearly) - $10,800.00' },
        ];
      case 'events':
        return [
          { value: 'basic_event', label: 'Basic - $500.00' },
          { value: 'standard_event', label: 'Standard - $850.00' },
        ];
      case 'jobs':
        return [
          { value: 'standard_job', label: 'Standard - $400.00/mo' },
        ];
      default: return [];
    }
  };

  const getPlanDetailsText = (planId: string): string[] => {
    const gk = getGroupKey(formData.selectedGroup);
    const effPlanId = planId && planId !== "none"
      ? planId
      : (getPlansForGroup(formData.selectedGroup)[0]?.value || "basic_mo");

    // 1. Try getFeaturesForPlanId from plansConfig
    let features = getFeaturesForPlanId(effPlanId);
    if (features && features.length > 0) return features;

    // 2. Try looking up plan in plansConfig by id, monthlyId, yearlyId, or badge
    if (plansConfig && plansConfig.groups) {
      for (const group of plansConfig.groups) {
        for (const plan of group.plans) {
          if (
            plan.stripeMonthlyId === effPlanId ||
            plan.stripeYearlyId === effPlanId ||
            plan.id === effPlanId ||
            plan.badge?.toLowerCase() === effPlanId.toLowerCase()
          ) {
            if (plan.features && plan.features.length > 0) return plan.features;
          }
        }
      }
    }

    if (gk === "events" || gk === "jobs") {
      return EVENT_JOB_PLAN_DETAILS[effPlanId] || [];
    }

    // 3. Fallback for Business Offerings and Consulting Services
    const limits = PLAN_LIMITS[effPlanId] || currentLimits || PLAN_LIMITS["basic_mo"];
    const cats = !limits || limits.maxCategories === -1 ? "Unlimited" : `up to ${limits.maxCategories}`;
    const countries = !limits || limits.maxCountries === -1 ? "Unlimited" : `up to ${limits.maxCountries}`;
    return [
      `Add ${cats === "Unlimited" ? "unlimited" : cats} specialized categories`,
      `Add ${countries === "Unlimited" ? "unlimited" : countries} primary service countr${countries === "1" ? "y" : "ies"}`,
      "Company profile",
      "Website link",
      "LinkedIn profile",
      "Logo display",
      "Representative contacts",
      "Certifications",
      "Biosafety Level (if applicable)",
    ];
  };

  const getCategoriesForGroup = (groupName: string): CategoriesDict | Record<string, string[]> | null => {
    return getDirectoryCategoriesForGroup(groupName);
  };

  // ─── Representative Helpers ───
  const addRepresentative = () => {
    setCompanyRepresentatives(prev => [...prev, { firstName: "", lastName: "", email: "" }]);
  };
  const removeRepresentative = (index: number) => {
    setCompanyRepresentatives(prev => prev.filter((_, i) => i !== index));
  };
  const updateRepresentative = (index: number, field: keyof CompanyRepresentative, value: string) => {
    setCompanyRepresentatives(prev => prev.map((rep, i) => (i === index ? { ...rep, [field]: value } : rep)));
  };

  // ─── Classification helpers ───
  const toggleBSL = (bsl: string) => {
    setSelectedBSL(prev => prev.includes(bsl) ? prev.filter(b => b !== bsl) : [...prev, bsl]);
  };

  const dismissOtherCertInput = () => {
    const customValues = otherCertText.split(',').map(s => s.trim().replace(/^other:\s*/i, "")).filter(Boolean);
    setShowOtherCertInput(false);
    setOtherCertText("");
    if (customValues.length > 0) {
      setSelectedCerts(prev => prev.filter(c => !customValues.some(cv => cv.toLowerCase() === c.toLowerCase()) && c !== OTHER_CERT_OPTION && !c.toLowerCase().startsWith("other:")));
    } else {
      setSelectedCerts(prev => prev.filter(c => c !== OTHER_CERT_OPTION && !c.toLowerCase().startsWith("other:")));
    }
  };

  const toggleCert = (cert: string) => {
    if (cert === OTHER_CERT_OPTION) {
      setShowCertsDropdown(false);
      if (showOtherCertInput) {
        dismissOtherCertInput();
      } else {
        setShowOtherCertInput(true);
      }
      return;
    }
    const cleanCert = cert.trim().replace(/^other:\s*/i, "");
    setSelectedCerts(prev => {
      if (prev.some(c => c.toLowerCase() === cleanCert.toLowerCase())) {
        const next = prev.filter(c => c.toLowerCase() !== cleanCert.toLowerCase());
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

  const handleOtherCertTextChange = (text: string) => {
    const previousCustomValues = otherCertText.split(',').map(s => s.trim().replace(/^other:\s*/i, "")).filter(Boolean);
    const nextCustomValues = text.split(',').map(s => s.trim().replace(/^other:\s*/i, "")).filter(Boolean);
    setOtherCertText(text);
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

  const toggleRegion = (region: string) => {
    if (!canUseRegionHelper) return;
    const countriesInRegion = REGION_COUNTRY_MAP[region] || [];
    const allSelected = countriesInRegion.every(c => selectedCountries.includes(c));
    if (allSelected) {
      setSelectedRegions(prev => prev.filter(r => r !== region));
      setSelectedCountries(prev => prev.filter(c => !countriesInRegion.includes(c)));
    } else {
      setSelectedRegions(prev => Array.from(new Set([...prev, region])));
      setSelectedCountries(prev => Array.from(new Set([...prev, ...countriesInRegion])));
    }
  };

  const toggleCountry = (country: string) => {
    if (selectedCountries.includes(country)) {
      setSelectedCountries(prev => prev.filter(c => c !== country));
      // Remove region highlights that contain this country
      Object.entries(REGION_COUNTRY_MAP).forEach(([region, countries]) => {
        if (countries.includes(country)) {
          setSelectedRegions(prev => prev.filter(r => r !== region));
        }
      });
    } else {
      if (isCountryLimitReached) return;
      setSelectedCountries(prev => [...prev, country]);
    }
  };

  // ─── Category Selection Tree Helpers ───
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
    const isChecked = selectedSubcategories.includes(compositeKey) || selectedSubcategories.includes(sub);
    if (isChecked) {
      setSelectedSubcategories(prev => prev.filter(s => s !== compositeKey && s !== sub));
    } else {
      if (isCategoryLimitReached) return;
      setSelectedSubcategories(prev => [...prev, compositeKey]);
    }
  };

  const toggleSubSubcategorySelection = (cat: string, sub: string, subSub: string) => {
    const compositeKey = `${cat} > ${sub} > ${subSub}`;
    const isChecked = selectedSubSubcategories.includes(compositeKey) || selectedSubSubcategories.includes(subSub);
    if (isChecked) {
      setSelectedSubSubcategories(prev => prev.filter(ss => ss !== compositeKey && ss !== subSub));
    } else {
      if (isCategoryLimitReached) return;
      setSelectedSubSubcategories(prev => [...prev, compositeKey]);
    }
  };



  // Close dropdowns on outside click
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

  // Filtered Countries list
  const filteredCountries = SERVICE_COUNTRIES.filter(c => c.toLowerCase().includes(countrySearch.toLowerCase()));

  // ─── Render category tree ───
  function renderCategoryTree() {
    const catDict = getCategoriesForGroup(formData.selectedGroup);
    if (!catDict) return null;

    const isBusinessGroup = groupKey === "business_offerings";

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
              <button type="button" onClick={() => toggleExpandCategory(cat)} className="mt-0.5 flex-shrink-0 text-slate-900 hover:text-black">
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
              <label htmlFor={`cat-${cat}`} className={`text-sm leading-none cursor-pointer ${"font-normal text-slate-700"}`}>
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
                const isSubChecked = selectedSubcategories.includes(compositeSubKey) || selectedSubcategories.includes(subLabel);
                const isSubExpanded = expandedSubcategories.includes(compositeSubKey) || expandedSubcategories.includes(subLabel);

                return (
                  <div key={subLabel} className="flex flex-col">
                    <div className="flex items-center gap-1.5 py-0.5">
                      {isNested ? (
                        <button type="button" onClick={() => toggleExpandSubcategory(compositeSubKey)} className="flex-shrink-0 text-slate-900 hover:text-black">
                          {isSubExpanded ? <ChevronDown className="w-3.5 h-3.5" strokeWidth={2.75} /> : <ChevronRight className="w-3.5 h-3.5" strokeWidth={2.75} />}
                        </button>
                      ) : <span className="w-3.5 h-3.5 flex-shrink-0" />}

                      <Checkbox
                        id={`sub-${cat}-${subLabel}`}
                        checked={isNested ? isSubExpanded : isSubChecked}
                        onCheckedChange={() => toggleSubcategorySelection(cat, subLabel, isNested || false)}
                        disabled={!isNested && !isSubChecked && isCategoryLimitReached}
                        className={`${isSubChecked ? "data-[state=checked]:bg-green-600 data-[state=checked]:border-green-600" : ""}`}
                      />
                      <label htmlFor={`sub-${cat}-${subLabel}`} className="text-sm text-green-700 cursor-pointer">
                        {subLabel}
                      </label>
                    </div>

                    {isNested && isSubExpanded && hasSubSub(entry) && (
                      <div className="ml-6 pl-3 border-l border-blue-500/20 space-y-0.5 mb-1">
                        {[...(entry.subSubcategories || [])].sort((a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base" })).map(ssLabel => {
                          const compositeSsKey = `${cat} > ${subLabel} > ${ssLabel}`;
                          const isSsChecked = selectedSubSubcategories.includes(compositeSsKey) || selectedSubSubcategories.includes(ssLabel);
                          return (
                            <div key={ssLabel} className="flex items-center gap-2 py-0.5">
                              <Checkbox
                                id={`ssub-${cat}-${subLabel}-${ssLabel}`}
                                checked={isSsChecked}
                                onCheckedChange={() => toggleSubSubcategorySelection(cat, subLabel, ssLabel)}
                                disabled={!isSsChecked && isCategoryLimitReached}
                                className={`${isSsChecked ? "data-[state=checked]:bg-green-600 data-[state=checked]:border-green-600" : ""}`}
                              />
                              <label htmlFor={`ssub-${cat}-${subLabel}-${ssLabel}`} className="text-xs text-slate-500 cursor-pointer">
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

  // ─── Multi-select dropdown ───
  function MultiSelectDropdown({ label, items, selected, onToggle, open, onToggleOpen, disabled, search, setSearch, filteredItems }: {
    label: string; items?: string[]; selected: string[]; onToggle: (v: string) => void; open: boolean; onToggleOpen: () => void; disabled?: (v: string) => boolean;
    search?: string; setSearch?: (v: string) => void; filteredItems?: string[];
  }) {
    const displayItems = filteredItems || items || [];
    return (
      <div className="relative">
        <div
          onClick={onToggleOpen}
          className="flex min-h-[42px] w-full items-center gap-2 flex-wrap rounded-md border border-slate-300 bg-white px-3 py-2 text-sm cursor-pointer hover:border-slate-400 transition-colors"
        >
          {selected.length === 0 ? (
            <span className="text-slate-400">Choose {label.toUpperCase() === 'BSL' ? 'BSL' : label.toLowerCase()} (multi-select){label.toLowerCase() === 'service regions' ? ' - Premium plus plans only' : ''}</span>
          ) : (
            [...selected].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true })).map(s => (
              <span key={s} className="inline-flex items-center gap-1 px-2 py-0.5 bg-slate-100 text-slate-800 text-xs rounded border border-slate-200">
                <X className="w-3 h-3 cursor-pointer hover:text-red-500" onClick={(e) => { e.stopPropagation(); onToggle(s); }} />
                {label.toUpperCase() === 'BSL' && !s.startsWith('BSL') ? `BSL-${s}` : s}
              </span>
            ))
          )}
        </div>
        {open && (
          <div className="absolute z-30 mt-1 w-full max-h-60 overflow-y-auto bg-white border border-slate-300 rounded-md shadow-lg">
            {setSearch && (
              <div className="p-2 border-b border-slate-200 sticky top-0 bg-white z-10">
                <Input
                  placeholder="Search..."
                  value={search || ""}
                  onChange={e => setSearch(e.target.value)}
                  className="h-8 text-sm bg-slate-50 border-slate-200"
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
                  onClick={(e) => { e.stopPropagation(); if (!isDisabled || isSelected) onToggle(item); }}
                  className={`px-3 py-2 text-sm cursor-pointer flex items-center justify-between transition-colors
                                      ${isSelected ? "bg-blue-50 text-blue-700 font-medium" : isDisabled ? "opacity-40 cursor-not-allowed" : "hover:bg-slate-50 text-slate-700"}`}
                >
                  <span>{label.toUpperCase() === 'BSL' && !item.startsWith('BSL') ? `BSL-${item}` : item}</span>
                  {isSelected && <Check className="w-4 h-4 text-blue-600" />}
                </div>
              );
            })}
            {displayItems.length === 0 && (
              <div className="px-3 py-4 text-sm text-slate-400 text-center">No results</div>
            )}
          </div>
        )}
      </div>
    );
  }

  // ─── Step Validation & Progress ───
  const validateStep = () => {
    setError("");
    if (activeStep === 1) {
      if (
        !formData.firstName.trim() ||
        !formData.lastName.trim() ||
        !formData.email.trim() ||
        !formData.phone.trim() ||
        !formData.altFirstName.trim() ||
        !formData.altLastName.trim() ||
        !formData.altEmail.trim() ||
        !formData.password ||
        !formData.confirmPassword
      ) {
        setError("Please fill in all required fields.");
        return false;
      }
      if (!formData.altEmail.includes("@") || !formData.altEmail.includes(".")) {
        setError("Please enter a valid alternate email address.");
        return false;
      }
      if (!isPasswordValid) {
        setError(PASSWORD_POLICY_ERROR_MESSAGE);
        return false;
      }
      if (formData.password !== formData.confirmPassword) {
        setError("Passwords do not match.");
        return false;
      }
    } else if (activeStep === 2) {
      if (!formData.companyName.trim() || !formData.companyWebsite.trim() || !formData.businessPhone.trim() || !formData.businessCountry.trim() || !formData.addressHtml.trim()) {
        setError("Please fill out all required company fields.");
        return false;
      }
      if (!isValidBusinessAddress(formData.addressHtml)) {
        setError("Please enter a valid business address (include street number and street name).");
        return false;
      }
    } else if (activeStep === 3) {
      if (!formData.selectedGroup || !formData.selectedPlan) {
        setError("Please select a group and plan.");
        return false;
      }
    }
    return true;
  };

  const handleNext = () => {
    if (validateStep()) {
      setActiveStep(prev => prev + 1);
    }
  };

  const handleBack = () => {
    setError("");
    setActiveStep(prev => prev - 1);
  };

  // ─── Submit Flow ───
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");

    // Validation for final step (Step 4)
    if (groupKey === "business_offerings" || groupKey === "consulting") {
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
      if (!formData.profileHtml.trim()) {
        setError("Please enter your company profile.");
        return;
      }
    } else if (groupKey === "events") {
      const ev = eventData;
      const highlights = ev.agendaHighlights.trim();
      const hasAgendaPdf = !!eventAgendaPdfFile;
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
      if (ev.eventProfile.trim().length > EVENT_PROFILE_MAX) {
        setError(`Event profile must be ${EVENT_PROFILE_MAX} characters or fewer.`);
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
      if (formData.selectedPlan === "basic_event" && ev.endDate !== ev.startDate) {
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
    } else if (groupKey === "jobs") {
      const j = jobData;
      const hasPdf = !!jobPdfFile;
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
        setError("Please complete all required job fields (including industry, experience, education, categories, job PDF).");
        return;
      }
      if (j.jobSummary.trim().length > JOB_SUMMARY_MAX) {
        setError(`Job summary must be ${JOB_SUMMARY_MAX} characters or fewer.`);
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

    if (categoryCount === 0) {
      setError("Please select at least one category / specialization.");
      return;
    }

    setLoading(true);

    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error("Not authenticated");

      const normalizedRepresentatives = companyRepresentatives
        .map(rep => {
          const first = (rep.firstName || "").trim();
          const last = (rep.lastName || "").trim();
          const email = (rep.email || "").trim();
          if (!first || !last || !email) return null;
          return { firstName: first, lastName: last, email };
        })
        .filter(Boolean);

      const sanitizedSelections = sanitizeLowestLevelSelections(
        getCategoriesForGroup(formData.selectedGroup) as any,
        selectedCategories,
        selectedSubcategories,
        selectedSubSubcategories
      );

      const categoryDisplayFields = buildDisplayCategoryFields(
        getCategoriesForGroup(formData.selectedGroup) as any,
        sanitizedSelections.selectedCategories,
        sanitizedSelections.selectedSubcategories,
        sanitizedSelections.selectedSubSubcategories
      );

      // Prepare complete payload
      const altFirst = formData.altFirstName.trim();
      const altLast = formData.altLastName.trim();
      const altCombined = `${altFirst} ${altLast}`.trim();

      const payload = {
        ...formData,
        altContactName: altCombined,
        billingEmail: formData.billingEmail || formData.email,
        selectedCategories: sanitizedSelections.selectedCategories,
        selectedSubcategories: sanitizedSelections.selectedSubcategories,
        selectedSubSubcategories: sanitizedSelections.selectedSubSubcategories,
        companyRepresentatives: normalizedRepresentatives,
        ...categoryDisplayFields,

        // Business Offerings / Consulting metadata
        bioSafetyLevel: selectedBSL,
        certifications: Array.from(
          new Set(
            selectedCerts
              .map(cert => cert.trim().replace(/^other:\s*/i, ""))
              .filter(cert => cert && cert !== OTHER_CERT_OPTION)
          )
        ).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true })),
        serviceRegions: selectedRegions,
        serviceCountries: selectedCountries,

        // Event fields (only include for Events so empty jobData doesn't overwrite city/stateRegion)
        ...(getGroupKey(formData.selectedGroup) === "events"
          ? { ...eventData, agendaPdfUrl: "" }
          : {}),

        // Job fields (only include for Jobs)
        ...(getGroupKey(formData.selectedGroup) === "jobs"
          ? { ...jobData, jobDescriptionPdfUrl: "" }
          : {}),
      };

      const response = await fetch(`${API_BASE_URL}/api/admin/create-partner`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify(payload),
      });

      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Failed to create partner");

      const uid = result.uid;
      const listingId = result.listingId;
      const collectionName = result.collectionName;

      // Ensure website and LinkedIn are populated on both partner and listing docs
      if (uid && listingId) {
        try {
          const syncLinks: Record<string, any> = {};
          if (formData.companyWebsite) {
            syncLinks.companyWebsite = formData.companyWebsite.trim();
            syncLinks.companyWebsiteLink = formData.companyWebsite.trim();
          }
          if (formData.linkedinProfile) {
            syncLinks.linkedinProfile = formData.linkedinProfile.trim();
            syncLinks.linkedInProfileLink = formData.linkedinProfile.trim();
            syncLinks.linkedin = formData.linkedinProfile.trim();
            if (getGroupKey(formData.selectedGroup) === "jobs") {
              syncLinks.linkedInJob = formData.linkedinProfile.trim();
            }
          }
          if (Object.keys(syncLinks).length > 0) {
            await updateDoc(doc(db, "partnersCollection", uid), syncLinks);
            const lRef = collectionName === "businessOfferingsCollection"
              ? doc(db, "partnersCollection", uid, "businessOfferingsCollection", listingId)
              : doc(db, collectionName, listingId);
            await updateDoc(lRef, syncLinks);
          }
        } catch (e) {
          console.warn("Failed to sync website/linkedin links on create:", e);
        }
      }

      // Handle file uploads (Logo)
      let logoUrl = "";
      if (logoFile && uid) {
        logoUrl = await uploadCompanyLogo(uid, logoFile);

        await updateDoc(doc(db, "partnersCollection", uid), { logoUrl, companyLogoUrl: logoUrl });
        const listingDocRef = collectionName === "businessOfferingsCollection"
          ? doc(db, "partnersCollection", uid, "businessOfferingsCollection", listingId)
          : doc(db, collectionName, listingId);
        await updateDoc(listingDocRef, { logoUrl, companyLogoUrl: logoUrl });
      }

      // Handle file uploads (Event Agenda PDF)
      if (eventAgendaPdfFile && uid && listingId) {
        const agendaPdfUrl = await uploadEventAgendaPdf(uid, eventAgendaPdfFile, listingId);
        await updateDoc(doc(db, "partnersCollection", uid), { agendaPdfUrl, agenda: eventData.agendaHighlights });
        await updateDoc(doc(db, "eventsCollection", listingId), { agendaPdfUrl, agenda: eventData.agendaHighlights });
      }

      // Handle file uploads (Job Description PDF)
      if (jobPdfFile && uid && listingId) {
        const jobDescriptionPdfUrl = await uploadJobDescriptionPdf(uid, jobPdfFile, listingId);
        await updateDoc(doc(db, "partnersCollection", uid), { jobDescriptionPdfUrl, jobtype: jobData.positionType });
        await updateDoc(doc(db, "jobsCollection", listingId), { jobDescriptionPdfUrl, jobtype: jobData.positionType });
      }

      onSuccess();
    } catch (err: any) {
      setError(getFriendlyErrorMessage(err, "An unexpected error occurred. Please try again."));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="bg-white rounded-2xl border border-slate-100 shadow-xl max-w-5xl mx-auto p-8 my-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row justify-between md:items-center mb-8 pb-6 border-b border-slate-100 gap-4">
        <div>
          <h2 className="text-2xl font-extrabold tracking-tight text-slate-900">ADD PARTNER INFORMATION</h2>
          <p className="text-sm text-slate-500 mt-1">Configure and publish a new partner listing immediately</p>
        </div>
        <div className="inline-flex items-center gap-2 bg-blue-50/50 border border-blue-100 px-4 py-2 rounded-full text-xs text-blue-700 font-bold tracking-wider">
          <Building2 className="w-4 h-4 text-blue-600" /> Admin Access Mode
        </div>
      </div>

      {/* Step Indicators */}
      <div className="mb-10">
        <div className="flex justify-between items-center max-w-3xl mx-auto relative">
          <div className="absolute left-0 right-0 top-1/2 h-0.5 bg-slate-100 -translate-y-1/2 z-0" />
          <div className="absolute left-0 top-1/2 h-0.5 bg-blue-600 -translate-y-1/2 z-0 transition-all duration-300" style={{ width: `${((activeStep - 1) / 3) * 100}%` }} />

          {[
            { step: 1, label: "Account Info" },
            { step: 2, label: "Company Details" },
            { step: 3, label: "Plan Setup" },
            { step: 4, label: "Taxonomy & Details" },
          ].map(s => (
            <div key={s.step} className="flex flex-col items-center z-10 relative">
              <div className={`w-10 h-10 rounded-full flex items-center justify-center font-bold text-sm transition-all duration-300 border-2
                ${activeStep === s.step ? "bg-blue-600 border-blue-600 text-white shadow-lg shadow-blue-500/20" :
                  activeStep > s.step ? "bg-green-600 border-green-600 text-white" : "bg-white border-slate-200 text-slate-400"}`}
              >
                {activeStep > s.step ? <Check className="w-5 h-5" /> : s.step}
              </div>
              <span className={`text-xs font-semibold mt-2 ${activeStep === s.step ? "text-blue-600 font-bold" : "text-slate-400"}`}>{s.label}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Error alert */}
      {error && (
        <div className="mb-6 p-4 bg-red-50 border border-red-200 text-red-700 rounded-xl flex items-center gap-2 text-sm font-medium">
          <Info className="w-4 h-4 text-red-600 shrink-0" /> {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-8">

        {/* STEP 1: Account Info */}
        {activeStep === 1 && (
          <div className="space-y-6 animate-fadeIn">
            <div className="bg-slate-50/50 p-6 rounded-2xl border border-slate-100">
              <h3 className="text-lg font-bold text-slate-800 mb-4 flex items-center gap-2"><Building className="w-5 h-5 text-blue-500" /> Primary Account Admin</h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div>
                  <Label className="text-slate-600 font-medium">First Name <span className="text-blue-500">*</span></Label>
                  <Input value={formData.firstName} onChange={(e) => handleChange("firstName", e.target.value)} className="mt-1.5 bg-white border-slate-200 focus:border-blue-500" />
                </div>
                <div>
                  <Label className="text-slate-600 font-medium">Last Name <span className="text-blue-500">*</span></Label>
                  <Input value={formData.lastName} onChange={(e) => handleChange("lastName", e.target.value)} className="mt-1.5 bg-white border-slate-200 focus:border-blue-500" />
                </div>
                <div>
                  <Label className="text-slate-600 font-medium">Email <span className="text-blue-500">*</span></Label>
                  <Input type="email" value={formData.email} onChange={(e) => handleChange("email", e.target.value)} className="mt-1.5 bg-white border-slate-200 focus:border-blue-500" />
                </div>
                <div>
                  <Label className="text-slate-600 font-medium">Phone <span className="text-blue-500">*</span></Label>
                  <PhoneInput defaultCountry="US" value={toPhoneInputValue(formData.phone) || undefined}
                    onChange={(value) => handleChange("phone", value || '')}
                    className="flex h-10 w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm mt-1.5" />
                  <p className="text-xs text-slate-400 mt-1">Choose a country before adding your phone number</p>
                </div>
              </div>
            </div>

            <div className="bg-slate-50/50 p-6 rounded-2xl border border-slate-100">
              <h3 className="text-lg font-bold text-slate-800 mb-4 flex items-center gap-2"><Receipt className="w-5 h-5 text-blue-500" /> Alternate / Emergency Contact</h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div>
                  <Label className="text-slate-600 font-medium">First Name <span className="text-blue-500">*</span></Label>
                  <Input value={formData.altFirstName} onChange={(e) => handleChange("altFirstName", e.target.value)} className="mt-1.5 bg-white border-slate-200 focus:border-blue-500" />
                </div>
                <div>
                  <Label className="text-slate-600 font-medium">Last Name <span className="text-blue-500">*</span></Label>
                  <Input value={formData.altLastName} onChange={(e) => handleChange("altLastName", e.target.value)} className="mt-1.5 bg-white border-slate-200 focus:border-blue-500" />
                </div>
                <div className="md:col-span-2">
                  <Label className="text-slate-600 font-medium">Email <span className="text-blue-500">*</span></Label>
                  <Input type="email" value={formData.altEmail} onChange={(e) => handleChange("altEmail", e.target.value)} className="mt-1.5 bg-white border-slate-200 focus:border-blue-500" />
                </div>
              </div>
            </div>

            <div className="bg-slate-50/50 p-6 rounded-2xl border border-slate-100">
              <h3 className="text-lg font-bold text-slate-800 mb-4 flex items-center gap-2"><ShieldCheck className="w-5 h-5 text-blue-500" /> Password Credentials</h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div>
                  <div className="relative">
                    <Label className="text-slate-600 font-medium">Password <span className="text-blue-500">*</span></Label>
                    <Input type={showPassword ? "text" : "password"} value={formData.password} onChange={(e) => handleChange("password", e.target.value)} className="mt-1.5 bg-white border-slate-200 focus:border-blue-500 pr-10" />
                    <button type="button" onClick={() => setShowPassword(!showPassword)} className="absolute right-3 top-[34px] text-slate-400 hover:text-slate-600">
                      {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                    </button>
                  </div>
                  <ul className="mt-2 space-y-1 text-xs text-slate-500">
                    <li className={passwordChecks.minLength ? "text-green-600 font-medium" : ""}>• At least 8 characters</li>
                    <li className={passwordChecks.uppercase ? "text-green-600 font-medium" : ""}>• At least 1 uppercase letter</li>
                    <li className={passwordChecks.lowercase ? "text-green-600 font-medium" : ""}>• At least 1 lowercase letter</li>
                    <li className={passwordChecks.special ? "text-green-600 font-medium" : ""}>• At least 1 special character</li>
                  </ul>
                </div>
                <div>
                  <div className="relative">
                    <Label className="text-slate-600 font-medium">Confirm Password <span className="text-blue-500">*</span></Label>
                    <Input type={showConfirmPassword ? "text" : "password"} value={formData.confirmPassword} onChange={(e) => handleChange("confirmPassword", e.target.value)} className={`mt-1.5 bg-white focus:border-blue-500 pr-10 ${passwordsMismatch ? "border-red-400" : "border-slate-200"}`} />
                    <button type="button" onClick={() => setShowConfirmPassword(!showConfirmPassword)} className="absolute right-3 top-[34px] text-slate-400 hover:text-slate-600">
                      {showConfirmPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                    </button>
                  </div>
                  {passwordsMismatch && (
                    <p className="text-xs text-red-500 mt-2 font-medium">Passwords do not match.</p>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* STEP 2: Company Details */}
        {activeStep === 2 && (
          <div className="space-y-6 animate-fadeIn">
            <div className="bg-slate-50/50 p-6 rounded-2xl border border-slate-100">
              <h3 className="text-lg font-bold text-slate-800 mb-4 flex items-center gap-2"><Building2 className="w-5 h-5 text-blue-500" /> Company Profile Info</h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div>
                  <Label className="text-slate-600 font-medium">Company Name <span className="text-blue-500">*</span></Label>
                  <Input value={formData.companyName} onChange={(e) => handleChange("companyName", e.target.value)} className="mt-1.5 bg-white border-slate-200 focus:border-blue-500" />
                  <p className="text-xs text-slate-400 mt-1">Original capitalization preserved.</p>
                </div>
                <div>
                  <Label className="text-slate-600 font-medium">Company Website <span className="text-blue-500">*</span></Label>
                  <Input type="url" placeholder="https://" value={formData.companyWebsite} onChange={(e) => handleChange("companyWebsite", e.target.value)} className="mt-1.5 bg-white border-slate-200 focus:border-blue-500" />
                </div>
                <div>
                  <Label className="text-slate-600 font-medium">Business Phone <span className="text-blue-500">*</span></Label>
                  <PhoneInput defaultCountry="US" value={toPhoneInputValue(formData.businessPhone) || undefined}
                    onChange={(value) => handleChange("businessPhone", value || '')}
                    className="flex h-10 w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm mt-1.5" />
                  <p className="text-xs text-slate-400 mt-1">Choose a country before adding your phone number</p>
                </div>
                <div>
                  <Label className="text-slate-600 font-medium">LinkedIn Profile</Label>
                  <Input type="url" placeholder="https://linkedin.com/company/..." value={formData.linkedinProfile} onChange={(e) => handleChange("linkedinProfile", e.target.value)} className="mt-1.5 bg-white border-slate-200 focus:border-blue-500" />
                </div>
              </div>
            </div>

            <div className="bg-slate-50/50 p-6 rounded-2xl border border-slate-100">
              <h3 className="text-lg font-bold text-slate-800 mb-4 flex items-center gap-2"><Receipt className="w-5 h-5 text-blue-500" /> Billing / Finance Metadata</h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div>
                  <Label className="text-slate-600 font-medium">Billing Email</Label>
                  <Input type="email" placeholder="finance@company.com" value={formData.billingEmail} onChange={(e) => handleChange("billingEmail", e.target.value)} className="mt-1.5 bg-white border-slate-200 focus:border-blue-500" />
                </div>
                <div>
                  <Label className="text-slate-600 font-medium">Business / Tax ID (VAT/EIN/ABN)</Label>
                  <Input placeholder="EIN / VAT number" value={formData.businessId} onChange={(e) => handleChange("businessId", e.target.value)} className="mt-1.5 bg-white border-slate-200 focus:border-blue-500" />
                </div>
              </div>
            </div>

            <div className="bg-slate-50/50 p-6 rounded-2xl border border-slate-100">
              <h3 className="text-lg font-bold text-slate-800 mb-4 flex items-center gap-2"><Globe className="w-5 h-5 text-blue-500" /> Headquarters Address</h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div>
                  <Label className="text-slate-600 font-medium mb-1.5 block">Headquarters Country <span className="text-blue-500">*</span></Label>
                  <Select value={formData.businessCountry} onValueChange={(val) => handleSelectChange("businessCountry", val)}>
                    <SelectTrigger className="w-full bg-white border-slate-200">
                      <SelectValue placeholder="Select country" />
                    </SelectTrigger>
                    <SelectContent className="max-h-60">
                      {SERVICE_COUNTRIES.map(country => (
                        <SelectItem key={country} value={country}>{country}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label className="text-slate-600 font-medium">Full Business Address <span className="text-blue-500">*</span></Label>
                  <Textarea value={formData.addressHtml} onChange={(e) => handleChange("addressHtml", e.target.value)} className="mt-1.5 bg-white border-slate-200 resize-none h-[100px] text-sm" placeholder="123 Science Way&#10;Suite 100&#10;San Francisco, CA 94107" />
                </div>
              </div>
            </div>

            <div className="bg-slate-50/50 p-6 rounded-2xl border border-slate-100 grid grid-cols-1 md:grid-cols-2 gap-6">
              <div>
                <Label className="text-slate-600 font-medium">Company Logo</Label>
                <div className="flex items-center gap-4 mt-2">
                  <label className="flex items-center justify-center px-4 py-2 bg-slate-100 border border-slate-200 rounded-lg cursor-pointer hover:bg-slate-200 transition-colors">
                    <UploadCloud className="w-5 h-5 mr-2 text-slate-600" />
                    <span className="text-sm font-semibold text-slate-700">Choose</span>
                    <input type="file" accept="image/*" className="hidden" onChange={handleLogoChange} />
                  </label>
                  <span className="text-sm text-slate-500">
                    {logoFile ? logoFile.name : "No file chosen"}
                  </span>
                </div>
                <p className="text-[11px] text-slate-400 mt-2">Formats: JPG, JPEG, PNG, WebP | Max size: 1MB (Auto-optimized)</p>
              </div>

              <div>
                <Label className="text-slate-600 font-medium">Short Company Profile Text <span className="text-blue-500">*</span></Label>
                <Textarea value={formData.profileHtml} onChange={(e) => handleChange("profileHtml", e.target.value)} maxLength={COMPANY_PROFILE_MAX_LENGTH} className="mt-1.5 bg-white border-slate-200 resize-none h-[120px] text-sm" placeholder="Briefly describe your company's mission and offerings..." />
                <p className={`text-[11px] mt-1 ${formData.profileHtml.length >= COMPANY_PROFILE_MAX_LENGTH ? 'text-blue-500 font-bold' : 'text-slate-400'}`}>{formData.profileHtml.length}/{COMPANY_PROFILE_MAX_LENGTH} characters</p>
              </div>
            </div>

            {/* Representative lists */}
            <div className="bg-slate-50/50 p-6 rounded-2xl border border-slate-100 space-y-4">
              <div className="flex items-center justify-between border-b pb-3 border-slate-100">
                <Label className="text-lg font-bold text-slate-800">Company Representative(s)</Label>
                <Button type="button" variant="outline" size="sm" onClick={addRepresentative}>Add Representative</Button>
              </div>
              {companyRepresentatives.length === 0 && (
                <p className="text-xs text-slate-400">Optional: Add representatives who can be contacted directly.</p>
              )}
              <div className="space-y-3">
                {companyRepresentatives.map((rep, index) => (
                  <div key={index} className="grid grid-cols-1 md:grid-cols-3 gap-3 items-center bg-white p-3 rounded-lg border border-slate-200">
                    <Input
                      value={rep.firstName}
                      onChange={(e) => updateRepresentative(index, "firstName", e.target.value)}
                      placeholder="First Name"
                      className="bg-white border-slate-200"
                    />
                    <Input
                      value={rep.lastName}
                      onChange={(e) => updateRepresentative(index, "lastName", e.target.value)}
                      placeholder="Last Name"
                      className="bg-white border-slate-200"
                    />
                    <div className="flex gap-2">
                      <Input
                        type="email"
                        value={rep.email}
                        onChange={(e) => updateRepresentative(index, "email", e.target.value)}
                        placeholder="Email"
                        className="bg-white border-slate-200 flex-1"
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => removeRepresentative(index)}
                        className="shrink-0 text-red-500 hover:bg-red-50"
                      >
                        <X className="w-4 h-4" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* STEP 3: Plan Setup */}
        {activeStep === 3 && (
          <div className="space-y-6 animate-fadeIn max-w-xl mx-auto">
            <div className="bg-slate-50/50 p-8 rounded-2xl border border-slate-100 space-y-6">
              <div>
                <Label className="text-slate-600 font-bold mb-1.5 block">Select Group <span className="text-blue-500">*</span></Label>
                <Select value={formData.selectedGroup} onValueChange={(val) => handleSelectChange("selectedGroup", val)}>
                  <SelectTrigger className="w-full h-11 bg-white border-slate-200">
                    <SelectValue placeholder="Select group" />
                  </SelectTrigger>
                  <SelectContent>
                    {GROUP_OPTIONS.map(opt => <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>

              <div>
                <Label className="text-slate-600 font-bold mb-1.5 block">Payment Plans <span className="text-blue-500">*</span></Label>
                <Select value={formData.selectedPlan} onValueChange={(val) => handleSelectChange("selectedPlan", val)} disabled={!formData.selectedGroup}>
                  <SelectTrigger className="w-full h-11 bg-white border-slate-200">
                    <SelectValue placeholder={formData.selectedGroup ? "Select plan" : "Select a group first"} />
                  </SelectTrigger>
                  <SelectContent>
                    {getPlansForGroup(formData.selectedGroup).map(opt => (
                      <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div>
                <Label className="text-slate-600 font-bold mb-1.5 block">
                  Trial Period (for selected plan &amp; feature)
                </Label>
                <Select value={formData.trialPeriod} onValueChange={(val) => handleSelectChange("trialPeriod", val)}>
                  <SelectTrigger className="w-full h-11 bg-white border-slate-200">
                    <SelectValue placeholder="Select trial duration" />
                  </SelectTrigger>
                  <SelectContent>
                    {TRIAL_PERIOD_OPTIONS.map(opt => <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>)}
                  </SelectContent>
                </Select>
                <p className="text-[11px] text-slate-500 mt-2">
                  Sets the trial duration for both the plan and featured placement. The profile expires when the trial ends.
                </p>
              </div>

              <div>
                <Label className="text-slate-600 font-bold mb-1.5 block">Featured Partner Plan</Label>
                <Select value={formData.featuredPlan} onValueChange={(val) => handleSelectChange("featuredPlan", val)}>
                  <SelectTrigger className="w-full h-11 bg-white border-slate-200">
                    <SelectValue placeholder="No Feature" />
                  </SelectTrigger>
                  <SelectContent>
                    {dynamicFeatureOptions.map(opt => <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>)}
                  </SelectContent>
                </Select>
                <p className="text-[11px] text-slate-500 mt-2">Assign a featured plan to the partner manually.</p>
              </div>

              {(() => {
                const gk = getGroupKey(formData.selectedGroup);
                const isBusinessOrConsulting = gk === "business_offerings" || gk === "consulting";
                const hasValidPlan = Boolean(formData.selectedPlan) && formData.selectedPlan !== "none";
                
                // Always show for Business Offerings and Consulting Services, or whenever any valid plan is selected
                if (!isBusinessOrConsulting && !hasValidPlan) return null;

                const planToDisplay = hasValidPlan
                  ? formData.selectedPlan
                  : (getPlansForGroup(formData.selectedGroup)[0]?.value || "basic_mo");

                const baseFeatures = getPlanDetailsText(planToDisplay);
                const featureLabel =
                  formData.featuredPlan === "home_page"
                    ? "Extra Feature: Home page feature for maximum visibility"
                    : formData.featuredPlan === "landing_page"
                    ? "Extra Feature: Landing page feature for increased visibility"
                    : formData.featuredPlan === "both"
                    ? "Extra Feature: Home + Landing page feature for maximum visibility"
                    : null;
                const allFeatures = featureLabel && !baseFeatures.some(f => f.includes("Extra Feature"))
                  ? [featureLabel, ...baseFeatures]
                  : baseFeatures;

                if (!allFeatures || allFeatures.length === 0) return null;

                return (
                  <div className="bg-blue-50/30 border border-blue-100 rounded-xl p-5 space-y-2.5">
                    <h4 className="font-bold text-slate-800 text-xs tracking-wider mb-2">Plan Features Included</h4>
                    {allFeatures.map((f, i) => (
                      <div key={i} className="flex items-start gap-2 text-xs text-slate-600 font-medium">
                        <Check className={`w-4 h-4 shrink-0 mt-0.5 ${f.includes("Extra Feature") ? "text-blue-600" : "text-green-500"}`} />
                        <span className={f.includes("Extra Feature") ? "text-blue-600 font-bold" : ""}>{f}</span>
                      </div>
                    ))}
                  </div>
                );
              })()}
            </div>
          </div>
        )}

        {/* STEP 4: Classification & Taxonomy selection */}
        {activeStep === 4 && (
          <div className="space-y-6 animate-fadeIn">
            {/* Dynamic fields based on group */}

            {/* ═══ Business Offerings details ═══ */}
            {groupKey === "business_offerings" && (
              <div className="bg-slate-50/50 p-6 rounded-2xl border border-slate-100 space-y-6">
                <h3 className="text-lg font-bold text-slate-800 border-b pb-3 border-slate-100 flex items-center gap-2"><ShieldCheck className="w-5 h-5 text-blue-500" /> Classification & Metadata</h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div className="space-y-2" onClick={e => e.stopPropagation()}>
                    <Label className="text-slate-600 font-semibold">Bio Safety Level (BSL)</Label>
                    <MultiSelectDropdown
                      label="BSL" items={BSL_LEVELS} selected={selectedBSL}
                      onToggle={toggleBSL} open={showBSLDropdown}
                      onToggleOpen={() => { setShowBSLDropdown(!showBSLDropdown); setShowCertsDropdown(false); setShowRegionsDropdown(false); setShowCountriesDropdown(false); }}
                    />
                  </div>
                  <div className="space-y-2" onClick={e => e.stopPropagation()}>
                    <Label className="text-slate-600 font-semibold">Certifications</Label>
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
                          className="bg-white border-slate-200 pr-9"
                        />
                        <button
                          type="button"
                          onClick={dismissOtherCertInput}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-1 rounded-md transition-colors"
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
                    <Label className="text-slate-600 font-semibold">Service Region(s)</Label>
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
                    <Label className="text-slate-600 font-semibold">
                      Service Country(ies) <span className="text-blue-500">*</span> :
                      <span className="ml-2 text-xs font-normal text-slate-400">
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
              </div>
            )}

            {/* ═══ Consulting details ═══ */}
            {groupKey === "consulting" && (
              <div className="bg-slate-50/50 p-6 rounded-2xl border border-slate-100 space-y-6">
                <h3 className="text-lg font-bold text-slate-800 border-b pb-3 border-slate-100 flex items-center gap-2"><Globe className="w-5 h-5 text-blue-500" /> Geographic Availability</h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div className="space-y-2" onClick={e => e.stopPropagation()}>
                    <Label className="text-slate-600 font-semibold">Service Region(s)</Label>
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
                    <Label className="text-slate-600 font-semibold">
                      Service Country(ies) <span className="text-blue-500">*</span> :
                      <span className="ml-2 text-xs font-normal text-slate-400">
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
              </div>
            )}

            {/* ═══ Events details ═══ */}
            {groupKey === "events" && (
              <div className="bg-slate-50/50 p-6 rounded-2xl border border-slate-100 space-y-6">
                <h3 className="text-lg font-bold text-slate-800 border-b pb-3 border-slate-100 flex items-center gap-2"><Calendar className="w-5 h-5 text-blue-500" /> Event Details</h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div className="md:col-span-2">
                    <Label className="text-slate-600 font-semibold">Event Name <span className="text-blue-500">*</span></Label>
                    <Input value={eventData.eventName} onChange={e => setEventData(prev => ({ ...prev, eventName: e.target.value }))} className="mt-1.5 bg-white border-slate-200" />
                    <p className="text-xs text-slate-400 mt-1">Original capitalization preserved.</p>
                  </div>
                  <div className="md:col-span-2">
                    <Label className="text-slate-600 font-semibold">Event Web Link <span className="text-blue-500">*</span></Label>
                    <Input type="url" placeholder="https://" value={eventData.eventLink} onChange={e => setEventData(prev => ({ ...prev, eventLink: e.target.value }))} className="mt-1.5 bg-white border-slate-200" />
                  </div>
                  <div>
                    <Label className="text-slate-600 font-semibold">Start Date <span className="text-blue-500">*</span></Label>
                    <Input
                      type="date"
                      value={eventData.startDate}
                      onChange={e => {
                        const v = e.target.value;
                        setEventData(prev => {
                          let end = prev.endDate;
                          if (formData.selectedPlan === "basic_event") end = v;
                          else if (end && v && end < v) end = v;
                          return { ...prev, startDate: v, endDate: end };
                        });
                      }}
                      className="mt-1.5 bg-white border-slate-200"
                    />
                  </div>
                  <div>
                    <Label className="text-slate-600 font-semibold">{formData.selectedPlan === "basic_event" ? "Event Date" : "End Date"} <span className="text-blue-500">*</span></Label>
                    <Input
                      type="date"
                      value={eventData.endDate}
                      onChange={e => setEventData(prev => ({ ...prev, endDate: e.target.value }))}
                      disabled={formData.selectedPlan === "basic_event"}
                      className="mt-1.5 bg-white border-slate-200"
                    />
                  </div>
                  <div>
                    <Label className="text-slate-600 font-semibold">Country <span className="text-blue-500">*</span></Label>
                    <Select value={eventData.eventCountry} onValueChange={val => setEventData(prev => ({ ...prev, eventCountry: val }))}>
                      <SelectTrigger className="w-full bg-white border-slate-200 mt-1.5">
                        <SelectValue placeholder="Select country" />
                      </SelectTrigger>
                      <SelectContent className="max-h-60">
                        {SERVICE_COUNTRIES.map(country => (
                          <SelectItem key={country} value={country}>{country}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label className="text-slate-600 font-semibold">State / Province / Region <span className="text-blue-500">*</span></Label>
                    <Input value={eventData.stateRegion} onChange={e => setEventData(prev => ({ ...prev, stateRegion: e.target.value }))} className="mt-1.5 bg-white border-slate-200" />
                  </div>
                  <div className="md:col-span-2">
                    <Label className="text-slate-600 font-semibold">City / Town <span className="text-blue-500">*</span></Label>
                    <Input value={eventData.city} onChange={e => setEventData(prev => ({ ...prev, city: e.target.value }))} className="mt-1.5 bg-white border-slate-200" />
                  </div>
                  <div className="md:col-span-2">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                      <div className="space-y-1.5">
                        <Label className="text-slate-600 font-semibold">Agenda Highlights <span className="text-blue-500">*</span></Label>
                        <Textarea
                          value={eventData.agendaHighlights}
                          onChange={e => setEventData(prev => ({ ...prev, agendaHighlights: e.target.value.slice(0, AGENDA_HIGHLIGHTS_MAX) }))}
                          className="min-h-[120px] bg-white border-slate-200 resize-none text-sm"
                          placeholder="Short summary of sessions, themes, and speakers…"
                        />
                        <p className={`text-xs text-right ${eventData.agendaHighlights.length >= AGENDA_HIGHLIGHTS_MAX ? 'text-blue-500 font-bold' : 'text-slate-400'}`}>
                          {eventData.agendaHighlights.length}/{AGENDA_HIGHLIGHTS_MAX}
                        </p>
                      </div>
                      <div className="space-y-1.5">
                        <Label className="text-slate-600 font-semibold">Full Agenda (PDF) <span className="text-blue-500">*</span></Label>
                        {!eventAgendaPdfFile ? (
                          <Input
                            type="file"
                            accept=".pdf,application/pdf"
                            className="bg-white border-slate-200 cursor-pointer text-sm h-10 pt-1.5"
                            onChange={(e) => {
                              const f = e.target.files?.[0] || null;
                              if (f) {
                                const err = validateJobDescriptionPdf(f);
                                if (err) {
                                  setError(err);
                                  e.target.value = '';
                                  return;
                                }
                                setError("");
                                setEventAgendaPdfFile(f);
                              }
                            }}
                          />
                        ) : (
                          <div className="flex items-center gap-2 mt-2 bg-slate-100 p-2.5 rounded-lg border border-slate-200 w-fit">
                            <span className="text-xs text-slate-800 flex items-center gap-1.5 font-medium">
                              <FileText className="w-4 h-4 text-blue-600" /> {eventAgendaPdfFile.name}
                            </span>
                            <button
                              type="button"
                              onClick={() => setEventAgendaPdfFile(null)}
                              className="text-slate-400 hover:text-red-500 transition-colors ml-2"
                              title="Remove file"
                            >
                              <X className="w-4 h-4" />
                            </button>
                          </div>
                        )}
                        <p className="text-[11px] text-slate-400 mt-1">Accepts PDF format (Max size: 10MB)</p>
                      </div>
                    </div>
                  </div>
                  <div className="md:col-span-2">
                    <Label className="text-slate-600 font-semibold">Event Profile <span className="text-blue-500">*</span></Label>
                    <Textarea
                      value={eventData.eventProfile}
                      onChange={e => setEventData(prev => ({ ...prev, eventProfile: clampAtWord(e.target.value, EVENT_PROFILE_MAX) }))}
                      className="min-h-[140px] bg-white border-slate-200 resize-none text-sm"
                      placeholder="Describe the event and audience…"
                    />
                    <p className={`text-xs text-right mt-1 ${limitCounterClass(eventData.eventProfile.length, EVENT_PROFILE_MAX)}`}>
                      {eventData.eventProfile.length}/{EVENT_PROFILE_MAX}{eventData.eventProfile.length >= EVENT_PROFILE_MAX ? " (limit reached)" : ""}
                    </p>
                  </div>
                </div>
              </div>
            )}

            {/* ═══ Jobs details ═══ */}
            {groupKey === "jobs" && (
              <div className="bg-slate-50/50 p-6 rounded-2xl border border-slate-100 space-y-6">
                <h3 className="text-lg font-bold text-slate-800 border-b pb-3 border-slate-100 flex items-center gap-2"><Briefcase className="w-5 h-5 text-blue-500" /> Job Opportunity Details</h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div className="md:col-span-2">
                    <Label className="text-slate-600 font-semibold">Job Title <span className="text-blue-500">*</span></Label>
                    <Input value={jobData.jobTitle} onChange={e => setJobData(prev => ({ ...prev, jobTitle: e.target.value }))} className="mt-1.5 bg-white border-slate-200" />
                    <p className="text-xs text-slate-400 mt-1">Original capitalization preserved.</p>
                  </div>
                  <div className="md:col-span-2">
                    <Label className="text-slate-600 font-semibold">Job Summary <span className="text-blue-500">*</span></Label>
                    <Textarea
                      value={jobData.jobSummary}
                      onChange={e => setJobData(prev => ({ ...prev, jobSummary: clampAtWord(e.target.value, JOB_SUMMARY_MAX) }))}
                      className="min-h-[120px] bg-white border-slate-200 resize-none text-sm"
                      placeholder="Provide a summary of key duties, expectations..."
                    />
                    <p className={`text-xs text-right mt-1 ${limitCounterClass(jobData.jobSummary.length, JOB_SUMMARY_MAX)}`}>
                      {jobData.jobSummary.length}/{JOB_SUMMARY_MAX}{jobData.jobSummary.length >= JOB_SUMMARY_MAX ? " (limit reached)" : ""}
                    </p>
                  </div>
                  <div className="md:col-span-2">
                    <Label className="text-slate-600 font-semibold">Full Job Description (PDF) <span className="text-blue-500">*</span></Label>
                    {!jobPdfFile ? (
                      <Input
                        type="file"
                        accept=".pdf,application/pdf"
                        className="bg-white border-slate-200 cursor-pointer text-sm h-10 pt-1.5 mt-1.5"
                        onChange={(e) => {
                          const f = e.target.files?.[0] || null;
                          if (f) {
                            const err = validateJobDescriptionPdf(f);
                            if (err) {
                              setError(err);
                              e.target.value = '';
                              return;
                            }
                            setError("");
                            setJobPdfFile(f);
                          }
                        }}
                      />
                    ) : (
                      <div className="flex items-center gap-2 mt-2 bg-slate-100 p-2.5 rounded-lg border border-slate-200 w-fit">
                        <span className="text-xs text-slate-800 flex items-center gap-1.5 font-medium">
                          <FileText className="w-4 h-4 text-blue-600" /> {jobPdfFile.name}
                        </span>
                        <button
                          type="button"
                          onClick={() => setJobPdfFile(null)}
                          className="text-slate-400 hover:text-red-500 transition-colors ml-2"
                          title="Remove file"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    )}
                    <p className="text-[11px] text-slate-400 mt-1">Accepts PDF format (Max size: 10MB)</p>
                  </div>
                  <div>
                    <Label className="text-slate-600 font-semibold">Industry <span className="text-blue-500">*</span></Label>
                    <Select value={jobData.industry} onValueChange={val => setJobData(prev => ({ ...prev, industry: val }))}>
                      <SelectTrigger className="w-full bg-white border-slate-200 mt-1.5">
                        <SelectValue placeholder="Select industry" />
                      </SelectTrigger>
                      <SelectContent className="max-h-60">
                        {INDUSTRY_OPTIONS.map(i => (
                          <SelectItem key={i} value={i}>{i}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label className="text-slate-600 font-semibold">Job Type <span className="text-blue-500">*</span></Label>
                    <Select value={jobData.positionType} onValueChange={val => setJobData(prev => ({ ...prev, positionType: val }))}>
                      <SelectTrigger className="w-full bg-white border-slate-200 mt-1.5">
                        <SelectValue placeholder="Select job type" />
                      </SelectTrigger>
                      <SelectContent>
                        {POSITION_TYPE_OPTIONS.map(t => (
                          <SelectItem key={t} value={t}>{t}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label className="text-slate-600 font-semibold">Experience Level <span className="text-blue-500">*</span></Label>
                    <Select value={jobData.experienceLevel} onValueChange={val => setJobData(prev => ({ ...prev, experienceLevel: val }))}>
                      <SelectTrigger className="w-full bg-white border-slate-200 mt-1.5">
                        <SelectValue placeholder="Select experience level" />
                      </SelectTrigger>
                      <SelectContent>
                        {EXPERIENCE_LEVEL_OPTIONS.map(l => (
                          <SelectItem key={l} value={l}>{l}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label className="text-slate-600 font-semibold">Work Model <span className="text-blue-500">*</span></Label>
                    <Select value={jobData.workModel} onValueChange={val => setJobData(prev => ({ ...prev, workModel: val }))}>
                      <SelectTrigger className="w-full bg-white border-slate-200 mt-1.5">
                        <SelectValue placeholder="Select work model" />
                      </SelectTrigger>
                      <SelectContent>
                        {WORK_MODEL_OPTIONS.map(m => (
                          <SelectItem key={m} value={m}>{m}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label className="text-slate-600 font-semibold">Education <span className="text-blue-500">*</span></Label>
                    <Select value={jobData.education} onValueChange={val => setJobData(prev => ({ ...prev, education: val }))}>
                      <SelectTrigger className="w-full bg-white border-slate-200 mt-1.5">
                        <SelectValue placeholder="Select education" />
                      </SelectTrigger>
                      <SelectContent>
                        {EDUCATION_OPTIONS.map(e => (
                          <SelectItem key={e} value={e}>{e}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label className="text-slate-600 font-semibold">Application Deadline</Label>
                    <Input type="date" value={jobData.applicationDeadline} onChange={e => setJobData(prev => ({ ...prev, applicationDeadline: e.target.value }))} className="mt-1.5 bg-white border-slate-200" />
                  </div>
                  <div className="md:col-span-2">
                    <Label className="text-slate-600 font-semibold">Position Link (Apply) <span className="text-blue-500">*</span></Label>
                    <Input type="url" placeholder="https://" value={jobData.positionLink} onChange={e => setJobData(prev => ({ ...prev, positionLink: e.target.value }))} className="mt-1.5 bg-white border-slate-200" />
                  </div>
                  <div>
                    <Label className="text-slate-600 font-semibold">Country <span className="text-blue-500">*</span></Label>
                    <Select value={jobData.jobCountry} onValueChange={val => setJobData(prev => ({ ...prev, jobCountry: val }))}>
                      <SelectTrigger className="w-full bg-white border-slate-200 mt-1.5">
                        <SelectValue placeholder="Select country" />
                      </SelectTrigger>
                      <SelectContent className="max-h-60">
                        {SERVICE_COUNTRIES.map(country => (
                          <SelectItem key={country} value={country}>{country}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label className="text-slate-600 font-semibold">State / Province / Region <span className="text-blue-500">*</span></Label>
                    <Input value={jobData.stateRegion} onChange={e => setJobData(prev => ({ ...prev, stateRegion: e.target.value }))} className="mt-1.5 bg-white border-slate-200" />
                  </div>
                  <div className="md:col-span-2">
                    <Label className="text-slate-600 font-semibold">City / Town <span className="text-blue-500">*</span></Label>
                    <Input value={jobData.city} onChange={e => setJobData(prev => ({ ...prev, city: e.target.value }))} className="mt-1.5 bg-white border-slate-200" />
                  </div>
                </div>
              </div>
            )}

            {/* ═══ Categories selection tree (shared by all) ═══ */}
            <div className="bg-slate-50/50 p-6 rounded-2xl border border-slate-100 space-y-4">
              <div className="flex flex-col md:flex-row md:items-center justify-between border-b pb-3 border-slate-100 gap-2">
                <div>
                  <Label className="text-lg font-bold text-slate-800">Categories & Specializations <span className="text-blue-500">*</span></Label>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Selected {categoryCount} of {currentLimits.maxCategories === -1 ? "Unlimited" : currentLimits.maxCategories} categories
                  </p>
                </div>
              </div>

              <div className="max-h-[360px] overflow-y-auto bg-white p-4 rounded-xl border border-slate-200 space-y-2">
                {renderCategoryTree()}
              </div>
            </div>
          </div>
        )}

        {/* Steps navigation footer */}
        <div className="flex justify-between items-center pt-6 border-t border-slate-100 mt-8">
          <div>
            {activeStep > 1 && (
              <Button type="button" variant="outline" onClick={handleBack} disabled={loading} className="rounded-xl px-5">
                <ArrowLeft className="w-4 h-4 mr-2" /> Back
              </Button>
            )}
          </div>
          <div className="flex gap-4">
            <Button type="button" variant="ghost" onClick={onCancel} disabled={loading} className="rounded-xl">
              Cancel
            </Button>

            {activeStep < 4 ? (
              <Button type="button" onClick={handleNext} className="bg-blue-600 hover:bg-blue-700 text-white rounded-xl px-6">
                Next <ArrowRight className="w-4 h-4 ml-2" />
              </Button>
            ) : (
              <Button type="submit" disabled={loading} className="bg-blue-600 hover:bg-blue-700 text-white rounded-xl px-8 shadow-lg shadow-blue-500/10">
                {loading ? (
                  <>
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" /> Creating Partner...
                  </>
                ) : (
                  "Create Partner"
                )}
              </Button>
            )}
          </div>
        </div>

      </form>
    </div>
  );
}
