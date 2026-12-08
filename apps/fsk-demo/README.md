# Airbit · Phase 1 — text over near-ultrasonic sound

A minimal web page that sends and receives short text messages between two
devices with 4-tone FSK in the 18–20 kHz band. No network is used for the
transfer; the network is only needed to load the page.

## What's in here

```
packages/dsp/src/    (@airbit/dsp) framework-free, no DOM / Web Audio (runs in Node and in the worklet)
  config.ts          all FSK parameters (GUESS markers = picked without hardware data)
  dsp/goertzel.ts    single-frequency power detector
  dsp/modulator.ts   message -> waveform (continuous-phase FSK, faded edges)
  dsp/receiver.ts    streaming preamble detector + demodulator
  protocol/frame.ts  length | payload | CRC-16 frame, bytes <-> symbols
  protocol/crc16.ts
apps/fsk-demo/src/audio/
  rx.worklet.ts      AudioWorklet that runs FskReceiver on the mic signal (inlined at build, loaded from a Blob URL)
  web-audio.ts       AudioContext, getUserMedia, speaker playback (the only Web Audio code)
apps/fsk-demo/src/main.ts  the test page (plain TS, no framework)
packages/dsp/test/loopback.test.ts  offline simulation: noise, echo, 44.1/48 kHz mix, clock drift, false-alarm checks
```

## Signal design (Phase 1)

| Item | Value |
|---|---|
| Tones | 18 375 / 18 750 / 19 125 / 19 500 Hz (2 bits per symbol) |
| Symbol | 20 ms → 100 bit/s raw |
| Preamble | 8 symbols, tone order 0-3-1-2-3-0-2-1 (160 ms) |
| Frame | length (1 B) · UTF-8 payload (1–200 B) · CRC-16/CCITT (2 B) |
| Airtime | "Hello from Airbit!" (18 B) ≈ 1.8 s; 200 B ≈ 16 s |

The receiver measures the four tones every 2.5 ms. It only locks on when all
eight preamble slots show the right tone in the right order, each beating the
other tones by 6 dB and the noise floor by 10 dB (one slot may miss). Speech,
music, claps and a steady ultrasonic whine don't produce that, so the status
stays on "Scanning". Messages with a bad CRC are dropped and shown as errors.

## Run it

```
# from the repo root
npm install
npm test          # from the repo root: all tests incl. the offline simulation
npm run dev       # HTTPS dev server on your LAN (self-signed cert)
npm run build     # dist/index.html, one self-contained file for any HTTPS host
```

## Testing on two phones

1. **Serve the page over HTTPS** (the microphone is blocked on plain HTTP).
   - Easiest: put the `dist/` folder on any HTTPS static host (GitHub Pages,
     Netlify drop, Cloudflare Pages), or
   - On a laptop: `npm run dev`, then open the `Network: https://192.168.x.x:5173`
     address on both phones (same Wi-Fi). Accept the certificate warning
     (Chrome: Advanced → Proceed; Safari: Show details → visit this website).
2. **Phone A (receiver):** tap **Listen**, allow the microphone. The status
   should say *Scanning* and the info line should show `AEC off, NS off, AGC off`.
   If any of those says **ON ⚠**, the browser is filtering the mic and
   reception will probably fail. Note it down with the phone model.
3. **Phone B (sender):** turn media volume to maximum, type a message, tap
   **Broadcast**. Hold the phones 20–50 cm apart first, speaker pointing at
   the other phone's bottom microphone.
4. Phone A should show *Signal detected* within about 0.2 s of the start,
   then the message in green with its SNR. Then try 1 m, other rooms, music
   playing nearby, and both directions.
5. **One-device check:** a laptop can listen to itself. Tap Listen, then
   Broadcast on the same page.

What to report back for each phone pair: phone models and browsers, the
`Audio running at … Hz` line, the four tone bars while idle and while the
other phone sends, the SNR shown on success, and the distance where it stops
working. That tells us which tones the hardware actually passes.

### Known caveats

- **iOS:** while the mic is open, iOS may route playback to the quiet
  earpiece. Use one iPhone as receiver, or stop Listen before broadcasting.
- Phone speakers and mics roll off above ~18 kHz; some models will be weak at
  19.5 kHz. The meters show this.
- Young people and pets can often hear 18 kHz as a faint whine. The fades at
  the start and end keep it from clicking.
- Keep the screen on and the page in front; the page requests a wake lock.
- Anyone nearby can receive a broadcast. Nothing is encrypted in Phase 1.

## Guesses to confirm on hardware

Marked `GUESS` in the code: tone spacing (375 Hz), symbol length (20 ms),
detection thresholds (6 dB dominance, 10 dB SNR, 1 allowed miss), and playing
TX from a pre-rendered AudioBuffer instead of a worklet. If the real-phone
SNR is high, the symbol can shrink to 10 ms or use 8 tones to double speed.
