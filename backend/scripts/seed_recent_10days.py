"""补充近 10 天（截至运行当日）全校真实场景演示数据并实时生成 512 维向量。

覆盖场景：
1. 首页 6 个高频快捷问题：
   - 最近有什么值得吐槽的事？
   - 有没有人一起组队自习或运动？
   - 有哪些二手物品在转让？
   - 最近有丢失或拾到物品吗？（含明确「拾到招领」与「寻物求助」）
   - 校园里有什么新鲜事？
   - 有哪些生活服务推荐？
2. 额外高频实用问题：
   - 晚上十点后哪里还能打印 / 自助打印攻略
   - 图书馆附近有什么好吃的 / 食堂窗口测评
   - 期末复习哪里自习安静且插座多
   - 快递站几点关门、周末能否取件
   - 宿舍报修与校医院就诊攻略
   - 校园卡丢失挂失与补办流程
3. 同步补充各校核心地点的稳定资料（LocationFact），增强 Agent 地点知识检索。
"""
from __future__ import annotations

import asyncio
import sys
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sqlalchemy import func, select, update

from app.database import async_session_maker
from app.models.category import Category
from app.models.comment import Comment
from app.models.location import Location
from app.models.location_fact import LocationFact
from app.models.post import Post
from app.models.school import School
from app.models.user import User
from app.models.validation_record import ValidationRecord
from app.services.embedding_service import generate_post_embedding


def _pick_location(locations: list[Location], keywords: list[str], fallback_idx: int = 0) -> Location | None:
    for kw in keywords:
        for loc in locations:
            if kw in loc.name:
                return loc
    if not locations:
        return None
    return locations[fallback_idx % len(locations)]


def _build_school_templates(school_name: str, locations: list[Location]) -> list[dict[str, Any]]:
    """按学校真实地标构造 24 条覆盖近 10 天的鲜活校园动态。"""
    loc_lib = _pick_location(locations, ["图书馆"], 0)
    loc_canteen1 = _pick_location(locations, ["第一食堂", "燕南食堂", "本部食堂", "西区食堂", "梅园", "康桥苑", "芙蓉", "东区一食堂", "康乐园"], 1)
    loc_canteen2 = _pick_location(locations, ["第二食堂", "南区食堂", "东区食堂", "兰园", "桂园", "北苑", "百周年", "自钦楼", "第二教学楼"], 2)
    loc_teach = _pick_location(locations, ["教学楼", "李兆基", "光华楼", "公共教学楼", "逸夫", "明德楼", "群贤楼"], 3)
    loc_sport = _pick_location(locations, ["体育馆", "田径场", "操场", "体育场", "上弦场", "体育运动中心"], 4)
    loc_service = _pick_location(locations, ["打印", "太阳学生中心", "学生活动中心", "大通学生中心", "大学生活动中心", "自强超市", "校园超市", "文华活动中心", "思源活动中心"], 5)
    loc_courier = _pick_location(locations, ["快递", "校园超市", "自强超市", "东门", "北门", "南门", "校门"], 6)
    loc_dorm = _pick_location(locations, ["公寓", "宿舍", "静园", "燕园", "樱花大道", "校史馆", "启真湖", "蠡湖畔"], 7)

    n_lib = loc_lib.name if loc_lib else "图书馆"
    n_c1 = loc_canteen1.name if loc_canteen1 else "一食堂"
    n_c2 = loc_canteen2.name if loc_canteen2 else "二食堂"
    n_teach = loc_teach.name if loc_teach else "教学楼"
    n_sport = loc_sport.name if loc_sport else "体育馆"
    n_srv = loc_service.name if loc_service else "学生活动中心"
    n_exp = loc_courier.name if loc_courier else "快递点"
    n_dorm = loc_dorm.name if loc_dorm else "校内主干道"

    # days_ago 分布 9..0，均匀覆盖过去十天直至今天
    return [
        # ---- 1. 夜间打印 & 生活服务推荐 ----
        {
            "days_ago": 0, "hour": 21, "category": "other", "location": loc_service,
            "title": f"实测攻略｜{n_srv}一楼 24 小时微信自助打印，晚上十点后也能急印",
            "content": (
                f"昨晚 22:40 赶着交纸质实验报告，实测{n_srv}一楼大厅东侧有两台 24 小时自助扫码打印机可用。"
                f"黑白单面 0.2 元/页、双面 0.3 元/页，手机传 PDF 直接微信扫码付款，不用等人工窗口；"
                f"注意门禁 23:00 前进大厅，建议提前把 Word 转成 PDF 防止公式错位。"
            ),
            "comments": [
                "昨晚十一点半刚打完，机器不卡纸，彩印也有。",
                "补充一下：{n_lib}一楼大厅自助机平时到 22:20，太晚还是去{n_srv}更稳。".format(n_lib=n_lib, n_srv=n_srv),
            ],
            "valid_count": 5, "like_count": 18,
        },
        {
            "days_ago": 7, "hour": 14, "category": "other", "location": loc_service,
            "title": f"生活服务汇总｜{school_name}校内配镜、理发、自行车打气与电脑清灰点实测",
            "content": (
                f"整理了最近亲测靠谱的几处生活服务：1）{n_srv}负一层理发店剪发 25 元不推销，周三下午人最少；"
                f"2）{n_exp}旁修车摊免费借打气筒，补胎 10 元；3）校内电脑服务社周末免费帮做笔记本清灰换硅脂，提前预约就行。"
            ),
            "comments": ["修车大叔人很实在，前两天刚去调了刹车。", "收藏了，周末去清个灰。"],
            "valid_count": 4, "like_count": 15,
        },
        {
            "days_ago": 1, "hour": 16, "category": "other", "location": loc_courier,
            "title": f"实测提醒｜{n_exp}最新营业时间：工作日及周末均开到 20:30",
            "content": (
                f"今天下午专门问了驿站阿姨，近期双十二余波已过，{n_exp}周一至周日营业时间为 09:00-20:30，周末照常可取件。"
                f"17:30-19:00 是下课取件高峰，扫码排队大约 10 分钟；寄大件推荐避开傍晚，上午十点寄出当天就能发走。"
            ),
            "comments": ["昨天 20:15 压哨取到件了，20:30 准时拉闸。", "周末上午去完全不用排队！"],
            "valid_count": 4, "like_count": 12,
        },
        {
            "days_ago": 2, "hour": 10, "category": "other", "location": loc_dorm,
            "title": "生活指南｜宿舍水电空调报修与校医院门诊挂号流程（亲测当天响应）",
            "content": (
                "昨天宿舍洗手台水龙头漏水，上午 9 点在后勤服务平台提交报修并附照片，下午两点师傅就上门修好了。"
                "另外近期换季感冒较多，校医院普通门诊上午 08:00-11:30、下午 14:00-17:00 可直接在小程序挂号，夜间急诊可直接走急诊通道。"
            ),
            "comments": ["报修一定要上传故障细节图，师傅会直接带好对应配件。", "校医院开感冒药报销完才几块钱，挺方便。"],
            "valid_count": 3, "like_count": 11,
        },
        # ---- 2. 失物招领（既有拾到招领，也有寻物求助）----
        {
            "days_ago": 0, "hour": 19, "category": "lost_found", "location": loc_lib, "lost_type": "found",
            "title": f"【拾到招领】在{n_lib}三楼靠窗自习区捡到一张校园卡（尾号 48），已交服务台",
            "content": (
                f"今天 18:20 在{n_lib}三楼东侧电源桌边捡到一张校园一卡通，卡套是透明磨砂款，里面还夹了一张公交卡。"
                f"已当场交给{n_lib}一楼大厅总服务台失物招领处登记保存，失主带身份证或学号凭证去认领即可！"
            ),
            "comments": ["帮顶！刚刚看到服务台阿姨登记本上写着尾号 48。", "好人一生平安，已经转发给学院群问问了。"],
            "valid_count": 4, "like_count": 14,
        },
        {
            "days_ago": 1, "hour": 13, "category": "lost_found", "location": loc_canteen1, "lost_type": "found",
            "title": f"【拾到招领】{n_c1}二楼回收餐盘处捡到白色蓝牙耳机充电仓（含左耳）",
            "content": (
                f"12月3日中午 12:30 左右在{n_c1}二楼餐盘回收口旁边桌子上发现一个白色降噪蓝牙耳机盒，内含左耳一只，外壳贴有小猫贴纸。"
                f"目前暂存在{n_c1}一楼收银管理台，请失主携带手机蓝牙配对记录前往核对领取。"
            ),
            "comments": ["管理台阿姨说今天还没人来领，帮顶上去。", "赞！食堂丢耳机最怕找不回。"],
            "valid_count": 3, "like_count": 10,
        },
        {
            "days_ago": 2, "hour": 20, "category": "lost_found", "location": loc_teach, "lost_type": "found",
            "title": f"【拾到招领】{n_teach} 204 教室讲台桌洞发现黑色保温杯与高数笔记本",
            "content": (
                f"晚课下课后在{n_teach} 204 教室前排发现一个黑色哑光保温杯和一本蓝色封皮高数笔记本（扉页有手写公式）。"
                f"已交给{n_teach}一楼门卫值班室保管，明天上课路过的同学可直接找门卫大叔认领。"
            ),
            "comments": ["门卫室桌子上看到了，写着 204 教室拾获。", "笔记本里夹着复习重点，失主看到快去拿！"],
            "valid_count": 3, "like_count": 9,
        },
        {
            "days_ago": 1, "hour": 10, "category": "lost_found", "location": loc_sport, "lost_type": "lost",
            "title": f"【寻物求助】昨晚在{n_sport}羽毛球馆遗落深灰色双肩包，内有实验记录本",
            "content": (
                f"昨晚 20:30 在{n_sport}场地打完球忘记拿走靠墙长椅上的深灰色帆布双肩包，包侧袋有一把黄色折叠伞。"
                f"包里没有贵重物品，只有这学期手写的实验数据记录本，非常着急！若被好心同学或场馆老师收起请评论联系。"
            ),
            "comments": [f"刚才路过{n_sport}器材室门口看到有个灰色包在失物架上，建议马上去问管理员！"],
            "valid_count": 2, "like_count": 8,
        },
        {
            "days_ago": 8, "hour": 15, "category": "lost_found", "location": loc_service, "lost_type": "other",
            "title": "实用贴｜校园卡真丢了找不到怎么办？挂失与补卡 5 分钟搞定攻略",
            "content": (
                "上周校园卡丢了两天没找回，今天刚补好卡顺便分享流程：1）先在校园一卡通小程序或自助圈存机立刻挂失，防止被盗刷；"
                f"2）若 48 小时后仍无招领消息，带身份证去{n_srv}师生服务大厅自助补卡机补办，工本费 15 元，原卡余额自动迁移到新卡。"
            ),
            "comments": ["亲测原卡电子钱包余额秒到账，就是门禁权限要等半小时同步。"],
            "valid_count": 4, "like_count": 13,
        },
        # ---- 3. 图书馆附近美食 & 食堂窗口测评 ----
        {
            "days_ago": 0, "hour": 12, "category": "share", "location": loc_canteen1,
            "title": f"干饭实测｜{n_lib}旁边的{n_c1}最近有哪些好吃不踩雷的窗口？",
            "content": (
                f"从{n_lib}下楼步行 3 分钟就能到{n_c1}，这两周把一楼和二楼窗口几乎吃遍了："
                f"1）二楼东侧新开的番茄牛腩汤面 14 元，汤底浓郁肉量足，冬天喝很暖；"
                f"2）一楼铁板瓦香鸡加一份青菜 13 元出餐极快；3）11:30 前或 12:35 后去基本不用排队。"
            ),
            "comments": ["番茄牛腩面强烈推荐加个煎蛋！", "二楼麻辣香锅素菜也不贵，就是十二点正点队有点长。"],
            "valid_count": 5, "like_count": 16,
        },
        {
            "days_ago": 9, "hour": 18, "category": "share", "location": loc_canteen2,
            "title": f"冬季新菜单｜{n_c2}上线砂锅羊肉汤与热饮窗口，晚自习前吃很合适",
            "content": (
                f"{n_c2}本周刚上新冬季热食档口，22 元一套羊肉粉丝汤配烧饼味道很正，还有现煮红糖姜茶（4 元/杯）。"
                f"晚上 17:45 过去窗口刚出锅最热乎，吃完顺路去{n_lib}或者{n_teach}上晚自习刚好。"
            ),
            "comments": ["今天刚喝了红糖姜茶，不甜腻，降温天救星。"],
            "valid_count": 3, "like_count": 12,
        },
        # ---- 4. 值得吐槽的事 ----
        {
            "days_ago": 0, "hour": 17, "category": "share", "location": loc_lib,
            "title": f"忍不住吐槽｜{n_lib}四楼靠插座的座位被水杯书本占了一整天没见人",
            "content": (
                f"期末月临近，今天早上 9 点到{n_lib}四楼自习区，发现靠墙整排带插座的位置摆着水杯和空白笔记本，一直到下午 4 点都没人来坐。"
                f"想自习的同学只能蹲走廊楼梯口，希望大家不用座位时顺手收拾一下，不要长期空占公共资源。"
            ),
            "comments": ["同感！中午看到管理员贴了半小时清理条还是有人继续占。", "建议去五楼西侧新开放的静音区，人少插座也多。"],
            "valid_count": 5, "like_count": 21,
        },
        {
            "days_ago": 2, "hour": 19, "category": "share", "location": loc_teach,
            "title": f"小小吐槽｜{n_teach}三楼教室暖气太足闷得犯困，一楼走廊却风呼呼吹",
            "content": (
                f"最近降温后{n_teach}里里外外温差像两个季节：三楼阶梯教室关窗后暖气开到 26 度以上，穿毛衣上课昏昏欲睡；"
                f"一楼大门口每次开关门直接灌冷风。建议来{n_teach}上课的同学采用洋葱式穿衣法，外套随时好穿脱。"
            ),
            "comments": ["太真实了，每次上高数课都要脱剩短袖或薄卫衣。", "靠后门的位置冷热交替最明显。"],
            "valid_count": 4, "like_count": 17,
        },
        {
            "days_ago": 4, "hour": 22, "category": "share", "location": loc_dorm,
            "title": "吐槽一下宿舍楼下夜间外卖柜爆满和校园网晚高峰波动",
            "content": (
                "最近天气一冷点夜宵的人暴增，晚上 21:30 后宿舍楼下外卖柜格子全满，骑手只能放地上容易拿错。"
                "顺便吐槽这周 21:00-22:30 校园网偶尔掉线重连，打小组线上会议建议手机开个热点备份，免得汇报到一半卡住。"
            ),
            "comments": ["昨天外卖差点被拿错，建议备注挂在东侧架子上。", "校园网切换 5G 频段会稳一点。"],
            "valid_count": 3, "like_count": 14,
        },
        # ---- 5. 组队自习或运动 ----
        {
            "days_ago": 0, "hour": 10, "category": "teamup", "location": loc_lib,
            "title": f"【组队自习】12月期末周打卡搭子！每天 08:30-11:30、14:00-17:30 驻扎{n_lib}五楼",
            "content": (
                f"想找 2-3 位作息规律的同学一起期末复习打卡，互相监督不玩手机。地点优先{n_lib}五楼静音区或{n_teach}靠窗教室，"
                f"我主要复习专业课与高数，不限制专业，大家各自学各自的，中午可以顺路去{n_c1}拼饭。有意评论区留言！"
            ),
            "comments": ["算我一个！平时也是八点半到图书馆，刚好互相占个旁边座位。", "周末也去吗？想加入上午场。"],
            "valid_count": 4, "like_count": 15,
        },
        {
            "days_ago": 1, "hour": 18, "category": "teamup", "location": loc_sport,
            "title": f"【约球运动】周六周日下午{n_sport}羽毛球混双/单打缺 2 人，自带球拍 AA 场地费",
            "content": (
                f"我们已有两位中等水平同学（会拉高远球和基本轮转），约周六或周日下午 15:00-17:00 在{n_sport}打两小时羽毛球。"
                f"场地已订好 4 号场，球用亚狮龙 5 号，场地费与用球 AA（每人约 18 元）。欢迎运动搭子评论报名！"
            ),
            "comments": ["周六下午有空！水平中上，算我一个。", "如果周日加场也想参加，顺便问下场馆有饮水机吗？"],
            "valid_count": 3, "like_count": 11,
        },
        {
            "days_ago": 3, "hour": 20, "category": "teamup", "location": loc_sport,
            "title": f"【夜跑打卡】每晚 20:30 {n_sport}田径场 5 公里慢跑小队（配速 6 分左右）",
            "content": (
                f"冬季容易犯懒，目前每晚八点半在{n_sport}旁田径场起点集合慢跑 3-5 公里，配速 5:50-6:30 轻松不卷，"
                f"跑完一起拉伸 10 分钟。不管是准备体测还是减压都可以来，雨天改成室内跳绳。"
            ),
            "comments": ["今晚刚跟着跑完 4 公里，氛围很好不尴尬。", "明天八点半南侧看台下见！"],
            "valid_count": 4, "like_count": 13,
        },
        {
            "days_ago": 5, "hour": 15, "category": "teamup", "location": loc_teach,
            "title": "【学习组队】英语四六级考前两周口语与真题刷题搭子，每天晚间 1 小时",
            "content": (
                f"距离考试不到两周，求 1-2 位考六级的同学每天 19:00-20:00 在{n_teach}空教室一起掐表做一套阅读+听力，"
                f"周末抽半小时练口语话题互评，互相批改作文模板。"
            ),
            "comments": ["冲刺听力很有必要！我周二周四晚上有空。"],
            "valid_count": 2, "like_count": 9,
        },
        # ---- 6. 二手物品转让 ----
        {
            "days_ago": 0, "hour": 15, "category": "trade", "location": loc_dorm,
            "title": f"【二手转让】九成新折叠护眼台灯（可调色温+充电插电两用）45元出，{n_dorm}自提",
            "content": (
                "去年双十一购入的米家同款可折叠 LED 护眼台灯，三档色温无频闪，底座带笔筒和手机支架，因为升级了桌面屏幕挂灯所以闲置出。"
                f"成色很新无划痕，原价 119 元现 45 元校内出，送 Type-C 电源线，{n_dorm}或{n_lib}门口当面验货自提。"
            ),
            "comments": ["还在吗？今晚下自习去看看成色。", "台灯续航大概能亮几个小时？"],
            "valid_count": 3, "like_count": 8,
        },
        {
            "days_ago": 1, "hour": 11, "category": "trade", "location": loc_lib,
            "title": f"【二手转让】考研数学+英语+专业课全套复习资料与错题手写笔记，打包 35 元",
            "content": (
                f"大四保研/上岸闲置一批八成新复习教材：高数线代辅导讲义、英语历年真题解析、以及自己整理的 80 页易错题专题笔记。"
                f"内页字迹工整只有铅笔批注，{n_lib}一楼大厅可当面翻看自提，单本也可 10 元起拆卖。"
            ),
            "comments": ["想要高数和错题笔记，明天上午在图书馆门口交易方便吗？"],
            "valid_count": 3, "like_count": 10,
        },
        {
            "days_ago": 2, "hour": 16, "category": "trade", "location": loc_service,
            "title": "【二手转让】九五新 iPad 第三方防误触电容笔 + 科学计算器 + 宿舍桌面多层置物架",
            "content": (
                "毕业前清理宿舍闲置好物：1）磁吸无线充电容笔（配 2 个备用笔尖）65 元；2）卡西欧 fx-991CN X 科学计算器 55 元（带保护壳）；"
                f"3）白色钢木桌面双层置物架 25 元。全部功能完好，可在{n_srv}附近当面验货。"
            ),
            "comments": ["卡西欧计算器还在吗？期末考专业课急用！"],
            "valid_count": 2, "like_count": 9,
        },
        {
            "days_ago": 6, "hour": 14, "category": "trade", "location": loc_courier,
            "title": f"【二手转让】校园代步九成新变速山地自行车（送车锁+车筐+铃铛）260 元",
            "content": (
                f"平时主要在校区内骑行去上课，车况极好刹车灵敏、轮胎刚换半年，因为下学期外出实习不再留校。"
                f"随车送密码钢缆锁和前车筐，价格 260 元可小刀，{n_exp}旁空地可现场试骑。"
            ),
            "comments": ["请问车架适合身高 170 左右的女生骑吗？"],
            "valid_count": 3, "like_count": 12,
        },
        # ---- 7. 校园新鲜事 & 期末自习环境 ----
        {
            "days_ago": 0, "hour": 16, "category": "share", "location": loc_lib,
            "title": f"校园新鲜事｜{n_lib}五楼冬季静音自习区本周开放，新增 40 个独立电源插座",
            "content": (
                f"刚刚去{n_lib}发现五楼东侧原本维护的区域已经重新开放成冬季静音自习区，桌面新加了 40 多个五孔插座和 USB 接口，"
                f"椅子也换成了带软垫的。目前晚上开放到 22:30，而且窗外正好能看到冬日落叶景色，学习体验拉满。"
            ),
            "comments": ["终于加插座了！刚才去了一趟还有不少空位。", "建议带个耳机，静音区敲机械键盘还是会有点声音。"],
            "valid_count": 5, "like_count": 23,
        },
        {
            "days_ago": 2, "hour": 14, "category": "share", "location": loc_dorm,
            "title": f"周末新鲜事｜{school_name}「初冬校园文创市集与音乐快闪」本周六在{n_srv}广场举行",
            "content": (
                f"听说这周六（12月6日）下午 14:00-18:00，学生社团联合会在{n_srv}和{n_dorm}沿线举办冬日文创市集，"
                f"现场有手工明信片盖章、校园冬季限定徽章兑换、吉他社草坪弹唱以及热可可试饮摊位，路过的同学可以去逛逛拍照！"
            ),
            "comments": ["去年冬日市集的校徽书签超好看，周六准时冲！", "求问盖章明信片是免费领吗？"],
            "valid_count": 4, "like_count": 19,
        },
    ]


async def seed_recent_data() -> None:
    now = datetime.now().replace(second=0, microsecond=0)
    # 保证今天至少覆盖到当前时间点之前
    today_cap = now - timedelta(minutes=15)

    async with async_session_maker() as db:
        schools = list((await db.execute(select(School).where(School.is_active == True).order_by(School.id))).scalars().all())
        total_created_posts = 0
        total_created_facts = 0
        created_post_ids: list[int] = []

        for school in schools:
            cats = list((await db.execute(select(Category).where(Category.school_id == school.id, Category.is_active == True))).scalars().all())
            cat_by_code = {c.code: c for c in cats}
            locs = list((await db.execute(select(Location).where(Location.school_id == school.id, Location.is_deleted == False).order_by(Location.id))).scalars().all())
            users = list((await db.execute(select(User).where(User.school_id == school.id, User.is_deleted == False).order_by(User.id))).scalars().all())

            if not cats or not locs or not users:
                print(f"Skip {school.code}: missing cats/locs/users")
                continue

            templates = _build_school_templates(school.name, locs)
            school_new_posts = 0

            for idx, tpl in enumerate(templates):
                exists = await db.scalar(
                    select(Post.id).where(
                        Post.school_id == school.id,
                        Post.title == tpl["title"],
                        Post.is_deleted == False,
                    )
                )
                if exists is not None:
                    continue

                author = users[idx % len(users)]
                cat = cat_by_code.get(tpl["category"]) or cats[0]
                loc: Location | None = tpl.get("location")
                days_ago = int(tpl["days_ago"])
                target_dt = (now - timedelta(days=days_ago)).replace(
                    hour=int(tpl.get("hour", 12)),
                    minute=(idx * 7) % 55,
                    second=12,
                )
                if target_dt > today_cap:
                    target_dt = today_cap - timedelta(minutes=idx * 5 + 5)

                post = Post(
                    user_id=author.id,
                    school_id=school.id,
                    category_id=cat.id,
                    location_id=loc.id if loc else None,
                    title=tpl["title"],
                    content=tpl["content"],
                    is_anonymous=False,
                    status="published",
                    view_count=45 + idx * 9,
                    like_count=int(tpl.get("like_count", 5)),
                    comment_count=len(tpl.get("comments", [])),
                    valid_count=int(tpl.get("valid_count", 2)),
                    invalid_count=0,
                    expire_at=now + timedelta(days=30),
                    lost_type=tpl.get("lost_type"),
                    is_recommend=(idx < 4),
                    created_at=target_dt,
                    updated_at=target_dt + timedelta(minutes=20),
                )
                db.add(post)
                await db.flush()
                created_post_ids.append(post.id)
                school_new_posts += 1
                total_created_posts += 1

                # 添加真实评论
                for c_idx, c_text in enumerate(tpl.get("comments", [])):
                    commenter = users[(idx + c_idx + 1) % len(users)]
                    db.add(Comment(
                        post_id=post.id,
                        user_id=commenter.id,
                        content=c_text,
                        like_count=2 + c_idx,
                        status="published",
                        created_at=target_dt + timedelta(minutes=15 * (c_idx + 1)),
                        updated_at=target_dt + timedelta(minutes=15 * (c_idx + 1)),
                    ))

                # 添加对应的证实投票记录（人数不超过用户池）
                vc_target = min(int(tpl.get("valid_count", 2)), max(0, len(users) - 1))
                for v_idx in range(vc_target):
                    voter = users[(idx + v_idx + 3) % len(users)]
                    if voter.id == author.id:
                        voter = users[(idx + v_idx + 4) % len(users)]
                    existing_v = await db.scalar(
                        select(ValidationRecord.id).where(
                            ValidationRecord.post_id == post.id,
                            ValidationRecord.user_id == voter.id,
                        )
                    )
                    if existing_v is None and voter.id != author.id:
                        db.add(ValidationRecord(
                            post_id=post.id,
                            user_id=voter.id,
                            validation_type="confirmation",
                            comment="现场核实有效",
                            created_at=target_dt + timedelta(minutes=30 + v_idx * 10),
                        ))

            # 为每校重点地点补充稳定资料 LocationFact（若尚无）
            loc_lib = _pick_location(locs, ["图书馆"], 0)
            loc_c1 = _pick_location(locs, ["第一食堂", "燕南食堂", "本部食堂", "西区食堂", "梅园", "康桥苑", "芙蓉", "东区一食堂", "康乐园"], 1)
            loc_srv = _pick_location(locs, ["打印", "太阳学生中心", "学生活动中心", "大通学生中心", "大学生活动中心", "自强超市", "校园超市", "文华活动中心", "思源活动中心"], 5)
            loc_exp = _pick_location(locs, ["快递", "校园超市", "自强超市", "东门", "北门", "南门"], 6)

            facts_plan = [
                (loc_lib, "open_hours", "开放时间", "每日 07:00-22:30（五楼冬季静音自习区配电源插座）"),
                (loc_lib, "service", "自助打印", "一楼大厅支持微信扫码自助打印，开放至 22:20"),
                (loc_c1, "open_hours", "供餐时段", "早餐 06:45-09:30，午餐 11:00-13:30，晚餐 17:00-20:30"),
                (loc_srv, "print_24h", "夜间自助打印", "一楼大厅东侧支持 24 小时微信扫码打印（黑白 0.2 元/页）"),
                (loc_exp, "open_hours", "营业时间", "每日 09:00-20:30（含周末，17:30-19:00 为取件高峰）"),
            ]
            for f_loc, f_key, f_label, f_val in facts_plan:
                if f_loc is None:
                    continue
                f_exists = await db.scalar(
                    select(LocationFact.id).where(
                        LocationFact.location_id == f_loc.id,
                        LocationFact.fact_key == f_key,
                    )
                )
                if f_exists is None:
                    db.add(LocationFact(
                        location_id=f_loc.id,
                        school_id=school.id,
                        fact_key=f_key,
                        label=f_label,
                        value=f_val,
                        sort_order=1,
                        source_note="校内实测核验资料",
                        approved_at=now,
                        is_active=True,
                    ))
                    total_created_facts += 1

            await db.commit()
            print(f"School {school.code}: added {school_new_posts} fresh posts")

        # 刷新所有 Location.post_count
        loc_rows = list((await db.execute(select(Location).where(Location.is_deleted == False))).scalars().all())
        for loc in loc_rows:
            cnt = await db.scalar(
                select(func.count(Post.id)).where(
                    Post.location_id == loc.id,
                    Post.is_deleted == False,
                    Post.status == "published",
                )
            )
            loc.post_count = int(cnt or 0)
        await db.commit()
        print(f"Inserted total_created_posts={total_created_posts}, total_created_facts={total_created_facts}")

    # 并发为新增帖子生成 512 维 Embedding
    if created_post_ids:
        sem = asyncio.Semaphore(8)

        async def _embed_one(pid: int) -> bool:
            async with sem:
                async with async_session_maker() as session:
                    p = await session.scalar(select(Post).where(Post.id == pid))
                    if not p or p.embedding is not None:
                        return False
                    vec = await generate_post_embedding(p.title, p.content)
                    if not vec:
                        return False
                    await session.execute(update(Post).where(Post.id == pid).values(embedding=vec))
                    await session.commit()
                    return True

        results = await asyncio.gather(*[_embed_one(pid) for pid in created_post_ids])
        ok = sum(1 for r in results if r)
        print(f"Embedded {ok}/{len(created_post_ids)} new posts")


if __name__ == "__main__":
    asyncio.run(seed_recent_data())
