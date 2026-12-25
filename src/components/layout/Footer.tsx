import { Link } from 'react-router-dom';
import { Facebook, Youtube } from 'lucide-react';

export function Footer() {
  const currentYear = new Date().getFullYear();

  const footerLinks = {
    quickLinks: [
      { label: 'Academics', to: '/academics' },
      { label: 'Admissions', to: '/admissions' },
      { label: 'Gallery', to: '/gallery' },
      { label: 'News', to: '/news' },
      { label: 'About', to: '/about' },
      { label: 'Contact', to: '/contact' },
    ],
    socialPresence: [
      {
        title: 'TikTok',
        href: 'https://www.tiktok.com/@blendedlearningschoolpk?_r=1&_t=ZS-94lcoHr1azM',
        icon: (
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5">
            <path d="M9 12a4 4 0 1 0 4 4V4a5 5 0 0 0 5 5" />
          </svg>
        )
      },
      { title: 'Facebook', href: 'https://www.facebook.com/share/1DMqmQTQA3/', icon: <Facebook className="h-5 w-5" /> },
      { title: 'YouTube', href: 'https://www.youtube.com/@blendedlearningschoolpk?si=yNYthRQ4wMIKmfgY', icon: <Youtube className="h-5 w-5" /> },
    ]
  };

  return (
    <footer className="bg-slate-950 text-white py-12 sm:py-16 border-t border-white/10">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-10">
        {/* Brand */}
        <div className="space-y-4 min-w-0">
          <div className="flex items-center gap-3.5">
            <div className="w-12 h-12 rounded-xl bg-white/5 border border-white/10 flex items-center justify-center overflow-hidden p-1.5 shrink-0">
              <img src="/assets/logo.png" className="w-full h-full object-contain" alt="BLS Logo" />
            </div>
            <div className="min-w-0">
              <span className="font-bold text-xl tracking-tight text-white block leading-none truncate">
                BLS Esakhel
              </span>
              <span className="text-[10px] text-emerald-400 font-semibold uppercase tracking-[0.16em] mt-1.5 block whitespace-nowrap">
                21st Century&apos;s Skills
              </span>
            </div>
          </div>
          <p className="text-slate-400 max-w-xs leading-relaxed text-sm">
            Blended learning grounded in values and practical modern skills.
          </p>
        </div>

        {/* Links */}
        <div className="min-w-0">
          <h4 className="font-semibold text-xs uppercase tracking-[0.16em] mb-4 text-emerald-400">
            Links
          </h4>
          <ul className="space-y-2.5 text-slate-300 text-sm">
            {footerLinks.quickLinks.map((link) => (
              <li key={link.to}>
                <Link
                  to={link.to}
                  className="inline-flex items-center min-h-[36px] sm:min-h-0 hover:text-emerald-400 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 rounded"
                >
                  {link.label}
                </Link>
              </li>
            ))}
          </ul>
        </div>

        {/* Contact */}
        <div className="min-w-0">
          <h4 className="font-semibold text-xs uppercase tracking-[0.16em] mb-4 text-emerald-400">
            Contact
          </h4>
          <div className="space-y-3 text-sm">
            <p className="text-slate-300 leading-relaxed">
              Near Police Station Isakhel,<br />
              District Mianwali, Pakistan
            </p>
            <p className="text-slate-100 font-semibold tabular-nums">
              +92 300 0136840
            </p>
          </div>
        </div>

        {/* Social */}
        <div className="min-w-0">
          <h4 className="font-semibold text-xs uppercase tracking-[0.16em] mb-4 text-emerald-400">
            Social
          </h4>
          <div className="flex flex-wrap gap-3">
            {footerLinks.socialPresence.map((social) => (
              <a
                key={social.title}
                href={social.href}
                target="_blank"
                rel="noreferrer"
                aria-label={social.title}
                title={social.title}
                className="w-11 h-11 min-h-[44px] min-w-[44px] rounded-xl bg-white/5 border border-white/10 flex items-center justify-center text-slate-200 hover:bg-emerald-600 hover:text-white hover:border-emerald-600 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
              >
                {social.icon}
              </a>
            ))}
          </div>
        </div>
      </div>

      {/* Bottom Bar */}
      <div className="border-t border-white/10 mt-10 pt-6 max-w-7xl mx-auto px-4 sm:px-6 flex flex-col sm:flex-row justify-between items-center gap-4 text-slate-400 text-xs">
        <div className="flex flex-col items-center sm:items-start gap-1 text-center sm:text-left">
          <span>© {currentYear} BLS Esakhel. All rights reserved.</span>
          <span className="text-[10px] tracking-[0.2em] uppercase text-emerald-400/70">
            Engineered by <span className="text-emerald-400/90">Sami Ullah Khan</span>
          </span>
        </div>
        <div className="flex flex-wrap justify-center items-center gap-4 sm:gap-6">
          <span className="text-slate-400">Privacy</span>
          <span className="text-slate-400">Terms</span>
          <Link
            to="/login"
            className="inline-flex items-center min-h-[40px] sm:min-h-0 text-emerald-400 hover:text-emerald-300 font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 rounded"
          >
            Admin Portal
          </Link>
        </div>
      </div>
    </footer>
  );
}
