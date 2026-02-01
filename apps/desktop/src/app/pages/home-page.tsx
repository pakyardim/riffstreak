import React from 'react';
import { cn } from '@riffstreak/ui-shared';
import {
  LayoutDashboard,
  Mic2,
  Music2,
  Settings,
  User,
  Zap,
  PlayCircle,
  Bell,
  Search,
  Trophy,
} from 'lucide-react';
import { DashboardCard } from '../components/dashboard-card';
import { NavItem } from '../components/nav-item';
import { PracticeSessionHero } from '../components/practice-session-hero';
import { StatBox } from '../components/stat-box';
import { useSession } from '../contexts/session-context';

export const HomePage: React.FC = () => {
  const { dailyTotalTimeMs, totalTimeMs, formatTime } = useSession(); // Access context

  const displayTotal = formatTime(dailyTotalTimeMs + totalTimeMs);

  return (
    <div className="flex h-screen bg-neutral-950 text-white overflow-hidden font-sans selection:bg-primary-500/30">
      {/* Sidebar Navigation */}
      <aside className="w-20 lg:w-64 bg-neutral-900 border-r border-white/5 flex flex-col justify-between transition-all duration-300">
        <div>
          {/* Logo Area */}
          <div className="h-16 flex items-center justify-center lg:justify-start lg:px-6 border-b border-white/5">
            <div className="w-8 h-8 rounded-lg bg-linear-to-br from-primary-500 to-primary-600 flex items-center justify-center shadow-lg shadow-primary-500/20">
              <Zap className="w-5 h-5 text-white fill-current" />
            </div>
            <span className="hidden lg:block ml-3 font-bold text-xl tracking-tight">
              RiffStreak
            </span>
          </div>

          {/* Navigation Items */}
          <nav className="p-4 space-y-2">
            <NavItem icon={<LayoutDashboard />} label="Dashboard" active />
            <NavItem icon={<Mic2 />} label="Tuner & Tools" />
            <NavItem icon={<Music2 />} label="Practice Room" />
            <NavItem icon={<Trophy />} label="Challenges" />
          </nav>
        </div>

        {/* Bottom Actions */}
        <div className="p-4 border-t border-white/5 space-y-2">
          <NavItem icon={<Settings />} label="Settings" />
          <div className="mt-4 pt-4 border-t border-white/5 flex items-center justify-center lg:justify-start p-2 gap-3 hover:bg-white/5 rounded-xl cursor-pointer transition-colors">
            <div className="w-8 h-8 rounded-full bg-neutral-800 border border-white/10 flex items-center justify-center overflow-hidden">
              <User className="w-4 h-4 text-neutral-400" />
            </div>
            <div className="hidden lg:block">
              <p className="text-sm font-medium">Guitar Hero</p>
              <p className="text-xs text-white/50">Pro Plan</p>
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="flex-1 flex flex-col min-w-0 bg-[url('https://www.transparenttextures.com/patterns/stardust.png')]">
        {/* Header */}
        <header className="h-16 border-b border-white/5 bg-neutral-900/50 backdrop-blur-md flex items-center justify-between px-6 z-10">
          <div className="flex items-center gap-4 text-white/50">
            <span className="text-lg font-medium text-white">Dashboard</span>
          </div>

          <div className="flex items-center gap-4">
            {/* Search Bar */}
            <div className="hidden md:flex items-center bg-black/20 border border-white/10 rounded-full px-3 py-1.5 w-64 focus-within:border-primary-500/50 transition-colors">
              <Search className="w-4 h-4 text-white/40" />
              <input
                type="text"
                placeholder="Search songs, exercises..."
                className="bg-transparent border-none text-sm ml-2 w-full focus:outline-none placeholder:text-white/20"
              />
            </div>

            {/* Streak Counter */}
            <div className="flex items-center gap-2 bg-linear-to-r from-orange-500/10 to-red-500/10 border border-orange-500/20 px-3 py-1.5 rounded-full">
              <div className="text-orange-500 animate-pulse">
                <Zap className="w-4 h-4 fill-current" />
              </div>
              <span className="text-sm font-bold text-orange-400">12 Day Streak</span>
            </div>

            {/* Notification */}
            <button className="w-9 h-9 flex items-center justify-center rounded-full hover:bg-white/10 transition-colors relative">
              <Bell className="w-5 h-5 text-white/70" />
              <span className="absolute top-2 right-2 w-2 h-2 bg-primary-500 rounded-full border-2 border-neutral-900" />
            </button>
          </div>
        </header>

        {/* Dashboard Content Scroll Area */}
        <div className="flex-1 overflow-y-auto p-6 md:p-8">
          <div className="max-w-7xl mx-auto space-y-8">
            {/* Welcome Section */}
            <div>
              <h1 className="text-3xl font-bold">Welcome back, Hero! 🎸</h1>
              <p className="text-white/60 mt-1">Ready to shred? Let's check your setup first.</p>
            </div>

            {/* Dashboard Grid */}
            <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
              {/* Main Column */}
              <div className="xl:col-span-2 space-y-6">
                {/* Signal Check Widget */}
                <div className="bg-neutral-900/50 border border-white/5 rounded-3xl p-6 relative overflow-hidden group hover:border-white/10 transition-colors">
                  <div className="absolute top-0 right-0 p-4 opacity-10 group-hover:opacity-20 transition-opacity">
                    <Mic2 className="w-24 h-24 rotate-12" />
                  </div>
                  <PracticeSessionHero className="relative z-10" />
                </div>

                {/* Recent Activity */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <DashboardCard
                    title="Continue Learning"
                    subtitle="Pentatonic Scales - Level 2"
                    icon={<PlayCircle className="w-5 h-5 text-primary-400" />}
                    gradient="from-blue-500/10 to-purple-500/10"
                    borderColor="border-blue-500/20"
                  />
                  <DashboardCard
                    title="Daily Challenge"
                    subtitle="Speed Picking Exercise"
                    icon={<Trophy className="w-5 h-5 text-yellow-400" />}
                    gradient="from-yellow-500/10 to-orange-500/10"
                    borderColor="border-yellow-500/20"
                  />
                </div>
              </div>

              <div className="space-y-6">
                <div className="bg-neutral-900 border border-white/5 rounded-3xl p-6 space-y-6">
                  <h3 className="font-bold text-lg flex items-center gap-2">
                    <LayoutDashboard className="w-5 h-5 text-primary-500" />
                    Your Stats
                  </h3>

                  <div className="grid grid-cols-2 gap-4">
                    <StatBox label="Total Time" value={displayTotal} />
                    <StatBox label="Sessions" value="24" />
                    <StatBox label="Avg. Accuracy" value="92%" />
                    <StatBox label="XP Gained" value="12,450" />
                  </div>

                  <div className="pt-4 border-t border-white/5">
                    <p className="text-xs text-white/40 uppercase tracking-widest mb-3">
                      Weekly Progress
                    </p>
                    <div className="flex items-end justify-between h-24 gap-2">
                      {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((day, i) => (
                        <div
                          key={i}
                          className="flex-1 flex flex-col items-center gap-2 group cursor-default"
                        >
                          <div
                            className={cn(
                              'w-full rounded-t-sm transition-all duration-300',
                              i === 3
                                ? 'bg-primary-500 h-[80%]'
                                : 'bg-white/10 h-[40%] group-hover:bg-white/20'
                            )}
                          />
                          <span className={cn('text-xs', i === 3 ? 'text-white' : 'text-white/30')}>
                            {day}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
};
