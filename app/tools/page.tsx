'use client';

import BusinessCardTool from '@/app/mobile/_components/BusinessCardTool';
import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Calendar, Map, Users, BarChart3, Settings, ShieldCheck, Layers, Sparkles, KeyRound } from 'lucide-react';
import { getCurrentAuthUser } from '@/app/utils/auth';
import { User } from '@/app/types';
import { getLeadsAsync } from '@/app/utils/storage';
import { isScheduledGoBackLead } from '@/app/utils/dispositions';

export default function ToolsPage() {
  const router = useRouter();
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [goBackCount, setGoBackCount] = useState(0);
  const [isMobileView, setIsMobileView] = useState(false);

  useEffect(() => {
    setIsMobileView(window.innerWidth < 768);
    const onResize = () => setIsMobileView(window.innerWidth < 768);
    window.addEventListener('resize', onResize);

    async function loadData() {
      const user = await getCurrentAuthUser();
      if (!user) {
        router.push('/login');
        return;
      }
      setCurrentUser(user);

      // Get go back count for current user
      const leads = await getLeadsAsync();
      const userGoBacks = leads.filter(lead => 
        isScheduledGoBackLead(lead) &&
        (lead.claimedBy === user.id || lead.goBackScheduledBy === user.id)
      );
      setGoBackCount(userGoBacks.length);
      setIsLoading(false);
    }

    loadData();
    return () => window.removeEventListener('resize', onResize);
  }, [router]);

  if (isLoading) {
    return (
      <div className="min-h-screen bg-[#F7FAFC] flex items-center justify-center">
        <div className="text-center">
          <div className="w-12 h-12 border-4 border-[#FF5F5A] border-t-transparent rounded-full animate-spin mx-auto mb-4" />
          <p className="text-[#718096]">Loading tools...</p>
        </div>
      </div>
    );
  }

  const isAdmin = currentUser?.role === 'admin';
  const isManager = currentUser?.role === 'manager';
  const isSetter = currentUser?.role === 'setter' || currentUser?.role === 'closer';

  return (
    <div className="min-h-screen bg-[#F7FAFC]">
      {/* Header */}
      <div className="bg-white border-b border-[#E2E8F0] sticky top-0 z-10">
        <div className="max-w-4xl mx-auto px-4 py-4">
          <div className="flex items-center gap-4">
            <button aria-label="Back"
              onClick={() => router.push(isMobileView ? '/mobile/knocking' : '/')}
              className="p-2 hover:bg-[#F7FAFC] rounded-lg transition-colors"
            >
              <ArrowLeft className="w-5 h-5 text-[#718096]" />
            </button>
            <h1 className="text-2xl font-bold text-[#2D3748]">Tools</h1>
          </div>
        </div>
      </div>

      {/* Content */}
      <div className="max-w-4xl mx-auto px-4 py-8">
        <BusinessCardTool />
        {/* What's New */}
        <div className="mb-8">
          <div className="bg-gradient-to-r from-[#FF5F5A] to-[#F27141] rounded-lg shadow-md p-6 text-white cursor-pointer hover:shadow-lg transition-shadow"
            onClick={() => router.push('/release-notes')}
          >
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 bg-white/20 rounded-xl flex items-center justify-center flex-shrink-0">
                <Sparkles className="w-6 h-6" />
              </div>
              <div className="flex-1">
                <h3 className="text-xl font-bold mb-1">What's New in Raydar</h3>
                <p className="text-white/90 text-sm">5 new features released this week! Check out mobile dashboards, go backs, and more.</p>
              </div>
            </div>
          </div>
        </div>

        <div className="mb-8">
          <h2 className="text-lg font-semibold text-[#2D3748] mb-4">Account</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <button
              onClick={() => router.push('/change-password')}
              className="bg-white rounded-lg shadow-sm p-6 hover:shadow-md transition-shadow text-left group min-h-12"
            >
              <div className="p-3 bg-[#F7FAFC] rounded-lg group-hover:bg-[#EDF2F7] transition-colors mb-3">
                <KeyRound className="w-6 h-6 text-[#718096]" />
              </div>
              <h3 className="text-lg font-semibold text-[#2D3748] mb-1">Change password</h3>
              <p className="text-sm text-[#718096]">Update your sign-in password</p>
            </button>
          </div>
        </div>

        {/* Setter Tools (All Roles) */}
        <div className="mb-8">
          <h2 className="text-lg font-semibold text-[#2D3748] mb-4">Field Tools</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* Go Backs */}
            <button
              onClick={() => router.push('/go-backs')}
              className="bg-white rounded-lg shadow-sm p-6 hover:shadow-md transition-shadow text-left group"
            >
              <div className="flex items-start justify-between mb-3">
                <div className="p-3 bg-[#FEF5E7] rounded-lg group-hover:bg-[#FDE7C5] transition-colors">
                  <Calendar className="w-6 h-6 text-[#FF5F5A]" />
                </div>
                {goBackCount > 0 && (
                  <span className="px-3 py-1 bg-[#FF5F5A] text-white text-sm rounded-full font-medium">
                    {goBackCount}
                  </span>
                )}
              </div>
              <h3 className="text-lg font-semibold text-[#2D3748] mb-1">Go Backs</h3>
              <p className="text-sm text-[#718096]">View and manage scheduled go backs</p>
            </button>

            {/* Appointments */}
            <button
              onClick={() => router.push('/appointments')}
              className="bg-white rounded-lg shadow-sm p-6 hover:shadow-md transition-shadow text-left group"
            >
              <div className="p-3 bg-[#EBF8FF] rounded-lg group-hover:bg-[#BEE3F8] transition-colors mb-3">
                <Calendar className="w-6 h-6 text-[#2B6CB0]" />
              </div>
              <h3 className="text-lg font-semibold text-[#2D3748] mb-1">Appointments</h3>
              <p className="text-sm text-[#718096]">Track set appointments and outcomes</p>
            </button>

            {/* Team Stats (All Roles) */}
            <button
              onClick={() => router.push('/setter-stats')}
              className="bg-white rounded-lg shadow-sm p-6 hover:shadow-md transition-shadow text-left group"
            >
              <div className="p-3 bg-[#FAF5FF] rounded-lg group-hover:bg-[#E9D8FD] transition-colors mb-3">
                <BarChart3 className="w-6 h-6 text-[#805AD5]" />
              </div>
              <h3 className="text-lg font-semibold text-[#2D3748] mb-1">Team Stats</h3>
              <p className="text-sm text-[#718096]">View team performance and behavior metrics</p>
            </button>

            {/* Team Activity (Manager/Admin only) */}
            {(isManager || isAdmin) && (
              <button
                onClick={() => router.push('/activity-map')}
                className="bg-white rounded-lg shadow-sm p-6 hover:shadow-md transition-shadow text-left group"
              >
                <div className="p-3 bg-[#EDF2F7] rounded-lg group-hover:bg-[#E2E8F0] transition-colors mb-3">
                  <Map className="w-6 h-6 text-[#4299E1]" />
                </div>
                <h3 className="text-lg font-semibold text-[#2D3748] mb-1">Team Activity</h3>
                <p className="text-sm text-[#718096]">Live team locations & activity</p>
              </button>
            )}
          </div>
        </div>

        {/* Manager Tools */}
        {(isManager || isAdmin) && (
          <div className="mb-8">
            <h2 className="text-lg font-semibold text-[#2D3748] mb-4">Manager Tools</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {/* Lead Management */}
              <button
                onClick={() => router.push('/lead-management')}
                className="bg-white rounded-lg shadow-sm p-6 hover:shadow-md transition-shadow text-left group"
              >
                <div className="p-3 bg-[#FFF5E6] rounded-lg group-hover:bg-[#FFE4C4] transition-colors mb-3">
                  <Layers className="w-6 h-6 text-[#FF8C00]" />
                </div>
                <h3 className="text-lg font-semibold text-[#2D3748] mb-1">Lead Management</h3>
                <p className="text-sm text-[#718096]">Bulk unclaim leads by user or area</p>
              </button>

              {/* Territory Assignment */}
              <button
                onClick={() => router.push('/territories')}
                className="bg-white rounded-lg shadow-sm p-6 hover:shadow-md transition-shadow text-left group"
              >
                <div className="p-3 bg-[#F0FFF4] rounded-lg group-hover:bg-[#C6F6D5] transition-colors mb-3">
                  <Users className="w-6 h-6 text-[#48BB78]" />
                </div>
                <h3 className="text-lg font-semibold text-[#2D3748] mb-1">Territories</h3>
                <p className="text-sm text-[#718096]">Manage territory assignments</p>
              </button>

            </div>
          </div>
        )}

        {/* Admin Tools */}
        {isAdmin && (
          <div className="mb-8">
            <h2 className="text-lg font-semibold text-[#2D3748] mb-4">Admin Tools</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {/* Admin Dashboard */}
              <button
                onClick={() => router.push('/admin')}
                className="bg-white rounded-lg shadow-sm p-6 hover:shadow-md transition-shadow text-left group"
              >
                <div className="p-3 bg-[#FFF5F5] rounded-lg group-hover:bg-[#FED7D7] transition-colors mb-3">
                  <ShieldCheck className="w-6 h-6 text-[#E53E3E]" />
                </div>
                <h3 className="text-lg font-semibold text-[#2D3748] mb-1">Admin Dashboard</h3>
                <p className="text-sm text-[#718096]">Users, roles, settings, and more</p>
              </button>

              {/* System Settings */}
              <button
                onClick={() => router.push('/admin/settings')}
                className="bg-white rounded-lg shadow-sm p-6 hover:shadow-md transition-shadow text-left group"
              >
                <div className="p-3 bg-[#EDF2F7] rounded-lg group-hover:bg-[#E2E8F0] transition-colors mb-3">
                  <Settings className="w-6 h-6 text-[#718096]" />
                </div>
                <h3 className="text-lg font-semibold text-[#2D3748] mb-1">System Settings</h3>
                <p className="text-sm text-[#718096]">Configure app-wide settings</p>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
