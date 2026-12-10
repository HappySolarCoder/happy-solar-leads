import type { Lead, User } from "@/app/types";
import { leadOwnedBy } from "./serverDispo";
import { AMBIGUOUS_SEND_MESSAGE, buildSchedulingPayload, type SchedulingPayload } from "@/app/utils/schedulingNotification";
import type { ContactForm } from "@/app/components/contactPatch";

/**
 * Client rules for a setter on an unclaimed solar-data or home-data lead
 * (not claimed, not assigned, not manually created by this rep):
 *
 * Read is denied (firestore.rules 135–138).
 * A contact update (name, phone, address, …) is denied: those keys are outside
 * dispositionUpdateOnly (36–47) and the owner branch requires an existing claim (147–151).
 * A knock (status, disposition, history, GPS) is allowed for any signed-in user (152–157),
 * which is why Not Home and Appointment Set already save. That route rejects contact edits
 * (serverDispo.ts, "Contact edits are not sent to the disposition route."), so this save
 * does not call it.
 * claimTransitionByMe (firestore.rules) allows one update of claimedBy, claimedAt,
 * and status when claimedBy is empty. It does not require the new status to be
 * 'claimed', and unchanged status is not a changed key, so a knocked pin can be
 * claimed without rewriting its knock. updateDoc of that patch does not read
 * the lead first. After that claim, the owner branch allows the contact update.
 *
 * The scheduling POST runs only after both writes succeed. One POST per tap.
 * A definite server error is not posted again. An ambiguous result is not retried
 * automatically; the next tap posts once more with the same idempotency key.
 * The draft is stored per account and per pin.
 */
export const CLAIM_PATCH_KEYS = ["status", "claimedBy", "claimedAt"] as const;

/** Statuses that are not a knock. Only these become 'claimed'. */
const UNWORKED_CLAIM_STATUSES = new Set(["", "unclaimed", "unworked"]);

export function statusIsUnworkedForClaim(status: string | null | undefined): boolean {
  return UNWORKED_CLAIM_STATUSES.has(String(status ?? "").trim().toLowerCase());
}

export type UnreadSchedulingDraft = {
  id: string;
  userId: string;
  leadId: string;
  saved: boolean;
  sendAttempted: boolean;
  /** hold: do not post again. same-key: the next tap may post once more. */
  retry: "hold" | "same-key";
  error?: string;
};

export type SchedulingPostResult = {
  status: "sent" | "error" | "ambiguous" | "retryable";
  message?: string;
};

export type UnreadPinIo = {
  update: (id: string, patch: Record<string, unknown>) => Promise<void>;
  getDraft: (id: string) => Promise<UnreadSchedulingDraft | null>;
  putDraft: (draft: UnreadSchedulingDraft) => Promise<void>;
  removeDraft: (id: string) => Promise<void>;
};

const memory = new Map<string, UnreadSchedulingDraft>();
let updateOverride: UnreadPinIo["update"] | null = null;
let postOverride: ((payload: SchedulingPayload) => Promise<SchedulingPostResult>) | null = null;

export function resetUnreadPinSchedulingForTests(): void {
  memory.clear();
  updateOverride = null;
  postOverride = null;
  const store = browserStore();
  if (!store) return;
  const keys: string[] = [];
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i);
    if (key?.startsWith("raydar.unreadScheduling.")) keys.push(key);
  }
  for (const key of keys) store.removeItem(key);
}

export function setUnreadPinUpdateForTests(update: UnreadPinIo["update"] | null): void {
  updateOverride = update;
}

/** Fixture pages only. Production submit uses the caller’s post. */
export function setUnreadPinPostForTests(post: ((payload: SchedulingPayload) => Promise<SchedulingPostResult>) | null): void {
  postOverride = post;
}

export function unreadSchedulingDraft(id: string): UnreadSchedulingDraft | null {
  return memory.get(id) || readStored(id);
}

export function schedulingDraftId(userId: string, leadId: string): string {
  return `csm:${userId}:${leadId}`;
}

/** localStorage slot. The account id is part of the key, so two reps do not share a draft. */
export function unreadSchedulingStorageKey(userId: string, leadId: string): string {
  return `raydar.unreadScheduling.${schedulingDraftId(userId, leadId)}`;
}

function browserStore(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function readStored(id: string): UnreadSchedulingDraft | null {
  const store = browserStore();
  if (!store) return null;
  try {
    const raw = store.getItem(`raydar.unreadScheduling.${id}`);
    if (!raw) return null;
    const value = JSON.parse(raw) as UnreadSchedulingDraft;
    if (value.id !== id || typeof value.userId !== "string" || typeof value.leadId !== "string") return null;
    if (value.retry !== "hold" && value.retry !== "same-key") return null;
    return value;
  } catch {
    return null;
  }
}

function writeStored(draft: UnreadSchedulingDraft): void {
  try {
    browserStore()?.setItem(`raydar.unreadScheduling.${draft.id}`, JSON.stringify(draft));
  } catch {
    /* storage full: the in-memory draft still covers this session */
  }
}

function clearStored(id: string): void {
  try {
    browserStore()?.removeItem(`raydar.unreadScheduling.${id}`);
  } catch {
    /* nothing to clear */
  }
}

/** Unclaimed, unassigned, not this rep's manual pin. The client cannot read or edit contact fields yet. */
export function leadNeedsClaimBeforeContact(lead: Pick<Lead, "claimedBy" | "assignedTo" | "setterId" | "source">, uid: string): boolean {
  if (!uid || leadOwnedBy(lead, uid)) return false;
  if (lead.claimedBy || lead.assignedTo) return false;
  return true;
}

export function claimOnlyPatch(uid: string, at: Date, status?: string | null): Record<string, unknown> {
  const patch: Record<string, unknown> = { claimedBy: uid, claimedAt: at };
  // The map summary already carries the pin's status. A knock must stay a knock.
  if (statusIsUnworkedForClaim(status)) patch.status = "claimed";
  return patch;
}

function contactPatch(lead: Lead, form: ContactForm): Record<string, unknown> {
  const summary = Boolean((lead as Lead & { mobileSummary?: boolean }).mobileSummary);
  const patch: Record<string, unknown> = {
    name: form.name,
    address: form.address,
    city: form.city,
    state: form.state,
    zip: form.zip,
    phone: form.phone,
  };
  if (form.email) patch.email = form.email;
  if (form.estimatedBill !== "" && form.estimatedBill != null) {
    const bill = typeof form.estimatedBill === "number" ? form.estimatedBill : Number(form.estimatedBill);
    if (Number.isFinite(bill)) patch.estimatedBill = bill;
  }
  if (!summary && (form.notes || "") !== (lead.notes || "")) patch.notes = form.notes || "";
  return patch;
}

const memoryIo = (): UnreadPinIo => ({
  update: async (id, patch) => {
    if (updateOverride) return updateOverride(id, patch);
    const { db } = await import("@/app/utils/firebase");
    const { doc, updateDoc, Timestamp } = await import("firebase/firestore");
    if (!db) throw Object.assign(Error("Firestore is not configured. This form stays on this phone."), { code: "unavailable" });
    const data: Record<string, unknown> = { ...patch };
    if (data.claimedAt instanceof Date) data.claimedAt = Timestamp.fromDate(data.claimedAt);
    await updateDoc(doc(db, "leads", id), data);
  },
  getDraft: async (id) => memory.get(id) || readStored(id),
  putDraft: async (draft) => { memory.set(draft.id, draft); writeStored(draft); },
  removeDraft: async (id) => { memory.delete(id); clearStored(id); },
});

export async function submitUnreadPinScheduling(input: {
  lead: Lead;
  form: ContactForm;
  actor: User;
  at: Date;
  fieldContext?: string;
  post: (payload: SchedulingPayload) => Promise<SchedulingPostResult>;
  io?: Partial<UnreadPinIo>;
}): Promise<{ posted: number; sent: boolean; message: string }> {
  const io = { ...memoryIo(), ...input.io };
  const id = schedulingDraftId(input.actor.id, input.lead.id);
  const built = buildSchedulingPayload(input.form, input.lead, input.fieldContext);
  const prior = await io.getDraft(id);
  if (prior?.sendAttempted && prior.retry !== "same-key") {
    return {
      posted: 0,
      sent: false,
      message: prior.error || "This scheduling request was already sent once. Check with the scheduler before sending again.",
    };
  }
  let draft: UnreadSchedulingDraft = prior?.saved
    ? { ...prior }
    : {
      id,
      userId: input.actor.id,
      leadId: input.lead.id,
      saved: false,
      sendAttempted: false,
      retry: "hold",
    };
  await io.putDraft(draft);
  if (!built.ok) {
    draft = { ...draft, error: built.message, sendAttempted: false, retry: "hold" };
    await io.putDraft(draft);
    return { posted: 0, sent: false, message: built.message };
  }
  if (!draft.saved) {
    try {
      if (!leadOwnedBy(input.lead, input.actor.id)) {
        if (input.lead.claimedBy && input.lead.claimedBy !== input.actor.id) {
          throw Error("This pin is claimed by another rep.");
        }
        if (input.lead.assignedTo && input.lead.assignedTo !== input.actor.id) {
          throw Error("This pin is assigned to another rep.");
        }
        const claim = claimOnlyPatch(input.actor.id, input.at, input.lead.status);
        await io.update(input.lead.id, claim);
      }
      await io.update(input.lead.id, contactPatch(input.lead, input.form));
      draft = { ...draft, saved: true, error: undefined };
      await io.putDraft(draft);
    } catch (error) {
      const message = `Couldn't save this pin, so nothing was sent. ${(error as Error).message || "Try again."}`;
      draft = { ...draft, saved: false, sendAttempted: false, retry: "hold", error: message };
      await io.putDraft(draft);
      return { posted: 0, sent: false, message };
    }
  }
  let outcome: SchedulingPostResult;
  try {
    outcome = await (postOverride ?? input.post)(built.payload);
  } catch (error) {
    const message = (error as Error).message || AMBIGUOUS_SEND_MESSAGE;
    draft = { ...draft, sendAttempted: true, retry: "same-key", error: message };
    await io.putDraft(draft);
    return { posted: 1, sent: false, message };
  }
  if (outcome.status === "ambiguous") {
    const message = outcome.message || AMBIGUOUS_SEND_MESSAGE;
    draft = { ...draft, sendAttempted: true, retry: "same-key", error: message };
    await io.putDraft(draft);
    return { posted: 1, sent: false, message };
  }
  if (outcome.status === "retryable") {
    const message = outcome.message || "Nothing was sent. You can send again.";
    draft = { ...draft, saved: true, sendAttempted: false, retry: "same-key", error: message };
    await io.putDraft(draft);
    return { posted: 1, sent: false, message };
  }
  if (outcome.status !== "sent") {
    const message = outcome.message || "This scheduling request was not accepted. It was not sent again.";
    draft = { ...draft, sendAttempted: true, retry: "hold", error: message };
    await io.putDraft(draft);
    return { posted: 1, sent: false, message };
  }
  await io.removeDraft(id);
  return { posted: 1, sent: true, message: "" };
}
