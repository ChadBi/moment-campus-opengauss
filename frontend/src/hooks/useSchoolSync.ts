import { useEffect, useRef, useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { schoolsApi } from '../services/schools';
import { useCampusStore } from '../store/useCampusStore';
import { useAuthStore } from '../store/useAuthStore';
import { useUIStore } from '../store/useUIStore';

/**
 * TEN-03.2: 学校同步 Hook
 *
 * 职责：
 * 1. 应用启动时拉取公开学校目录（无需登录）
 * 2. 登录用户拉取 me/memberships，按以下优先级确定当前学校：
 *    a. URL ?school=code 参数（深链接，最高优先级）
 *    b. store 中已持久化的 currentSchoolCode
 *    c. memberships 中的 is_default=true
 *    d. memberships 第一个 active
 *    e. user.school_id 对应学校
 * 3. 监听 URL ?school 变化，自动切换学校
 * 4. 切换学校时：
 *    - cancelQueries：取消所有进行中请求（避免 A→B→A 闪现）
 *    - removeQueries：清除旧学校缓存（按 ['school', oldSchoolId] 前缀精确清理）
 *    - 设置新的 currentSchoolCode（触发 Axios 拦截器注入 X-School-Code）
 *
 * 用法：在根组件 <AppRoutes/> 内最外层调用一次。
 */
export function useSchoolSync(): void {
  const queryClient = useQueryClient();
  const { pathname, hash } = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const isAuthPage = ['/login', '/register', '/forgot-password'].includes(pathname);
  const replaceSchoolInUrl = useCallback((code: string) => {
    if (isAuthPage) return;
    const next = new URLSearchParams(searchParams);
    next.set('school', code);
    navigate({ pathname, search: next.toString(), hash }, { replace: true });
  }, [hash, isAuthPage, navigate, pathname, searchParams]);
  const {
    schools,
    setSchools,
    memberships,
    setMemberships,
    setCurrentSchool,
    currentSchoolId,
    currentSchoolCode,
    ensureValidSchool,
    setLoadingSchools,
    setLoadingMemberships,
    loadingMemberships,
    init,
  } = useCampusStore();

  useEffect(() => {
    init();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const { isAuthenticated, user } = useAuthStore();
  const prevSchoolIdRef = useRef<number | null>(currentSchoolId);
  const hasBootstrappedRef = useRef(false);

  // ----------------------------------------------------------
  // 1. 拉取公开学校目录（始终拉，不依赖登录状态）
  // ----------------------------------------------------------
  const schoolsQuery = useQuery({
    queryKey: ['schools', 'directory'],
    queryFn: async () => {
      setLoadingSchools(true);
      try {
        const list = await schoolsApi.listSchools();
        setSchools(list);
        return list;
      } finally {
        setLoadingSchools(false);
      }
    },
    staleTime: 5 * 60 * 1000,
  });

  // ----------------------------------------------------------
  // 2. 登录后拉取 memberships
  // ----------------------------------------------------------
  useQuery({
    queryKey: ['memberships', user?.id ?? 'anonymous'],
    queryFn: async ({ signal }) => {
      if (!isAuthenticated) return [];
      setLoadingMemberships(true);
      try {
        const list = await schoolsApi.listMyMemberships(signal);
        if (!signal.aborted) setMemberships(list);
        return list;
      } finally {
        setLoadingMemberships(false);
      }
    },
    enabled: isAuthenticated,
    staleTime: 60 * 1000,
  });

  // ----------------------------------------------------------
  // 3. 启动 bootstrap：根据 URL ?school / 持久化 / 默认学校确定当前学校
  // ----------------------------------------------------------
  useEffect(() => {
    // 首页先由路由决定目标校区，再根据重定向后的 URL 初始化。
    if (pathname === '/') return;
    if (hasBootstrappedRef.current) return;
    if (schoolsQuery.isLoading || schools.length === 0) return;
    // 认证用户需等待 memberships 加载完成，避免选到无权限的学校
    // （如持久化/URL 中残留了用户未加入的学校 code）
    if (isAuthenticated && loadingMemberships) return;

    hasBootstrappedRef.current = true;

    const urlSchoolCode = searchParams.get('school');
    const candidates: Array<{ code: string; source: string }> = [];

    // 认证非 super_admin 用户可访问的学校 code 集合（用于过滤无权限候选）
    const isSuperAdmin = user?.role === 'super_admin';
    const accessibleCodes =
      isAuthenticated && !isSuperAdmin && memberships.length > 0
        ? new Set(
            memberships
              .filter((m) => m.status === 'active')
              .map((m) => m.school.code)
          )
        : null;

    if (urlSchoolCode) {
      // 认证用户：URL 候选需在可访问集合中（super_admin 除外）
      if (!accessibleCodes || accessibleCodes.has(urlSchoolCode)) {
        candidates.push({ code: urlSchoolCode, source: 'url' });
      }
    }
    if (currentSchoolCode) {
      if (!accessibleCodes || accessibleCodes.has(currentSchoolCode)) {
        candidates.push({ code: currentSchoolCode, source: 'persisted' });
      }
    }
    if (isAuthenticated && memberships.length > 0) {
      const def = memberships.find(
        (m) => m.is_default && m.status === 'active'
      );
      if (def) {
        candidates.push({ code: def.school.code, source: 'default' });
      }
      const first = memberships.find((m) => m.status === 'active');
      if (first) {
        candidates.push({ code: first.school.code, source: 'first-active' });
      }
    }
    if (user?.school_id) {
      const userSchool = schools.find((s) => s.id === user.school_id);
      if (userSchool) {
        candidates.push({ code: userSchool.code, source: 'user.school_id' });
      }
    }
    // 游客的指定学校不可用时也允许回退到公开目录的第一所学校。
    if (candidates.length === 0 || !isAuthenticated) {
      candidates.push({ code: schools[0].code, source: 'fallback' });
    }

    for (const candidate of candidates) {
      const target = schools.find((s) => s.code === candidate.code);
      if (target) {
        setCurrentSchool(target);
        // 同步 URL（仅当 URL 没有该 code 时才写入，避免无谓的 history push）
        if (searchParams.get('school') !== target.code) {
          replaceSchoolInUrl(target.code);
        }
        return;
      }
    }
  }, [
    pathname,
    schools,
    schoolsQuery.isLoading,
    isAuthenticated,
    loadingMemberships,
    memberships,
    user,
    currentSchoolCode,
    searchParams,
    replaceSchoolInUrl,
    setCurrentSchool,
  ]);

  // ----------------------------------------------------------
  // 4. 监听 URL ?school= 变化，触发学校切换
  // ----------------------------------------------------------
  useEffect(() => {
    if (pathname === '/') return;
    const urlCode = searchParams.get('school');
    if (!urlCode) return;
    if (urlCode === currentSchoolCode) return;
    // 找到对应学校并切换
    const target = schools.find((s) => s.code === urlCode);
    if (!target) {
      // 学校不存在（可能未加载完或 code 错误），静默忽略
      return;
    }
    setCurrentSchool(target);
  }, [pathname, searchParams, currentSchoolCode, schools, setCurrentSchool]);

  // ----------------------------------------------------------
  // 5. 切换学校时取消进行中请求 + 清除旧缓存
  // ----------------------------------------------------------
  useEffect(() => {
    const prevId = prevSchoolIdRef.current;
    const nextId = currentSchoolId;
    if (prevId === nextId) return;
    prevSchoolIdRef.current = nextId;

    if (prevId !== null) {
      // 取消所有进行中查询（按 ['school', prevId] 前缀）
      // React Query v5：cancelQueries 接受 predicate
      queryClient.cancelQueries({
        predicate: (q) => {
          const key = q.queryKey;
          return Array.isArray(key) && key[0] === 'school' && key[1] === prevId;
        },
      });
      // 清除旧学校缓存（避免 A→B→A 时回到 A 闪现旧数据后 refetch）
      queryClient.removeQueries({
        predicate: (q) => {
          const key = q.queryKey;
          return Array.isArray(key) && key[0] === 'school' && key[1] === prevId;
        },
      });
    }
    // 新学校的查询会因为 queryKey 变化自动触发
  }, [currentSchoolId, queryClient]);

  // ----------------------------------------------------------
  // 6. 登录态变化时：登录后 ensureValidSchool；登出时 clear
  // ACC-01.4: super_admin 可访问所有学校，不调用 ensureValidSchool
  // ----------------------------------------------------------
  const prevAuthRef = useRef(isAuthenticated);
  const prevUserIdRef = useRef(user?.id);
  const isFirstAuthBootstrapRef = useRef(false);

  useEffect(() => {
    // 登出时：清除学校上下文，避免旧用户的 currentSchoolCode 残留给新用户
    if (prevAuthRef.current && !isAuthenticated) {
      useCampusStore.getState().clearSchool();
      isFirstAuthBootstrapRef.current = false;
    }
    // 标记"刚登录"：isAuthenticated 从 false→true（正常登录流程）时首次 bootstrap 不弹提示
    if (!prevAuthRef.current && isAuthenticated) {
      isFirstAuthBootstrapRef.current = true;
    }
    prevAuthRef.current = isAuthenticated;

    // 标记"换号登录"：user.id 变化（如已登录状态下直接在登录页换号登录）也视为新登录初始化
    const currentUserId = user?.id;
    if (currentUserId && currentUserId !== prevUserIdRef.current) {
      isFirstAuthBootstrapRef.current = true;
      // 换号时也清一次学校，避免旧账号学校残留
      useCampusStore.getState().clearSchool();
    }
    prevUserIdRef.current = currentUserId;
  }, [isAuthenticated, user?.id]);

  useEffect(() => {
    if (!isAuthenticated || memberships.length === 0) return;
    // super_admin 可访问所有学校，跳过 ensureValidSchool 避免被回退
    const isSuperAdmin = user?.role === 'super_admin';
    if (isSuperAdmin) return;

    // prevCode 用实时 store 值（而非 effect 闭包捕获值）：
    // 注册/登录瞬间 setCurrentSchool 与本次 effect 可能在同一次渲染竞态，
    // 闭包旧值会导致"未真正回退"也误判并弹出无权限提示
    const prevCode = useCampusStore.getState().currentSchoolCode;
    ensureValidSchool();
    // ensureValidSchool 可能将无权限学校回退到默认学校，
    // 需同步 URL 避免第 4 步 URL 监听器把学校切回无权限值
    const newCode = useCampusStore.getState().currentSchoolCode;
    if (
      newCode &&
      newCode !== prevCode &&
      searchParams.get('school') !== newCode
    ) {
      replaceSchoolInUrl(newCode);
      // 仅非首次登录初始化时才弹提示：刚登录时切换到正确学校是正常初始化，不提示"无权限"
      // （避免用户每次切换账号登录都看到误导性的"您没有该学校的访问权限"提示）
      if (!isFirstAuthBootstrapRef.current) {
        const fallbackName = useCampusStore.getState().currentSchoolName;
        useUIStore.getState().showToast(
          `您没有该学校的访问权限，已切换回 ${fallbackName}`,
          'info'
        );
      }
      isFirstAuthBootstrapRef.current = false;
    }
  }, [
    isAuthenticated,
    memberships,
    ensureValidSchool,
    currentSchoolCode,
    searchParams,
    replaceSchoolInUrl,
    user,
  ]);
}

/**
 * TEN-03.3: 切换学校的方法封装
 *
 * - 登录用户：可选是否同时设为默认学校
 * - 切换后写入 URL ?school=code，触发 useSchoolSync 中的 effect
 * - 由调用方决定是否同时调用 PUT /me/default-school
 */
export function useSwitchSchool() {
  const { pathname, search, hash } = useLocation();
  const navigate = useNavigate();
  const { showToast } = useUIStore();

  return useCallback(
    async (code: string, setAsDefault = false) => {
      const { isAuthenticated, user } = useAuthStore.getState();
      const { schools, memberships, currentSchoolCode, setCurrentSchool } = useCampusStore.getState();
      const target = schools.find((school) => school.code === code);
      if (!target) return;

      if (isAuthenticated && user?.role !== 'super_admin' && !memberships.some(
        (membership) => membership.school.code === code && membership.status === 'active',
      )) {
        showToast('您没有该学校的访问权限', 'error');
        return;
      }

      const next = new URLSearchParams(search);
      next.set('school', code);

      // 详情和编辑参数绑定原学校，切校后回到目标学校的对应入口。
      const listPath = pathname.match(/^\/(posts|locations|topics)\/[^/]+\/?$/)?.[1];
      const destination = listPath === 'posts' ? '/home' : listPath ? `/${listPath}` : pathname;
      if (destination === '/map' || destination === '/locations') next.delete('location');
      if (destination === '/search') {
        next.delete('category_id');
        next.delete('location_id');
      }
      if (destination === '/publish') next.delete('edit');

      navigate({ pathname: destination, search: next.toString(), hash: destination === pathname ? hash : '' });
      if (currentSchoolCode !== code) setCurrentSchool(target);

      if (isAuthenticated && setAsDefault) {
        try {
          await schoolsApi.setDefaultSchool(target.id);
          showToast(`已将 ${target.name} 设为默认学校`, 'success');
        } catch {
          showToast('设置默认学校失败，请稍后重试', 'error');
        }
      }
    },
    [hash, navigate, pathname, search, showToast],
  );
}
