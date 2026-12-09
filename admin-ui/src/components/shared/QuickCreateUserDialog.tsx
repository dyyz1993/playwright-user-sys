import { zodResolver } from '@hookform/resolvers/zod';
import { X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useLocation, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { toApiError } from '@/api/errors';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { ignoreToastOutside } from '@/components/ui/toast-outside';
import { generateRandomPassword } from '@/lib/password';
import { ConfirmDialog } from './ConfirmDialog';
import { QuickCreateUserForm } from './QuickCreateUserForm';
import { QuickCreateUserResult } from './QuickCreateUserResult';
import {
  buildCreateUserBody,
  quickCreateUserFormSchema,
  type QuickCreateUserFormData,
  type QuickCreateUserFormInput,
  type QuickCreateUserPayload,
} from './QuickCreateUserSchema';

export type { QuickCreateUserPayload } from './QuickCreateUserSchema';
export type { QuickCreateUserFormInput, QuickCreateUserFormData } from './QuickCreateUserSchema';

export type QuickCreateUserDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 创建请求：使用方的 api.ts 写好、经属性注入（POST /api/admin/users）；成功返回新用户的 id 和 api_key */
  onSubmit: (payload: QuickCreateUserPayload) => Promise<{ id: number; api_key: string }>;
  /** 结果态点「查看用户」时的回调（例如跳到该用户的详情抽屉）；不传时本组件自己跳 `/users?user=<id>` */
  onCreated?: (user: { id: number; api_key: string }) => void;
};

type CreatedState = {
  id: number;
  username: string;
  password: string;
  apiKey: string;
};

function makeInitialValues(): QuickCreateUserFormInput {
  return { username: '', password: generateRandomPassword(), email: '', role: 'user', credits: '0' };
}

/** 此刻有焦点的元素；焦点在 body / html 上（没有元素有焦点）时是 null */
function focusedElement(): HTMLElement | null {
  const element = document.activeElement;
  if (!(element instanceof HTMLElement) || element === document.body || element === document.documentElement) {
    return null;
  }
  return element;
}

/**
 * 快速创建用户（仪表盘、用户页、API Playground 共用；规格 A2.10、C5.15、06 §11.7）。
 * 填一个用户名就能建出一个可以登录、有 API Key 的用户；密码预填随机值且一定符合后端规则。
 * 创建成功后同一对话框切到结果态，初始密码和 API Key 完整显示这一次。
 * 有未保存的改动时关闭，先弹「放弃未保存的修改？」（discard-dialog）。
 */
export function QuickCreateUserDialog({ open, onOpenChange, onSubmit, onCreated }: QuickCreateUserDialogProps) {
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [created, setCreated] = useState<CreatedState | null>(null);
  const [discardOpen, setDiscardOpen] = useState(false);
  const usernameInputRef = useRef<HTMLInputElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  /** 关闭后把焦点还给它（触发按钮）：打开那一刻记下来 */
  const returnTargetRef = useRef<HTMLElement | null>(null);
  /** 最近一次点击的元素：Safari 这类浏览器点击按钮不聚焦，打开时用它当回焦目标（A2.10 第 11 条） */
  const lastClickTargetRef = useRef<HTMLElement | null>(null);
  const skipReturnFocusRef = useRef(false);
  /** 弹「放弃未保存的修改？」时焦点在哪：点「继续编辑」就回到那里 */
  const discardReturnFocusRef = useRef<HTMLElement | null>(null);
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    const handleClick = (event: MouseEvent) => {
      const target = event.target;
      lastClickTargetRef.current = target instanceof HTMLElement ? target : null;
    };
    document.addEventListener('click', handleClick, true);
    return () => document.removeEventListener('click', handleClick, true);
  }, []);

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
      setCreated({ id: data.id, username: values.username.trim(), password: values.password, apiKey: data.api_key });
      toast.success(`用户「${values.username.trim()}」已创建`);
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

  /** 结果态的「查看用户」：传了 onCreated 就交给调用方（例如打开详情抽屉），否则自己跳 /users */
  const handleViewUser = (userId: number, apiKey: string) => {
    skipReturnFocusRef.current = true;
    resetAll();
    onOpenChange(false);
    if (onCreated) {
      onCreated({ id: userId, api_key: apiKey });
      return;
    }
    if (location.pathname === '/users') {
      // 已经在用户页：只加 / 替换 user=<id>，筛选、排序、分页参数保留（A2.10 第 11 条）
      const params = new URLSearchParams(location.search);
      params.set('user', String(userId));
      navigate({ pathname: '/users', search: params.toString() });
      return;
    }
    navigate(`/users?user=${userId}`);
  };

  return (
    <>
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent
          ref={contentRef}
          data-testid="quick-create-user-dialog"
          showCloseButton={false}
          onOpenAutoFocus={(event) => {
            // 记下打开时的触发元素：点击打开（哪怕浏览器不在点击时聚焦按钮）用 click 捕获的目标，
            // 键盘回车打开（按钮有焦点）时 click 目标同样是按钮。关闭后焦点还给它（A2.10 第 11 条）
            const clickTarget = lastClickTargetRef.current;
            returnTargetRef.current = clickTarget?.isConnected ? clickTarget : focusedElement();
            if (created) return;
            event.preventDefault();
            usernameInputRef.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            if (skipReturnFocusRef.current) {
              skipReturnFocusRef.current = false;
              return;
            }
            const preferred = returnTargetRef.current;
            returnTargetRef.current = null;
            if (preferred?.isConnected) {
              event.preventDefault();
              preferred.focus({ preventScroll: true });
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
              onViewUser={(userId) => handleViewUser(userId, created.apiKey)}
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
      <ConfirmDialog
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
