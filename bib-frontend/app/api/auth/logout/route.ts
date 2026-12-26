import { NextResponse } from 'next/server';
import { SESSION_COOKIE } from '@/lib/auth';

export async function POST() {
  const response = NextResponse.json({ ok: true });
  response.cookies.set(SESSION_COOKIE, '', {
    httpOnly: true,
    secure: process.env.AUTH_COOKIE_SECURE !== 'false',
    sameSite: 'strict',
    maxAge: 0,
    path: '/',
  });
  return response;
}
