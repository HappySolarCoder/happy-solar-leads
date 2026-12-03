/** Where "Open Bloom" goes. NEXT_PUBLIC_BLOOM_URL can override it, but only with an https URL. */
const DEFAULT_BLOOM_URL = 'https://bloom.happyslr.com';

export function resolveBloomUrl(override: string | undefined): string {
  const value = (override ?? '').trim();
  if (!value) return DEFAULT_BLOOM_URL;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : DEFAULT_BLOOM_URL;
  } catch {
    return DEFAULT_BLOOM_URL;
  }
}

export const BLOOM_URL = resolveBloomUrl(process.env.NEXT_PUBLIC_BLOOM_URL);
