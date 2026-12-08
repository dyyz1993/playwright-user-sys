import { zodResolver } from '@hookform/resolvers/zod';
import { X } from 'lucide-react';
import { type RefObject, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { toApiError } from '@/api/errors';
import type { CreatedPlaygroundUser } from '../api';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { ignoreToastOutside } from '@/components/ui/toast-outside';
import { generateRandomPassword } from '@/lib/password';
import { quickCreateUserFormSchema, type QuickCreateUserFormData, type QuickCreateUserFormInput } from '../schemas';
import type { QuickCreateUserPayload } from '../types';
import { buildCreateUserBody } from '../utils';
import { FocusReturnConfirmDialog } from './FocusReturnConfirmDialog';
import { QuickCreateUserForm } from './QuickCreateUserForm';
import { QuickCreateUserResult } from './QuickCreateUserResult';

export type QuickCreateUserDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 创建请求：本域 api.ts 的 mutation 经属性注入（接口地址只出现在 api.ts） */
  onSubmit: (payload: QuickCreateUserPayload) => Promise<CreatedPlaygroundUser>;
  /** 结果态点「查看用户」 */
  onViewUser: (userId: number) => void;
  /** 对话框关闭后把焦点还给它（「快速创建用户」按钮） */
  returnFocusRef?: RefObject<HTMLButtonElement | null>;
};

type CreatedState = { id: number; username: string; password: string; apiKey: string };

function makeInitialValues(): QuickCreateUserFormInput {
  return { username: '', password: generateRandomPassword(), email: '', role: 'user', credits: '0' };
}

/**
 * 快速创建用户：填一个用户名就能建出一个可以登录、有 API Key 的用户。
 * 密码预填随机值且一定符合后端规则；创建成功后同一对话框切到结果态，初始密码和 API Key 完整显示这一次。
 * 有未保存的改动时关闭，先弹「放弃未保存的修改？」。
 */
export function QuickCreateUserDialog({
  open,
  onOpenChange,
  onSubmit,
  onViewUser,
  returnFocusRef,
}: QuickCreateUserDialogProps) {
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [created, setCreated] = useState<CreatedState | null>(null);
  const [discardOpen, setDiscardOpen] = useState(false);
  const usernameInputRef = useRef<HTMLInputElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const skipReturnFocusRef = useRef(false);
  /** 弹「放弃未保存的修改？」时焦点在哪：点「继续编辑」就回到那里 */
  const discardReturnFocusRef = useRef<HTMLElement | null>(null);

  const form = useForm<QuickCreateUserFormInput, unknown, QuickCreateUserFormData>({
    resolver: zodResolver(quickCreateUserFormSchema),
    mode: 'onBlur',
    reValidateMode: 'onChange',
    defaultValues: makeInitialValues(),
  });
  // 表单状态按需订阅：在渲染体里读过 isDirty，它才会跟着输入更新
  const { isDirty } = form.formState;

  const resetAll = () => {
    form.reset(makeInitialValues());
    setShowPassword(false);
    setCreated(null);
    setDiscardOpen(false);
  };

  const requestClose = () => {
    if (submitting) return;
    if (!created && isDirty) {
      discardReturnFocusRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : usernameInputRef.current;
      setDiscardOpen(true);
      return;
    }
    resetAll();
    onOpenChange(false);
  };

  const handleOpenChange = (next: boolean) => {
    if (next) {
      onOpenChange(true);
      return;
    }
    requestClose();
  };

  const handleFormSubmit = async (values: QuickCreateUserFormData) => {
    setSubmitting(true);
    try {
      const data = await onSubmit(buildCreateUserBody(values));
      setCreated({ id: data.id, username: data.username, password: values.password, apiKey: data.api_key });
      toast.success(`用户「${data.username}」已创建`);
      window.setTimeout(() => {
        contentRef.current?.focus();
      }, 0);
    } catch (err) {
      // 失败：留在表单态，内容不丢；文案用后端的 error（409 时是「用户名已存在」）
      toast.error(toApiError(undefined, err).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent
          ref={contentRef}
          data-testid="quick-create-user-dialog"
          showCloseButton={false}
          onOpenAutoFocus={(event) => {
            if (created) return;
            event.preventDefault();
            usernameInputRef.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            if (skipReturnFocusRef.current) {
              skipReturnFocusRef.current = false;
              return;
            }
            if (returnFocusRef?.current) {
              event.preventDefault();
              returnFocusRef.current.focus();
            }
          }}
          onPointerDownOutside={(event) => {
            ignoreToastOutside(event);
            if (submitting) event.preventDefault();
          }}
          onEscapeKeyDown={(event) => {
            if (submitting) event.preventDefault();
          }}
          className="max-sm:inset-0 max-sm:top-0 max-sm:left-0 max-sm:h-dvh max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:overflow-y-auto max-sm:rounded-none sm:max-w-[480px]"
        >
          <button
            type="button"
            aria-label="关闭"
            disabled={submitting}
            onClick={requestClose}
            className="absolute top-6 right-6 inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 max-sm:right-4"
          >
            <X aria-hidden className="h-4 w-4" />
          </button>
          {created ? (
            <QuickCreateUserResult
              userId={created.id}
              username={created.username}
              password={created.password}
              apiKey={created.apiKey}
              onViewUser={(userId) => {
                skipReturnFocusRef.current = true;
                resetAll();
                onOpenChange(false);
                onViewUser(userId);
              }}
              onClose={() => {
                resetAll();
                onOpenChange(false);
              }}
            />
          ) : (
            <QuickCreateUserForm
              form={form}
              showPassword={showPassword}
              submitting={submitting}
              usernameInputRef={usernameInputRef}
              onTogglePassword={() => setShowPassword((prev) => !prev)}
              onCancel={requestClose}
              onSubmit={handleFormSubmit}
            />
          )}
        </DialogContent>
      </Dialog>

      {/* 放弃未保存的修改：按危险操作处理（焦点在「继续编辑」上，「放弃」是红色按钮） */}
      <FocusReturnConfirmDialog
        open={discardOpen}
        onOpenChange={setDiscardOpen}
        getReturnFocus={() => discardReturnFocusRef.current}
        title="放弃未保存的修改？"
        description="关闭后已填写的内容不会保存。"
        cancelText="继续编辑"
        confirmText="放弃"
        destructive
        testId="discard-dialog"
        onConfirm={() => {
          // 整个对话框都要关了：焦点由页面还给「快速创建用户」按钮，不用再还给表单里的输入框
          discardReturnFocusRef.current = null;
          resetAll();
          onOpenChange(false);
        }}
      />
    </>
  );
}
