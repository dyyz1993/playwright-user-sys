import type { StorageUserMachine } from './api';

export type {
  CleanupExpiredBody,
  CleanupExpiredResult,
  CleanupResult,
  StorageCleanupBody,
  StorageListQuery,
  StorageSystemStats,
  StorageUserItem,
  StorageUserListData,
  StorageUserMachine,
} from './api';
export type { StorageCleanupType } from './constants';
export type { CleanupExpiredFormInput, CleanupExpiredFormValues, StorageListParams } from './schemas';

export type StorageCleanupTarget = {
  userId: number;
  username: string;
};

export type MachineDistribution =
  | null
  | { kind: 'single'; machine: StorageUserMachine }
  | { kind: 'multiple'; machines: StorageUserMachine[]; count: number };

export type CleanupSummary = {
  isEmpty: boolean;
  title: string;
  summaryText: string;
  unfreedCount: number;
  unfreedNote: string | null;
  activeSkippedNote: string | null;
  skippedMachinesNote: string | null;
  copyText: string;
};
