import { lazy, Suspense } from "react";
import { Routes, Route, useLocation, Link } from "react-router-dom";
import Navbar from "./components/layout/Navbar";
import { Footer } from "./components/layout/Footer";
import { CookieConsentBanner } from "./components/layout/CookieConsentBanner";
import Home from "./pages/Home";

// Route-level code splitting: each page loads only when visited (Home stays in the main bundle).
const AllCategories = lazy(() => import("./pages/AllCategories"));
const Login = lazy(() => import("./pages/Login"));
const MemberLogin = lazy(() => import("./pages/MemberLogin"));
const PartnerRegister = lazy(() => import("./pages/PartnerRegister"));
const CompleteProfile = lazy(() => import("./pages/CompleteProfile"));
const AdminLogin = lazy(() => import("./pages/admin/AdminLogin"));
const AdminDashboard = lazy(() => import("./pages/admin/AdminDashboard"));
const PartnerDashboard = lazy(() => import("./pages/partner/Dashboard"));
const ListingDetail = lazy(() => import("./pages/ListingDetail"));
const AddListing = lazy(() => import("./pages/partner/AddListing"));
const AboutUs = lazy(() => import("./pages/AboutUs"));
const FAQ = lazy(() => import("./pages/FAQ"));
const ContactUs = lazy(() => import("./pages/ContactUs"));
const CommunityFeed = lazy(() => import("./pages/community/CommunityFeed"));
const CommunityPostDetail = lazy(() => import("./pages/community/CommunityPostDetail"));
const NewCommunityPost = lazy(() => import("./pages/community/NewCommunityPost"));
const MemberRegister = lazy(() => import("./pages/MemberRegister"));
const MemberDashboard = lazy(() => import("./pages/member/MemberDashboard"));
const MemberCommunitySetup = lazy(() => import("./pages/member/MemberCommunitySetup"));
const MemberForgotPassword = lazy(() => import("./pages/member/MemberForgotPassword"));
const TermsOfUse = lazy(() => import("./pages/TermsOfUse"));
const CommunityGuidelines = lazy(() => import("./pages/CommunityGuidelines"));
const PrivacyPolicy = lazy(() => import("./pages/PrivacyPolicy"));
const Plans = lazy(() => import("./pages/Plans"));
const AuthAction = lazy(() => import("./pages/AuthAction"));

function AppLayout({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  const showFooter = location.pathname.replace(/\/$/, "") !== "/community";

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background text-foreground font-sans selection:bg-primary/30 antialiased">
      <Navbar />
      <main className="flex min-h-0 flex-1 w-full flex-col">
        {children}
      </main>
      {showFooter && <Footer />}
    </div>
  );
}

function PageFallback() {
  return (
    <div className="flex min-h-[50vh] flex-1 items-center justify-center" role="status" aria-live="polite">
      <div className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />
      <span className="sr-only">Loading…</span>
    </div>
  );
}

function NotFound() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 px-4 py-24 text-center">
      <p className="text-sm font-semibold text-primary">404</p>
      <h1 className="text-3xl font-bold tracking-tight text-foreground">Page not found</h1>
      <p className="max-w-md text-muted-foreground">The page you're looking for doesn't exist or has moved.</p>
      <Link to="/" className="mt-2 inline-flex items-center rounded-full bg-primary px-5 py-2.5 text-sm font-semibold text-white hover:opacity-90">Back to home</Link>
    </div>
  );
}

function App() {
  return (
    <>
      <Suspense fallback={<PageFallback />}>
      <Routes>
        {/* Admin specific flows - NO layout, standalone pages */}
        <Route path="/admin" element={<AdminLogin />} />
        <Route path="/admin/" element={<AdminLogin />} />
        <Route path="/admin/dashboard" element={<AdminDashboard />} />

        {/* Partner dashboard - NO layout */}
        <Route path="/partner/dashboard" element={<PartnerDashboard />} />

        {/* Pages With Layout */}
        <Route path="/" element={<AppLayout><Home /></AppLayout>} />
        <Route path="/listing/:type/:id" element={<AppLayout><ListingDetail /></AppLayout>} />
        <Route path="/about-us" element={<AppLayout><AboutUs /></AppLayout>} />
        <Route path="/about" element={<AppLayout><AboutUs /></AppLayout>} />
        <Route path="/faq" element={<AppLayout><FAQ /></AppLayout>} />
        <Route path="/contact" element={<AppLayout><ContactUs /></AppLayout>} />
        <Route path="/contact-us" element={<AppLayout><ContactUs /></AppLayout>} />
        <Route path="/plans" element={<AppLayout><Plans /></AppLayout>} />
        <Route path="/all-categories/:category?" element={<AppLayout><AllCategories /></AppLayout>} />
        <Route path="/terms" element={<AppLayout><TermsOfUse /></AppLayout>} />
        <Route path="/guidelines" element={<AppLayout><CommunityGuidelines /></AppLayout>} />
        <Route path="/privacy" element={<AppLayout><PrivacyPolicy /></AppLayout>} />

        <Route path="/community" element={<AppLayout><CommunityFeed /></AppLayout>} />
        <Route path="/community/post/:postId" element={<AppLayout><CommunityPostDetail /></AppLayout>} />
        <Route path="/community/new" element={<AppLayout><NewCommunityPost /></AppLayout>} />
        <Route path="/member/register" element={<AppLayout><MemberRegister /></AppLayout>} />
        <Route path="/member/setup" element={<AppLayout><MemberCommunitySetup /></AppLayout>} />
        <Route path="/member/dashboard" element={<AppLayout><MemberDashboard /></AppLayout>} />

        {/* Auth flows */}
        <Route path="/login" element={<AppLayout><Login /></AppLayout>} />
        <Route path="/member/login" element={<AppLayout><MemberLogin /></AppLayout>} />
        <Route path="/member/forgot-password" element={<AppLayout><MemberForgotPassword /></AppLayout>} />
        <Route path="/forgot-password" element={<AppLayout><MemberForgotPassword /></AppLayout>} />
        <Route path="/signup" element={<AppLayout><PartnerRegister /></AppLayout>} />
        <Route path="/register" element={<AppLayout><PartnerRegister /></AppLayout>} />
        <Route path="/partner/register" element={<AppLayout><PartnerRegister /></AppLayout>} />
        <Route path="/partner/complete-profile" element={<AppLayout><CompleteProfile /></AppLayout>} />
        <Route path="/auth/action" element={<AppLayout><AuthAction /></AppLayout>} />

        {/* Partner listing pages */}
        <Route path="/partner/add-listing/:type" element={<AppLayout><AddListing /></AppLayout>} />
        <Route path="/partner/offerings/new" element={<AppLayout><AddListing /></AppLayout>} />
        <Route path="/partner/jobs/new" element={<AppLayout><AddListing /></AppLayout>} />
        <Route path="/partner/events/new" element={<AppLayout><AddListing /></AppLayout>} />
        <Route path="/partner/consulting/new" element={<AppLayout><AddListing /></AppLayout>} />

        {/* Catch-all */}
        <Route path="*" element={<AppLayout><NotFound /></AppLayout>} />
      </Routes>
      </Suspense>
      <CookieConsentBanner />
    </>
  );
}

export default App;
