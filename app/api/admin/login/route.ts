import { NextRequest, NextResponse } from 'next/server';
import { findEmployeeByCredentials } from '@/lib/admin-users';
import { ADMIN_COOKIE } from '@/lib/admin-auth';
import { checkPassword, clearLoginFailures, loginBlockedFor, noteLoginFailure, signValue, SESSION_TTL_SECONDS } from '@/lib/admin-session';
import {
  PERMS_COOKIE,
  ADMIN_PERMISSIONS,
  encodePermissions,
} from '@/lib/admin-permissions';

// Main admins (full access). Both accounts get identical, complete rights.
// Credentials come only from env vars (ADMIN_DIVYA_EMAIL / ADMIN_DIVYA_PASSWORD,
// ADMIN_VIKRAM_EMAIL / ADMIN_VIKRAM_PASSWORD); an account without both is disabled.
function mainAdmins(): { email: string; password: string }[] {
  return [
    { email: process.env.ADMIN_DIVYA_EMAIL, password: process.env.ADMIN_DIVYA_PASSWORD }, // Divya Gate
    { email: process.env.ADMIN_VIKRAM_EMAIL, password: process.env.ADMIN_VIKRAM_PASSWORD }, // Vikram sir
  ]
    .filter((a): a is { email: string; password: string } => !!a.email && !!a.password)
    .map((a) => ({ email: a.email.trim().toLowerCase(), password: a.password }));
}

const clientIp = (req: NextRequest) => req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || req.headers.get('x-real-ip') || 'unknown';

export async function POST(request: NextRequest) {
  try {
    const { email, password } = await request.json();

    if (typeof email !== 'string' || typeof password !== 'string') {
      return NextResponse.json({ error: 'Invalid request' }, { status: 400 });
    }

    const normalizedEmail = email.trim().toLowerCase();
    // Too many wrong passwords from this address or for this account: wait.
    const keys = [`ip:${clientIp(request)}`, `email:${normalizedEmail}`];
    const wait = Math.max(...keys.map(loginBlockedFor));
    if (wait > 0) {
      return NextResponse.json(
        { error: `Too many attempts. Please try again in ${Math.ceil(wait / 60)} minute(s).` },
        { status: 429, headers: { 'Retry-After': String(wait) } },
      );
    }

    // 1) Main admin (full access) — matches any account in MAIN_ADMINS.
    const isMainAdmin = mainAdmins().some(
      (a) => a.email === normalizedEmail && checkPassword(password, a.password),
    );

    // 2) Otherwise, an employee account (limited access).
    const employee = isMainAdmin ? null : await findEmployeeByCredentials(email, password);

    if (!isMainAdmin && !employee) {
      keys.forEach(noteLoginFailure);
      return NextResponse.json({ error: 'Invalid email or password' }, { status: 401 });
    }
    keys.forEach(clearLoginFailures);

    const role = isMainAdmin ? 'admin' : 'employee';

    // Snapshot the account's permissions into the session cookie so proxy.ts and
    // API routes can authorize without re-reading the store. Permission changes
    // take effect on the employee's next login. Both cookies are signed.
    const permissions = isMainAdmin ? ADMIN_PERMISSIONS : employee!.permissions;

    const cookieOpts = {
      httpOnly: true,
      sameSite: 'lax' as const,
      path: '/',
      maxAge: SESSION_TTL_SECONDS,
      secure: process.env.NODE_ENV === 'production',
    };

    const response = NextResponse.json({ success: true, role });
    response.cookies.set(ADMIN_COOKIE, signValue(role), cookieOpts);
    response.cookies.set(PERMS_COOKIE, signValue(encodePermissions(permissions)), cookieOpts);
    return response;
  } catch {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 });
  }
}
