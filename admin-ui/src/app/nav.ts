import type { LucideIcon } from 'lucide-react';
import {
  Cloud,
  Coins,
  FileUp,
  FlaskConical,
  Gauge,
  HardDrive,
  MonitorPlay,
  ScrollText,
  Server,
  UserRound,
  Users,
} from 'lucide-react';

export type NavGroup = '概览' | '运营' | '记录' | '系统';

export type NavItem = {
  label: string;
  to: string;
  icon: LucideIcon;
  /** 侧栏分组；null 表示固定在底部、不参与分组 */
  group: NavGroup | null;
  /** 只有管理员可见 */
  adminOnly?: boolean;
  /** 命令面板搜索用的关键字 */
  keywords?: string[];
};

export const NAV_ITEMS: readonly NavItem[] = [
  { label: '仪表盘', to: '/dashboard', icon: Gauge, group: '概览', adminOnly: true, keywords: ['首页', 'dashboard'] },
  { label: '用户', to: '/users', icon: Users, group: '运营', adminOnly: true, keywords: ['用户管理', '账号', 'users'] },
  {
    label: '会话',
    to: '/sessions',
    icon: MonitorPlay,
    group: '运营',
    adminOnly: true,
    keywords: ['浏览器实例', 'sessions'],
  },
  { label: '机器', to: '/machines', icon: Server, group: '运营', adminOnly: true, keywords: ['节点', 'machines'] },
  {
    label: '云端浏览器',
    to: '/cloud',
    icon: Cloud,
    group: '运营',
    adminOnly: true,
    keywords: ['云浏览器', 'cloud', '费用', '价目', '对账', '兜底'],
  },
  { label: '操作日志', to: '/logs', icon: ScrollText, group: '记录', adminOnly: true, keywords: ['审计', 'logs'] },
  {
    label: '积分明细',
    to: '/credits',
    icon: Coins,
    group: '记录',
    adminOnly: true,
    keywords: ['积分历史', '流水', 'credits'],
  },
  { label: '存储', to: '/storage', icon: HardDrive, group: '系统', adminOnly: true, keywords: ['磁盘', 'storage'] },
  { label: '文件', to: '/files', icon: FileUp, group: '系统', adminOnly: true, keywords: ['上传', 'files'] },
  {
    label: 'API Playground',
    to: '/playground',
    icon: FlaskConical,
    group: '系统',
    adminOnly: true,
    keywords: ['调试', '接口'],
  },
  { label: '个人资料', to: '/profile', icon: UserRound, group: null, keywords: ['我的', 'API Key', '密码', 'profile'] },
];
