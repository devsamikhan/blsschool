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
      'w-full min-w-0 flex flex-col items-center justify-center py-8 sm:py-12 px-4 text-center',
      className
    )}>
      <div className="mb-4 px-4 py-3 bg-slate-50 dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-sm flex items-center justify-center shrink-0">
        {Icon ? (
          <Icon className="h-7 w-7 text-indigo-600 dark:text-indigo-400 shrink-0" />
        ) : (
          <ModuleSpotSvg topic={topic} className="w-16 h-12 shrink-0" />
        )}
      </div>

      <h3 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white tracking-tight mb-1.5 max-w-full break-words [overflow-wrap:anywhere]">
        {title}
      </h3>
      <p className="text-xs sm:text-sm font-medium text-slate-600 dark:text-slate-400 w-full max-w-sm leading-relaxed mb-6 break-words [overflow-wrap:anywhere]">
        {description}
      </p>

      {action && (
        <div className="w-full sm:w-auto max-w-full flex flex-wrap items-center justify-center gap-2">
          {action}
        </div>
      )}
    </div>
  );
}
