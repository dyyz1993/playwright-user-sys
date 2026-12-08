import { format } from 'date-fns';
import { DateRangeSelect, type DateRangePreset } from '@/components/shared/FilterBar';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SESSION_DATE_RANGE_OPTIONS } from '../constants';
import { getDefaultCustomDateRange, isCustomDateRangeInvalid } from '../utils';

export type SessionDateRangeFilterProps = {
  dateRange: DateRangePreset;
  startDate: string | undefined;
  endDate: string | undefined;
  onChange: (patch: { dateRange: DateRangePreset; startDate: string | undefined; endDate: string | undefined }) => void;
};

const DATE_OPTIONS = SESSION_DATE_RANGE_OPTIONS.map((item) => ({
  value: item.value,
  label: item.label,
}));

export function SessionDateRangeFilter({ dateRange, startDate, endDate, onChange }: SessionDateRangeFilterProps) {
  const invalid = isCustomDateRangeInvalid(dateRange, startDate, endDate);

  const handlePresetChange = (next: DateRangePreset) => {
    if (next === 'custom') {
      const defaults = getDefaultCustomDateRange();
      onChange({
        dateRange: 'custom',
        startDate: startDate ?? defaults.startDate,
        endDate: endDate ?? defaults.endDate,
      });
      return;
    }
    onChange({
      dateRange: next,
      startDate: undefined,
      endDate: undefined,
    });
  };

  const handleStartChange = (nextValue: string) => {
    const fallbackEnd = endDate ?? format(new Date(), 'yyyy-MM-dd');
    onChange({
      dateRange: 'custom',
      startDate: nextValue || fallbackEnd,
      endDate: fallbackEnd,
    });
  };

  const handleEndChange = (nextValue: string) => {
    const today = format(new Date(), 'yyyy-MM-dd');
    onChange({
      dateRange: 'custom',
      startDate: startDate ?? today,
      endDate: nextValue || today,
    });
  };

  return (
    <div className="flex w-full flex-col gap-1 sm:w-auto">
      <DateRangeSelect
        value={dateRange}
        onChange={handlePresetChange}
        options={DATE_OPTIONS}
        testId="session-date-range-filter"
        custom={
          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <div className="flex items-center gap-1.5">
              <Label htmlFor="session-date-start" className="sr-only">
                开始日期
              </Label>
              <Input
                id="session-date-start"
                type="date"
                aria-label="开始日期"
                data-testid="session-date-start"
                value={startDate ?? ''}
                aria-invalid={invalid || undefined}
                onChange={(event) => handleStartChange(event.target.value)}
                className="h-9 w-36"
              />
            </div>
            <span className="text-xs text-muted-foreground">至</span>
            <div className="flex items-center gap-1.5">
              <Label htmlFor="session-date-end" className="sr-only">
                结束日期
              </Label>
              <Input
                id="session-date-end"
                type="date"
                aria-label="结束日期"
                data-testid="session-date-end"
                value={endDate ?? ''}
                aria-invalid={invalid || undefined}
                onChange={(event) => handleEndChange(event.target.value)}
                className="h-9 w-36"
              />
            </div>
          </div>
        }
      />
      {invalid ? (
        <p role="alert" className="text-xs text-destructive-text">
          开始日期不能晚于结束日期
        </p>
      ) : null}
    </div>
  );
}
