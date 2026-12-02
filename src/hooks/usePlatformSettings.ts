import { useEffect, useState } from "react";
import { doc, onSnapshot } from "firebase/firestore";
import { db } from "@/firebase";

/** Public site settings edited in admin > Settings (logo, contact email/phone, social links). */
export type PlatformSettings = {
    email?: string;
    phone?: string;
    facebook?: string;
    twitter?: string;
    linkedin?: string;
    youtube?: string;
    instagram?: string;
    logoUrl?: string;
};

let cached: PlatformSettings | null = null;

export function usePlatformSettings(): PlatformSettings {
    const [settings, setSettings] = useState<PlatformSettings>(cached || {});
    useEffect(() => {
        const unsub = onSnapshot(
            doc(db, "adminSettingsCollection", "platformSettings"),
            (snap) => {
                cached = (snap.data() as PlatformSettings | undefined) || {};
                setSettings(cached);
            },
            () => {
                // Not readable (e.g. rules not deployed yet): fall back to built-in defaults.
            },
        );
        return () => unsub();
    }, []);
    return settings;
}

/** Turns "linkedin.com/company/x" into "https://linkedin.com/company/x". */
export function toExternalUrl(value?: string): string {
    const v = (value || "").trim();
    if (!v) return "";
    return /^https?:\/\//i.test(v) ? v : `https://${v}`;
}
