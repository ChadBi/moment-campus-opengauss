import { Bell, Home, Map, MapPin, Search, User } from 'lucide-react';

export const campusNavigation = [
  { path: '/map', label: '地图', icon: Map },
  { path: '/home', label: '帖子', icon: Home },
  { path: '/locations', label: '地点', icon: MapPin },
  { path: '/search', label: '搜索', icon: Search },
  { path: '/notifications', label: '通知', icon: Bell },
  { path: '/profile', label: '我的', icon: User },
] as const;

export function isNavigationActive(pathname: string, target: string): boolean {
  return pathname === target || pathname.startsWith(target + '/') ||
    (target === '/home' && /^\/(posts\/|topics(?:\/|$)|hot-ranking$)/.test(pathname));
}
