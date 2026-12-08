import { z } from 'zod';

export const loginFormSchema = z.object({
  username: z.string().trim().min(1, '请输入用户名').max(50, '用户名不能超过 50 个字符'),
  password: z.string().min(1, '请输入密码'),
});

export type LoginFormValues = z.infer<typeof loginFormSchema>;
