import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { campusNavigation, isNavigationActive } from './navigation';

export const Sidebar: React.FC<{ unreadCount: number }> = ({ unreadCount }) => {
  const { pathname } = useLocation();
  return (
    <aside className="sticky top-0 hidden h-dvh flex-col items-center border-r border-lake-light bg-lake px-2 py-4 text-white md:flex">
      <Link to="/map" className="mb-6 grid h-11 w-11 place-items-center rounded-[12px] bg-paper font-display text-[22px] font-bold text-lake" aria-label="此刻校园地图主页">此</Link>
      <nav className="grid w-full gap-2" aria-label="校园导航">
        {campusNavigation.map(({ path, label, icon: Icon }) => {
          const active = isNavigationActive(pathname, path);
          return (
            <Link key={path} to={path} aria-current={active ? 'page' : undefined}
              className={`relative grid min-h-12 place-items-center gap-0.5 rounded-[10px] px-1 py-1.5 transition-colors ${active ? 'bg-paper text-lake' : 'text-white/75 hover:bg-white/10 hover:text-white'}`}>
              <Icon size={20} aria-hidden="true" />
              <span className="text-[10px]">{label}</span>
              {path === '/notifications' && unreadCount > 0 && (
                <span aria-label={`${unreadCount} 条未读`} className="absolute right-1 top-1 rounded-full bg-danger px-1 text-[9px] leading-4 text-white">{Math.min(unreadCount, 99)}</span>
              )}
            </Link>
          );
        })}
      </nav>
    </aside>
  );
};
