'use client';

import { useState, useEffect, useRef } from 'react';
import { sendIntentsFor } from '@/app/utils/schedulingSendIntent';
import { X, Phone, Save, Send } from 'lucide-react';
import { Lead, User } from '@/app/types';
import { NOTES_BLANK_MESSAGE, NOTES_TOO_LONG_MESSAGE, notesEditTooLong, parkedNotesNotice, phoneClockNotice, whitespaceNotesChange, type NotesLengthDraft } from '@/app/field/notesLimits';
import { DIRECT_MOBILE_WRITES } from '@/app/field/directWrites';
import { contactNotSavedMessage, contactSaveFields, editorSavePatch, officeLeadSave, skippedContactFields } from './contactPatch';
import { isDeviceOnline } from '@/app/utils/connectivity';
import { CONTACT_OWNER_ONLY_MESSAGE,
  CONTACT_NOT_SENT_MESSAGE,
  CONTACT_STILL_SAVING_MESSAGE,
  contactSaveDeniedError,
  finishSendInfo,
  patchWithoutLockedContact,
  sendInfoMayWriteContact,
} from '@/app/field/sendInfoGate';
import { saveLeadAsync, getCurrentUserAsync, invalidateLeadsCache } from '@/app/utils/storage';
import { leadNeedsClaimBeforeContact, submitUnreadPinScheduling } from '@/app/field/unreadPinScheduling';
import { getAdminSettingsAsync } from '@/app/utils/adminSettings';
import { cachedTerritoryIds } from '@/app/hooks/useTeamAreasOverlay';
import { auth } from '@/app/utils/firebase';
import {
  DEMO_SCHEDULING_MANAGER_NOTE,
  SCHEDULING_MANAGER_NO_NUMBER_NOTE,
  isDemoOrTestAccount,
  schedulingManagerTelHref,
} from '@/app/utils/schedulingManagerTel';
import SchedulingManagerCallPrompt, {
  shouldOpenSchedulingCallPrompt,
} from '@/app/components/SchedulingManagerCallPrompt';
import {
  AMBIGUOUS_SEND_MESSAGE,
  SIGN_IN_AGAIN_MESSAGE,
  buildSchedulingPayload,
  schedulingBlockedFor,
  sendSchedulingNotification,
} from '@/app/utils/schedulingNotification';

const SAVED_MESSAGE = 'Your changes are saved.';
const SAVED_NOT_SENT_MESSAGE = 'Your changes are saved, but the info was not sent.';
const PENDING_FIELD_WORK_MESSAGE =
  'Nothing was sent. This pin has pending field changes. Sync or review them in Field tools first, so the message never carries edits that were not saved.';

interface LeadEditorModalProps {
  signedInRep?: User | null;
  beforeSend?: () => Promise<void>;
  saveLeadPatch?: (patch: Partial<Lead>) => Promise<void>;
  mobileMode?: boolean;
  pendingFieldWork?: boolean;
  /** Test seam: the function that posts to the scheduling route. Production always uses sendSchedulingNotification. */
  sendScheduling?: typeof sendSchedulingNotification;
  /** Preview only. Opens the form on the sent success state. */
  initialInfoSent?: boolean;
  fieldContext?: string;
  onInfoSent?: () => Promise<void>;
  lead: Lead;
  pendingDrafts?: NotesLengthDraft[];
  onClose: () => void;
  onSave: () => void;
}

export default function LeadEditorModal({ lead, onClose, onSave, beforeSend, signedInRep, fieldContext, onInfoSent, mobileMode = false, pendingFieldWork = false, saveLeadPatch, pendingDrafts, sendScheduling = sendSchedulingNotification, initialInfoSent = false }: LeadEditorModalProps) {
  const [formData, setFormData] = useState({
    name: lead.name,
    address: lead.address,
    city: lead.city,
    state: lead.state,
    zip: lead.zip,
    phone: lead.phone || '',
    email: lead.email || '',
    estimatedBill: lead.estimatedBill || '',
    notes: lead.notes || '',
  });
  const [isSaving, setIsSaving] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [infoSent, setInfoSent] = useState(initialInfoSent);
  const [showCallPrompt, setShowCallPrompt] = useState(false);
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [sendNotice, setSendNotice] = useState<string | null>(null);
  const [notesNotice, setNotesNotice] = useState<string | null>(null);
  const [accountBlocked, setAccountBlocked] = useState(false);
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const [now, setNow] = useState(0);
  const sendingRef = useRef(false);
  const sendIntents = useRef(sendIntentsFor(signedInRep?.id || auth?.currentUser?.uid || '', lead.id));
  // Cached before the call tap. Reading this during the click must not await.
  // null while loading; '' when unset or denied. No fallback number: unset hides the Call button.
  const [schedulingManagerPhone, setSchedulingManagerPhone] = useState<string | null>(null);
  // The form as last saved by Send Info. A retry of an unchanged form does not save again.
  const savedFormRef = useRef<string | null>(null);
  const accountId = signedInRep?.id || auth?.currentUser?.uid || '';
  const blockedForAccount = accountBlocked || schedulingBlockedFor(accountId);

  // Load current user and scheduling-manager phone when the modal mounts.
  useEffect(() => {
    let cancelled = false;

    async function loadUser() {
      const user = signedInRep || await getCurrentUserAsync();
      if (!cancelled) setCurrentUser(user);
    }

    async function loadSchedulingManagerPhone() {
      try {
        const settings = await getAdminSettingsAsync();
        if (!cancelled) setSchedulingManagerPhone(settings?.schedulingManagerPhone?.trim() || '');
      } catch {
        // Denied or offline: no number is known, so the Call button stays hidden. Do not disable Send.
        if (!cancelled) setSchedulingManagerPhone('');
      }
    }

    loadUser();
    loadSchedulingManagerPhone();

    return () => {
      cancelled = true;
    };
  }, [signedInRep]);

  useEffect(() => {
    if (cooldownUntil <= 0) return;
    const id = window.setInterval(() => {
      const next = Date.now();
      setNow(next);
      if (next >= cooldownUntil) window.clearInterval(id);
    }, 1000);
    return () => window.clearInterval(id);
  }, [cooldownUntil]);

  const notesTooLong = notesEditTooLong({
    currentNotes: lead.notes || '',
    notes: formData.notes,
    leadId: lead.id,
    baseNotes: lead.notes || '',
    parkedNotes: pendingDrafts,
  });
  const parkedNotesMessage = parkedNotesNotice(pendingDrafts, lead.id);
  const clockNotice = phoneClockNotice(pendingDrafts, lead.id);

  // A map summary can be missing the full notes. Contact fields on that row are
  // complete; notes are not, so a save must not replace the stored notes.
  const mapSummary = Boolean((lead as Lead & { mobileSummary?: boolean }).mobileSummary);
  const summaryNotesHeld = (form: { notes: string }) => mapSummary && (form.notes || '') !== (lead.notes || '');
  const withoutSummaryNotes = <T extends { notes: string }>(form: T): T => (
    summaryNotesHeld(form) ? { ...form, notes: lead.notes || '' } : form
  );
  const SUMMARY_NOTES_NOTE = 'These notes are only the short map copy, so they were not saved. The rest of this form still saves and sends.';

  const mayWriteContact = (form: typeof formData, actor: User | null) => {
    if (!actor) return false;
    return sendInfoMayWriteContact(DIRECT_MOBILE_WRITES, lead, actor.id, actor.role, {
      patch: editorSavePatch(lead, form, false) ?? undefined,
      territoryIds: cachedTerritoryIds(actor.id),
    });
  };

  const persistEditor = async (
    notesBlocked: boolean,
    actor: User | null = signedInRep || currentUser,
  ): Promise<{ contactSkipped: boolean }> => {
    const form = withoutSummaryNotes(notesBlocked ? { ...formData, notes: lead.notes || '' } : formData);
    if (summaryNotesHeld(formData)) setNotesNotice(SUMMARY_NOTES_NOTE);
    const mayWrite = mayWriteContact(form, actor);
    if (saveLeadPatch) {
      if (DIRECT_MOBILE_WRITES) {
        const gated = patchWithoutLockedContact(mayWrite, editorSavePatch(lead, form, false));
        if (gated.patch) await saveLeadPatch(gated.patch);
        return { contactSkipped: gated.contactSkipped };
      }
      await saveLeadPatch(contactSaveFields(lead, form));
      return { contactSkipped: false };
    }
    if (mobileMode) {
      const { updateLeadAsync } = await import('@/app/utils/storage');
      if (!mayWrite) {
        const gated = patchWithoutLockedContact(false, editorSavePatch(lead, form, false));
        if (gated.patch) await updateLeadAsync(lead.id, gated.patch);
        return { contactSkipped: gated.contactSkipped };
      }
      await updateLeadAsync(lead.id, contactSaveFields(lead, form));
      return { contactSkipped: false };
    }
    await saveLeadAsync(officeLeadSave(lead, form));
    return { contactSkipped: false };
  };

  const handleSave = async () => {
    if (mobileMode && pendingFieldWork) { alert('Sync or review this pin’s pending changes in Field tools before editing contact details or sending to the Scheduling Manager.'); return; }
    if (whitespaceNotesChange(lead.notes || '', formData.notes)) {
      setNotesNotice(NOTES_BLANK_MESSAGE);
      setIsSaving(true);
      try {
        const saved = await persistEditor(true);
        invalidateLeadsCache();
        if (saved.contactSkipped) alert(CONTACT_OWNER_ONLY_MESSAGE);
      } catch (error) {
        alert(`Changes could not be saved. ${(error as Error).message}`);
      } finally {
        setIsSaving(false);
      }
      return;
    }
    setNotesNotice(null);
    setIsSaving(true);

    try {
      const saved = await persistEditor(notesTooLong);
      invalidateLeadsCache();
      if (saved.contactSkipped) {
        alert(CONTACT_OWNER_ONLY_MESSAGE);
        return;
      }
      if (!notesTooLong) onSave();
    } catch (error) {
      if ((error as Error).message === NOTES_TOO_LONG_MESSAGE) return;
      alert(`Changes could not be saved. ${(error as Error).message}`);
    } finally {
      setIsSaving(false);
    }
  };

  const handleSendInfo = async () => {
    if (sendingRef.current || isSending) return;
    const uid = signedInRep?.id || auth?.currentUser?.uid || '';
    if (blockedForAccount || schedulingBlockedFor(uid)) return;
    if (cooldownUntil > Date.now()) return;
    sendingRef.current = true;
    setIsSending(true);
    setSendNotice(null);

    try {
      // Send never carries edits that were not saved. With pending field work the pin cannot be edited (Save Changes is
      // blocked the same way), so Send waits for that work to sync or be reviewed instead of posting unsaved edits.
      if (mobileMode && pendingFieldWork) {
        setSendNotice(PENDING_FIELD_WORK_MESSAGE);
        return;
      }
      // An unclaimed summary is claimed and saved before the post. Notes on that
      // short map copy are not part of the payload, so the key matches what is sent.
      const claimFirst = Boolean(uid) && leadNeedsClaimBeforeContact(lead, uid);
      const formForSend = claimFirst ? withoutSummaryNotes(formData) : formData;
      if (claimFirst && summaryNotesHeld(formData)) setNotesNotice(SUMMARY_NOTES_NOTE);
      const built = buildSchedulingPayload(formForSend, lead, fieldContext);
      if (!built.ok) {
        alert(built.message);
        return;
      }
      // Minted at tap time, before any await (user lookup, save, token). Same key for every retry of this send.
      // Keyed by the signed-in account and this pin so a restart after an ambiguous send still reuses it.
      sendIntents.current = sendIntentsFor(uid, lead.id);
      const idempotencyKey = sendIntents.current.begin(built.payload);

      let user = signedInRep || currentUser;
      if (!user) {
        try {
          user = await getCurrentUserAsync();
        } catch {
          setSendNotice(SIGN_IN_AGAIN_MESSAGE);
          return;
        }
      }
      if (!user || (mobileMode && auth?.currentUser?.uid !== user.id)) {
        setSendNotice(SIGN_IN_AGAIN_MESSAGE);
        return;
      }

      // Unclaimed solar-data and home-data pins cannot be read or contact-edited
      // until this rep claims them. Claim, then save, then send once.
      if (leadNeedsClaimBeforeContact(lead, user.id)) {
        const actedAt = new Date();
        const result = await submitUnreadPinScheduling({
          lead,
          form: formForSend,
          actor: user,
          at: actedAt,
          fieldContext,
          post: async (payload) => {
            const outcome = await sendScheduling(payload, {
              accountId: uid,
              idempotencyKey,
              getToken: async (forceRefresh) => {
                const current = auth?.currentUser;
                if (!current) throw new Error('signed-out');
                return current.getIdToken(forceRefresh);
              },
            });
            if (outcome.status === 'sent') return { status: 'sent' };
            if (outcome.status === 'ambiguous') return { status: 'ambiguous', message: outcome.message };
            if (outcome.status === 'blocked') {
              setAccountBlocked(true);
              return { status: 'error', message: outcome.message };
            }
            if (outcome.status === 'invalid') return { status: 'error', message: outcome.message };
            if (outcome.status === 'rateLimited') {
              const until = Date.now() + outcome.retryAfterSec * 1000;
              setCooldownUntil(until);
              setNow(Date.now());
              return { status: 'retryable', message: outcome.message };
            }
            return { status: 'retryable', message: outcome.message };
          },
        });
        if (result.sent) {
          sendIntents.current.complete();
          setInfoSent(true);
          if (shouldOpenSchedulingCallPrompt('ok')) setShowCallPrompt(true);
          void onInfoSent?.().catch(() => {});
        } else if (result.message) {
          setSendNotice(result.message);
        }
        return;
      }

      // One tap saves, then sends. Same save as the old Save Changes button (persistEditor),
      // so the lead patch is unchanged. A failed save stops here and nothing is posted.
      // Over-long notes are not part of that write. A rep who cannot write contact fields
      // does not queue a contact draft. The form still posts.
      const actor = signedInRep || currentUser;
      const blankNotes = whitespaceNotesChange(lead.notes || '', formData.notes);
      setNotesNotice(blankNotes ? NOTES_BLANK_MESSAGE : null);
      let notesBlocked = false;
      let savedToPin = false;
      const formKey = JSON.stringify(formData);
      let skippedNote = '';
      if (savedFormRef.current === formKey) {
        // A retry after a failed send. These edits are already saved.
        savedToPin = true;
      } else {
        setIsSaving(true);
        try {
          const saved = await persistEditor(notesTooLong || blankNotes, actor);
          invalidateLeadsCache();
          savedFormRef.current = formKey;
          savedToPin = !saved.contactSkipped;
          if (saved.contactSkipped) skippedNote = contactNotSavedMessage(skippedContactFields(lead, formData));
        } catch (error) {
          if ((error as Error).message === NOTES_TOO_LONG_MESSAGE) notesBlocked = true;
          else if (!contactSaveDeniedError(error)) {
            alert(`Changes could not be saved, so nothing was sent. ${(error as Error).message}`);
            return;
          }
        } finally {
          setIsSaving(false);
        }
      }
      const canWrite = mayWriteContact(
        notesTooLong ? { ...formData, notes: lead.notes || '' } : formData,
        actor,
      );
      if (notesTooLong && canWrite) {
        setSendNotice(NOTES_TOO_LONG_MESSAGE);
        return;
      }
      if (notesBlocked && canWrite) {
        setSendNotice(NOTES_TOO_LONG_MESSAGE);
        return;
      }
      const savedBeforeSend = savedToPin && canWrite;

      // Tell the rep when the edits are saved but the post failed. Retry does not save again.
      const savedNotice = (status: string, message: string): string => {
        if (!savedBeforeSend) return message;
        return status === 'ambiguous'
          ? `${SAVED_MESSAGE} ${message}`
          : `${SAVED_NOT_SENT_MESSAGE} ${message}`;
      };
      let result: { posted: number; notice: string | null };
      let delivered = false;
      // Drafts already on screen. prepareSendInfo throws while one is still queued,
      // and throws contact_denied when the server parked it. A successful return
      // means that draft landed, so this flag must not cancel the post.
      let contactPending = DIRECT_MOBILE_WRITES && (pendingDrafts ?? []).some(
        (row) => row.leadId === lead.id && row.kind === "contact" && row.syncState !== "parked",
      );
      try {
        result = await finishSendInfo({
          online: isDeviceOnline(),
          canWriteContact: canWrite,
          get contactPending() { return contactPending; },
          confirm: async () => {
            await beforeSend?.();
            if (beforeSend) contactPending = false;
          },
          post: async () => {
            // One attempt. An ambiguous response is never retried.
            const outcome = await sendScheduling(built.payload, {
              accountId: uid,
              idempotencyKey,
              getToken: async (forceRefresh) => {
                const current = auth?.currentUser;
                if (!current) throw new Error('signed-out');
                return current.getIdToken(forceRefresh);
              },
            });
            if (outcome.status === 'sent') {
              delivered = true;
              sendIntents.current.complete();
              setInfoSent(true);
              if (shouldOpenSchedulingCallPrompt('ok')) setShowCallPrompt(true);
              void onInfoSent?.().catch(() => {});
              return;
            }
            if (outcome.status === 'blocked') {
              setAccountBlocked(true);
              setSendNotice(savedNotice(outcome.status, outcome.message));
              return;
            }
            if (outcome.status === 'rateLimited') {
              const until = Date.now() + outcome.retryAfterSec * 1000;
              setCooldownUntil(until);
              setNow(Date.now());
              if (savedBeforeSend) setSendNotice(SAVED_NOT_SENT_MESSAGE);
              return;
            }
            setSendNotice(savedNotice(outcome.status, outcome.message));
          },
        });
      } catch (error) {
        if ((error as { sendInfoSave?: boolean }).sendInfoSave) {
          const message = (error as Error).message;
          if (message === CONTACT_STILL_SAVING_MESSAGE || message === CONTACT_NOT_SENT_MESSAGE) {
            setSendNotice(message);
            return;
          }
          alert(`Changes could not be saved. ${message}`);
          return;
        }
        throw error;
      }
      if ((delivered || result.posted === 0) && result.notice) setSendNotice(result.notice);
      // A non-owner's contact edits are not written to the pin. Say which ones, so the rep is not left guessing.
      if (skippedNote) setSendNotice((n) => (n ? `${n} ${skippedNote}` : skippedNote));
    } catch {
      // An ambiguous response is never retried.
      setSendNotice(AMBIGUOUS_SEND_MESSAGE);
    } finally {
      sendingRef.current = false;
      setIsSending(false);
    }
  };

  // Null when the configured number cannot be dialed. The link is hidden then.
  const schedulingManagerTel = schedulingManagerPhone === null ? null : schedulingManagerTelHref(schedulingManagerPhone);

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
            <button aria-label="Close" data-raydar-back-close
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
                onChange={(e) => {
                  setFormData({ ...formData, notes: e.target.value });
                  if (notesNotice) setNotesNotice(null);
                }}
                className="w-full px-4 py-3 border border-[#E2E8F0] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#FF5F5A]"
                rows={3}
                placeholder="Any additional notes..."
              />
              {notesTooLong ? <p className="mt-2 text-sm font-semibold text-[#C53030]">{NOTES_TOO_LONG_MESSAGE}</p> : null}
              {notesNotice ? <p className="mt-2 text-sm font-semibold text-[#C53030]">{notesNotice}</p> : null}
              {parkedNotesMessage ? <p className="mt-2 text-sm font-semibold text-[#C53030]">{parkedNotesMessage}</p> : null}
              {clockNotice ? <p className="mt-2 text-sm font-semibold text-[#C53030]">{clockNotice}</p> : null}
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
            {/* Save only: works for a blocked account or a rate-limit cooldown, where Send is disabled */}
            <button
              onClick={handleSave}
              disabled={isSaving || notesTooLong}
              className="w-full px-4 py-3 bg-[#4299E1] hover:bg-[#3182CE] text-white rounded-lg font-semibold transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
            >
              <Save className="w-5 h-5" />
              {isSaving ? 'Saving...' : 'Save Changes'}
            </button>

            {/* Step 1: Send Info */}
            {(cooldownUntil > now || sendNotice) && (
              <p role="status" className="text-sm text-center text-[#4A5568]">
                {cooldownUntil > now && !infoSent
                  ? `Too many requests. You can send again in ${Math.max(1, Math.ceil((cooldownUntil - now) / 1000))} seconds.`
                  : sendNotice}
              </p>
            )}
            {!infoSent ? (
              <>
                {leadNeedsClaimBeforeContact(lead, signedInRep?.id || currentUser?.id || auth?.currentUser?.uid || '') ? (
                  <p className="text-sm text-center text-[#4A5568]">Sending will claim this home to you.</p>
                ) : null}
                <button
                  onClick={handleSendInfo}
                  disabled={isSending || blockedForAccount || cooldownUntil > now}
                  className="w-full px-4 py-3 bg-[#FF5F5A] hover:bg-[#E54E49] text-white rounded-lg font-semibold transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  <Send className="w-5 h-5" />
                  {isSaving ? 'Saving...' : isSending ? 'Sending...' : 'Send Info to Scheduling Manager'}
                </button>
              </>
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

                {/* Step 2: Call link (only shows after send).
                    Native tel: keeps the iOS user gesture; do not await before navigation.
                    It only opens the dialer, pre-filled. It never places the call. */}
                {isDemoOrTestAccount(signedInRep || currentUser) ? (
                  <p role="status" data-testid="scheduling-demo-note" className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-sm text-amber-900 text-center">
                    {DEMO_SCHEDULING_MANAGER_NOTE}
                  </p>
                ) : schedulingManagerTel ? (
                  <a
                    href={schedulingManagerTel}
                    onClick={() => {
                      setTimeout(() => {
                        // Edits were saved by Send Info, so refresh the parent like Save Changes did.
                        if (savedFormRef.current) onSave();
                        else onClose();
                      }, 500);
                    }}
                    className="w-full px-4 py-3 bg-[#48BB78] hover:bg-[#38A169] text-white rounded-lg font-semibold no-underline transition-colors flex items-center justify-center gap-2"
                  >
                    <Phone className="w-5 h-5" />
                    Call Scheduling Manager
                  </a>
                ) : schedulingManagerPhone === null ? null : (
                  <p role="status" className="text-sm text-center text-[#4A5568]">
                    {SCHEDULING_MANAGER_NO_NUMBER_NOTE}
                  </p>
                )}
              </>
            )}
          </div>
        </div>
      </div>
      <SchedulingManagerCallPrompt
        open={showCallPrompt}
        isDemo={isDemoOrTestAccount(signedInRep || currentUser)}
        onClose={() => setShowCallPrompt(false)}
        onDialed={() => {
          setTimeout(() => {
            if (savedFormRef.current) onSave();
            else onClose();
          }, 500);
        }}
      />
    </>
  );
}
