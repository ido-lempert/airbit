# Airbit web app

Angular (zoneless, standalone components, signals) PWA shell for Airbit.

- `src/app/pages/home | listen | broadcast` – the three screens. Receive and completed are states of Listen.
- `src/app/components/radar | audio-waveform | transfer-progress | file-preview`
- `src/app/core/audio` – the only Web Audio code: mic → AudioWorklet (`rx.worklet.ts`), speaker `Transmitter`.
- `src/app/core/transfer` – Angular services wrapping the framework-free `@airbit/transfer` state machines.

Build: `npm run build` bundles the worklet into a string module (`scripts/build-worklet.mjs`),
runs `ng build`, then `scripts/inline.mjs` inlines all JS and CSS into `dist/browser/index.html`
and fails if anything would still be loaded separately.

## Testing on two phones

1. Open the Pages link on both phones (HTTPS). Turn media volume up on the sender.
2. Phone A: **Listen**, allow the microphone. The radar sweeps.
3. Phone B: **Broadcast**, pick a file (up to 1 MB, but about 10 bytes/s: a short .txt is ideal for a first test).
4. Within about a second of the first frame A shows **Signal detected**; after ~8 s the file card appears
   (Metadata received), then progress per 64-byte chunk (~6.5 s each). When all chunks arrive and the
   SHA-256 matches, tap **Save file**.
5. If chunks are missed, tap **Broadcast again** on B: same session, so A fills the gaps.

The footer on Listen shows the sample rate, whether mic processing is really off, live tone levels,
and counts of valid/rejected frames, which helps tune distance and volume.
