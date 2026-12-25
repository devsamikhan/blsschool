import { Link, useLocation } from 'react-router-dom';
import { Button } from '../components/ui/button';
import { Moon, Sun, Menu, X, ArrowRight, ChevronRight } from 'lucide-react';
import { useTheme } from 'next-themes';
import { useState, useEffect } from 'react';
import { motion } from 'framer-motion';
import { cn } from '../lib/utils';

export function Navbar() {
  const { theme, setTheme } = useTheme();
  const [scrolled, setScrolled] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const location = useLocation();

  // Scroll to top and close mobile menu on route change
  useEffect(() => {
    window.scrollTo(0, 0);
    setMenuOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 20);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const navLinks = [
    { to: '/', label: 'Home' },
    { to: '/academics', label: 'Academics' },
    { to: '/admissions', label: 'Admissions' },
    { to: '/gallery', label: 'Gallery' },
    { to: '/news', label: 'News' },
    { to: '/about', label: 'About' },
    { to: '/contact', label: 'Contact' },
  ];

  return (
    <nav
      className={cn(
        'fixed top-0 left-0 right-0 z-50 transition-all duration-300',
        scrolled || menuOpen
          ? 'bg-white/95 dark:bg-slate-950/95 backdrop-blur-md border-b border-slate-200 dark:border-slate-800 shadow-sm'
          : 'bg-transparent'
      )}
    >
      <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8">
        <div className="flex justify-between items-center h-16 gap-2">
          {/* Logo */}
          <Link to="/" className="flex items-center gap-2.5 sm:gap-3 min-w-0 shrink-0 group">
            <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-xl bg-white/10 backdrop-blur-md border border-white/20 flex items-center justify-center overflow-hidden p-1.5 shrink-0">
              <img src="/assets/logo.png" alt="BLS Logo" className="w-full h-full object-contain" />
            </div>
            <div className="flex flex-col justify-center min-w-0">
              <span
                className={cn(
                  'font-bold leading-none tracking-tight text-sm sm:text-base transition-colors truncate',
                  scrolled || menuOpen ? 'text-slate-900 dark:text-white' : 'text-white'
                )}
              >
                BLS Esakhel
              </span>
              <span
                className={cn(
                  'hidden md:block text-[10px] font-semibold uppercase tracking-[0.16em] leading-none mt-1 whitespace-nowrap transition-colors',
                  scrolled || menuOpen ? 'text-emerald-600 dark:text-emerald-400' : 'text-emerald-400'
                )}
              >
                21st Century&apos;s Skills
              </span>
            </div>
          </Link>

          {/* Desktop nav */}
          <div className="hidden lg:flex lg:items-center lg:gap-1 min-w-0">
            {navLinks.map((link) => (
              <Link
                key={link.to}
                to={link.to}
                className={cn(
                  'px-3.5 py-2 rounded-full text-xs font-semibold whitespace-nowrap transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500',
                  location.pathname === link.to
                    ? scrolled
                      ? 'bg-emerald-600 text-white shadow-sm'
                      : 'bg-white/20 text-white border border-white/15'
                    : scrolled
                      ? 'text-slate-600 dark:text-slate-300 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                      : 'text-white/85 hover:text-white hover:bg-white/10'
                )}
              >
                {link.label}
              </Link>
            ))}
          </div>

          {/* Right actions */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
              className={cn(
                'h-11 w-11 min-h-[44px] min-w-[44px] lg:h-10 lg:w-10 lg:min-h-[40px] lg:min-w-[40px] flex items-center justify-center rounded-xl transition-colors border focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500',
                scrolled || menuOpen
                  ? 'text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                  : 'text-white/90 border-white/15 hover:text-white hover:bg-white/10'
              )}
              aria-label="Toggle theme"
            >
              {theme === 'dark' ? <Sun className="h-[18px] w-[18px]" /> : <Moon className="h-[18px] w-[18px]" />}
            </button>
            <Button
              asChild
              size="sm"
              className={cn(
                'hidden lg:inline-flex font-semibold text-xs rounded-xl px-5 h-10 transition-colors',
                scrolled
                  ? 'bg-emerald-600 hover:bg-emerald-500 text-white shadow-sm'
                  : 'bg-white text-emerald-700 hover:bg-white/90 shadow-sm'
              )}
            >
              <Link to="/login" className="flex items-center gap-1.5 whitespace-nowrap">
                Portal <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </Button>
            <button
              type="button"
              onClick={() => setMenuOpen(!menuOpen)}
              aria-label={menuOpen ? 'Close menu' : 'Open menu'}
              aria-expanded={menuOpen}
              className={cn(
                'lg:hidden h-11 w-11 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl transition-colors border focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500',
                scrolled || menuOpen
                  ? 'text-slate-900 dark:text-white border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                  : 'text-white border-white/15 hover:bg-white/10'
              )}
            >
              {menuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
          </div>
        </div>
      </div>

      {/* Mobile menu */}
      {menuOpen && (
        <motion.div
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: 1, y: 0 }}
          className="lg:hidden bg-white dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 p-4 sm:p-6 shadow-xl flex flex-col gap-2 max-h-[calc(100dvh-4rem)] overflow-y-auto overscroll-y-contain"
        >
          {navLinks.map((link) => (
            <Link
              key={link.to}
              to={link.to}
              onClick={() => setMenuOpen(false)}
              className={cn(
                'flex items-center justify-between min-h-[44px] px-4 py-3 rounded-xl text-sm font-semibold transition-colors',
                location.pathname === link.to
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : 'text-slate-700 dark:text-slate-200 bg-slate-50 dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 hover:border-emerald-500/40'
              )}
            >
              <span>{link.label}</span>
              <ChevronRight
                className={cn(
                  'h-4 w-4 shrink-0',
                  location.pathname === link.to ? 'text-white' : 'text-emerald-600 dark:text-emerald-400'
                )}
              />
            </Link>
          ))}
          <Link
            to="/login"
            onClick={() => setMenuOpen(false)}
            className="mt-2 flex items-center justify-center gap-2 w-full min-h-[44px] py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold shadow-sm transition-colors"
          >
            Portal <ArrowRight className="h-4 w-4" />
          </Link>
        </motion.div>
      )}
    </nav>
  );
}