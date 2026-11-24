import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { campusNavigation, isNavigationActive } from './navigation';

export const MobileNav: React.FC<{ unreadCount: number }> = ({ unreadCount }) => {
  const { pathname } = useLocation();
  return (
    <nav className="fixed inset-x-2 bottom-[max(0.375rem,env(safe-area-inset-bottom))] z-30 grid grid-cols-6 gap-0.5 rounded-[16px] border border-white/10 bg-lake/95 p-1 shadow-lg md:hidden" aria-label="移动端导航">
      {campusNavigation.map(({ path, label, icon: Icon }) => {
        const active = isNavigationActive(pathname, path);
        return (
          <Link key={path} to={path} aria-current={active ? 'page' : undefined}
            className={`relative grid min-h-11 place-content-center justify-items-center gap-0.5 rounded-[10px] text-[10px] transition-colors ${active ? 'bg-paper text-lake' : 'text-white/75'}`}>
            <Icon size={18} aria-hidden="true" />
            {label}
            {path === '/notifications' && unreadCount > 0 && (
              <span aria-label={`${unreadCount} 条未读`} className="absolute right-0.5 top-0.5 rounded-full bg-danger px-1 text-[9px] leading-4 text-white">{Math.min(unreadCount, 99)}</span>
            )}
          </Link>
        );
      })}
    </nav>
  );
};
