import { NextRequest, NextResponse } from 'next/server';

const API_BASE_URL = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000').replace(/\/+$/, '');

let cachedBeforeAfter: any = null;

export async function GET(req: NextRequest) {
  try {
    const res = await fetch(`${API_BASE_URL}/content/before-after`, {
      cache: 'no-store',
    });
    if (res.ok) {
      const data = await res.json();
      cachedBeforeAfter = data;
      return NextResponse.json(data);
    }
  } catch (e) {
    // Backend offline fallback
  }

  if (cachedBeforeAfter) {
    return NextResponse.json(cachedBeforeAfter);
  }

  return NextResponse.json({
    title: "DIGITS DON'T LIE",
    stat1Value: '15k+',
    stat1Label: 'Happy Customers',
    stat2Value: '20k+',
    stat2Label: 'Products Delivered',
    stat3Value: '100%',
    stat3Label: 'Quality Assured',
    disclaimer: '*based on Verified Brand Milestones & Customer Records, 2026',
    items: [
      {
        id: 'frizz-defense',
        beforeImage:
          'https://res.cloudinary.com/dqddawu42/image/upload/v1789820363/sensein/transformations/frizz-before.jpg',
        afterImage:
          'https://res.cloudinary.com/dqddawu42/image/upload/v1789820361/sensein/transformations/frizz-after.jpg',
        initialPos: 50,
      },
      {
        id: 'curl-moisture',
        beforeImage:
          'https://res.cloudinary.com/dqddawu42/image/upload/v1789820359/sensein/transformations/curls-before.jpg',
        afterImage:
          'https://res.cloudinary.com/dqddawu42/image/upload/v1789820358/sensein/transformations/curls-after.jpg',
        initialPos: 45,
      },
      {
        id: 'bond-repair',
        beforeImage:
          'https://res.cloudinary.com/dqddawu42/image/upload/v1789820366/sensein/transformations/men-before.jpg',
        afterImage:
          'https://res.cloudinary.com/dqddawu42/image/upload/v1789820364/sensein/transformations/men-after.jpg',
        initialPos: 50,
      },
    ],
    isActive: true,
  });
}

export async function PUT(req: NextRequest) {
  try {
    const body = await req.json();
    cachedBeforeAfter = body;

    const authHeader = req.headers.get('authorization') || '';
    try {
      const res = await fetch(`${API_BASE_URL}/content/before-after`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          ...(authHeader ? { Authorization: authHeader } : {}),
        },
        body: JSON.stringify(body),
      });
      if (res.ok) {
        const data = await res.json();
        cachedBeforeAfter = data;
        return NextResponse.json(data);
      }
    } catch (e) {
      // Backend offline fallback
    }

    return NextResponse.json(body);
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
