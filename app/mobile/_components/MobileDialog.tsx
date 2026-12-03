"use client";
import { useEffect, useRef, type ReactNode } from "react";

export default function MobileDialog({
  title,
  children,
  onClose,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    const section = dialog?.querySelector("section");
    const child = section?.firstElementChild;
    if (child?.classList.contains("rm-person-picker")) {
      dialog?.classList.add("rm-dialog-picker");
      section?.classList.add("rm-dialog-fill");
    } else if (child?.classList.contains("rm-coach-panel") || child?.classList.contains("rm-mobile-filters")) {
      section?.classList.add("rm-dialog-flush");
    }
    const previous = document.activeElement as HTMLElement | null;
    dialog?.showModal();
    return () => {
      dialog?.close();
      previous?.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className="rm-dialog"
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === ref.current) onClose();
      }}
    >
      <section>{children}</section>
    </dialog>
  );
}
