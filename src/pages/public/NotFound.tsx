import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { motion } from 'framer-motion';
import { Home, LogIn } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext/AuthContext';

export function NotFound() {
  const { user } = useAuth();
  const allowedDashboardRoles = ['superadmin', 'admin', 'principal', 'vice_principal', 'teacher', 'accountant', 'parent'];
  const normalizedRole = user?.role ? String(user.role).toLowerCase() : '';
  const hasDashboard = allowedDashboardRoles.includes(normalizedRole);
  const returnPath = hasDashboard ? `/${normalizedRole}/dashboard` : '/login';
  const returnLabel = hasDashboard ? 'Return to Dashboard' : 'Go to Sign In';

  return (
    <div className="min-h-[100dvh] pt-safe pb-safe pl-safe pr-safe bg-slate-950 text-slate-100 flex flex-col items-center justify-between px-4 sm:px-6 py-10 overflow-hidden relative">
      <div className="absolute inset-0 opacity-15 pointer-events-none">
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[520px] sm:w-[800px] h-[520px] sm:h-[800px] bg-emerald-500 rounded-full blur-[120px]" />
      </div>

      <div aria-hidden="true" className="h-4" />

      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        className="relative z-10 w-full max-w-lg text-center space-y-6"
      >
        <div className="space-y-2">
          <h1 className="text-7xl sm:text-9xl font-black text-white/15 leading-none tracking-tighter select-none">
            404
          </h1>
          <h2 className="text-3xl sm:text-5xl font-black text-white tracking-tight">
            Page Not <span className="text-emerald-400">Found</span>
          </h2>
        </div>

        <p className="text-slate-300 max-w-md mx-auto font-medium text-sm sm:text-base leading-relaxed px-2">
          The portal page you&apos;re attempting to access has been relocated or does not exist within the BLS Esakhel registry.
        </p>

        <div className="pt-2">
          <Button
            asChild
            className="min-h-[44px] h-12 px-7 w-full sm:w-auto max-w-xs sm:max-w-none justify-center rounded-2xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-sm sm:text-base shadow-xl shadow-emerald-500/20 inline-flex items-center gap-2.5"
          >
            <Link to={returnPath}>
              {hasDashboard ? <Home className="h-5 w-5" /> : <LogIn className="h-5 w-5" />}
              {returnLabel}
            </Link>
          </Button>
        </div>
      </motion.div>

      <footer className="relative z-10 w-full max-w-4xl pt-8 flex flex-col sm:flex-row justify-between items-center gap-2 text-[11px] font-bold uppercase tracking-widest text-slate-400 text-center">
        <span>Error Code: 404_NOT_FOUND</span>
        <span>BLS Esakhel &bull; Blended Learning School</span>
      </footer>
    </div>
  );
}
