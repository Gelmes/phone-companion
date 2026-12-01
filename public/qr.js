// Scan a QR code with the camera: resolves to its text, or null if closed. Uses the browser's
// BarcodeDetector where there is one (Android Chrome), else jsQR (/vendor/jsqr.js) on video frames.
let jsqr;
function loadJsQR() {
  jsqr ||= new Promise((ok, fail) => {
    const s = document.createElement('script');
    s.src = '/vendor/jsqr.js';
    s.onload = () => (window.jsQR ? ok(window.jsQR) : fail(new Error('QR decoder missing')));
    s.onerror = () => fail(new Error('QR decoder didn’t load'));
    document.head.append(s);
  });
  return jsqr;
}

async function detector() {
  if ('BarcodeDetector' in window) {
    try {
      if ((await BarcodeDetector.getSupportedFormats()).includes('qr_code')) {
        const d = new BarcodeDetector({ formats: ['qr_code'] });
        return async (video) => (await d.detect(video))[0]?.rawValue || null;
      }
    } catch {}
  }
  const decode = await loadJsQR();
  const c = document.createElement('canvas');
  const cx = c.getContext('2d', { willReadFrequently: true });
  return async (video) => {
    const w = video.videoWidth, h = video.videoHeight;
    if (!w || !h) return null;
    const k = Math.min(1, 720 / Math.max(w, h));   // smaller frames decode faster
    c.width = Math.round(w * k); c.height = Math.round(h * k);
    cx.drawImage(video, 0, 0, c.width, c.height);
    const img = cx.getImageData(0, 0, c.width, c.height);
    return decode(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' })?.data || null;
  };
}

export function scanQR({ title = 'Scan the QR code' } = {}) {
  return new Promise((resolve) => {
    const d = document.createElement('dialog');
    d.className = 'qr-scan';
    d.innerHTML = `<div class="qr-head"><b></b><button type="button" class="chip qr-close">Close</button></div>
      <video playsinline muted></video><p class="qr-msg">Point the camera at the code.</p>`;
    $(d, 'b').textContent = title;
    const video = $(d, 'video');
    let stream, done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      stream?.getTracks().forEach((t) => t.stop());
      d.close();
      resolve(v);
    };
    d.addEventListener('close', () => { d.remove(); finish(null); });
    $(d, '.qr-close').onclick = () => finish(null);
    document.body.append(d);
    d.showModal();
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
        if (done) { stream.getTracks().forEach((t) => t.stop()); return; }
        video.srcObject = stream;
        await video.play();
        const read = await detector();
        while (!done) {
          const text = await read(video).catch(() => null);
          if (text) { navigator.vibrate?.(20); finish(text); return; }
          await new Promise((r) => setTimeout(r, 200));
        }
      } catch (e) {
        $(d, '.qr-msg').textContent = e.name === 'NotAllowedError'
          ? 'Camera access was refused. Allow the camera for this site in the browser settings, or paste the link instead.'
          : `Can’t use the camera: ${e.message}`;
      }
    })();
  });
}

function $(root, sel) { return root.querySelector(sel); }
