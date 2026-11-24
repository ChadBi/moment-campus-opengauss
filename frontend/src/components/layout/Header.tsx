import React from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Plus, Search } from 'lucide-react';
import { loginLink } from '../../utils/returnNavigation';
import { Avatar } from '../ui';
import { SchoolSwitcher } from './SchoolSwitcher';

interface HeaderProps {
  user?: { nickname: string; avatar_url?: string } | null;
}

export const Header: React.FC<HeaderProps> = ({ user }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const onSearchPage = location.pathname === '/search';

  return (
    <header className="sticky top-0 z-30 border-b border-line/60 bg-paper/95 backdrop-blur-sm">
      <div className="mx-auto grid max-w-[1680px] grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-2 px-3 py-2.5 md:flex md:gap-4 md:px-6 md:py-3">
        <div className="flex min-w-0 items-center gap-2 md:gap-4">
          <Link to="/map" className="shrink-0 whitespace-nowrap font-display text-[20px] font-bold leading-none tracking-wide text-lake md:text-[24px]">
            此刻校园
          </Link>
          <div className="min-w-0 border-l border-line pl-2 md:pl-4"><SchoolSwitcher /></div>
        </div>
        {!onSearchPage && <form
          role="search"
          className="col-span-2 row-start-2 flex h-9 items-center gap-2 rounded-[10px] border border-line bg-mist px-2.5 text-ink-sub focus-within:border-lake md:ml-auto md:w-56"
          onSubmit={(event) => {
            event.preventDefault();
            const value = new FormData(event.currentTarget).get('keyword')?.toString().trim();
            navigate(value ? '/search?' + new URLSearchParams({ keyword: value }) : '/search');
          }}
        >
          <button type="submit" aria-label="提交搜索" className="grid shrink-0 place-items-center"><Search size={16} /></button>
          <input name="keyword" aria-label="搜索帖子或地点" placeholder="搜索帖子或地点" className="w-full min-w-0 bg-transparent text-sm outline-none" />
        </form>}
        <div className={`col-start-2 row-start-1 flex shrink-0 items-center justify-end gap-1.5 ${onSearchPage ? "md:ml-auto" : ""}`}>
          <Link to="/publish" aria-label="发布此刻" className="inline-flex h-9 min-w-9 items-center justify-center gap-1.5 rounded-[10px] bg-lamp px-2 text-sm font-medium text-white transition-colors hover:bg-lamp-dark md:h-10 md:px-3">
            <Plus size={17} aria-hidden="true" />
            <span className="hidden md:inline">发布此刻</span>
          </Link>
          {user ? (
            <Link to="/profile" aria-label={`个人中心：${user.nickname}`} className="grid h-9 w-9 place-items-center overflow-hidden rounded-[10px] border border-line bg-paper hover:bg-paper-hover">
              <Avatar src={user.avatar_url} fallback={user.nickname.charAt(0)} size="sm" />
            </Link>
          ) : (
            <Link to={loginLink(location)} className="inline-flex h-9 items-center rounded-[10px] bg-lake px-2.5 text-sm font-medium text-white hover:bg-lake-dark md:px-3">登录</Link>
          )}
        </div>
      </div>
    </header>
  );
};
