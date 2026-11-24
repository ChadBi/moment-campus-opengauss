"""Shared location categories and versioned legacy inference."""

import re
from enum import Enum


class LocationCategory(str, Enum):
    STUDY = "study"
    DINING = "dining"
    SPORTS = "sports"
    SCENERY = "scenery"
    ACCESS = "access"
    RESIDENCE = "residence"
    SERVICES = "services"
    PUBLIC_SPACE = "public_space"
    OTHER = "other"

    def __str__(self) -> str:
        return self.value


_LEGACY_TYPES_V1 = {
    "学习": "study", "教学楼": "study",
    "餐饮": "dining", "食堂": "dining",
    "运动": "sports", "运动场": "sports",
    "风景": "scenery", "出入": "access",
    "住宿": "residence", "宿舍": "residence",
    "生活服务": "services", "服务点": "services",
    "公共空间": "public_space", "其他": "other",
}
_LEGACY_PREFIX = re.compile(r"^\s*场所类型\s*[:：]\s*([^\r\n]+)")
_NAME_PATTERNS_V1 = {
    "study": re.compile("图书馆|自习室|阅览室|教学楼"),
    "dining": re.compile("食堂|餐厅|咖啡店"),
    "sports": re.compile("体育馆|体育场|运动场|健身房|球场|游泳馆"),
    "scenery": re.compile(r"景区|博雅塔|(?:湖|公园|花园)$"),
    "access": re.compile(r"校门|(?:东|西|南|北)(?:侧)?门$"),
    "residence": re.compile("宿舍|学生公寓"),
    "services": re.compile("打印|文印|快递|校医院|便利店|服务点"),
    "public_space": re.compile(r"公共空间|活动中心|广场$"),
}


def infer_location_category_v1(name: str, description: str | None = None) -> str:
    """Infer only from an explicit legacy hint or an unambiguous name match."""
    hint = _LEGACY_PREFIX.match(description or "")
    if hint:
        return _LEGACY_TYPES_V1.get(hint[1].strip(), "other")
    matches = [category for category, pattern in _NAME_PATTERNS_V1.items() if pattern.search(name.strip())]
    return matches[0] if len(matches) == 1 else "other"
