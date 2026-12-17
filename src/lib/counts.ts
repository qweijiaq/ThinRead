/** 非负有限整数计数；缺失、负数、小数以外的一律视为缺失，返回 null。 */
export function optionalCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null
}
