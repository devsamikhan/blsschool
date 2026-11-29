import React from 'react';
import { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { ModuleSpotSvg, ModuleTopic } from './RoleIllustration';

interface EmptyStateProps {
  icon?: LucideIcon;
  topic?: ModuleTopic;
  title: string;
  description: string;
  action?: React.ReactNode;
  className?: string;
}

export function EmptyState({
  icon: Icon,
  topic = 'dashboard',
  title,
  description,
  action,
  className
}: EmptyStateProps) {
  return (
    <div className={cn(
      "flex flex-col items-center justify-center py-14 px-4 text-center animate-in fade-in zoom-in duration-500",
      className
    )}>
      <div className="relative mb-5">
        <div className="absolute inset-0 bg-indigo-500/10 blur-2xl rounded-full scale-150 animate-pulse-slow" />
        <div className="relative px-4 py-3 bg-white dark:bg-slate-900 rounded-3xl shadow-soft border border-slate-100 dark:border-slate-800 flex items-center justify-center gap-2">
          <ModuleSpotSvg topic={topic} className="w-20 h-14" />
          {Icon && <Icon className="h-7 w-7 text-indigo-500 dark:text-indigo-400" />}
        </div>
      </div>

      <h3 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white tracking-tight mb-1.5">
        {title}
      </h3>
      <p className="text-xs sm:text-sm font-medium text-slate-500 dark:text-slate-400 max-w-xs leading-relaxed mb-6">
        {description}
      </p>

      {action && (
        <div className="animate-in slide-in-from-bottom-2 duration-700 delay-200">
          {action}
        </div>
      )}
    </div>
  );
}
