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
            <div className="lg:col-span-7 p-8 sm:p-12 lg:p-14 flex flex-col justify-center gap-6 bg-white">
              <div>
                <span className="text-xs font-bold uppercase tracking-wider text-primary block mb-3">
                  The Platform
                </span>
                <h2 className="text-3xl sm:text-4xl lg:text-[2.75rem] font-extrabold text-slate-900 tracking-tight leading-[1.1]">
                  Built for
                  <br />
                  Life Sciences
                </h2>
              </div>

              <p className="text-base sm:text-lg text-slate-600 leading-relaxed max-w-xl">
                We provide a centralized platform and community for the global life sciences ecosystem, bringing businesses, service providers, and professionals together in one structured place.
              </p>

              <p className="text-base sm:text-lg font-bold text-slate-900 tracking-tight">
                Everything life sciences. One destination.
              </p>
            </div>

            {/* Our Vision */}
            <div className="lg:col-span-5 bg-gradient-to-br from-slate-900 via-slate-900 to-blue-950 text-white p-8 sm:p-12 lg:p-14 flex flex-col justify-between gap-10 relative overflow-hidden">
              <div className="absolute -top-24 -right-24 w-72 h-72 bg-blue-500/15 rounded-full blur-3xl pointer-events-none" />

              <div className="relative z-10">
                <span className="text-xs font-bold uppercase tracking-wider text-blue-300 block mb-4">
                  Our Vision
                </span>
                <p className="text-2xl sm:text-[1.75rem] font-bold text-white leading-snug tracking-tight">
                  To become the trusted digital home for discovery, knowledge, and community across the global life sciences industry.
                </p>
              </div>

              <div className="relative z-10 flex flex-wrap gap-2 text-xs font-medium text-slate-200">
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
