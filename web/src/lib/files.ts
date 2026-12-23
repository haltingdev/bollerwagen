import { ApiError } from '../api';

/** 1234567 → '1,2 MB' */
export const fmtBytes = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.ceil(n / 1e3))} KB`).replace('.', ',');

export interface UploadedFile {
  id: number;
  name: string;
  contentType: string;
  size: number;
  createdAt: string;
  url: string;
  encrypted?: boolean;
}

export const MAX_MB = 25;
export const ACCEPT = 'image/jpeg,image/png,image/webp,image/gif,image/heic,application/pdf,text/plain,text/csv,.doc,.docx,.xls,.xlsx,.pptx,.odt,.ods';

/** Shrink large photos before the upload (long edge 2560 px); saves storage and data volume */
async function shrinkPhoto(file: File): Promise<File> {
  if (!['image/jpeg', 'image/webp'].includes(file.type) || file.size < 1.5 * 1024 * 1024) return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 2560 / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.size < 4 * 1024 * 1024) return file;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.85));
    if (!blob || blob.size >= file.size) return file;
    return new File([blob], file.name.replace(/\.(webp|jpe?g)$/i, '.jpg'), { type: 'image/jpeg' });
  } catch {
    return file;
  }
}

/** Upload a file (multipart), then attach it or use it as a document. `sensitive`: store it encrypted */
export async function uploadFile(file: File, opts: { sensitive?: boolean } = {}): Promise<UploadedFile> {
  const prepared = await shrinkPhoto(file);
  if (prepared.size > MAX_MB * 1024 * 1024) throw new ApiError(`„${file.name}“ ist zu groß (höchstens ${MAX_MB} MB)`, 413);
  const form = new FormData();
  form.append('file', prepared);
  const res = await fetch(opts.sensitive ? '/api/files?sensitive=1' : '/api/files', { method: 'POST', body: form });
  const body = (await res.json().catch(() => null)) as (UploadedFile & { error?: string }) | null;
  if (!res.ok) throw new ApiError(body?.error ?? `Fehler ${res.status}`, res.status);
  return body!;
}

export const fmtSize = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toLocaleString('de-DE', { maximumFractionDigits: 1 })} MB`);
export const isImage = (type: string) => type.startsWith('image/') && type !== 'image/heic';
