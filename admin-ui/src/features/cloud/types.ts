import type { paths } from '@/api/schema';
import type { CloudPlacement } from './constants';

type CloudOverviewResponse = paths['/api/admin/cloud/overview']['get']['responses'][200]['content']['application/json'];
type CloudUsageListResponse = paths['/api/admin/cloud/usage']['get']['responses'][200]['content']['application/json'];
type CloudPricingListResponse =
  paths['/api/admin/cloud/pricing']['get']['responses'][200]['content']['application/json'];
type CloudPricingUpdateResponse =
  paths['/api/admin/cloud/pricing/{kind}']['put']['responses'][200]['content']['application/json'];
type CloudReconciliationListResponse =
  paths['/api/admin/cloud/reconciliation']['get']['responses'][200]['content']['application/json'];
type CloudReconciliationUpsertResponse =
  paths['/api/admin/cloud/reconciliation']['post']['responses'][200]['content']['application/json'];

export type CloudOverview = CloudOverviewResponse['data'];
export type CloudUsageListData = CloudUsageListResponse['data'];
export type CloudUsageItem = CloudUsageListData['items'][number];
export type CloudUsageQuery = NonNullable<paths['/api/admin/cloud/usage']['get']['parameters']['query']>;
export type CloudPricingListData = CloudPricingListResponse['data'];
export type CloudPricingItem = CloudPricingListData['items'][number];
export type CloudPricingUpdateBody =
  paths['/api/admin/cloud/pricing/{kind}']['put']['requestBody']['content']['application/json'];
export type CloudPricingUpdateResult = CloudPricingUpdateResponse['data'];
export type CloudReconciliationListData = CloudReconciliationListResponse['data'];
export type CloudReconciliationItem = CloudReconciliationListData['items'][number];
export type CloudReconciliationUpsertBody =
  paths['/api/admin/cloud/reconciliation']['post']['requestBody']['content']['application/json'];
export type CloudReconciliationUpsertResult = CloudReconciliationUpsertResponse['data'];

export type CloudSummary = CloudOverview['summary'];
export type CloudDailyPoint = CloudOverview['daily'][number];
export type CloudProviderKindStat = CloudOverview['byProviderKind'][number];
export type CloudAccountStat = CloudOverview['byAccount'][number];
export type CloudTierStat = CloudOverview['byTier'][number];
export type CloudEndReasonStat = CloudOverview['byEndReason'][number];

/** 按放置方式分组（TODO(PR-2b)：overview 契约补上 byPlacement 之前，这里先按约定形状声明） */
export type CloudPlacementStat = {
  placement: CloudPlacement;
  sessions: number;
  seconds: number;
  estimatedCost?: number;
};

/** 时间范围（接口参数口径：YYYY-MM-DD，后端按 UTC 日边界、to 右开） */
export type CloudRangeValue = {
  from: string;
  to: string;
};

/** provider 表一行的视图模型：价目（pricing）× 区间统计（byProviderKind）按 kind 拼起来 */
export type CloudProviderRow = {
  providerKind: string;
  displayName: string;
  stat: CloudProviderKindStat | null;
  pricing: CloudPricingItem | null;
};

/** 横条上的一小段 */
export type PrioritySegment = {
  key: string;
  label: string;
  description?: string;
  sessions: number;
  seconds: number;
  /** 占比 0–100（全部段合计为 100；总数为 0 时每段 0） */
  percent: number;
  /** 点击后把流水按这个值筛（undefined = 不可点） */
  filterValue?: string;
};
