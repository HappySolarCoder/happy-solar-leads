/** Where "Open Bloom" goes. NEXT_PUBLIC_BLOOM_URL can override it, but only with an https URL. */
const DEFAULT_BLOOM_URL = "https://bloom.happyslr.com";

export function resolveBloomUrl(override: string | undefined): string {
  const value = (override ?? "").trim();
  if (!value) return DEFAULT_BLOOM_URL;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : DEFAULT_BLOOM_URL;
  } catch {
    return DEFAULT_BLOOM_URL;
  }
}

export const BLOOM_URL = resolveBloomUrl(process.env.NEXT_PUBLIC_BLOOM_URL);

export type BloomOpenDeps = {
  isNative?: () => boolean;
  /** In-app browser (SFSafariViewController / Custom Tabs) with its own Done or back control. */
  openBrowser?: (url: string) => Promise<void>;
  openWindow?: (url: string, target: string, features: string) => void;
};

/**
 * Native opens Bloom in the system in-app browser so Raydar stays underneath.
 * Web, or a missing plugin, uses a new tab that cannot reach this window.
 */
export async function openBloom(deps: BloomOpenDeps = {}): Promise<"browser" | "window"> {
  const url = BLOOM_URL;
  const openWindow = deps.openWindow ?? ((next, target, features) => {
    if (typeof window !== "undefined") window.open(next, target, features);
  });
  let native = false;
  try {
    native = deps.isNative ? deps.isNative() : await nativePlatform();
  } catch {
    native = false;
  }
  if (native) {
    try {
      if (deps.openBrowser) await deps.openBrowser(url);
      else await openNativeBrowser(url);
      return "browser";
    } catch {
      openWindow(url, "_blank", "noopener,noreferrer");
      return "window";
    }
  }
  openWindow(url, "_blank", "noopener,noreferrer");
  return "window";
}

async function nativePlatform(): Promise<boolean> {
  const { Capacitor } = await import("@capacitor/core");
  return Capacitor.isNativePlatform();
}

async function openNativeBrowser(url: string): Promise<void> {
  const { Browser } = await import("@capacitor/browser");
  await Browser.open({ url });
}
