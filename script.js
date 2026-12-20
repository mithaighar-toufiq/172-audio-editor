"use strict";
/* #172 Audio Editor - Advanced
   WebAudio editor. The sample track is synthesized in code (no media file).
   Uploads are decoded locally with decodeAudioData and never leave the
   device. Trimmed export is encoded as a real WAV file in JavaScript. */

var MAX_FILE_BYTES = 40 * 1024 * 1024;
var MIN_SELECTION = 0.1;
var STORAGE_KEY = "audioEditor172.settings.v1";

function clamp(v, lo, hi) {
  v = Number(v);
  if (!isFinite(v)) return lo;
  return Math.min(hi, Math.max(lo, v));
}
function escapeHtml(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function formatTime(sec) {
  sec = Math.max(0, Number(sec) || 0);
  var m = Math.floor(sec / 60);
  var s = sec - m * 60;
  var sText = s.toFixed(1);
  if (s < 10) sText = "0" + sText;
  return m + ":" + sText;
}
function formatBytes(bytes) {
  bytes = Math.max(0, Number(bytes) || 0);
  if (bytes < 1024) return Math.round(bytes) + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / (1024 * 1024)).toFixed(2) + " MB";
}
function validateAudioFile(file) {
  if (!file) return { ok: false, error: "No file selected." };
  var type = String(file.type || "");
  var name = String(file.name || "");
  var looksAudio = type.indexOf("audio/") === 0 ||
    /\.(wav|mp3|ogg|oga|m4a|aac|flac|webm|opus)$/i.test(name);
  if (!looksAudio) return { ok: false, error: "That file does not look like audio. Choose WAV, MP3, OGG or M4A." };
  if (typeof file.size === "number" && file.size > MAX_FILE_BYTES) {
    return { ok: false, error: "Audio file is larger than 40 MB. Choose a smaller file." };
  }
  if (typeof file.size === "number" && file.size === 0) return { ok: false, error: "That file is empty." };
  return { ok: true, error: "" };
}
/* Keep a trim selection inside [0,duration] with a minimum length. */
function clampTrim(start, end, duration) {
  duration = Math.max(0, Number(duration) || 0);
  if (duration <= 0) return { start: 0, end: 0 };
  var s = clamp(start, 0, duration);
  var e = clamp(end, 0, duration);
  if (e - s < MIN_SELECTION) {
    e = Math.min(duration, s + MIN_SELECTION);
    s = Math.max(0, e - MIN_SELECTION);
  }
  if (s > e) { var t = s; s = e; e = t; }
  return { start: s, end: e };
}

/* Synthesize the sample melody as raw PCM so it works (and exports) even
   before an AudioContext exists. Two voices: melody + soft bass. */
var MELODY = [
  /* [midi note, beats] - a simple original tune in C major */
  [72, 1], [76, 1], [79, 1], [76, 1], [81, 1.5], [79, 0.5], [76, 1], [74, 1],
  [72, 1], [74, 1], [76, 2], [0, 1],
  [69, 1], [72, 1], [76, 1], [72, 1], [74, 1.5], [72, 0.5], [69, 1], [67, 1],
  [64, 1], [67, 1], [72, 3], [0, 1]
];
var BASS = [48, 55, 53, 55, 48, 55, 53, 55, 45, 52, 53, 55, 48, 55, 48, 48];
function midiToFreq(midi) { return 440 * Math.pow(2, (midi - 69) / 12); }
function generateMelodySamples(sampleRate) {
  sampleRate = Math.round(clamp(sampleRate || 44100, 8000, 96000));
  var beatSec = 0.42;
  var totalBeats = MELODY.reduce(function (a, n) { return a + n[1]; }, 0);
  var total = Math.ceil(totalBeats * beatSec * sampleRate);
  var left = new Float32Array(total);
  var right = new Float32Array(total);
  var cursor = 0;
  MELODY.forEach(function (note) {
    var len = Math.round(note[1] * beatSec * sampleRate);
    if (note[0] > 0) {
      var f = midiToFreq(note[0]);
      for (var i = 0; i < len && cursor + i < total; i++) {
        var t = i / sampleRate;
        var env = Math.min(1, i / (0.012 * sampleRate)) *
          Math.exp(-2.2 * i / len) * (1 - i / len * 0.35);
        var v = (Math.sin(2 * Math.PI * f * t) * 0.62 +
                 Math.sin(2 * Math.PI * f * 2 * t) * 0.18 +
                 Math.sin(2 * Math.PI * f * 3 * t) * 0.06) * env * 0.8;
        left[cursor + i] += v;
        right[cursor + i] += v * 0.92;
      }
    }
    cursor += len;
  });
  /* bass line, one note per beat, quieter, slightly left */
  for (var b = 0; b < totalBeats; b++) {
    var midi = BASS[b % BASS.length];
    var bf = midiToFreq(midi);
    var start = Math.round(b * beatSec * sampleRate);
    var blen = Math.round(beatSec * sampleRate);
    for (var j = 0; j < blen && start + j < total; j++) {
      var bt = j / sampleRate;
      var benv = Math.min(1, j / (0.01 * sampleRate)) * Math.exp(-1.6 * j / blen);
      var bv = Math.sin(2 * Math.PI * bf * bt) * benv * 0.34;
      left[start + j] += bv;
      right[start + j] += bv * 0.8;
    }
  }
  /* soft clip to a safe ceiling */
  for (var k = 0; k < total; k++) {
    left[k] = Math.tanh(left[k]) * 0.92;
    right[k] = Math.tanh(right[k]) * 0.92;
  }
  return { channels: [left, right], sampleRate: sampleRate, duration: total / sampleRate };
}

/* Peak buckets for the waveform: [{min,max}] per bucket. */
function computePeaks(channelData, buckets) {
  buckets = Math.max(1, Math.round(buckets) || 1);
  var peaks = [];
  var n = channelData ? channelData.length : 0;
  for (var b = 0; b < buckets; b++) {
    var from = Math.floor(b * n / buckets);
    var to = Math.max(from + 1, Math.floor((b + 1) * n / buckets));
    var min = 0, max = 0;
    for (var i = from; i < to && i < n; i++) {
      var v = channelData[i];
      if (v < min) min = v;
      if (v > max) max = v;
    }
    peaks.push({ min: min, max: max });
  }
  return peaks;
}
function mixdownPeaks(channels, buckets) {
  if (!channels || !channels.length) return computePeaks(new Float32Array(0), buckets);
  if (channels.length === 1) return computePeaks(channels[0], buckets);
  var n = channels[0].length;
  var mono = new Float32Array(n);
  for (var i = 0; i < n; i++) {
    var sum = 0;
    for (var c = 0; c < channels.length; c++) sum += channels[c][i] || 0;
    mono[i] = sum / channels.length;
  }
  return computePeaks(mono, buckets);
}

/* Encode interleaved 16-bit PCM WAV. channels: array of Float32Array. */
function encodeWav(channels, sampleRate, gain) {
  if (!channels || !channels.length) throw new Error("No audio channels to encode.");
  sampleRate = Math.round(sampleRate) || 44100;
  gain = clamp(gain == null ? 1 : gain, 0, 2);
  var numCh = channels.length;
  var frames = channels[0].length;
  var bytesPerSample = 2;
  var blockAlign = numCh * bytesPerSample;
  var dataBytes = frames * blockAlign;
  var buffer = new ArrayBuffer(44 + dataBytes);
  var view = new DataView(buffer);
  function writeText(offset, text) {
    for (var i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  }
  writeText(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeText(8, "WAVE");
  writeText(12, "fmt ");
  view.setUint32(16, 16, true);            /* fmt chunk size */
  view.setUint16(20, 1, true);             /* PCM */
  view.setUint16(22, numCh, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);            /* bits per sample */
  writeText(36, "data");
  view.setUint32(40, dataBytes, true);
  var offset = 44;
  for (var i = 0; i < frames; i++) {
    for (var c = 0; c < numCh; c++) {
      var s = clamp((channels[c][i] || 0) * gain, -1, 1);
      view.setInt16(offset, Math.round(s < 0 ? s * 32768 : s * 32767), true);
      offset += 2;
    }
  }
  return buffer;
}
function sliceChannels(channels, sampleRate, startSec, endSec) {
  var from = Math.max(0, Math.floor(startSec * sampleRate));
  return channels.map(function (ch) {
    var to = Math.min(ch.length, Math.ceil(endSec * sampleRate));
    return ch.slice(from, Math.max(from, to));
  });
}
function estimateWavBytes(durationSec, sampleRate, numChannels) {
  return 44 + Math.round(durationSec * sampleRate) * numChannels * 2;
}

/* ---------------- State ---------------- */
var track = null; /* {name, source, channels, sampleRate, duration} */
var trim = { start: 0, end: 0 };
var settings = { gain: 0.9, speed: 1, loop: false, lowpass: false, lowpassFreq: 4000, highpass: false, highpassFreq: 120 };
var playhead = 0;          /* seconds, where playback is / will start */
var audioCtx = null;
var sourceNode = null;
var gainNode = null, lowNode = null, highNode = null;
var startedAtCtx = 0;      /* ctx time when current source started */
var startedAtOffset = 0;   /* track offset at that moment */
var playing = false;
var rafId = null;

var $ = function (id) { return document.getElementById(id); };
function setStatus(msg, isError) {
  var el = $("statusMsg");
  if (!el) return;
  el.textContent = msg;
  el.className = "status" + (isError ? " error" : "");
}
function saveSettings() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)); } catch (e) {}
}
function loadSettings() {
  try {
    var raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return false;
    var p = JSON.parse(raw);
    settings.gain = clamp(p.gain, 0, 1.5);
    settings.speed = clamp(p.speed, 0.5, 2);
    settings.loop = !!p.loop;
    settings.lowpass = !!p.lowpass;
    settings.lowpassFreq = clamp(p.lowpassFreq, 200, 12000);
    settings.highpass = !!p.highpass;
    settings.highpassFreq = clamp(p.highpassFreq, 40, 2000);
    return true;
  } catch (e) { return false; }
}

/* AudioContext is only created inside a user gesture (button click). */
function ensureContext() {
  if (audioCtx) {
    if (audioCtx.state === "suspended" && audioCtx.resume) audioCtx.resume();
    return audioCtx;
  }
  var AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  audioCtx = new AC();
  gainNode = audioCtx.createGain();
  lowNode = audioCtx.createBiquadFilter(); lowNode.type = "lowpass";
  highNode = audioCtx.createBiquadFilter(); highNode.type = "highpass";
  /* chain: source -> highpass -> lowpass -> gain -> destination */
  highNode.connect(lowNode); lowNode.connect(gainNode); gainNode.connect(audioCtx.destination);
  applySettingsToNodes();
  return audioCtx;
}
function applySettingsToNodes() {
  if (!audioCtx) return;
  if (gainNode) gainNode.gain.value = settings.gain;
  if (lowNode) lowNode.frequency.value = settings.lowpass ? settings.lowpassFreq : 20000;
  if (highNode) highNode.frequency.value = settings.highpass ? settings.highpassFreq : 10;
  if (sourceNode) {
    sourceNode.playbackRate.value = settings.speed;
    sourceNode.loop = settings.loop;
    if (settings.loop) { sourceNode.loopStart = trim.start; sourceNode.loopEnd = trim.end; }
  }
}
function currentPosition() {
  if (!track) return 0;
  if (!playing || !audioCtx) return playhead;
  var elapsed = (audioCtx.currentTime - startedAtCtx) * settings.speed;
  var pos = startedAtOffset + elapsed;
  if (settings.loop && trim.end > trim.start && pos >= trim.end) {
    var span = trim.end - trim.start;
    pos = trim.start + ((pos - trim.start) % span);
  }
  return clamp(pos, 0, track.duration);
}
function stopSource() {
  if (sourceNode) {
    try { sourceNode.onended = null; sourceNode.stop(); } catch (e) {}
    try { sourceNode.disconnect(); } catch (e) {}
    sourceNode = null;
  }
  playing = false;
  if (rafId && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
  rafId = null;
}
function play(fromSec) {
  if (!track) { setStatus("Load a track first.", true); return false; }
  var ctx = ensureContext();
  if (!ctx) { setStatus("WebAudio is not supported in this browser, so playback is unavailable. Trim and WAV export still work.", true); return false; }
  stopSource();
  var startAt = clamp(fromSec == null ? playhead : fromSec, 0, Math.max(0, track.duration - 0.05));
  if (startAt >= trim.end && !settings.loop) startAt = trim.start;
  var buffer = ctx.createBuffer(track.channels.length, track.channels[0].length, track.sampleRate);
  for (var c = 0; c < track.channels.length; c++) {
    var dest = buffer.getChannelData(c);
    dest.set(track.channels[c]);
  }
  sourceNode = ctx.createBufferSource();
  sourceNode.buffer = buffer;
  sourceNode.connect(highNode);
  applySettingsToNodes();
  sourceNode.onended = function () {
    if (!playing) return;
    playing = false;
    playhead = trim.start;
    updateTransport();
    drawWaveform();
    setStatus("Playback finished. Press Play to hear the selection again.");
  };
  startedAtCtx = ctx.currentTime;
  startedAtOffset = startAt;
  playhead = startAt;
  if (settings.loop) sourceNode.start(0, startAt);
  else sourceNode.start(0, startAt, Math.max(0.05, trim.end - startAt));
  playing = true;
  updateTransport();
  tick();
  setStatus("Playing " + track.name + " from " + formatTime(startAt) + ".");
  return true;
}
function pause() {
  if (!playing) return false;
  playhead = currentPosition();
  stopSource();
  updateTransport(); drawWaveform();
  setStatus("Paused at " + formatTime(playhead) + ".");
  return true;
}
function stop() {
  stopSource();
  playhead = trim.start;
  updateTransport(); drawWaveform();
  setStatus("Stopped. Playhead back at selection start " + formatTime(playhead) + ".");
  return true;
}
function tick() {
  if (!playing) return;
  playhead = currentPosition();
  updateTimeReadout();
  drawWaveform();
  if (typeof requestAnimationFrame === "function") rafId = requestAnimationFrame(tick);
}
function updateTimeReadout() {
  if ($("currentTime")) $("currentTime").textContent = formatTime(currentPosition());
  if ($("totalTime")) $("totalTime").textContent = formatTime(track ? track.duration : 0);
}
function updateTransport() {
  var has = !!track;
  $("playBtn").disabled = !has || playing;
  $("pauseBtn").disabled = !has || !playing;
  $("stopBtn").disabled = !has;
  $("exportBtn").disabled = !has;
  $("playSelectionBtn").disabled = !has;
  $("fullRangeBtn").disabled = !has;
  ["trimStart", "trimEnd", "trimStartNum", "trimEndNum"].forEach(function (id) { $(id).disabled = !has; });
  var pill = $("playState");
  pill.textContent = playing ? "Playing" : (has ? "Ready" : "Stopped");
  pill.className = "pill" + (playing ? " playing" : "");
  updateTimeReadout();
}

function setTrack(newTrack) {
  stopSource();
  track = newTrack;
  trim = { start: 0, end: track.duration };
  playhead = 0;
  $("trackName").textContent = track.name;
  $("trackMeta").textContent = track.source === "generated"
    ? "Generated sample melody, synthesized in code. Not a recording, no media file."
    : "Your uploaded file, decoded locally on this device. It was not uploaded anywhere.";
  ["trimStart", "trimEnd"].forEach(function (id) {
    $(id).min = "0"; $(id).max = String(track.duration.toFixed(2)); $(id).step = "0.01";
  });
  syncTrimControls();
  updateInfo();
  updateTransport();
  drawWaveform();
}
function loadSample() {
  var gen = generateMelodySamples(44100);
  setTrack({
    name: "Generated sample melody",
    source: "generated",
    channels: gen.channels,
    sampleRate: gen.sampleRate,
    duration: gen.duration
  });
  setStatus("Sample melody loaded (" + formatTime(gen.duration) + ", stereo, 44100 Hz). Press Play.");
  return true;
}
function handleFile(file) {
  var check = validateAudioFile(file);
  if (!check.ok) { setStatus(check.error, true); return false; }
  var ctx = ensureContext();
  if (!ctx) { setStatus("WebAudio is not supported in this browser, so files cannot be decoded here.", true); return false; }
  if (!file.arrayBuffer) { setStatus("This browser cannot read files as audio buffers.", true); return false; }
  setStatus("Decoding " + String(file.name || "audio file") + " locally...");
  file.arrayBuffer().then(function (buf) {
    return ctx.decodeAudioData(buf);
  }).then(function (decoded) {
    var channels = [];
    for (var c = 0; c < decoded.numberOfChannels; c++) {
      channels.push(new Float32Array(decoded.getChannelData(c)));
    }
    setTrack({
      name: String(file.name || "Uploaded audio"),
      source: "upload",
      channels: channels,
      sampleRate: decoded.sampleRate,
      duration: decoded.duration
    });
    setStatus("Loaded " + track.name + " (" + formatTime(track.duration) + ", " +
      track.sampleRate + " Hz, " + channels.length + " channel(s)). Press Play.");
  }).catch(function (err) {
    setStatus("Could not decode that audio file. It may be corrupt or an unsupported codec. (" +
      (err && err.message ? err.message : "decode error") + ")", true);
  });
  return true;
}

function setTrim(start, end, announce) {
  if (!track) return trim;
  trim = clampTrim(start, end, track.duration);
  if (playhead < trim.start || playhead > trim.end) playhead = trim.start;
  syncTrimControls();
  updateInfo();
  drawWaveform();
  applySettingsToNodes();
  if (announce) setStatus("Selection " + formatTime(trim.start) + " to " + formatTime(trim.end) +
    " (" + (trim.end - trim.start).toFixed(2) + " s).");
  return trim;
}
function syncTrimControls() {
  if (!track) return;
  $("trimStart").value = trim.start;
  $("trimEnd").value = trim.end;
  $("trimStartNum").value = trim.start.toFixed(2);
  $("trimEndNum").value = trim.end.toFixed(2);
  $("trimStartVal").textContent = trim.start.toFixed(2) + " s";
  $("trimEndVal").textContent = trim.end.toFixed(2) + " s";
  $("trimMeta").textContent = "Selection length: " + (trim.end - trim.start).toFixed(2) +
    " s of " + track.duration.toFixed(2) + " s total.";
}
function updateInfo() {
  if (!track) return;
  $("infoSource").textContent = track.source === "generated" ? "Generated in code" : "Uploaded file (local)";
  $("infoDuration").textContent = formatTime(track.duration) + " (" + track.duration.toFixed(2) + " s)";
  $("infoRate").textContent = track.sampleRate + " Hz";
  $("infoChannels").textContent = String(track.channels.length) +
    (track.channels.length === 1 ? " (mono)" : track.channels.length === 2 ? " (stereo)" : "");
  $("infoExport").textContent = formatBytes(
    estimateWavBytes(trim.end - trim.start, track.sampleRate, track.channels.length)) + " WAV";
}

function drawWaveform() {
  var canvas = $("waveCanvas");
  if (!canvas) return;
  var ctx = null;
  try { ctx = canvas.getContext("2d"); } catch (e) { ctx = null; }
  if (!ctx) return; /* headless/test environment: logic still works */
  var w = canvas.width, h = canvas.height, mid = h / 2;
  ctx.fillStyle = "#05100d"; ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = "rgba(147,201,187,0.35)"; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(0, mid); ctx.lineTo(w, mid); ctx.stroke();
  if (!track) {
    ctx.fillStyle = "#93c9bb";
    ctx.font = "16px sans-serif"; ctx.textAlign = "center";
    ctx.fillText("No track loaded - load the generated sample or upload audio", w / 2, mid - 10);
    return;
  }
  var buckets = Math.floor(w / 3);
  var peaks = mixdownPeaks(track.channels, buckets);
  var selX0 = trim.start / track.duration * w;
  var selX1 = trim.end / track.duration * w;
  ctx.fillStyle = "rgba(45,212,191,0.10)";
  ctx.fillRect(selX0, 0, Math.max(1, selX1 - selX0), h);
  for (var i = 0; i < peaks.length; i++) {
    var x = i * 3 + 1;
    var inSel = x >= selX0 && x <= selX1;
    ctx.fillStyle = inSel ? "#2dd4bf" : "rgba(147,201,187,0.4)";
    var top = mid + peaks[i].min * (mid - 8);
    var bottom = mid + peaks[i].max * (mid - 8);
    ctx.fillRect(x, top, 2, Math.max(1, bottom - top));
  }
  ctx.fillStyle = "#f0fdfa";
  [selX0, selX1].forEach(function (x) { ctx.fillRect(clamp(x, 0, w - 2), 0, 2, h); });
  var px = currentPosition() / track.duration * w;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(clamp(px, 0, w - 2), 0, 2, h);
}

function exportWav() {
  if (!track) { setStatus("Load a track before exporting.", true); return false; }
  try {
    var sliced = sliceChannels(track.channels, track.sampleRate, trim.start, trim.end);
    if (!sliced[0] || sliced[0].length === 0) { setStatus("Selection is empty. Widen the trim range.", true); return false; }
    var wav = encodeWav(sliced, track.sampleRate, settings.gain);
    var blob = new Blob([wav], { type: "audio/wav" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = "audio-editor-172-trim.wav";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    setStatus("Exported " + (trim.end - trim.start).toFixed(2) + " s as WAV (" +
      formatBytes(wav.byteLength) + ", volume " + Math.round(settings.gain * 100) + "% applied).");
    return true;
  } catch (err) {
    setStatus("Export failed: " + (err && err.message ? err.message : err), true);
    return false;
  }
}

function syncSettingControls() {
  $("gain").value = Math.round(settings.gain * 100);
  $("gainVal").textContent = Math.round(settings.gain * 100) + "%";
  $("speed").value = Math.round(settings.speed * 100);
  $("speedVal").textContent = settings.speed.toFixed(2) + "x";
  $("loopToggle").checked = settings.loop;
  $("lowpassToggle").checked = settings.lowpass;
  $("lowpassFreq").value = settings.lowpassFreq;
  $("lowpassVal").textContent = settings.lowpassFreq + " Hz";
  $("highpassToggle").checked = settings.highpass;
  $("highpassFreq").value = settings.highpassFreq;
  $("highpassVal").textContent = settings.highpassFreq + " Hz";
}
function onSettingsChanged() {
  syncSettingControls();
  saveSettings();
  /* Restart playback so speed/loop changes apply cleanly from the playhead. */
  if (playing) play(currentPosition());
  else applySettingsToNodes();
}

function init() {
  loadSettings();
  syncSettingControls();
  updateTransport();
  drawWaveform();

  $("sampleBtn").addEventListener("click", loadSample);
  $("fileInput").addEventListener("change", function (ev) {
    if (ev.target.files && ev.target.files[0]) handleFile(ev.target.files[0]);
    ev.target.value = "";
  });
  $("playBtn").addEventListener("click", function () { play(); });
  $("pauseBtn").addEventListener("click", pause);
  $("stopBtn").addEventListener("click", stop);
  $("playSelectionBtn").addEventListener("click", function () { play(trim.start); });
  $("exportBtn").addEventListener("click", exportWav);
  $("fullRangeBtn").addEventListener("click", function () {
    if (track) setTrim(0, track.duration, true);
  });
  $("trimStart").addEventListener("input", function (ev) { setTrim(Number(ev.target.value), trim.end, false); });
  $("trimEnd").addEventListener("input", function (ev) { setTrim(trim.start, Number(ev.target.value), false); });
  $("trimStart").addEventListener("change", function () { setTrim(trim.start, trim.end, true); });
  $("trimEnd").addEventListener("change", function () { setTrim(trim.start, trim.end, true); });
  $("trimStartNum").addEventListener("change", function (ev) {
    var v = Number(ev.target.value);
    if (!isFinite(v)) { setStatus("Start must be a number of seconds.", true); syncTrimControls(); return; }
    setTrim(v, trim.end, true);
  });
  $("trimEndNum").addEventListener("change", function (ev) {
    var v = Number(ev.target.value);
    if (!isFinite(v)) { setStatus("End must be a number of seconds.", true); syncTrimControls(); return; }
    setTrim(trim.start, v, true);
  });
  $("waveCanvas").addEventListener("click", function (ev) {
    if (!track) return;
    var rect = ev.target.getBoundingClientRect();
    var ratio = clamp((ev.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    playhead = clamp(ratio * track.duration, trim.start, trim.end);
    updateTimeReadout(); drawWaveform();
    setStatus("Playhead at " + formatTime(playhead) + ".");
    if (playing) play(playhead);
  });
  $("gain").addEventListener("input", function (ev) {
    settings.gain = clamp(Number(ev.target.value) / 100, 0, 1.5);
    syncSettingControls(); saveSettings(); applySettingsToNodes();
  });
  $("speed").addEventListener("input", function (ev) {
    settings.speed = clamp(Number(ev.target.value) / 100, 0.5, 2);
    syncSettingControls(); saveSettings();
  });
  $("speed").addEventListener("change", onSettingsChanged);
  $("loopToggle").addEventListener("change", function (ev) {
    settings.loop = !!ev.target.checked;
    onSettingsChanged();
    setStatus(settings.loop ? "Loop selection on." : "Loop selection off.");
  });
  $("lowpassToggle").addEventListener("change", function (ev) {
    settings.lowpass = !!ev.target.checked; syncSettingControls(); saveSettings(); applySettingsToNodes();
  });
  $("lowpassFreq").addEventListener("input", function (ev) {
    settings.lowpassFreq = clamp(ev.target.value, 200, 12000);
    syncSettingControls(); saveSettings(); applySettingsToNodes();
  });
  $("highpassToggle").addEventListener("change", function (ev) {
    settings.highpass = !!ev.target.checked; syncSettingControls(); saveSettings(); applySettingsToNodes();
  });
  $("highpassFreq").addEventListener("input", function (ev) {
    settings.highpassFreq = clamp(ev.target.value, 40, 2000);
    syncSettingControls(); saveSettings(); applySettingsToNodes();
  });
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
else init();

window.__app172 = {
  clamp: clamp, escapeHtml: escapeHtml, formatTime: formatTime, formatBytes: formatBytes,
  validateAudioFile: validateAudioFile, clampTrim: clampTrim,
  generateMelodySamples: generateMelodySamples, midiToFreq: midiToFreq,
  computePeaks: computePeaks, mixdownPeaks: mixdownPeaks,
  encodeWav: encodeWav, sliceChannels: sliceChannels, estimateWavBytes: estimateWavBytes,
  loadSample: loadSample, handleFile: handleFile, setTrim: setTrim,
  play: play, pause: pause, stop: stop, exportWav: exportWav,
  getTrack: function () { return track; },
  getTrim: function () { return trim; },
  getSettings: function () { return settings; },
  isPlaying: function () { return playing; },
  hasContext: function () { return !!audioCtx; }
};
