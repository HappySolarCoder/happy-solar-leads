'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { 
  Menu, X, Shield, Map, Users, Filter, LogOut, ChevronRight, BarChart3, Calendar, Layers, KeyRound, ExternalLink
} from 'lucide-react';
import { User, canManageUsers, canAssignLeads, canSeeAllLeads } from '@/app/types';
import { HOT_FILTER_BADGE, type HotPinFilter } from '@/app/hotLeads/filter';
import { HotLeadFilterSection } from '@/app/hotLeads/HotLeadFilterSection';
import { getDispositionsAsync } from '@/app/utils/dispositions';
import { signOut } from 'firebase/auth';
import { auth } from '@/app/utils/firebase';
import { BLOOM_URL } from '@/app/utils/bloom';

interface AppMenuProps {
  currentUser: User | null;
  onAssignClick: () => void;
  setterFilter: string;
  onFilterChange: (value: string) => void;
  solarFilter: string[];
  onSolarFilterChange: (value: string[]) => void;
  dispositionFilter: string;
  onDispositionFilterChange: (value: string) => void;
  users: any[];
  goodLeads: any[];
  showHotFilter?: boolean;
  hotFilter?: HotPinFilter;
  onHotFilterChange?: (value: HotPinFilter) => void;
}

export default function AppMenu({
  currentUser,
  onAssignClick,
  setterFilter,
  onFilterChange,
  solarFilter,
  onSolarFilterChange,
  dispositionFilter,
  onDispositionFilterChange,
  users,
  goodLeads,
  showHotFilter = false,
  hotFilter = 'all',
  onHotFilterChange,
}: AppMenuProps) {
  const router = useRouter();
  const [isOpen, setIsOpen] = useState(false);
  const [dispositions, setDispositions] = useState<any[]>([]);
  
  // Load dispositions
  useEffect(() => {
    getDispositionsAsync().then(setDispositions);
  }, []);

  if (!currentUser) return null;

  const menuItems = [
    // Everyone - Go Backs
    {
      icon: Calendar,
      label: 'Go Backs',
      description: 'Scheduled revisits',
      onClick: () => {
        router.push('/go-backs');
        setIsOpen(false);
      },
      color: 'from-blue-500 to-blue-600',
      iconColor: 'text-blue-600',
      bgColor: 'bg-blue-50',
    },
    
    // Everyone - Team Activity
    {
      icon: Map,
      label: 'Team Activity',
      description: 'Live team locations & activity',
      onClick: () => {
        router.push('/activity-map');
        setIsOpen(false);
      },
      color: 'from-green-500 to-green-600',
      iconColor: 'text-green-600',
      bgColor: 'bg-green-50',
    },
    
    // Manager/Admin - Lead Management
    ...(canAssignLeads(currentUser.role) ? [{
      icon: Layers,
      label: 'Lead Management',
      description: 'Assign & manage territories',
      onClick: () => {
        router.push('/lead-management');
        setIsOpen(false);
      },
      color: 'from-purple-500 to-purple-600',
      iconColor: 'text-purple-600',
      bgColor: 'bg-purple-50',
    }] : []),
    
    // Manager/Admin - Team Stats
    ...(canSeeAllLeads(currentUser.role) ? [{
      icon: BarChart3,
      label: 'Team Stats',
      description: 'Performance & leaderboards',
      onClick: () => {
        router.push('/setter-stats');
        setIsOpen(false);
      },
      color: 'from-orange-500 to-orange-600',
      iconColor: 'text-orange-600',
      bgColor: 'bg-orange-50',
    }] : []),
    
    // Admin features
    ...(canManageUsers(currentUser.role) ? [{
      icon: Shield,
      label: 'Admin Panel',
      description: 'User management & settings',
      onClick: () => {
        router.push('/admin');
        setIsOpen(false);
      },
      color: 'from-red-500 to-red-600',
      iconColor: 'text-red-600',
      bgColor: 'bg-red-50',
    }] : []),
  ];

  return (
    <>
      {/* Hamburger Button - Flat Design */}
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        aria-label={showHotFilter && hotFilter !== 'all' ? `Menu, Filters, ${HOT_FILTER_BADGE}` : 'Menu'}
        className="relative flex items-center justify-center w-10 h-10 bg-[#F7FAFC] hover:bg-[#FF5F5A] border border-[#E2E8F0] rounded-lg transition-all duration-150"
      >
        <Menu className="w-5 h-5 text-[#718096] hover:text-white transition-colors" />
        {showHotFilter && hotFilter !== 'all' ? (
          <span className="absolute -top-1 -right-1 rounded-full bg-[#E8590C] px-1 text-[10px] font-semibold leading-4 text-white">{HOT_FILTER_BADGE}</span>
        ) : null}
      </button>

      {/* Backdrop */}
      {isOpen && (
        <div 
          className="fixed inset-0 bg-black/40 z-50 transition-opacity duration-300 animate-fade-in"
          onClick={() => setIsOpen(false)}
        />
      )}

      {/* Slide-out Menu - Clean White */}
      <div 
        className={`fixed top-0 right-0 bottom-0 w-full sm:w-96 max-w-[400px] bg-white border-l border-[#E2E8F0] z-50 transform transition-transform duration-300 ease-out ${
          isOpen ? 'translate-x-0' : 'translate-x-full'
        }`}
        style={{
          boxShadow: isOpen ? '-4px 0 12px rgba(0, 0, 0, 0.08)' : 'none',
        }}
      >
        {/* Header */}
        <div className="sticky top-0 bg-white border-b border-[#E2E8F0] p-6">
          <div className="flex items-center justify-between mb-6">
            <h2 className="text-2xl font-bold text-[#2D3748]">Menu</h2>
            <button aria-label="Close"
              type="button"
              onClick={() => setIsOpen(false)}
              className="p-2 hover:bg-[#F7FAFC] rounded-lg transition-colors"
            >
              <X className="w-5 h-5 text-[#718096]" />
            </button>
          </div>
          
          {/* User Info */}
          <div className="bg-[#F7FAFC] rounded-lg p-4 border border-[#E2E8F0]">
            <div className="flex items-center gap-3">
              <div
                className="w-12 h-12 rounded-lg flex items-center justify-center text-white font-bold text-lg"
                style={{ backgroundColor: currentUser.color }}
              >
                {currentUser.name.charAt(0).toUpperCase()}
              </div>
              <div className="flex-1 min-w-0">
                <div className="font-semibold text-[#2D3748] truncate">{currentUser.name}</div>
                <div className="text-sm text-[#718096] capitalize">{currentUser.role}</div>
              </div>
            </div>
          </div>

          {/* Open Bloom: everyone, pinned in the header so it never needs a scroll.
              A real link in a new tab keeps Raydar open, also as an installed web app. */}
          <a
            href={BLOOM_URL}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => setIsOpen(false)}
            className="mt-3 flex min-h-[48px] w-full items-center justify-center gap-2 rounded-lg border border-[#E2E8F0] bg-white px-4 py-3 font-semibold text-[#2D3748] no-underline hover:bg-[#F7FAFC]"
          >
            <ExternalLink className="h-5 w-5 text-[#FF5F5A]" />
            Open Bloom
          </a>
        </div>

        {/* Menu Items */}
        <div className="overflow-y-auto h-full pb-32">
          {/* Filter Section */}
          <div className="p-6 border-b border-[#E2E8F0] space-y-4">
            {/* Setter Filter - Managers/Admins only */}
            {canSeeAllLeads(currentUser.role) && (
              <div>
                <div className="flex items-center gap-2 mb-3">
                  <Filter className="w-4 h-4 text-[#718096]" />
                  <label className="text-sm font-semibold text-[#2D3748]">
                    Filter by Setter
                  </label>
                </div>
                <select
                  value={setterFilter}
                  onChange={(e) => {
                    onFilterChange(e.target.value);
                  }}
                  className="w-full px-4 py-3 bg-white border border-[#E2E8F0] rounded-lg font-medium text-[#2D3748] focus:outline-none focus:border-[#FF5F5A] focus:ring-3 focus:ring-[#FF5F5A]/10 transition-all"
                >
                  <option value="all">All Setters</option>
                  {users.map(user => (
                    <option key={user.id} value={user.id}>
                      {user.name} ({goodLeads.filter(l => l.claimedBy === user.id).length})
                    </option>
                  ))}
                </select>
              </div>
            )}
            
            {/* Solar Score Filter - Everyone - Multi-select */}
            <div>
              <div className="flex items-center gap-2 mb-3">
                <span className="text-base">☀️</span>
                <label className="text-sm font-semibold text-[#2D3748]">
                  Filter by Solar Score
                </label>
              </div>
              <div className="space-y-2">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={solarFilter.length === 0}
                    onChange={(e) => {
                      if (e.target.checked) {
                        onSolarFilterChange([]); // Empty = all
                      }
                    }}
                    className="w-4 h-4 rounded border-gray-300 text-[#FF5F5A] focus:ring-[#FF5F5A]"
                  />
                  <span className="text-sm text-[#2D3748]">All Solar Scores</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={solarFilter.includes('solid')}
                    onChange={(e) => {
                      if (e.target.checked) {
                        onSolarFilterChange([...solarFilter, 'solid']);
                      } else {
                        onSolarFilterChange(solarFilter.filter(f => f !== 'solid'));
                      }
                    }}
                    className="w-4 h-4 rounded border-gray-300 text-[#FF5F5A] focus:ring-[#FF5F5A]"
                  />
                  <span className="text-sm text-[#2D3748]">⭐ Solid (60-74)</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={solarFilter.includes('good')}
                    onChange={(e) => {
                      if (e.target.checked) {
                        onSolarFilterChange([...solarFilter, 'good']);
                      } else {
                        onSolarFilterChange(solarFilter.filter(f => f !== 'good'));
                      }
                    }}
                    className="w-4 h-4 rounded border-gray-300 text-[#FF5F5A] focus:ring-[#FF5F5A]"
                  />
                  <span className="text-sm text-[#2D3748]">⭐⭐ Good (75-84)</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={solarFilter.includes('great')}
                    onChange={(e) => {
                      if (e.target.checked) {
                        onSolarFilterChange([...solarFilter, 'great']);
                      } else {
                        onSolarFilterChange(solarFilter.filter(f => f !== 'great'));
                      }
                    }}
                    className="w-4 h-4 rounded border-gray-300 text-[#FF5F5A] focus:ring-[#FF5F5A]"
                  />
                  <span className="text-sm text-[#2D3748]">⭐⭐⭐ Great (85+)</span>
                </label>
              </div>
            </div>
            
            {/* Disposition Filter - Everyone */}
            <div>
              <div className="flex items-center gap-2 mb-3">
                <span className="text-base">📋</span>
                <label className="text-sm font-semibold text-[#2D3748]">
                  Filter by Disposition
                </label>
              </div>
              <select
                value={dispositionFilter}
                onChange={(e) => {
                  onDispositionFilterChange(e.target.value);
                  setIsOpen(false);
                }}
                className="w-full px-4 py-3 bg-white border border-[#E2E8F0] rounded-lg font-medium text-[#2D3748] focus:outline-none focus:border-[#FF5F5A] focus:ring-3 focus:ring-[#FF5F5A]/10 transition-all"
              >
                <option value="all">All Dispositions</option>
                {dispositions.map(dispo => (
                  <option key={dispo.id} value={dispo.id}>
                    {dispo.emoji} {dispo.name}
                  </option>
                ))}
              </select>
            </div>

            {showHotFilter && onHotFilterChange ? (
              <HotLeadFilterSection value={hotFilter} onChange={onHotFilterChange} />
            ) : null}
          </div>

          {/* Navigation Items */}
          <div className="p-4 space-y-2">
            {menuItems.map((item, index) => (
              <button
                key={index}
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  item.onClick();
                }}
                className="w-full flex items-center gap-3 p-4 hover:bg-[#F7FAFC] border border-transparent hover:border-[#E2E8F0] rounded-lg transition-all duration-150"
              >
                <div className={`p-2.5 ${item.bgColor} rounded-lg`}>
                  <item.icon className={`w-5 h-5 ${item.iconColor}`} />
                </div>
                <div className="flex-1 text-left min-w-0">
                  <div className="font-semibold text-[#2D3748] truncate">{item.label}</div>
                  <div className="text-xs text-[#718096] truncate">{item.description}</div>
                </div>
                <ChevronRight className="w-4 h-4 text-[#E2E8F0] group-hover:text-[#FF5F5A] flex-shrink-0" />
              </button>
            ))}
          </div>

          {/* Account */}
          <div className="p-4 border-t border-[#E2E8F0] space-y-2">
            <button
              type="button"
              onClick={() => {
                router.push('/change-password');
                setIsOpen(false);
              }}
              className="w-full flex items-center gap-3 p-4 hover:bg-[#F7FAFC] border border-transparent hover:border-[#E2E8F0] rounded-lg transition-all duration-150"
            >
              <div className="p-2.5 bg-[#F7FAFC] rounded-lg">
                <KeyRound className="w-5 h-5 text-[#718096]" />
              </div>
              <div className="flex-1 text-left min-w-0">
                <div className="font-semibold text-[#2D3748] truncate">Change password</div>
                <div className="text-xs text-[#718096] truncate">Update your sign-in password</div>
              </div>
              <ChevronRight className="w-4 h-4 text-[#E2E8F0] flex-shrink-0" />
            </button>
            <button
              type="button"
              onClick={async () => {
                try {
                  if (auth) {
                    await signOut(auth);
                  }
                  router.push('/login');
                  setIsOpen(false);
                } catch (error) {
                  console.error('Logout error:', error);
                  alert('Failed to logout. Please try again.');
                }
              }}
              className="w-full flex items-center gap-3 p-4 hover:bg-[#FED7D7] rounded-lg transition-colors group"
            >
              <div className="p-2.5 bg-[#FED7D7] group-hover:bg-[#FC8181] rounded-lg transition-colors">
                <LogOut className="w-5 h-5 text-[#E53E3E] group-hover:text-white transition-colors" />
              </div>
              <div className="flex-1 text-left">
                <div className="font-semibold text-[#2D3748] group-hover:text-[#E53E3E] transition-colors">Logout</div>
                <div className="text-xs text-[#718096]">Sign out of your account</div>
              </div>
              <ChevronRight className="w-4 h-4 text-[#E2E8F0] group-hover:text-[#E53E3E] flex-shrink-0 transition-colors" />
            </button>
          </div>
        </div>
      </div>

    </>
  );
}
