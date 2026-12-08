import { zodResolver } from '@hookform/resolvers/zod';
import { X } from 'lucide-react';
import { type RefObject, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { toApiError } from '@/api/errors';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { ignoreToastOutside } from '@/components/ui/toast-outside';
import { generateRandomPassword } from '@/lib/password';
import { quickCreateUserFormSchema, type QuickCreateUserFormData, type QuickCreateUserFormInput } from '../schemas';
import type { QuickCreateUserPayload, QuickCreateUserResponseData } from '../types';
import { buildCreateUserBody } from '../utils';
import { DiscardChangesDialog } from './DiscardChangesDialog';
import { QuickCreateUserForm } from './QuickCreateUserForm';
import { QuickCreateUserResult } from './QuickCreateUserResult';

export type QuickCreateUserDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (payload: QuickCreateUserPayload) => Promise<QuickCreateUserResponseData>;
  onViewUser: (userId: number) => void;
  returnFocusRef?: RefObject<HTMLButtonElement | null>;
};

type CreatedState = {
  id: number;
  username: string;
  password: string;
  apiKey: string;
};

function makeInitialValues(): QuickCreateUserFormInput {
  return {
    username: '',
    password: generateRandomPassword(),
    email: '',
    role: 'user',
    credits: '0',
  };
}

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

  const form = useForm<QuickCreateUserFormInput, unknown, QuickCreateUserFormData>({
    resolver: zodResolver(quickCreateUserFormSchema),
    mode: 'onBlur',
    reValidateMode: 'onChange',
    defaultValues: makeInitialValues(),
  });
  // RHF 的 formState 是按需订阅的 Proxy，必须在渲染体读取 isDirty 才会追踪变更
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
      setDiscardOpen(true);
      return;
    }
    resetAll();
    onOpenChange(false);
  };

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      requestClose();
      return;
    }
    onOpenChange(true);
  };

  const handleFormSubmit = async (values: QuickCreateUserFormData) => {
    setSubmitting(true);
    try {
      const body = buildCreateUserBody(values);
      const data = await onSubmit(body);
      setCreated({
        id: data.id,
        username: data.username,
        password: values.password,
        apiKey: data.api_key,
      });
      toast.success(`用户「${data.username}」已创建`);
      window.setTimeout(() => {
        contentRef.current?.focus();
      }, 0);
    } catch (err) {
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
            if (!created) {
              event.preventDefault();
              usernameInputRef.current?.focus();
            }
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
              onViewUser={(id) => {
                skipReturnFocusRef.current = true;
                resetAll();
                onOpenChange(false);
                onViewUser(id);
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

      <DiscardChangesDialog
        open={discardOpen}
        onOpenChange={setDiscardOpen}
        onConfirm={() => {
          resetAll();
          onOpenChange(false);
        }}
      />
    </>
  );
}
