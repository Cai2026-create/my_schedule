/** 应用默认参数（可在设置里覆盖）。 */

export const DEFAULT_CONFIG = {
  /** 提醒错过后的补报窗口。 */
  reminderGraceMs: 24 * 60 * 60 * 1000,
  /** 回收站保留天数。 */
  recycleRetentionDays: 30,
  /** 已完成归档默认清理月数。 */
  archivePurgeMonths: 12,
  /** 日志保留天数。 */
  logRetentionDays: 14,
  /** 单个日志文件上限。 */
  logMaxFileBytes: 10 * 1024 * 1024,
  /** 日志总量上限。 */
  logMaxTotalBytes: 100 * 1024 * 1024,
  /** 搜索默认页大小。 */
  searchPageSize: 50,
} as const;

/** 当前时刻往前推 N 个自然月（月末会夹到目标月最后一天）。 */
export function monthsAgo(ts: number, months: number): number {
  const d = new Date(ts);
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() - months);
  const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(day, lastDay));
  return d.getTime();
}
