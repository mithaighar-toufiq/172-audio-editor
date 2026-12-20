# #172 Audio Editor (Advanced)

Built by MITHAIGHAR TOUFIQ

A WebAudio audio editor that runs fully offline. Open `index.html` by
double-clicking it (file:// works). No server, no CDN, no external fonts,
audio files or libraries.

## Honest note about the sample track

No audio file is bundled with this project. The sample is a short original
melody synthesized in code: sine tones with harmonics and an envelope plus a
soft bass line, generated as raw stereo PCM at 44.1 kHz. It is labelled as
generated in the interface. Upload your own audio to edit a real recording.
Uploads are decoded locally with `decodeAudioData` and never leave your
device.

## Features

- Generated sample melody plus upload of your own audio (WAV, MP3, OGG, M4A
  and other browser-decodable formats, max 40 MB, with validation and decode
  error handling).
- Waveform display on Canvas with min/max peak buckets, the kept selection
  highlighted, trim handles and a live playhead. Click the waveform to seek.
- Play, pause and stop. Playback plays the trimmed selection; "Play
  selection" restarts from the selection start.
- Trim start and end with sliders and exact second inputs. The selection is
  always clamped inside the track with a 0.1 second minimum.
- Volume (gain up to 150 percent), playback speed 0.5x to 2x, and loop
  selection using the buffer source loop points.
- Live effects through WebAudio biquad filters: lowpass (200 Hz to 12 kHz)
  and highpass (40 Hz to 2 kHz), each with a toggle and cutoff slider.
- Export the trimmed selection as a real WAV file. The 16-bit PCM WAV is
  encoded in plain JavaScript, with the current volume applied.
- Track info: source, duration, sample rate, channels and estimated export
  size.
- The AudioContext is created only after a user click, as browsers require.
- Volume, speed, loop and effect settings are remembered in localStorage.

## Files

- `index.html` - page structure
- `style.css` - styling (dark teal studio theme, responsive)
- `script.js` - all editor logic, no dependencies
- `README.md` - this file

## Limits

- Speed changes pitch as well, like tape. Export always uses normal speed.
- Effects shape the live preview; the exported WAV contains the trimmed
  audio with volume applied, without the preview filters.
- Very large files are limited by device memory because decoding happens
  locally in the browser.

Built by MITHAIGHAR TOUFIQ
