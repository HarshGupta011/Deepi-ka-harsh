// Web app URL of the Apps Script bound to the guest list sheet
// (apps-script/guest-id/Code.gs). Separate from the RSVP backend.
export const ID_SCRIPT_URL =
  process.env.NEXT_PUBLIC_ID_UPLOAD_SCRIPT_URL ||
  'https://script.google.com/macros/s/AKfycbzKzA75woT9EUtLhMqR-RgjpB7nYwMOCaM6Z0uG4OipgL3_nVu1vJlGdRzhm-xUIxbLiw/exec';

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_EDGE = 2000;
const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf'];

export interface PreparedFile {
  mimeType: string;
  data: string;
}

export interface IdUpload extends PreparedFile {
  key: string;
  id: string;
  firstName: string;
  lastName: string;
  phone: string;
}

function readAsBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(new Error('Could not read this file.'));
    reader.readAsDataURL(blob);
  });
}

// Phone photos are often 5-12 MB; resizing keeps uploads quick on mobile data.
function shrinkImage(file: File): Promise<Blob | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, MAX_EDGE / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      const ctx = canvas.getContext('2d');
      URL.revokeObjectURL(url);
      if (!ctx) return resolve(null);
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(resolve, 'image/jpeg', 0.85);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}

export async function prepareFile(file: File): Promise<PreparedFile> {
  const shrunk = file.type.startsWith('image/') ? await shrinkImage(file) : null;
  const blob: Blob = shrunk || file;
  if (!ALLOWED_TYPES.includes(blob.type)) throw new Error('Please choose a photo or a PDF.');
  if (blob.size > MAX_BYTES) throw new Error('This file is over 8 MB. A screenshot or photo of the ID will work.');
  return { mimeType: blob.type, data: await readAsBase64(blob) };
}

const ERRORS: Record<string, string> = {
  bad_key: 'This link is not valid. Please open the link from our WhatsApp message.',
  bad_type: 'Please choose a photo or a PDF.',
  too_large: 'This file is too large. A screenshot or photo of the ID will work.',
  invalid: 'Please check the name and mobile number and try again.',
};

const RETRY_MESSAGE = 'We could not confirm the upload. Please check your internet and try again.';

let jsonpCounter = 0;
function jsonpStatus(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const cb = `__idStatus${jsonpCounter++}`;
    const script = document.createElement('script');
    const finish = (saved: boolean) => {
      clearTimeout(timer);
      delete (window as unknown as Record<string, unknown>)[cb];
      script.remove();
      resolve(saved);
    };
    const timer = setTimeout(() => finish(false), 8000);
    (window as unknown as Record<string, unknown>)[cb] = (data: { saved?: boolean }) => finish(Boolean(data.saved));
    script.onerror = () => finish(false);
    script.src = `${url}&callback=${cb}`;
    document.body.appendChild(script);
  });
}

export async function uploadId(upload: IdUpload): Promise<void> {
  let result: { ok: boolean; error?: string } | null = null;
  try {
    // No Content-Type header: a "simple" request avoids a preflight Apps Script can't answer.
    const res = await fetch(ID_SCRIPT_URL, {
      method: 'POST',
      body: JSON.stringify({ action: 'upload', ...upload }),
    });
    result = await res.json();
  } catch {
    result = null;
  }
  if (result?.ok) return;
  if (result) throw new Error(ERRORS[result.error || ''] || RETRY_MESSAGE);

  // The response was unreadable, but the file may still have been saved.
  const statusUrl = `${ID_SCRIPT_URL}?action=status&id=${encodeURIComponent(upload.id)}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    await new Promise((r) => setTimeout(r, 3000));
    if (await jsonpStatus(statusUrl)) return;
  }
  throw new Error(RETRY_MESSAGE);
}
