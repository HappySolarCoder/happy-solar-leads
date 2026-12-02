# Territory web UX: measured tap counts

`measure.mjs` (Playwright, 390x844 touch viewport, DPR 2) drives the REAL `LeadMap`, `useTerritoryActions` and `TerritoryActionLayer`
against an in-memory fake server (`harness-after.tsx.txt`, copy it to `app/qa-territory-ux/page.tsx` to rerun) and counts
`pointerdown` events with `pointerType === 'touch'` plus `keydown` events. The outline is a mouse drag (a gesture, not counted as a tap).
The BEFORE numbers come from the same script against 49cea7b's toolbar markup and `LeadMap` (`harness-before.tsx.txt`).
Native `<select>` costs 2 taps (open, choose) and the old `confirm()` 1 tap; both are added by hand because headless Chrome has no native picker.
`results.json` is the last run. Not part of the CI suite (needs a browser and two dev servers).
