# Airbit

**Move files through sound.** Airbit is a browser PWA that sends files between
nearby devices over near-ultrasonic audio (18–20 kHz). No Wi-Fi, Bluetooth,
internet, accounts, pairing or backend.

Status: early. Phase 1 (text over 4-FSK) and the v1 wire-format draft are done
and pass offline simulation. Nothing has been tested on real phones yet.

## Layout

```
packages/
  protocol/   @airbit/protocol  v1 wire format: frames, CRC-32, chunking,
                                reassembly, SHA-256, filename sanitizing (SPEC.md)
  dsp/        @airbit/dsp       FSK modulator, Goertzel, preamble detector and
                                demodulator; runs in Node and in an AudioWorklet
apps/
  fsk-demo/   Phase 1 test page (Vite + plain TS): send/receive short text
```

`packages/*` are framework-free TypeScript with no DOM or Web Audio
dependencies, so they can be published as standalone packages. Only the app
touches Web Audio. The planned Angular PWA will live in `apps/web`
(`src/app/pages/*`, `components/*`, `core/audio`, `core/transfer`) and import
`@airbit/protocol` and `@airbit/dsp`.

## Develop

Node 20+.

```
npm install
npm test          # protocol unit tests + FSK loopback simulation
npm run typecheck
npm run dev       # HTTPS dev server for the FSK demo (self-signed cert, LAN)
npm run build     # apps/fsk-demo/dist/index.html: one self-contained file
```

Every push to `main` builds the demo and deploys it to GitHub Pages (HTTPS, so the microphone works): `https://<owner>.github.io/airbit/`. Pages must be enabled with source "GitHub Actions". Release builds are a single `index.html` with all JS, CSS and the AudioWorklet inlined (the worklet loads from a Blob URL), so the page makes no extra requests. See [apps/fsk-demo/README.md](apps/fsk-demo/README.md) for testing on two phones.

## Roadmap

1. Audio PoC: FSK text messages ✅ (simulation only)
2. Metadata protocol: binary format ✅ draft, radar UI, file preview
3. High-speed transfer: OFDM, chunked transfer, FEC
4. Reliability: adaptive modulation, missing-packet recovery, cross-device tests
5. PWA release

MVP target: 1 MB at 1 m, Chrome Android and Safari iOS.
