// Photo resizing and voice recording.

export async function readPhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return { full: resize(img, 1024, 0.8), thumb: resize(img, 480, 0.6) };
  } catch {
    throw new Error("That photo couldn't be opened. Try another one.");
  } finally {
    URL.revokeObjectURL(url);
  }
}

function resize(img, max, quality) {
  const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(img.naturalWidth * scale);
  canvas.height = Math.round(img.naturalHeight * scale);
  canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", quality);
}

const RATE = 16000;

export async function startRecording() {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("Voice recording needs a secure (https) address.");
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    throw new Error("Microphone access is off. Allow it in your phone's settings, or type instead.");
  }
  const recorder = new MediaRecorder(stream);
  const chunks = [];
  recorder.ondataavailable = (e) => chunks.push(e.data);
  const stopped = new Promise((resolve) => (recorder.onstop = resolve));
  recorder.start();

  return async function stop() {
    if (recorder.state !== "inactive") recorder.stop();
    await stopped;
    stream.getTracks().forEach((t) => t.stop());
    const bytes = await new Blob(chunks, { type: recorder.mimeType }).arrayBuffer();
    try {
      // Browsers record in different formats, so convert everything to WAV.
      const audio = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(bytes);
      return { blob: wav(audio.getChannelData(0)), seconds: Math.max(1, Math.round(audio.duration)) };
    } catch {
      throw new Error("That recording didn't work. Try again.");
    }
  };
}

function wav(samples) {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const ascii = (at, s) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  ascii(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  ascii(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((s, i) => view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s)) * 0x7fff, true));
  return new Blob([view], { type: "audio/wav" });
}

export function dataUrlToBlob(url) {
  const bytes = atob(url.split(",")[1]);
  return new Blob([Uint8Array.from(bytes, (c) => c.charCodeAt(0))], { type: "image/jpeg" });
}
