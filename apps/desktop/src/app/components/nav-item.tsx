import React from 'react';
import { cn } from '@riffstreak/ui-shared';

interface NavItemProps {
  icon: React.ReactNode;
  label: string;
  active?: boolean;
}

export const NavItem: React.FC<NavItemProps> = ({ icon, label, active = false }) => (
  <div
    className={cn(
      'flex items-center gap-3 px-3 py-2.5 rounded-xl cursor-pointer transition-all duration-200 group',
      active
        ? 'bg-primary-500 text-white shadow-lg shadow-primary-500/20'
        : 'text-white/60 hover:bg-white/5 hover:text-white'
    )}
  >
    <div className={cn('w-5 h-5', active ? 'text-white' : 'text-white/60 group-hover:text-white')}>
      {icon}
    </div>
    <span className="hidden lg:block font-medium">{label}</span>
  </div>
);
