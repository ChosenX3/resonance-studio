# Resonance Studio 2

Restore, EQ and export audio on your phone or your computer. Everything runs on your device; nothing is uploaded.

## Three ways to use it

1. **Quickest (desktop):** open `resonance_studio_v2.html` (the single-file version) by double-clicking it. Everything, including the MP3 encoder, is inside that one file.
2. **As a real app on your phone and desktop (recommended):** put this whole folder on any static web host, for example GitHub Pages, Netlify Drop or Cloudflare Pages (free). Then open the link:
   - **iPhone / iPad (Safari):** Share → *Add to Home Screen*.
   - **Android (Chrome):** tap *Install app* in Resonance, or menu → *Install app*.
   - **Windows / Mac / ChromeOS (Chrome or Edge):** click *Install app* in Resonance, or the install icon in the address bar.
   Once installed it opens full-screen, works offline, and on Android/desktop you can open audio files straight into it.
3. **Local server:** in this folder run `python -m http.server 8000` and open `http://localhost:8000`.

## What's new compared with Resonance 1

- New look, built phone-first: bottom tab bar (Library, Deck, Tune, Export) and a mini player that stays on screen while you tweak.
- **Auto restore:** analyses the track and sets hum removal (50/60 Hz plus harmonics), rumble cut, hiss cut, harshness, tone balance and level in one tap.
- **Record** straight from the microphone, then restore immediately.
- **MP3 export** (192k or 320k) as well as WAV 16/24/32-bit, whole track or A–B selection, optional fade in/out, mono and normalize.
- **Share** the exported file straight to Messages, WhatsApp, Drive and so on (on phones that support it).
- Your own **saved presets**, plus settings files you can move between devices.
- Stereo width (fold to mono for old recordings, or widen), redo as well as undo, lock-screen playback controls.
- Same in-browser library as Resonance 1, so tracks you saved there on the same site appear automatically.

## Keyboard shortcuts (desktop)

Space play/pause · ←/→ skip 5 s · O original/restored · A / B set loop points · L loop · E export · Ctrl/Cmd+Z undo · Ctrl/Cmd+Shift+Z redo

## Notes

This is filter-based restoration (EQ, notch, dynamics), not AI stem separation; it can make recordings clearer but cannot recreate what was never captured. Your saved library lives in the browser: clearing site data deletes it, so keep your original files backed up.

MP3 encoding uses lamejs 1.2.1 (LGPL-3.0), included in `vendor/`.

## Tests

`pip install playwright`, then `python test_resonance.py` (set `CHROMIUM_PATH` if Chrome isn't at `/usr/bin/google-chrome`).
