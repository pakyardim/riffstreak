import React from 'react';

interface StatBoxProps {
  label: string;
  value: string;
}

export const StatBox: React.FC<StatBoxProps> = ({ label, value }) => (
  <div className="bg-white/5 rounded-xl p-3">
    <p className="text-xs text-white/40 truncate">{label}</p>
    <p className="font-bold text-lg mt-0.5">{value}</p>
  </div>
);
