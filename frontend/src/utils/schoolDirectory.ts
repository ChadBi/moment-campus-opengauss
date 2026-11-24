import type { SchoolSummary } from '../store/useCampusStore';

export function sortSchoolsByCode(schools: readonly SchoolSummary[]): SchoolSummary[] {
  return [...schools].sort((left, right) => left.code.localeCompare(right.code, 'en'));
}
