import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { verifyAdminRequest } from '@/lib/server-api-auth';

const MAX_PROXY_BYTES = 10 * 1024 * 1024;
const ALLOWED_MIME_PREFIXES = [
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
  'image/avif',
  'video/mp4',
  'video/webm',
  'video/quicktime',
];

function isValidDataUriOrHttps(val: string): boolean {
  if (/^data:(image\/(png|jpeg|jpg|webp|gif|avif)|video\/(mp4|webm|quicktime|x-m4v));base64,[A-Za-z0-9+/=]+$/i.test(val)) {
    return true;
  }
  if (/^https:\/\//i.test(val)) {
    try {
      const u = new URL(val);
      const h = u.hostname.toLowerCase();
      if (
        h === 'localhost' ||
        h === '127.0.0.1' ||
        h === '::1' ||
        /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)
      ) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export async function POST(req: NextRequest) {
  const auth = await verifyAdminRequest(req);
  if (!auth.ok) return auth.response;

  const cloudName = (process.env.CLOUDINARY_CLOUD_NAME || '').trim();
  const apiKey = (process.env.CLOUDINARY_API_KEY || '').trim();
  const apiSecret = (process.env.CLOUDINARY_API_SECRET || '').trim();

  if (!cloudName || !apiKey || !apiSecret) {
    return NextResponse.json(
      { success: false, error: 'Cloudinary credentials are not configured.' },
      { status: 500 },
    );
  }

  try {
    const folder = 'sensein/showcase';
    const timestamp = Math.floor(Date.now() / 1000);
    const stringToSign = `folder=${folder}&timestamp=${timestamp}${apiSecret}`;
    const signature = crypto.createHash('sha1').update(stringToSign).digest('hex');

    const contentType = req.headers.get('content-type') || '';
    let fileToUpload: any = null;
    let isVideoHint = false;

    if (contentType.includes('multipart/form-data')) {
      const incomingFormData = await req.formData();
      const candidate = incomingFormData.get('file');
      if (!(candidate instanceof File)) {
        return NextResponse.json({ success: false, error: 'Media file is required.' }, { status: 400 });
      }
      if (candidate.size > MAX_PROXY_BYTES) {
        return NextResponse.json(
          { success: false, error: 'File exceeds 10 MB proxy upload limit.' },
          { status: 413 },
        );
      }
      const mimeOk = ALLOWED_MIME_PREFIXES.some((m) => candidate.type.toLowerCase().startsWith(m));
      if (!mimeOk) {
        return NextResponse.json(
          { success: false, error: 'Unsupported media file type.' },
          { status: 400 },
        );
      }
      fileToUpload = candidate;
      isVideoHint =
        candidate.type.startsWith('video/') ||
        /\.(mp4|webm|mov|m4v|ogv)$/i.test(candidate.name);
    } else {
      const body = await req.json();
      const raw = String(body?.media || '').trim();
      if (!raw || !isValidDataUriOrHttps(raw)) {
        return NextResponse.json(
          { success: false, error: 'Media must be a valid image/video data URI or public HTTPS URL.' },
          { status: 400 },
        );
      }
      fileToUpload = raw;
      isVideoHint = raw.startsWith('data:video') || /\.(mp4|webm|mov|m4v)/i.test(raw);
    }

    const cloudinaryFormData = new FormData();
    cloudinaryFormData.append('file', fileToUpload);
    cloudinaryFormData.append('api_key', apiKey);
    cloudinaryFormData.append('timestamp', timestamp.toString());
    cloudinaryFormData.append('folder', folder);
    cloudinaryFormData.append('signature', signature);

    const endpoint = isVideoHint ? 'video' : 'auto';
    const res = await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/${endpoint}/upload`, {
      method: 'POST',
      body: cloudinaryFormData,
    });

    const data = await res.json();

    if (res.ok && data.secure_url) {
      return NextResponse.json({
        success: true,
        url: data.secure_url,
        publicId: data.public_id,
        format: data.format,
        resourceType: data.resource_type || (isVideoHint ? 'video' : 'image'),
      });
    }

    return NextResponse.json(
      { success: false, error: data?.error?.message || 'Failed to upload to Cloudinary' },
      { status: res.status || 500 },
    );
  } catch (err: any) {
    console.error('Next.js Cloudinary media upload error:', err);
    return NextResponse.json(
      { success: false, error: 'Internal server error during upload' },
      { status: 500 },
    );
  }
}
