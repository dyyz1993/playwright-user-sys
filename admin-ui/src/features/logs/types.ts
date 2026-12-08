import type {
  LogListData,
  LogListItem,
  LogListQuery,
  LogListResponse,
  LogStatsData,
  LogStatsQuery,
  LogStatsResponse,
} from './api';

export type LogActionOption = {
  value: string | undefined;
  label: string;
};

export type { LogListData, LogListItem, LogListQuery, LogListResponse, LogStatsData, LogStatsQuery, LogStatsResponse };
