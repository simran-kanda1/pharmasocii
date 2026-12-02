import { Link } from "react-router-dom";
import { Facebook, Instagram, Linkedin, Mail, Phone, Twitter, Youtube } from "lucide-react";
import { toExternalUrl, usePlatformSettings } from "@/hooks/usePlatformSettings";

export function Footer() {
    const settings = usePlatformSettings();
    const socials = [
        { key: "linkedin", label: "LinkedIn", Icon: Linkedin, url: toExternalUrl(settings.linkedin) },
        { key: "twitter", label: "X (Twitter)", Icon: Twitter, url: toExternalUrl(settings.twitter) },
        { key: "facebook", label: "Facebook", Icon: Facebook, url: toExternalUrl(settings.facebook) },
        { key: "instagram", label: "Instagram", Icon: Instagram, url: toExternalUrl(settings.instagram) },
        { key: "youtube", label: "YouTube", Icon: Youtube, url: toExternalUrl(settings.youtube) },
    ].filter((s) => s.url);
    const email = (settings.email || "").trim();
    const phone = (settings.phone || "").trim();
    return (
        <footer className="w-full bg-background/90 pt-16 pb-8">
            <div className="container mx-auto px-4">
                <div className="grid grid-cols-1 md:grid-cols-4 gap-12 mb-16">

                    <div className="space-y-4">
                        <h4 className="font-semibold text-sm tracking-wider">Explore</h4>
                        <ul className="space-y-3 text-sm text-muted-foreground">
                            <li><Link to="/all-categories/business" className="hover:text-primary transition-colors">Business Offerings</Link></li>
                            <li><Link to="/community" className="hover:text-primary transition-colors">Community</Link></li>
                            <li><Link to="/all-categories/consulting" className="hover:text-primary transition-colors">Consulting</Link></li>
                            <li><Link to="/all-categories/events" className="hover:text-primary transition-colors">Events</Link></li>
                            <li><Link to="/all-categories/jobs" className="hover:text-primary transition-colors">Jobs</Link></li>
                            <li><Link to="/all-categories/compliance" className="hover:text-primary transition-colors">Global Health Authority Sites</Link></li>
                        </ul>
                    </div>

                    <div className="space-y-4">
                        <h4 className="font-semibold text-sm tracking-wider">Partners</h4>
                        <ul className="space-y-3 text-sm text-muted-foreground">
                            <li><Link to="/signup" className="hover:text-primary transition-colors">Become a Partner</Link></li>
                            <li><Link to="/plans" className="hover:text-primary transition-colors">Plans</Link></li>
                        </ul>
                    </div>

                    <div className="space-y-4">
                        <h4 className="font-semibold text-sm tracking-wider">Company</h4>
                        <ul className="space-y-3 text-sm text-muted-foreground">
                            <li><Link to="/about-us" className="hover:text-primary transition-colors">About</Link></li>
                            <li><Link to="/contact" className="hover:text-primary transition-colors">Contact</Link></li>
                            <li><Link to="/faq" className="hover:text-primary transition-colors">FAQ</Link></li>
                            {email && (
                                <li><a href={`mailto:${email}`} className="inline-flex items-center gap-2 hover:text-primary transition-colors"><Mail className="h-4 w-4" />{email}</a></li>
                            )}
                            {phone && (
                                <li><a href={`tel:${phone.replace(/[^+\d]/g, "")}`} className="inline-flex items-center gap-2 hover:text-primary transition-colors"><Phone className="h-4 w-4" />{phone}</a></li>
                            )}
                        </ul>
                        {socials.length > 0 && (
                            <div className="flex items-center gap-3 pt-1">
                                {socials.map(({ key, label, Icon, url }) => (
                                    <a key={key} href={url} target="_blank" rel="noopener noreferrer" aria-label={label} className="text-muted-foreground hover:text-primary transition-colors">
                                        <Icon className="h-5 w-5" />
                                    </a>
                                ))}
                            </div>
                        )}
                    </div>

                    <div className="space-y-4">
                        <h4 className="font-semibold text-sm tracking-wider">Legal</h4>
                        <ul className="space-y-3 text-sm text-muted-foreground">
                            <li><Link to="/privacy" target="_blank" rel="noopener noreferrer" className="hover:text-primary transition-colors">Privacy Policy</Link></li>
                            <li><Link to="/terms" target="_blank" rel="noopener noreferrer" className="hover:text-primary transition-colors">Terms of Use</Link></li>
                            <li><Link to="/guidelines" target="_blank" rel="noopener noreferrer" className="hover:text-primary transition-colors">Community Guidelines</Link></li>
                        </ul>
                    </div>
                </div>

                <div className="pt-8 border-t border-foreground/10 flex flex-col md:flex-row items-center justify-between gap-4">
                    <div className="flex flex-col items-center md:items-start gap-2 text-xs text-muted-foreground text-center md:text-left">
                        <p>
                            &copy; {new Date().getFullYear()} Pharma SocII&reg;. All rights reserved.
                        </p>
                        <p>
                            Pharma SocII&reg; is a registered trademark of Pharma SocII.
                        </p>
                        <p>
                            Pharma SocII is currently offered as an open beta. Features may evolve as we continue to improve the platform — see <Link to="/faq" className="underline hover:text-primary transition-colors">FAQ</Link>.
                        </p>
                        <p>
                            Unauthorized copying, reproduction, or mirroring of this platform is prohibited.
                        </p>
                    </div>
                    <div className="flex items-center gap-6 text-xs text-muted-foreground">
                        <span>Discover, Connect & Collaborate</span>
                    </div>
                </div>
            </div>
        </footer>
    );
}
