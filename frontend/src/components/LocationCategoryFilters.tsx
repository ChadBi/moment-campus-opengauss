import { Layers } from 'lucide-react';
import { LOCATION_CATEGORIES, LOCATION_TYPE_OPTIONS, type LocationType } from '../constants/locationTypes';

export type PlaceCategoryFilter = LocationType | 'all';

interface Props {
  value: PlaceCategoryFilter;
  onChange: (value: PlaceCategoryFilter) => void;
  categories?: readonly LocationType[];
  className?: string;
}

export function LocationCategoryFilters({ value, onChange, categories = LOCATION_TYPE_OPTIONS, className = '' }: Props) {
  return (
    <div role="group" aria-label="地点分类" className={`flex flex-wrap gap-1 md:gap-1.5 ${className}`}>
      {(['all', ...categories] as const).map((category) => {
        const Icon = category === 'all' ? Layers : LOCATION_CATEGORIES[category].icon;
        return (
          <button
            key={category}
            type="button"
            aria-pressed={value === category}
            onClick={() => onChange(category)}
            className="inline-flex items-center gap-0.5 rounded-[8px] border border-line bg-paper px-1.5 py-1.5 md:gap-1 md:px-2.5 text-xs font-semibold text-ink-sub shadow-sm hover:bg-paper-hover aria-pressed:border-lake aria-pressed:bg-lake aria-pressed:text-white"
          >
            <Icon size={13} aria-hidden="true" />
            {category === 'all' ? '全部' : LOCATION_CATEGORIES[category].label}
          </button>
        );
      })}
    </div>
  );
}
