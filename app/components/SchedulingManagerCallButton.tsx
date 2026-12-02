'use client';

import { useEffect, useState } from 'react';
import { Phone } from 'lucide-react';
import { getAdminSettingsAsync } from '@/app/utils/adminSettings';
import {
  SCHEDULING_MANAGER_NO_NUMBER_NOTE,
  schedulingManagerTelHref,
} from '@/app/utils/schedulingManagerTel';

/**
 * The same tel: Call Scheduling Manager control used after Send Info.
 * A plain href keeps the iOS/Android user gesture; do not await before navigation.
 * There is no fallback number: an empty or undialable setting hides the button and shows a note.
 */
export default function SchedulingManagerCallButton({
  className,
  onDialed,
}: {
  className?: string;
  onDialed?: () => void;
}) {
  // null while the setting loads, so the note does not flash before the number arrives.
  const [phone, setPhone] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void getAdminSettingsAsync()
      .then((settings) => {
        if (!cancelled) setPhone(settings?.schedulingManagerPhone?.trim() || '');
      })
      .catch(() => {
        // Denied or offline: no number is known, so the button stays hidden.
        if (!cancelled) setPhone('');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (phone === null) return null;
  const href = schedulingManagerTelHref(phone);
  if (!href) {
    return (
      <p role="status" className="mt-3 text-sm text-center text-[#4A5568]">
        {SCHEDULING_MANAGER_NO_NUMBER_NOTE}
      </p>
    );
  }
  return (
    <a
      href={href}
      onClick={() => onDialed?.()}
      aria-label="Call Scheduling Manager"
      className={className ?? "mt-3 w-full px-4 py-3 bg-[#48BB78] hover:bg-[#38A169] text-white rounded-lg font-semibold no-underline transition-colors flex items-center justify-center gap-2"}
    >
      <Phone className="w-5 h-5" />
      Call Scheduling Manager
    </a>
  );
}
