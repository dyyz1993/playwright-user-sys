import { z } from 'zod';
import { PASSWORD_PATTERN } from './constants';

export const profileFormSchema = z.object({
  email: z.union([z.literal(''), z.string().trim().max(254, '邮箱最长 254 个字符').email('邮箱格式不正确')]),
  webhook_url: z.union([
    z.literal(''),
    z
      .string()
      .trim()
      .max(255, 'Webhook URL 最长 255 个字符')
      .refine((v) => {
        try {
          new URL(v);
          return true;
        } catch {
          return false;
        }
      }, 'Webhook URL 必须是合法的网址')
      .refine((v) => /^https?:\/\//i.test(v), 'Webhook URL 必须是 http(s) 地址'),
  ]),
});

export const changePasswordFormSchema = z
  .object({
    current_password: z.string().min(1, '请输入当前密码'),
    new_password: z
      .string()
      .min(1, '请输入新密码')
      .min(8, '密码至少 8 个字符')
      .max(100, '密码最多 100 个字符')
      .regex(PASSWORD_PATTERN, '密码必须包含大写字母、小写字母和数字'),
    confirm_password: z.string().min(1, '请再次输入新密码'),
  })
  .refine((data) => data.new_password === data.confirm_password, {
    message: '两次输入的新密码不一致',
    path: ['confirm_password'],
  });
