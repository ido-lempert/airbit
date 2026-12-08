# Airbit

**Move files through sound.** Airbit is a browser PWA that sends files between
nearby devices over near-ultrasonic audio (18–20 kHz). No Wi-Fi, Bluetooth,
internet, accounts, pairing or backend.

Status: early. Phase 1 (text over 4-FSK) works on real phones. Phase 2 (file
discovery: v1 METADATA frames over the robust FSK mode, radar, incoming file
card, and small-file transfer with SHA-256 check) passes simulation and a
headless Chrome loopback, and is awaiting real-phone tests.

## Layout

```
packages/
  protocol/   @airbit/protocol  v1 wire format: frames, CRC-32, chunking,
                                reassembly, SHA-256, filename sanitizing (SPEC.md)
  dsp/        @airbit/dsp       FSK modulator, Goertzel, preamble detector and
                                demodulator with pluggable framing; runs in
                                Node and in an AudioWorklet
  transfer/   @airbit/transfer  broadcast plan, sender/receiver state machines,
                                robust-mode (FSK) settings
apps/
  web/        Airbit app (Angular, zoneless): Home, Listen, Broadcast
  fsk-demo/   Phase 1 test page (Vite + plain TS): send/receive short text
```

`packages/*` are framework-free TypeScript with no DOM or Web Audio
dependencies, so they can be published as standalone packages. Only
`apps/web/src/app/core/audio` touches Web Audio; the UI is driven only by the
explicit transfer states from `@airbit/transfer`.

### Phase 2 robust mode

Airbit v1 frames go straight onto the Phase 1 4-FSK link (preamble, then frame
bytes). The receiver asks `frameLengthFromPrefix()` after each byte and drops
the frame as soon as the magic byte, version or type is wrong, so the radar's
"Signal detected" only fires for real Airbit frames. Small files (up to 4 KB,
64-byte chunks) are sent the same way until OFDM arrives in Phase 3. Metadata
goes out twice first and again every 4 chunks so late joiners can sync;
broadcasting the same file again keeps the session id so receivers fill gaps.
Throughput is about 10 bytes/s and one METADATA frame takes ~7-8 s on air.

## Develop

Node 20+.

```
npm install
npm test          # protocol unit tests + FSK loopback simulation
npm run typecheck
npm run dev       # HTTPS dev server for the app (self-signed cert, LAN)
npm run dev:fsk   # same for the Phase 1 FSK demo
npm run build     # apps/web/dist/browser/index.html and apps/fsk-demo/dist/index.html
npm run e2e       # after build: headless Chrome loopback of the app (needs Playwright)
```

Every push to `main` builds and deploys to GitHub Pages (HTTPS, so the microphone works): the app at `https://<owner>.github.io/airbit/`, the Phase 1 demo at `/airbit/fsk/`. Pages must be enabled with source "GitHub Actions". Release builds are a single `index.html` with all JS, CSS and the AudioWorklet inlined (the worklet loads from a Blob URL), so the page makes no extra requests (`apps/web/scripts/inline.mjs` fails the build otherwise). See [apps/fsk-demo/README.md](apps/fsk-demo/README.md) for testing on two phones.

## Roadmap

1. Audio PoC: FSK text messages ✅ (works on phones)
2. Metadata protocol: binary format, radar UI, file preview ✅ (simulation + headless Chrome; phone test pending)
3. High-speed transfer: OFDM, chunked transfer, FEC
4. Reliability: adaptive modulation, missing-packet recovery, cross-device tests
5. PWA release

MVP target: 1 MB at 1 m, Chrome Android and Safari iOS.
