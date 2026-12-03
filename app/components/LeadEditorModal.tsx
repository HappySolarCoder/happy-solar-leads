'use client';

import { useState, useEffect } from 'react';
import { X, Phone, Save, Send } from 'lucide-react';
import { deleteField } from 'firebase/firestore';
import { Lead } from '@/app/types';
import { buildLeadEditorPatch } from '@/app/utils/leadEditorPatch';
import { useSlowSaveAlert } from '@/app/utils/useSlowSaveAlert';
import { updateLeadAsync, invalidateLeadsCache } from '@/app/utils/storage';
import { getAdminSettingsAsync } from '@/app/utils/adminSettings';
import { getCurrentAuthUser } from '@/app/utils/auth';
import { postDiscordNotification, readNotificationError } from '@/app/utils/notificationsClient';
import { isDemoOrTestAccount, schedulingManagerCallState } from '@/app/utils/schedulingManagerTel';
import SchedulingManagerCallPrompt, {
  shouldOpenSchedulingCallPrompt,
} from '@/app/components/SchedulingManagerCallPrompt';

interface LeadEditorModalProps {
  lead: Lead;
  onClose: () => void;
  onSave: () => void;
}

export default function LeadEditorModal({ lead, onClose, onSave }: LeadEditorModalProps) {
  const [formData, setFormData] = useState({
    name: lead.name,
    address: lead.address,
    city: lead.city,
    state: lead.state,
    zip: lead.zip,
    phone: lead.phone || '',
    email: lead.email || '',
    estimatedBill: lead.estimatedBill ?? '',
    notes: lead.notes || '',
  });
  const [isSaving, setIsSaving] = useState(false);
  const slowSave = useSlowSaveAlert();
  const [isSending, setIsSending] = useState(false);
  const [infoSent, setInfoSent] = useState(false);
  const [showCallPrompt, setShowCallPrompt] = useState(false);
  // Cached before the call tap. Reading this during the click must not await.
  // Empty until settings load — never fall back to a hard-coded number.
  const [schedulingManagerPhone, setSchedulingManagerPhone] = useState('');
  const [isDemoAccount, setIsDemoAccount] = useState(false);
  const [callInfoReady, setCallInfoReady] = useState(false);

  // Load the signed-in account flags and (for real accounts) the scheduling-manager phone.
  // Demo/TEST accounts cannot read adminSettings under the live rules; they get a deliberate demo note.
  useEffect(() => {
    let cancelled = false;

    async function loadCallInfo() {
      const user = await getCurrentAuthUser();
      if (cancelled) return;
      const demo = isDemoOrTestAccount(user);
      setIsDemoAccount(demo);
      if (!demo) {
        const settings = await getAdminSettingsAsync();
        const phone = settings?.schedulingManagerPhone?.trim();
        if (!cancelled && phone) setSchedulingManagerPhone(phone);
      }
      if (!cancelled) setCallInfoReady(true);
    }

    loadCallInfo();

    return () => {
      cancelled = true;
    };
  }, []);

  const handleSave = async () => {
    // Ignore a second click while the 15s timer from this attempt is running.
    if (!slowSave.arm()) return;
    setIsSaving(true);

    try {
      // Partial update of only the contact fields that changed. A full-doc
      // setDoc rewrites every key and is denied for a manager on a lead they
      // do not own. 14.17 still submits all nine fields; rules use
      // affectedKeys(), which ignores values that did not change.
      const patch: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(buildLeadEditorPatch(lead, formData))) {
        patch[key] = value === null ? deleteField() : value;
      }
      if (Object.keys(patch).length === 0) {
        onSave();
        return;
      }

      await updateLeadAsync(lead.id, patch as Partial<Lead>);
      invalidateLeadsCache();
      onSave();
    } catch (error: unknown) {
      const code = error && typeof error === 'object' && 'code' in error
        ? String((error as { code?: unknown }).code || '')
        : '';
      const message = error instanceof Error ? error.message : 'The lead was not updated.';
      slowSave.fail(`Could not save these changes.\n\n${code ? `${code}: ${message}` : message}`);
    } finally {
      slowSave.finish();
      setIsSaving(false);
    }
  };

  const handleSendInfo = async () => {
    setIsSending(true);

    try {
      // 0. Validate required fields before doing anything
      const missing: string[] = [];
      const isBlank = (v: unknown) => !String(v ?? '').trim();

      if (isBlank(formData.name)) missing.push('Name');
      if (isBlank(formData.address)) missing.push('Street Address');
      if (isBlank(formData.city)) missing.push('City');
      if (isBlank(formData.state)) missing.push('State');
      if (isBlank(formData.zip)) missing.push('Zip');
      // Strongly recommended: phone is required for scheduling manager to call
      if (isBlank(formData.phone)) missing.push('Phone');

      if (missing.length > 0) {
        alert(`Missing required fields:\n\n- ${missing.join('\n- ')}\n\nPlease fill these out before sending to the Scheduling Manager.`);
        return;
      }

      // Basic format sanity checks (non-blocking beyond alerts)
      const zipClean = String(formData.zip).trim();
      if (!/^\d{5}(-\d{4})?$/.test(zipClean)) {
        alert('Zip code looks invalid. Please enter a 5-digit ZIP (or ZIP+4) before sending.');
        return;
      }

      const payload: Record<string, unknown> = {
        kind: 'scheduling',
        name: formData.name,
        address: formData.address,
        city: formData.city,
        state: formData.state,
        zip: formData.zip,
        phone: formData.phone,
      };
      const email = formData.email.trim();
      const bill = String(formData.estimatedBill ?? '').trim();
      const notes = formData.notes.trim();
      if (email) payload.email = email;
      if (bill) payload.estimatedBill = bill;
      if (notes) payload.notes = notes;
      if (typeof lead.solarScore === 'number') payload.solarScore = lead.solarScore;
      if (typeof lead.solarSunshineHours === 'number') payload.solarSunshineHours = lead.solarSunshineHours;
      if (typeof lead.solarMaxPanels === 'number') payload.solarMaxPanels = lead.solarMaxPanels;
      if (typeof lead.hasSouthFacingRoof === 'boolean') payload.hasSouthFacingRoof = lead.hasSouthFacingRoof;

      const response = await postDiscordNotification(payload);

      const result = response.ok ? 'ok' : 'error';
      if (shouldOpenSchedulingCallPrompt(result)) {
        setInfoSent(true);
        setShowCallPrompt(true);
      } else {
        alert(await readNotificationError(response));
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      alert(`Error sending notification: ${message}`);
    } finally {
      setIsSending(false);
    }
  };

  const schedulingCall = schedulingManagerCallState({ ready: callInfoReady, isDemo: isDemoAccount, phone: schedulingManagerPhone });

  return (
    <>
      {/* Backdrop */}
      <div 
        className="fixed inset-0 bg-black/50 z-[120]"
        onClick={onClose}
      />

      {/* Modal */}
      <div className="fixed inset-0 z-[121] flex items-center justify-center p-4 pointer-events-none">
        <div 
          className="bg-white rounded-2xl shadow-2xl w-full max-w-lg max-h-[90vh] overflow-y-auto pointer-events-auto"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header */}
          <div className="sticky top-0 bg-white border-b border-[#E2E8F0] px-6 py-4 flex items-center justify-between">
            <div>
              <h2 className="text-xl font-bold text-[#2D3748]">Scheduling Manager</h2>
              <p className="text-sm text-[#718096]">Edit lead info & call scheduler</p>
            </div>
            <button
              onClick={onClose}
              className="p-2 hover:bg-[#F7FAFC] rounded-lg transition-colors"
            >
              <X className="w-5 h-5 text-[#718096]" />
            </button>
          </div>

          {/* Form */}
          <div className="p-6 space-y-4">
            {/* Name */}
            <div>
              <label className="block text-sm font-semibold text-[#2D3748] mb-2">
                Name *
              </label>
              <input
                type="text"
                value={formData.name}
                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                className="w-full px-4 py-3 border border-[#E2E8F0] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#FF5F5A]"
                maxLength={200}
                required
              />
            </div>

            {/* Address */}
            <div>
              <label className="block text-sm font-semibold text-[#2D3748] mb-2">
                Street Address *
              </label>
              <input
                type="text"
                value={formData.address}
                onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                className="w-full px-4 py-3 border border-[#E2E8F0] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#FF5F5A]"
                maxLength={300}
                required
              />
            </div>

            {/* City, State, Zip */}
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-semibold text-[#2D3748] mb-2">
                  City *
                </label>
                <input
                  type="text"
                  value={formData.city}
                  onChange={(e) => setFormData({ ...formData, city: e.target.value })}
                  className="w-full px-4 py-3 border border-[#E2E8F0] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#FF5F5A]"
                  maxLength={100}
                  required
                />
              </div>
              <div>
                <label className="block text-sm font-semibold text-[#2D3748] mb-2">
                  State *
                </label>
                <input
                  type="text"
                  value={formData.state}
                  onChange={(e) => setFormData({ ...formData, state: e.target.value })}
                  className="w-full px-4 py-3 border border-[#E2E8F0] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#FF5F5A]"
                  maxLength={2}
                  required
                />
              </div>
            </div>

            <div>
              <label className="block text-sm font-semibold text-[#2D3748] mb-2">
                ZIP Code *
              </label>
              <input
                type="text"
                value={formData.zip}
                onChange={(e) => setFormData({ ...formData, zip: e.target.value })}
                className="w-full px-4 py-3 border border-[#E2E8F0] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#FF5F5A]"
                maxLength={16}
                required
              />
            </div>

            {/* Phone */}
            <div>
              <label className="block text-sm font-semibold text-[#2D3748] mb-2">
                Phone Number
              </label>
              <input
                type="tel"
                value={formData.phone}
                onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                className="w-full px-4 py-3 border border-[#E2E8F0] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#FF5F5A]"
                maxLength={40}
                placeholder="(555) 123-4567"
              />
            </div>

            {/* Email */}
            <div>
              <label className="block text-sm font-semibold text-[#2D3748] mb-2">
                Email
              </label>
              <input
                type="email"
                value={formData.email}
                onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                className="w-full px-4 py-3 border border-[#E2E8F0] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#FF5F5A]"
                maxLength={254}
                placeholder="customer@email.com"
              />
            </div>

            {/* Estimated Bill */}
            <div>
              <label className="block text-sm font-semibold text-[#2D3748] mb-2">
                Estimated Monthly Bill ($)
              </label>
              <input
                type="number"
                value={formData.estimatedBill}
                onChange={(e) => setFormData({ ...formData, estimatedBill: e.target.value })}
                className="w-full px-4 py-3 border border-[#E2E8F0] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#FF5F5A]"
                placeholder="150"
              />
            </div>

            {/* Notes */}
            <div>
              <label className="block text-sm font-semibold text-[#2D3748] mb-2">
                Notes
              </label>
              <textarea
                value={formData.notes}
                onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                className="w-full px-4 py-3 border border-[#E2E8F0] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#FF5F5A]"
                rows={3}
                maxLength={10000}
                placeholder="Any additional notes..."
              />
            </div>

            {/* Solar Info (Read-only) */}
            {lead.solarScore && (
              <div className="p-4 bg-[#F7FAFC] border border-[#E2E8F0] rounded-lg">
                <div className="text-sm font-semibold text-[#2D3748] mb-2">Solar Information</div>
                <div className="text-sm text-[#718096] space-y-1">
                  <div>Solar Score: <span className="font-semibold text-[#FF5F5A]">{lead.solarScore}/100</span></div>
                  {lead.solarSunshineHours && <div>Sun Hours/Year: {Math.round(lead.solarSunshineHours).toLocaleString()}</div>}
                  {lead.hasSouthFacingRoof !== undefined && <div>South-Facing Roof: {lead.hasSouthFacingRoof ? 'Yes ✅' : 'No'}</div>}
                </div>
              </div>
            )}
          </div>

          {/* Footer Actions */}
          <div className="sticky bottom-0 bg-white border-t border-[#E2E8F0] px-6 py-4 space-y-3">
            {slowSave.notice && (
              <p role="alert" className="text-sm text-center text-[#C53030]">{slowSave.notice}</p>
            )}
            {/* Save Button */}
            <button
              onClick={handleSave}
              disabled={isSaving}
              className="w-full px-4 py-3 bg-[#4299E1] hover:bg-[#3182CE] text-white rounded-lg font-semibold transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
            >
              <Save className="w-5 h-5" />
              {isSaving ? 'Saving...' : 'Save Changes'}
            </button>

            {/* Step 1: Send Info */}
            {!infoSent ? (
              <button
                onClick={handleSendInfo}
                disabled={isSending}
                className="w-full px-4 py-3 bg-[#FF5F5A] hover:bg-[#E54E49] text-white rounded-lg font-semibold transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
              >
                <Send className="w-5 h-5" />
                {isSending ? 'Sending...' : 'Send Info to Scheduling Manager'}
              </button>
            ) : (
              <>
                {/* Success Message */}
                <div className="p-3 bg-green-50 border border-green-200 rounded-lg text-center">
                  <div className="text-green-800 font-semibold flex items-center justify-center gap-2">
                    <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 20 20">
                      <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
                    </svg>
                    Info Sent Successfully!
                  </div>
                  <div className="text-sm text-green-600 mt-1">Scheduling manager has been notified</div>
                </div>

                {/* Step 2: Call link remains after the popup is closed, with no fallback number. */}
                {schedulingCall.kind === 'demo' && (
                  <p className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-sm text-amber-900 text-center" role="status" data-testid="scheduling-demo-note">
                    {schedulingCall.message}
                  </p>
                )}
                {schedulingCall.kind === 'call' && (
                  <a
                    href={schedulingCall.href}
                    onClick={() => {
                      setTimeout(() => {
                        onClose();
                      }, 500);
                    }}
                    className="w-full px-4 py-3 bg-[#48BB78] hover:bg-[#38A169] text-white rounded-lg font-semibold no-underline transition-colors flex items-center justify-center gap-2"
                  >
                    <Phone className="w-5 h-5" />
                    Call Scheduling Manager
                  </a>
                )}
                {schedulingCall.kind === 'unset' && (
                  <p className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-sm text-amber-900 text-center" role="status">
                    {schedulingCall.message}
                  </p>
                )}
              </>
            )}
          </div>
        </div>
      </div>
      <SchedulingManagerCallPrompt
        open={showCallPrompt}
        call={schedulingCall}
        onClose={() => setShowCallPrompt(false)}
      />
    </>
  );
}
