import React from 'react';
import { cn } from '@riffstreak/ui-shared';

interface DashboardCardProps {
  title: string;
  subtitle: string;
  icon: React.ReactNode;
  gradient?: string;
  borderColor?: string;
}

export const DashboardCard: React.FC<DashboardCardProps> = ({
  title,
  subtitle,
  icon,
  gradient,
  borderColor,
}) => (
  <div
    className={cn(
      'p-5 rounded-2xl border bg-linear-to-br transition-all hover:scale-[1.02] cursor-pointer',
      borderColor || 'border-white/5',
      gradient || 'from-white/5 to-white/0'
    )}
  >
    <div className="flex items-start justify-between mb-4">
      <div className="p-2 bg-white/10 rounded-lg">{icon}</div>
      <div className="text-xs font-mono px-2 py-1 rounded bg-black/20 text-white/40">START</div>
    </div>
    <h3 className="font-bold text-lg leading-tight">{title}</h3>
    <p className="text-sm text-white/50 mt-1">{subtitle}</p>
  </div>
);
