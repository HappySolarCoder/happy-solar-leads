/** One toast anchor: 12px above the highest visible bottom surface, or under the header when that would cover a handle. */

export const TOAST_GAP_PX = 12;

const STACK = [".rt-sheet", ".rt-map-drawing-tools", ".rt-map-hint", ".rt-map-message"];

function shown(node: Element): node is HTMLElement {
  if (!(node instanceof HTMLElement)) return false;
  const style = getComputedStyle(node);
  if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
  const box = node.getBoundingClientRect();
  return box.width >= 2 && box.height >= 2;
}

function intersects(
  a: { top: number; right: number; bottom: number; left: number },
  b: { top: number; right: number; bottom: number; left: number },
) {
  return a.bottom > b.top + 0.5 && a.top < b.bottom - 0.5 && a.right > b.left + 0.5 && a.left < b.right - 0.5;
}

/** Writes `--rt-toast-bottom` (and the top slot, when a handle would be covered). */
export function placeTerritoryToast(shell: HTMLElement): void {
  const shellBox = shell.getBoundingClientRect();
  if (shellBox.height < 2) return;
  const obstacles = STACK.flatMap((selector) => [...shell.querySelectorAll(selector)]).filter(shown);
  let bottom = 16;
  if (obstacles.length) {
    const highest = Math.min(...obstacles.map((node) => node.getBoundingClientRect().top));
    bottom = Math.max(TOAST_GAP_PX, Math.round(shellBox.bottom - highest + TOAST_GAP_PX));
  }
  const toast = [...shell.querySelectorAll(".rt-undo")].find(shown);
  const toastHeight = toast ? toast.getBoundingClientRect().height : 64;
  const toastTop = shellBox.bottom - bottom - toastHeight;
  const projected = {
    top: toastTop,
    bottom: toastTop + toastHeight,
    left: shellBox.left + 12,
    right: shellBox.right - 12,
  };
  const blocked = [...shell.querySelectorAll(".rt-edit-corner")].filter(shown).some((node) => intersects(projected, node.getBoundingClientRect()));
  if (blocked) {
    const header = shell.querySelector(".rt-header");
    const headerBottom = header instanceof HTMLElement ? header.getBoundingClientRect().bottom : shellBox.top;
    shell.dataset.toastSlot = "top";
    shell.style.setProperty("--rt-toast-top", `${Math.round(headerBottom - shellBox.top + TOAST_GAP_PX)}px`);
    shell.style.setProperty("--rt-toast-bottom", "0px");
  } else {
    delete shell.dataset.toastSlot;
    shell.style.removeProperty("--rt-toast-top");
    shell.style.setProperty("--rt-toast-bottom", `${bottom}px`);
  }
  const north = shell.querySelector(".rt-north");
  const placedTop = shell.dataset.toastSlot === "top"
    ? (headerTop(shell) )
    : toastTop;
  const placed = {
    top: placedTop,
    bottom: placedTop + toastHeight,
    left: shellBox.left + 12,
    right: shellBox.right - 12,
  };
  if (north && shown(north) && intersects(placed, north.getBoundingClientRect())) {
    const left = Math.ceil(north.getBoundingClientRect().right - shellBox.left + TOAST_GAP_PX);
    shell.dataset.toastDodge = "north";
    shell.style.setProperty("--rt-toast-left", `${left}px`);
  } else {
    delete shell.dataset.toastDodge;
    shell.style.removeProperty("--rt-toast-left");
  }
}

function headerTop(shell: HTMLElement) {
  const shellBox = shell.getBoundingClientRect();
  const header = shell.querySelector(".rt-header");
  const headerBottom = header instanceof HTMLElement ? header.getBoundingClientRect().bottom : shellBox.top;
  return headerBottom + TOAST_GAP_PX;
}
