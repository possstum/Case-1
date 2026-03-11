import { withAuth } from 'next-auth/middleware';
import createIntlMiddleware from 'next-intl/middleware';
import { NextRequest, NextResponse } from 'next/server';
import { routing } from './i18n/routing';

const intlMiddleware = createIntlMiddleware(routing);

const authMiddleware = withAuth(
    function onSuccess(req) {
        return intlMiddleware(req);
    },
    {
        callbacks: {
            authorized: ({ token }) => token != null
        },
        pages: {
            signIn: '/login'
        }
    }
);

export default function middleware(req: NextRequest) {
    const isInternal = req.nextUrl.pathname.startsWith('/api/') ||
        req.nextUrl.pathname.startsWith('/_next/') ||
        req.nextUrl.pathname.includes('.');

    if (isInternal) {
        return NextResponse.next();
    }

    const protectedPaths = ['/for-you', '/likes', '/playlists'];

    // Normalize path to check authorization rules
    const pathWithoutLocale = req.nextUrl.pathname.replace(/^\/(en|ru)/, '');
    const isProtectedPath = protectedPaths.some((p) => pathWithoutLocale.startsWith(p));

    if (isProtectedPath) {
        // @ts-expect-error authMiddleware signature varies, but expects NextRequest
        return authMiddleware(req);
    }

    // Fallback to purely intl middleware for public paths
    return intlMiddleware(req);
}

export const config = {
    matcher: ['/((?!api|_next|.*\\..*).*)']
};
