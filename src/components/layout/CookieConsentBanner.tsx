import { useState, useEffect } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";

const COOKIE_CONSENT_KEY = "pharmasocii_cookie_consent";

export function CookieConsentBanner() {
    const [isVisible, setIsVisible] = useState(false);

    useEffect(() => {
        const consent = localStorage.getItem(COOKIE_CONSENT_KEY);
        if (!consent) {
            // Small delay so it animates in smoothly after initial mount
            const timer = setTimeout(() => {
                setIsVisible(true);
            }, 600);
            return () => clearTimeout(timer);
        }
    }, []);

    // Essential cookies only, so this is a notice rather than a choice: one "Got It" dismisses it for good.
    const handleGotIt = () => {
        localStorage.setItem(COOKIE_CONSENT_KEY, "acknowledged");
        setIsVisible(false);
    };

    if (!isVisible) return null;

    return (
        <aside
            role="region"
            aria-label="Cookie consent banner"
            className="fixed bottom-4 left-4 z-50 max-w-sm w-[calc(100vw-2rem)] sm:w-96 transition-all duration-300 animate-in fade-in slide-in-from-bottom-5"
        >
            <div className="bg-card/95 backdrop-blur-lg border border-foreground/15 rounded-2xl p-4 sm:p-5 shadow-2xl flex flex-col gap-3">
                <h4 className="text-sm font-bold text-foreground">
                    We value your privacy
                </h4>

                <p className="text-xs text-muted-foreground leading-relaxed">
                    We use only essential cookies required for secure authentication and account sessions. For more information, please refer to our{" "}
                    <Link to="/privacy" className="text-primary underline underline-offset-2 hover:text-primary/80 font-medium">
                        Privacy Policy
                    </Link>.
                </p>

                <div className="pt-1">
                    <Button
                        variant="default"
                        size="sm"
                        onClick={handleGotIt}
                        className="w-full h-9 rounded-xl text-xs font-semibold bg-primary text-primary-foreground hover:bg-primary/90 shadow-sm transition-all"
                    >
                        Got It
                    </Button>
                </div>
            </div>
        </aside>
    );
}
