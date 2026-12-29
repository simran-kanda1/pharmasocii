import { useEffect } from "react";

export default function AboutUs() {
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  return (
    <div className="flex flex-col w-full bg-slate-50/50 min-h-[calc(100vh-4rem)]">
      <section className="relative py-12 sm:py-16 lg:py-24">
        <div className="container relative z-10 mx-auto px-4 sm:px-6 lg:px-8 max-w-6xl">
          <h1 className="sr-only">About Pharma SocII</h1>

          <div className="rounded-3xl border border-slate-200/90 bg-white shadow-xl shadow-slate-200/50 overflow-hidden grid grid-cols-1 lg:grid-cols-12">
            {/* The Platform */}
            {/* Both panels share one 3-row layout (label / content / footer) with identical padding,
                so the labels, the middle content and the bottom lines sit level across the two boxes. */}
            <div className="lg:col-span-7 p-8 sm:p-12 lg:p-14 grid grid-rows-[auto_1fr_auto] gap-6 bg-white">
              <span className="h-5 flex items-center text-xs font-bold uppercase tracking-wider text-primary">
                The Platform
              </span>

              <div className="flex flex-col justify-start gap-6">
                <h2 className="lg:pt-1 text-3xl sm:text-4xl lg:text-[2.75rem] font-extrabold text-slate-900 tracking-tight leading-[1.1]">
                  Built for
                  <br />
                  Life Sciences
                </h2>
                <p className="text-base sm:text-lg text-slate-600 leading-relaxed max-w-xl">
                  We provide a centralized platform and community for the global life sciences ecosystem, bringing businesses, service providers, and professionals together in one structured place.
                </p>
              </div>

              <p className="h-9 flex items-center text-base sm:text-lg font-bold text-slate-900 tracking-tight">
                Everything life sciences. One destination.
              </p>
            </div>

            {/* Our Vision */}
            <div className="lg:col-span-5 bg-gradient-to-br from-slate-900 via-slate-900 to-blue-950 text-white p-8 sm:p-12 lg:p-14 grid grid-rows-[auto_1fr_auto] gap-6 relative overflow-hidden">
              <div className="absolute -top-24 -right-24 w-72 h-72 bg-blue-500/15 rounded-full blur-3xl pointer-events-none" />

              <span className="relative z-10 h-5 flex items-center text-xs font-bold uppercase tracking-wider text-blue-300">
                Our Vision
              </span>

              <div className="relative z-10 flex flex-col justify-start">
                <p className="text-2xl sm:text-[1.75rem] font-bold text-white leading-snug tracking-tight">
                  To become the trusted digital home for discovery, knowledge, and community across the global life sciences industry.
                </p>
              </div>

              <div className="relative z-10 h-9 flex flex-wrap items-center gap-2 text-xs font-medium text-slate-200">
                <span className="px-3 py-1.5 rounded-full bg-white/5 border border-white/20">Discovery</span>
                <span className="px-3 py-1.5 rounded-full bg-white/5 border border-white/20">Knowledge</span>
                <span className="px-3 py-1.5 rounded-full bg-white/5 border border-white/20">Community</span>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
