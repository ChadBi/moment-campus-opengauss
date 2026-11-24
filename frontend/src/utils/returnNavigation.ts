import type { NavigateFunction } from 'react-router-dom';

type RouteAddress = { pathname: string; search: string; hash: string };
const authPaths = new Set(['/login', '/register', '/forgot-password']);

export function loginLink(location: RouteAddress): string {
  if (authPaths.has(location.pathname)) return '/login';
  const params = new URLSearchParams({
    redirect: location.pathname + location.search + location.hash,
  });
  const school = new URLSearchParams(location.search).get('school');
  if (school) params.set('school', school);
  return `/login?${params}`;
}

export function safeReturnPath(value: string | null): string {
  if (!value?.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return '/';
  const base = 'https://campus.local';
  const target = new URL(value, base);
  if (target.origin !== base || authPaths.has(target.pathname.replace(/\/$/, ''))) return '/';
  return target.pathname + target.search + target.hash;
}

export function returnToPosts(navigate: NavigateFunction, school?: string | null): void {
  if (window.history.state?.idx > 0) {
    navigate(-1);
    return;
  }
  navigate(school ? `/home?${new URLSearchParams({ school })}` : '/home', { replace: true });
}
