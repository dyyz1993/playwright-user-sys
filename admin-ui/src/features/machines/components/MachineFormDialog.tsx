import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { LoaderCircle } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { ApiError } from '@/api/errors';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Form } from '@/components/ui/form';
import { useCreateMachine, useUpdateMachine } from '../api';
import { DEFAULT_MAX_INSTANCES } from '../constants';
import { machineFormSchema, type MachineFormInput, type MachineFormValues } from '../schemas';
import type { MachineEditable } from '../types';
import { toMachineBody, toMachineFormValues } from '../utils';
import { MachineBackendReadonly, MachineFormFields } from './MachineFormFields';

export type MachineFormDialogProps = {
  open: boolean;
  machine?: MachineEditable | null;
  onOpenChange: (open: boolean) => void;
  onCreated?: (id: string) => void;
};

type FormBodyProps = {
  machine?: MachineEditable | null;
  onOpenChange: (open: boolean) => void;
  onCreated?: (id: string) => void;
  onDirtyChange: (dirty: boolean) => void;
  onPendingChange: (pending: boolean) => void;
  onRequestClose: () => void;
};

function MachineFormBody({
  machine,
  onOpenChange,
  onCreated,
  onDirtyChange,
  onPendingChange,
  onRequestClose,
}: FormBodyProps) {
  const isEdit = Boolean(machine);
  const queryClient = useQueryClient();
  const createMutation = useCreateMachine();
  const updateMutation = useUpdateMachine();

  const defaultValues: MachineFormValues = machine
    ? toMachineFormValues(machine)
    : {
        hostname: '',
        ip: '',
        grpcPort: undefined,
        proxyPort: undefined,
        maxInstances: DEFAULT_MAX_INSTANCES,
        // 新增机器默认主力档（与后端列默认值一致）
        schedulingTier: 'primary',
      };

  const form = useForm<MachineFormInput, unknown, MachineFormValues>({
    resolver: zodResolver(machineFormSchema),
    mode: 'onBlur',
    reValidateMode: 'onChange',
    defaultValues,
  });

  const isSubmitting = createMutation.isPending || updateMutation.isPending;
  onDirtyChange(form.formState.isDirty);
  onPendingChange(isSubmitting);

  const onSubmit = async (values: MachineFormValues) => {
    // 档位随表单一起提交（新增机器落初始档位；编辑更新档位）。机器类型自报为准，不随表单提交
    const body = toMachineBody(values);
    if (isEdit && machine) {
      try {
        await updateMutation.mutateAsync({ id: machine.id, body });
        toast.success('机器配置已更新');
        onOpenChange(false);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '未知错误';
        toast.error(`保存失败：${msg}`, { duration: 6000 });
        if (err instanceof ApiError && err.status === 404) {
          onOpenChange(false);
          void queryClient.invalidateQueries({ queryKey: ['machines'] });
        }
      }
      return;
    }

    try {
      const res = await createMutation.mutateAsync(body);
      const newId = res.data?.id ?? '';
      onOpenChange(false);
      toast.success('机器已添加', {
        duration: 6000,
        description: newId ? `机器 ID：${newId}。把它配到机器端的 MACHINE_ID` : undefined,
        action: newId
          ? {
              label: '复制 ID',
              onClick: () => {
                void navigator.clipboard
                  .writeText(newId)
                  .then(() => toast.success('已复制'))
                  .catch(() => toast.error('复制失败，请手动复制'));
              },
            }
          : undefined,
      });
      if (newId) onCreated?.(newId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '未知错误';
      toast.error(`添加机器失败：${msg}`, { duration: 6000 });
      if (err instanceof ApiError && err.status === 409) {
        form.setError('ip', { type: 'server', message: msg });
        form.setFocus('ip');
      }
    }
  };

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="space-y-4">
        {isEdit && machine ? <MachineBackendReadonly backendType={machine.backendType} /> : null}
        <MachineFormFields control={form.control} isEdit={isEdit} isSubmitting={isSubmitting} />
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={isSubmitting}
            onClick={onRequestClose}
            data-testid="machine-form-cancel"
          >
            取消
          </Button>
          <Button type="submit" disabled={isSubmitting} data-testid="machine-form-submit">
            {isSubmitting ? <LoaderCircle aria-hidden className="h-4 w-4 animate-spin" /> : null}
            {isSubmitting ? (isEdit ? '保存中…' : '添加中…') : isEdit ? '保存' : '添加'}
          </Button>
        </DialogFooter>
      </form>
    </Form>
  );
}

export function MachineFormDialog({ open, machine, onOpenChange, onCreated }: MachineFormDialogProps) {
  const [discardOpen, setDiscardOpen] = useState(false);
  const stateRef = useState(() => ({ dirty: false, pending: false }))[0];

  const handleRequestClose = () => {
    if (stateRef.pending) return;
    if (stateRef.dirty) {
      setDiscardOpen(true);
      return;
    }
    onOpenChange(false);
  };

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) {
            handleRequestClose();
            return;
          }
          onOpenChange(true);
        }}
      >
        <DialogContent
          data-testid="machine-form"
          className="h-dvh max-w-none rounded-none sm:h-auto sm:max-w-lg sm:rounded-lg"
          onEscapeKeyDown={(event) => {
            if (stateRef.pending) {
              event.preventDefault();
              return;
            }
            if (stateRef.dirty) {
              event.preventDefault();
              setDiscardOpen(true);
            }
          }}
          onInteractOutside={(event) => {
            if (stateRef.pending) {
              event.preventDefault();
              return;
            }
            if (stateRef.dirty) {
              event.preventDefault();
              setDiscardOpen(true);
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>{machine ? '编辑机器' : '新增机器'}</DialogTitle>
            <DialogDescription>登记一台机器的主机名、IP、端口和实例上限</DialogDescription>
          </DialogHeader>
          {open ? (
            <MachineFormBody
              key={machine ? `edit-${machine.id}` : 'create'}
              machine={machine}
              onOpenChange={onOpenChange}
              onCreated={onCreated}
              onDirtyChange={(dirty) => {
                stateRef.dirty = dirty;
              }}
              onPendingChange={(pending) => {
                stateRef.pending = pending;
              }}
              onRequestClose={handleRequestClose}
            />
          ) : null}
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={discardOpen}
        onOpenChange={setDiscardOpen}
        title="放弃未保存的修改？"
        description="关闭后已填写的内容不会保存"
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
