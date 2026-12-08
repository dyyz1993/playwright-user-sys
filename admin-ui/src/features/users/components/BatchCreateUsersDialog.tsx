import { zodResolver } from '@hookform/resolvers/zod';
import { useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { generateRandomPassword } from '@/lib/password';
import { useBatchCreateUsers } from '../api';
import { BATCH_CREATE_DEFAULT_COUNT } from '../constants';
import {
  batchCreateUsersFormSchema,
  type BatchCreateUsersFormInput,
  type BatchCreateUsersFormValues,
} from '../schemas';
import type { BatchCreateRow } from '../types';
import { buildBatchUsernames, buildCreateUserBody } from '../utils';
import { BatchCreateFormFields } from './BatchCreateFormFields';
import { BatchCreateResult } from './BatchCreateResult';

export type BatchCreateUsersDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

function createDefaultInput(initialPwd: string): BatchCreateUsersFormInput {
  return {
    count: String(BATCH_CREATE_DEFAULT_COUNT),
    prefix: '',
    role: 'user',
    credits: '0',
    passwordMode: 'random',
    password: initialPwd,
  };
}

export function BatchCreateUsersDialog({ open, onOpenChange }: BatchCreateUsersDialogProps) {
  const batchMutation = useBatchCreateUsers();
  const [phase, setPhase] = useState<'form' | 'running' | 'result'>('form');
  const [initialPwd, setInitialPwd] = useState(() => generateRandomPassword());
  const [discardOpen, setDiscardOpen] = useState(false);

  const [total, setTotal] = useState(0);
  const [rows, setRows] = useState<BatchCreateRow[]>([]);
  const [currentUsername, setCurrentUsername] = useState<string | null>(null);
  const [stopped, setStopped] = useState(false);
  const [stopping, setStopping] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const form = useForm<BatchCreateUsersFormInput, unknown, BatchCreateUsersFormValues>({
    resolver: zodResolver(batchCreateUsersFormSchema),
    mode: 'onBlur',
    defaultValues: createDefaultInput(initialPwd),
  });

  useEffect(() => {
    if (!open) return;
    const nextPwd = generateRandomPassword();
    setInitialPwd(nextPwd);
    setPhase('form');
    setDiscardOpen(false);
    setTotal(0);
    setRows([]);
    setCurrentUsername(null);
    setStopped(false);
    setStopping(false);
    abortRef.current = null;
    form.reset(createDefaultInput(nextPwd));
  }, [open, form]);

  const values = form.watch();
  const hasChanges =
    String(values.count) !== String(BATCH_CREATE_DEFAULT_COUNT) ||
    values.prefix !== '' ||
    values.role !== 'user' ||
    String(values.credits) !== '0' ||
    values.passwordMode !== 'random' ||
    values.password !== initialPwd;

  const requestClose = () => {
    if (phase === 'running') return;
    if (phase === 'form' && hasChanges) {
      setDiscardOpen(true);
      return;
    }
    onOpenChange(false);
  };

  const onSubmit = async (parsed: BatchCreateUsersFormValues) => {
    const usernames = buildBatchUsernames(parsed.prefix, parsed.count);
    const bodies = usernames.map((username) =>
      buildCreateUserBody({
        username,
        password: parsed.passwordMode === 'shared' ? parsed.password : generateRandomPassword(),
        role: parsed.role,
        credits: parsed.credits,
      })
    );

    const controller = new AbortController();
    abortRef.current = controller;
    setPhase('running');
    setTotal(bodies.length);
    setRows([]);
    setStopped(false);
    setStopping(false);
    setCurrentUsername(usernames[0] ?? null);

    try {
      const summary = await batchMutation.mutateAsync({
        bodies,
        signal: controller.signal,
        onProgress: (row, index) => {
          setRows((prev) => [...prev, row]);
          setCurrentUsername(usernames[index + 1] ?? null);
        },
      });
      setRows(summary.rows);
      setStopped(summary.stopped);
      setCurrentUsername(null);
      setPhase('result');

      const succeeded = summary.rows.filter((r) => r.ok).length;
      const failed = summary.rows.length - succeeded;
      if (summary.rateLimited) {
        toast.error(`操作太频繁，已创建 ${succeeded} 个，请稍后再试`, { duration: 6000 });
      } else if (failed === 0 && !summary.stopped) {
        toast.success(`已创建 ${succeeded} 个用户`);
      } else if (succeeded === 0) {
        toast.error(`批量创建失败：成功 0 个，失败 ${failed} 个`, { duration: 6000 });
      } else {
        toast(`成功 ${succeeded} 个，失败 ${failed} 个`, { duration: 6000 });
      }
    } catch {
      setPhase('result');
    }
  };

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) requestClose();
        }}
      >
        <DialogContent
          data-testid="users-batch-create-dialog"
          data-state={phase}
          showCloseButton={phase !== 'running'}
          className="sm:max-w-[640px]"
          onEscapeKeyDown={(event) => {
            if (phase === 'running') event.preventDefault();
          }}
          onInteractOutside={(event) => {
            if (phase === 'running') event.preventDefault();
          }}
        >
          <DialogHeader>
            <DialogTitle>批量创建用户</DialogTitle>
          </DialogHeader>

          {phase === 'form' ? (
            <BatchCreateFormFields form={form} onCancel={requestClose} onSubmit={onSubmit} />
          ) : (
            <BatchCreateResult
              phase={phase}
              total={total}
              currentUsername={currentUsername}
              rows={rows}
              stopped={stopped}
              stopping={stopping}
              onStop={() => {
                setStopping(true);
                abortRef.current?.abort();
              }}
              onClose={() => onOpenChange(false)}
            />
          )}
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={discardOpen}
        onOpenChange={setDiscardOpen}
        title="放弃未保存的修改？"
        description="关闭后已填写的内容不会保存。"
        cancelText="继续编辑"
        confirmText="放弃"
        destructive
        onConfirm={() => {
          setDiscardOpen(false);
          onOpenChange(false);
        }}
        testId="discard-dialog"
      />
    </>
  );
}
