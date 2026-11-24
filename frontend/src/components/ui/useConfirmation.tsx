import { useEffect, useRef, useState } from 'react';
import { Button } from './Button';
import { Modal } from './Modal';

export function useConfirmation() {
  const [message, setMessage] = useState<string | null>(null);
  const pending = useRef<((accepted: boolean) => void) | null>(null);

  useEffect(() => () => {
    pending.current?.(false);
    pending.current = null;
  }, []);

  const confirm = (message: string) => new Promise<boolean>((resolve) => {
    if (pending.current) {
      resolve(false);
      return;
    }
    pending.current = resolve;
    setMessage(message);
  });

  const finish = (accepted: boolean) => {
    const resolve = pending.current;
    pending.current = null;
    setMessage(null);
    resolve?.(accepted);
  };

  const confirmationDialog = (
    <Modal
      isOpen={message !== null}
      onClose={() => finish(false)}
      title="确认操作"
      size="sm"
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => finish(false)}>取消</Button>
          <Button type="button" onClick={() => finish(true)}>确认</Button>
        </div>
      }
    >
      <p className="whitespace-pre-line text-sm leading-relaxed text-ink">{message}</p>
    </Modal>
  );

  return { confirm, confirmationDialog };
}
