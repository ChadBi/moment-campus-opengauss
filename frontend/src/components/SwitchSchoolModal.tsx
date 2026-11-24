import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Check, School as SchoolIcon, Search } from 'lucide-react';
import { Modal } from './ui/Modal';
import { Button } from './ui/Button';
import { useCampusStore } from '../store/useCampusStore';
import { useAuthStore } from '../store/useAuthStore';
import { useSwitchSchool } from '../hooks/useSchoolSync';
import { schoolsApi } from '../services/schools';
import { useUIStore } from '../store/useUIStore';
import { canWriteInCurrentSchool, getRegistrationSchoolId } from '../utils/campus-permission';
import { logger } from '../utils/logger';
import { sortSchoolsByCode } from '../utils/schoolDirectory';

interface SwitchSchoolModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialSchoolCode?: string;
}

export function SwitchSchoolModal({ isOpen, onClose, initialSchoolCode }: SwitchSchoolModalProps) {
  const { schools, currentSchoolId, setMemberships, setSchools, loadingSchools } = useCampusStore();
  const { isAuthenticated, user, updateUser } = useAuthStore();
  const switchSchool = useSwitchSchool();
  const showToast = useUIStore((state) => state.showToast);
  const queryClient = useQueryClient();

  const [keyword, setKeyword] = useState('');
  const [pendingCode, setPendingCode] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const confirmationRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    setKeyword('');
    setPendingCode(initialSchoolCode ?? null);
    setSwitchError(null);
  }, [isOpen, initialSchoolCode]);

  const pendingSchool = schools.find((school) => school.code === pendingCode);
  const registrationSchoolId = getRegistrationSchoolId(user);
  const isReturning = pendingSchool?.id === registrationSchoolId;
  const isPlatformAdmin = user?.role === 'super_admin';
  const canWriteAtTarget = pendingSchool && canWriteInCurrentSchool(user, pendingSchool.id);
  const directory = useMemo(() => sortSchoolsByCode(schools), [schools]);
  const term = keyword.trim().toLowerCase();
  const filtered = directory.filter((school) =>
    school.name.toLowerCase().includes(term) || school.code.toLowerCase().includes(term),
  );

  useEffect(() => {
    if (isOpen && pendingSchool) confirmationRef.current?.focus({ preventScroll: true });
  }, [isOpen, pendingSchool]);

  const reloadDirectory = async () => {
    setRetrying(true);
    try {
      setSchools(await schoolsApi.listSchools());
    } catch (error) {
      logger.error('加载学校列表失败:', error);
    } finally {
      setRetrying(false);
    }
  };

  const goBack = () => {
    setPendingCode(null);
    setSwitchError(null);
    requestAnimationFrame(() => searchRef.current?.focus());
  };

  const handleConfirm = async () => {
    if (!pendingSchool || !user || !isAuthenticated || switching) return;
    confirmationRef.current?.focus({ preventScroll: true });
    setSwitching(true);
    setSwitchError(null);
    try {
      const { membership } = await schoolsApi.joinSchool(pendingSchool.code);
      const key = ['memberships', user.id];
      await queryClient.cancelQueries({ queryKey: key });
      const memberships = isPlatformAdmin
        ? [...useCampusStore.getState().memberships.filter((item) => item.school_id !== membership.school_id), membership]
        : [membership];
      setMemberships(memberships);
      queryClient.setQueryData(key, memberships);

      if (!isPlatformAdmin) {
        // 切校接口已提交，使用返回的成员关系同步所属学校与注册学校。
        updateUser({ school_id: membership.school_id, registration_school_id: registrationSchoolId });
      }
      await switchSchool(pendingSchool.code);
      onClose();
      showToast(
        canWriteAtTarget
          ? `已切换到${pendingSchool.name}`
          : isReturning
            ? `已切回${pendingSchool.name}，完成校园认证后可参与互动`
            : `已切换到${pendingSchool.name}，当前仅可浏览`,
        'success',
      );
    } catch (error) {
      logger.error('切换学校失败:', error);
      const detail = (error as { response?: { data?: { detail?: unknown } } }).response?.data?.detail;
      setSwitchError(typeof detail === 'string' ? detail : '暂时无法切换学校，请重试。');
    } finally {
      setSwitching(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="切换学校"
      closeDisabled={switching}
      footer={pendingSchool && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button type="button" variant="text" size="sm" className="min-h-11 whitespace-nowrap" disabled={switching} onClick={goBack}>
            重新选校
          </Button>
          <Button type="button" size="sm" className="min-h-11 whitespace-nowrap" loading={switching} onClick={() => void handleConfirm()}>
            {switching ? '正在切换…' : '确认切换'}
          </Button>
        </div>
      )}
    >
      {pendingSchool ? (
        <div className="space-y-4">
          <div className="flex items-center gap-3">
            <div className="grid h-11 w-11 shrink-0 place-items-center rounded-[10px] bg-lake/10 text-lake">
              <SchoolIcon size={20} aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <p className="text-xs text-ink-muted">{isReturning ? '切回注册学校' : '切换到'}</p>
              <h3 ref={confirmationRef} tabIndex={-1} className="break-words text-lg font-semibold text-ink outline-none">{pendingSchool.name}</h3>
            </div>
          </div>
          {!isPlatformAdmin && (
            <div className="space-y-2 rounded-[10px] border border-line bg-mist px-3 py-3 text-sm leading-relaxed text-ink-sub">
              <p>你在当前学校发布的帖子、评论和评价会保留，作者将显示为匿名。切回时不会自动恢复署名。</p>
              <p>
                {canWriteAtTarget
                  ? '切回后，可使用原有的校园认证继续发布和互动。'
                  : isReturning
                    ? '切回后可完成校园认证，再发布和互动。'
                    : '注册学校的认证会保留。切换后仅可浏览，切回注册学校后可按认证状态发布和互动。'}
              </p>
            </div>
          )}
          {switchError && <p role="alert" className="rounded-[8px] border border-danger/25 bg-danger/5 p-3 text-sm text-danger">{switchError}</p>}
        </div>
      ) : (
        <>
          <label className="relative mb-3 block">
            <span className="sr-only">搜索学校</span>
            <Search size={16} className="pointer-events-none absolute left-3 top-3.5 text-ink-muted" aria-hidden="true" />
            <input
              ref={searchRef}
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              placeholder="搜索学校名称或代号"
              className="min-h-11 w-full rounded-[10px] border border-line bg-paper py-2 pl-9 pr-3 text-base text-ink placeholder:text-ink-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-lake"
            />
          </label>
          {schools.length === 0 ? (
            <div className="space-y-2 py-4 text-center text-sm text-ink-muted">
              <p role="status">{retrying || loadingSchools ? '正在加载学校列表…' : '学校列表暂时无法加载'}</p>
              {!retrying && !loadingSchools && <Button type="button" variant="secondary" size="sm" onClick={() => void reloadDirectory()}>重新加载</Button>}
            </div>
          ) : filtered.length === 0 ? (
            <p role="status" className="py-4 text-center text-sm text-ink-muted">未找到匹配的学校</p>
          ) : (
            <ul aria-label="可选学校" className="space-y-1">
              {filtered.map((school) => {
                const isCurrent = school.id === currentSchoolId;
                return (
                  <li key={school.id}>
                    <button
                      type="button"
                      disabled={isCurrent}
                      onClick={() => setPendingCode(school.code)}
                      className={`flex min-h-12 w-full items-center gap-3 rounded-[10px] px-2.5 py-2 text-left focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-lake ${isCurrent ? 'bg-mist' : 'hover:bg-paper-hover'}`}
                    >
                      <SchoolIcon size={17} className="shrink-0 text-lake" aria-hidden="true" />
                      <span className="min-w-0 flex-1 break-words text-sm font-medium text-ink">{school.name}</span>
                      {isCurrent ? (
                        <span className="flex shrink-0 items-center gap-1 text-xs text-lake"><Check size={13} aria-hidden="true" /> 当前</span>
                      ) : (
                        <ArrowRight size={15} className="shrink-0 text-ink-muted" aria-hidden="true" />
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </Modal>
  );
}
