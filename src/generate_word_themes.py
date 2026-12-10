"""Group HSK vocabulary words into semantic and functional themes.

Run from any directory (no third-party Python dependencies required):
    python src/generate_word_themes.py
    python src/generate_word_themes.py --theme question_particle position animal
    python src/generate_word_themes.py --input data/hsk-1-4-words.tsv --exclusive

Combines curated Mandarin anchor words, morphological affix/head-character patterns,
optional Make Me a Hanzi component decomposition (`dictionary.jsonl`), Part-of-Speech
tags, and whole-word English gloss regexes so it works accurately on HSK 1-4 and
generalizes to HSK 5-6 / custom TSV files.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import re
from collections import defaultdict
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterable


ROOT = Path(__file__).resolve().parents[1]
VARIANTS = dict(zip("亻氵忄扌灬犭礻衤饣钅纟讠刂", "人水心手火犬示衣食金丝言刀"))


def clean_hanzi(word: str) -> str:
    """Strip trailing homograph digits (e.g. '花2' -> '花')."""
    return re.sub(r"\d+$", "", (word or "").strip())


def parse_pos_tags(pos_raw: str) -> set[str]:
    return set(re.findall(r"[a-z]+", (pos_raw or "").lower()))


def primary_meaning(meaning_raw: str) -> str:
    """Return the main non-parenthetical gloss segments for cleaner keyword matching."""
    without_parens = re.sub(r"\([^)]*\)|（[^）]*）", " ", meaning_raw or "")
    return without_parens.lower()


def compile_words_re(keywords: Iterable[str]) -> re.Pattern[str]:
    escaped = [re.escape(k.strip()) for k in keywords if k.strip()]
    return re.compile(r"\b(?:" + "|".join(escaped) + r")\b", re.IGNORECASE)


@dataclass
class ThemeSpec:
    id: str
    label: str
    description: str
    seeds: set[str] = field(default_factory=set)
    excludes: set[str] = field(default_factory=set)
    keywords: list[str] = field(default_factory=list)
    pos_require: set[str] = field(default_factory=set)
    pos_exclude: set[str] = field(default_factory=set)
    hanzi_suffixes: tuple[str, ...] = ()
    hanzi_prefixes: tuple[str, ...] = ()
    components: set[str] = field(default_factory=set)
    _kw_re: re.Pattern[str] | None = field(init=False, default=None, repr=False)

    def __post_init__(self) -> None:
        if self.keywords:
            self._kw_re = compile_words_re(self.keywords)


THEME_SPECS: list[ThemeSpec] = [
    ThemeSpec(
        id="question_particle",
        label="Question particle & interrogatives",
        description="Question particles and interrogative words used to ask who, what, where, which, how, and why.",
        seeds={
            "谁", "哪", "哪个", "哪里", "哪儿", "哪些", "吗", "呢", "为什么",
            "什么", "怎么", "怎么样", "怎样", "怎么办", "几", "多少", "多么",
            "难道", "究竟", "是否", "能否", "何", "何时", "何处", "为何",
        },
        excludes={"喂", "问题", "题", "试题", "难题", "问", "请问", "多", "者"},
        keywords=[
            "question particle", "who", "whom", "whose", "which one", "which ones",
            "where", "what to do", "whether or not",
            "could it be that",
        ],
        pos_require={"pronoun", "auxiliary", "adverb"},
    ),
    ThemeSpec(
        id="position",
        label="Position & direction",
        description="Spatial locations, relative positions, orientations, and compass directions.",
        seeds={
            "边", "旁边", "右", "右边", "左", "左边", "左右", "面",
            "前", "后", "上", "下", "里", "外", "内", "中", "底",
            "前面", "后面", "上面", "下面", "里面", "外面", "外边", "对面",
            "面前", "中间", "底下", "前方", "前后", "周围", "附近", "身边",
            "眼前", "路边", "这边", "那边", "这里", "那里", "这儿", "那儿",
            "到处", "方向", "位置", "东", "西", "南", "北", "东北", "东南",
            "西北", "西南", "东方", "西方", "南方", "北方", "东部", "西部",
            "南部", "北部", "以上", "以下", "以内", "以外", "之间", "之中",
            "距离",
        },
        excludes={
            "面包", "面条儿", "方便面", "面试", "面对", "方面", "地上", "路上",
            "网上", "线上", "线下", "马上", "早上", "晚上", "上午", "下午",
            "上学", "上班", "上课", "上网", "上衣", "下班", "下课", "下雨",
            "外国", "外语", "外卖", "外地", "外出", "外套", "中国", "中文",
            "中学", "中午", "中年", "中餐", "心里", "手里", "家里", "后来",
            "后悔", "后天", "后年", "前天", "前年", "西瓜", "西红柿", "东西",
        },
        keywords=[
            "east", "west", "south", "north", "northeast", "northwest",
            "southeast", "southwest", "left side", "right side", "opposite side",
            "in front of", "underneath", "outside", "inside", "nearby",
            "surrounding", "over there", "everywhere", "direction",
        ],
        hanzi_suffixes=("边", "面", "方", "部"),
    ),
    ThemeSpec(
        id="animal",
        label="Animal",
        description="Domestic pets, livestock, wildlife, birds, fish, and general animal terms.",
        seeds={
            "猫", "狗", "鸟", "鱼", "马", "牛", "羊", "鸡", "大熊猫",
            "老虎", "熊", "动物", "猪", "兔", "兔子", "猴", "猴子",
            "狮子", "大象", "蛇", "龙", "鸭", "鸭子", "虫", "蜜蜂", "蝴蝶",
        },
        excludes={
            "马路", "马上", "牛奶", "鸡蛋", "动物园", "羽毛球", "牛肉",
            "羊肉", "猪肉", "鸡肉", "鱼肉",
        },
        keywords=[
            "cat", "dog", "bird", "fish", "horse", "cow", "cattle", "ox",
            "sheep", "goat", "chicken", "panda", "giant panda", "tiger",
            "bear", "animal", "monkey", "lion", "elephant", "rabbit",
            "snake", "dragon", "pig", "duck", "insect", "bee", "butterfly",
            "pet", "wolf", "fox", "mouse", "rat",
        ],
        pos_require={"noun"},
        components={"犬", "鸟", "鱼"},
    ),
    ThemeSpec(
        id="plant_nature",
        label="Plants, nature & geography",
        description="Trees, flowers, landforms, bodies of water, celestial bodies, and natural environment.",
        seeds={
            "花", "鲜花", "草", "草地", "树", "树林", "森林", "叶子", "植物",
            "山", "河", "江", "海", "海洋", "水", "火", "土", "地", "地球",
            "太阳", "月亮", "星星", "大自然", "自然", "风景", "景色", "美景",
            "环境", "空气", "开花",
        },
        excludes={
            "花钱", "花火", "火车", "着火", "水果", "汽水", "矿泉水", "水平",
            "厂", "工厂", "月",
        },
        keywords=[
            "flower", "fresh flower", "grass", "grassland", "tree", "woods",
            "forest", "leaf", "vegetation", "mountain", "river",
            "sea", "ocean", "earth", "soil", "sun", "moon", "star", "nature",
            "natural world", "scenery", "landscape", "environment", "atmosphere",
        ],
    ),
    ThemeSpec(
        id="weather_climate",
        label="Weather, seasons & climate",
        description="Weather conditions, temperature, climate phenomena, and the four seasons.",
        seeds={
            "天气", "雨", "下雨", "雪", "风", "云", "晴", "阴", "冷", "热",
            "凉", "凉快", "暖和", "寒冷", "阳光", "温度", "气温", "高温",
            "低温", "降温", "零下", "气候", "季", "季节", "四季", "春天",
            "夏天", "秋天", "冬天", "刮", "吹", "干",
        },
        excludes={"雨衣", "热情", "热闹", "冷静", "干杯", "干净", "干活儿", "饼干"},
        keywords=[
            "weather", "rain", "to rain", "snow", "wind", "cloud", "sunny",
            "cloudy", "frigid", "chilly", "warm", "sunlight", "sunshine",
            "temperature", "air temperature", "climate", "season", "four seasons",
            "spring", "summer", "autumn", "winter", "below zero",
        ],
    ),
    ThemeSpec(
        id="time_date",
        label="Time, dates & calendar",
        description="Clock time, calendar units, relative days/years, times of day, and holidays.",
        seeds={
            "时间", "时候", "时", "小时", "分钟", "秒", "刻", "半天",
            "天", "日", "日期", "日子", "周", "星期", "星期日", "星期天",
            "周末", "工作日", "月", "月份", "年", "年底", "世纪",
            "今天", "明天", "昨天", "前天", "后天", "今年", "明年", "去年",
            "前年", "后年", "早上", "早晨", "上午", "中午", "下午", "晚上",
            "夜", "夜晚", "白天", "现在", "目前", "刚才", "刚刚", "以前",
            "以后", "之前", "之后", "过去", "后来", "将来", "今后", "当时",
            "平时", "平常", "最近", "生日", "节日", "假日", "节假日", "假期",
            "暑假", "寒假", "新年", "过年", "过节", "早", "晚", "久", "好久",
            "不久", "一会儿", "暂时", "按时", "准时", "及时", "时间表",
            "童年", "小时候", "一生", "永远", "此次", "末",
        },
        excludes={"天气", "早饭", "早餐", "晚饭", "晚餐", "晚安", "晚会", "午饭", "午餐", "月饼", "月亮"},
        keywords=[
            "today", "tomorrow", "yesterday", "morning", "afternoon", "evening",
            "noon", "night", "daytime", "week", "weekend", "sunday", "monday",
            "month", "year", "century", "hour", "minute", "second", "date",
            "calendar", "holiday", "vacation", "festival", "birthday",
            "on time", "punctual", "schedule", "timetable", "future",
        ],
    ),
    ThemeSpec(
        id="number_quantity",
        label="Numbers & quantities",
        description="Cardinal/ordinal numerals, fractions, multiples, and quantity expressions.",
        seeds={
            "零", "一", "二", "两", "俩", "三", "四", "五", "六", "七", "八",
            "九", "十", "百", "千", "万", "半", "一半", "第", "号", "号码",
            "数字", "数", "数量", "分数", "倍", "许多", "好多", "多数", "少数",
            "大量", "少量", "全部", "所有", "一点儿", "一些", "一共", "大约",
            "多", "少", "算", "加", "减", "增加", "减少", "人数", "部分", "顺序",
        },
        excludes={"一起", "一样", "一般", "一边", "一直", "一定", "一会儿", "一块儿", "一切", "一生"},
        keywords=[
            "zero", "one", "two", "three", "four", "five", "six", "seven",
            "eight", "nine", "ten", "hundred", "thousand", "ten thousand",
            "half", "ordinal", "digit", "quantity", "majority", "minority",
        ],
        pos_require={"number", "noun", "prefix", "adjective", "adverb", "verb"},
    ),
    ThemeSpec(
        id="measure_word",
        label="Measure words & units",
        description="Classifiers (measure words) and standard units of weight, length, currency, and temperature.",
        seeds={
            "个", "本", "杯", "块", "件", "口", "岁", "只", "些", "元", "角",
            "毛", "分", "次", "间", "条", "头", "位", "把", "遍", "层", "段",
            "封", "公斤", "斤", "克", "千克", "节", "句", "辆", "米", "公里",
            "双", "页", "张", "种", "部", "场", "道", "顿", "份", "幅", "棵",
            "列", "排", "篇", "片", "期", "首", "台", "趟", "项", "座", "摄氏度",
        },
        excludes={"米饭", "杯子", "本子"},
        keywords=["measure word", "kilogram", "gram", "kilometer", "meter", "catty", "celsius", "yuan"],
        pos_require={"classifier"},
    ),
    ThemeSpec(
        id="family_kinship",
        label="Family & kinship",
        description="Family members, relatives, marriage, and household kinship terms.",
        seeds={
            "家", "家人", "家庭", "爸爸", "妈妈", "父亲", "母亲", "父母",
            "儿子", "女儿", "哥哥", "姐姐", "弟弟", "妹妹", "兄弟", "姐妹",
            "爷爷", "奶奶", "孙子", "孙女", "叔叔", "阿姨", "丈夫", "妻子",
            "爱人", "夫妻", "父子", "父女", "母子", "母女", "家长", "亲戚",
            "孩子", "小孩儿", "结婚",
        },
        excludes={"大家", "国家", "作家", "画家", "家具", "家乡", "老家", "搬家"},
        keywords=[
            "dad", "mom", "father", "mother", "parents", "son", "daughter",
            "older brother", "younger brother", "older sister", "younger sister",
            "grandfather", "grandmother", "grandson", "granddaughter", "uncle",
            "aunt", "husband", "wife", "spouse", "relative", "family member",
        ],
    ),
    ThemeSpec(
        id="people_occupation",
        label="People, roles & occupations",
        description="Professions, social roles, age groups, and categories of people.",
        seeds={
            "人", "大人", "老人", "男人", "女人", "男孩儿", "女孩儿", "男生",
            "女生", "男士", "女士", "男性", "女性", "先生", "小伙子", "姑娘",
            "儿童", "少年", "青年", "中年", "老年", "朋友", "男朋友", "女朋友",
            "小朋友", "同学", "同事", "邻居", "客人", "顾客", "乘客", "游客",
            "旅客", "读者", "听众", "观众", "球迷", "网友", "老师", "教师",
            "教授", "校长", "院长", "学生", "小学生", "中学生", "大学生",
            "留学生", "研究生", "毕业生", "考生", "师生", "医生", "大夫",
            "护士", "病人", "司机", "厨师", "画家", "作家", "作者", "记者",
            "律师", "警察", "交警", "演员", "歌手", "导游", "教练", "运动员",
            "经理", "工人", "师傅", "售票员", "负责人", "人员", "队员",
            "队长", "会员", "名人", "房东", "性别", "姓名", "姓", "名字", "年龄",
        },
        excludes={"人生", "人数", "感人", "别人"},
        keywords=[
            "teacher", "professor", "principal", "student", "doctor", "nurse",
            "patient", "driver", "chef", "cook", "painter", "writer", "author",
            "reporter", "lawyer", "attorney", "police", "actor", "singer",
            "tour guide", "coach", "athlete", "manager", "worker", "customer",
            "passenger", "tourist", "neighbor", "colleague", "classmate",
        ],
        pos_require={"noun"},
    ),
    ThemeSpec(
        id="pronoun_determiner",
        label="Pronouns & demonstratives",
        description="Personal, reflexive, demonstrative, and indefinite pronouns.",
        seeds={
            "我", "你", "您", "他", "她", "它", "我们", "咱们", "你们",
            "他们", "她们", "它们", "自己", "大家", "别人", "对方", "各位",
            "这", "这个", "这些", "这么", "这样", "此", "那", "那个", "那些",
            "那么", "那样", "每", "各", "各个", "各种", "有的", "有些",
            "其他", "别的", "另", "另外", "任何", "一切", "其中", "其次",
        },
        excludes={"谁", "哪", "哪个", "哪里", "哪儿", "哪些", "什么", "怎么", "怎么样", "怎样", "几", "多少"},
        pos_require={"pronoun"},
    ),
    ThemeSpec(
        id="body_appearance",
        label="Body & physical appearance",
        description="Body parts, physical traits, stature, and appearance adjectives.",
        seeds={
            "身体", "身", "全身", "头", "头发", "脸", "眼睛", "耳朵", "鼻子",
            "口", "嘴", "牙", "手", "胳膊", "腿", "脚", "肚子", "心", "皮肤",
            "血", "汗", "个子", "身高", "体重", "体温", "高", "矮", "胖",
            "瘦", "漂亮", "好看", "难看", "帅", "美", "美丽", "年轻", "老",
            "样子", "理发", "力气",
        },
        excludes={
            "手机", "手表", "门口", "出口", "入口", "路口", "口语", "耳机",
            "心情", "心里", "内心", "开心", "关心", "担心", "小心", "细心",
            "粗心", "耐心", "信心", "爱心", "放心", "伤心", "老师", "老虎",
            "老家", "老是", "高于", "高兴", "高中", "高铁", "高速", "高温",
            "高价", "高考", "提高", "美景", "美食", "美好",
        },
        keywords=[
            "body", "hair", "face", "eye", "ear", "nose", "mouth", "tooth",
            "hand", "arm", "leg", "foot", "belly", "stomach", "skin", "blood",
            "sweat", "stature", "handsome", "good-looking", "slim",
        ],
    ),
    ThemeSpec(
        id="health_medical",
        label="Health, illness & medical care",
        description="Illnesses, symptoms, medical treatment, hospitals, and wellness.",
        seeds={
            "医院", "医生", "大夫", "护士", "病人", "病", "生病", "看病",
            "感冒", "发烧", "咳", "咳嗽", "头痛", "疼", "痛", "难受",
            "受伤", "打针", "体检", "住院", "出院", "药", "药店", "健康",
            "卫生", "出生", "死", "生命", "活", "烟",
        },
        excludes={"卫生间"},
        keywords=[
            "hospital", "illness", "disease", "sick", "fever", "cough",
            "headache", "painful", "sore", "injured", "injection", "checkup",
            "hospitalized", "medicine", "pharmacy", "healthy", "hygiene",
        ],
    ),
    ThemeSpec(
        id="food_dining",
        label="Food, cooking & dining",
        description="Foods, fruits, dishes, flavors, tableware, cooking, and restaurants.",
        seeds={
            "饭", "米饭", "早饭", "午饭", "晚饭", "早餐", "午餐", "晚餐",
            "中餐", "快餐", "菜", "肉", "鸡蛋", "包子", "饺子", "馒头",
            "面包", "面条儿", "方便面", "汤", "蛋糕", "饼干", "糖", "巧克力",
            "冰激凌", "月饼", "零食", "小吃", "美食", "食品", "食物", "油",
            "盐", "水果", "苹果", "西瓜", "香蕉", "葡萄", "西红柿",
            "吃", "做饭", "烤", "尝", "饿", "饱", "好吃", "甜", "酸", "苦",
            "辣", "咸", "香", "新鲜", "熟", "味道", "味", "饭店", "饭馆",
            "餐厅", "食堂", "厨房", "菜单", "外卖", "聚餐", "请客",
            "筷子", "碗", "盘子", "勺子", "刀",
        },
        excludes={"辛苦", "加油", "加油站", "熟悉"},
        keywords=[
            "cooked rice", "breakfast", "lunch", "dinner", "supper", "meal",
            "vegetable", "dish", "meat", "egg", "dumpling", "steamed bun",
            "bread", "noodles", "soup", "cake", "biscuit", "cracker", "candy",
            "sugar", "chocolate", "ice cream", "mooncake", "snack", "snacks",
            "cuisine", "food", "salt", "fruit", "apple", "watermelon", "banana",
            "grape", "tomato", "delicious", "tasty", "sweet", "sour", "bitter",
            "spicy", "salty", "fragrant", "hungry", "restaurant", "cafeteria",
            "dining hall", "menu", "takeout", "chopsticks", "bowl", "spoon",
        ],
    ),
    ThemeSpec(
        id="drink_beverage",
        label="Drinks & beverages",
        description="Water, tea, coffee, dairy drinks, juices, alcohol, and drinking actions.",
        seeds={
            "水", "矿泉水", "茶", "红茶", "绿茶", "奶茶", "茶叶", "咖啡",
            "牛奶", "酸奶", "果汁", "汽水", "饮料", "酒", "啤酒", "白酒",
            "葡萄酒", "喝", "渴", "干杯",
        },
        excludes={"水果", "水平", "酒店"},
        keywords=[
            "tea", "black tea", "green tea", "milk tea", "coffee", "milk",
            "yogurt", "fruit juice", "soda", "soft drink", "beverage",
            "alcohol", "beer", "liquor", "wine", "mineral water", "thirsty",
            "to drink", "cheers",
        ],
    ),
    ThemeSpec(
        id="clothing_accessories",
        label="Clothing & accessories",
        description="Garments, footwear, personal accessories, bags, and wearing actions.",
        seeds={
            "衣服", "大衣", "上衣", "外套", "毛衣", "衬衫", "雨衣", "裤子",
            "短裤", "裙子", "鞋", "皮鞋", "袜子", "帽子", "手表", "眼镜",
            "包", "书包", "背包", "袋子", "伞", "穿", "戴", "脱",
        },
        excludes={"包子", "面包", "红包"},
        keywords=[
            "clothes", "coat", "jacket", "garment", "sweater", "shirt",
            "raincoat", "pants", "trousers", "shorts", "skirt", "shoe",
            "leather shoes", "socks", "hat", "cap", "wristwatch", "eyeglasses",
            "glasses", "backpack", "schoolbag", "umbrella", "to wear",
        ],
    ),
    ThemeSpec(
        id="color",
        label="Color",
        description="Color nouns, adjectives, and general color terms.",
        seeds={
            "颜色", "白色", "黑色", "红色", "绿色", "黄色", "蓝",
            "白", "黑", "红", "绿", "黄", "紫", "灰", "粉",
        },
        excludes={"白天", "白酒", "红茶", "绿茶", "红包", "红绿灯", "黑板", "景色"},
        keywords=["color", "white", "black", "red", "green color", "yellow", "blue", "purple", "grey", "pink"],
    ),
    ThemeSpec(
        id="home_daily_items",
        label="Home, furniture & household items",
        description="Rooms, furniture, appliances, daily household objects, and cleaning.",
        seeds={
            "房子", "房间", "屋子", "客厅", "厨房", "洗手间", "卫生间",
            "厕所", "院子", "楼", "楼梯", "电梯", "门", "门口", "窗", "窗户",
            "家具", "床", "桌子", "椅子", "沙发", "灯", "空调", "冰箱",
            "洗衣机", "镜子", "杯子", "瓶子", "盒子", "箱子", "桶", "牙刷",
            "牙膏", "毛巾", "纸巾", "纸", "钥匙", "垃圾", "塑料", "东西",
            "住", "搬家", "打扫", "扫", "收拾", "洗", "洗澡", "刷", "擦",
            "干净", "脏", "乱", "整理",
        },
        excludes={"部门", "出门", "上门", "门票", "红绿灯", "报纸", "扫码"},
        keywords=[
            "furniture", "living room", "kitchen", "restroom", "bathroom",
            "toilet", "courtyard", "stairs", "elevator", "window", "bed",
            "table", "desk", "chair", "sofa", "lamp", "air conditioner",
            "refrigerator", "washing machine", "mirror", "bottle", "toothbrush",
            "toothpaste", "towel", "napkin", "key", "garbage", "trash",
        ],
    ),
    ThemeSpec(
        id="transport_travel",
        label="Transportation & travel",
        description="Vehicles, transit infrastructure, traffic, tickets, documents, and tourism.",
        seeds={
            "车", "汽车", "出租车", "公交车", "大巴", "电动车", "自行车",
            "火车", "地铁", "高铁", "动车", "飞机", "航班", "船", "车站",
            "机场", "停车场", "加油站", "路", "马路", "道路", "公路", "街",
            "街道", "路口", "十字路口", "桥", "红绿灯", "入口", "出口",
            "交通", "车速", "车位", "速度", "高速", "开车", "打车", "骑",
            "乘", "乘坐", "换乘", "停车", "堵车", "加油", "飞", "起飞",
            "降落", "登机", "转机", "安检", "检票", "票", "机票", "门票",
            "护照", "签证", "身份证", "证件", "证", "行李", "地图", "旅游", "旅行",
            "出行", "出差", "出国", "度假", "参观", "游玩", "景点", "景区",
            "目的地", "宾馆", "酒店", "旅馆", "入住", "出发", "路过", "路上",
            "座位", "步",
        },
        excludes={"马上"},
        keywords=[
            "vehicle", "car", "taxi", "bus", "coach", "bicycle", "train",
            "subway", "metro", "high-speed rail", "airplane", "flight", "boat",
            "ship", "airport", "parking", "gas station", "highway", "intersection",
            "crossroads", "bridge", "traffic", "traffic jam", "traffic light",
            "ticket", "passport", "visa", "luggage", "baggage", "tour",
            "travel", "sightseeing", "scenic", "hotel", "destination",
        ],
    ),
    ThemeSpec(
        id="places_buildings",
        label="Places, venues & geography",
        description="Countries, administrative regions, urban/rural areas, and public buildings.",
        seeds={
            "地方", "地点", "地址", "国", "国家", "中国", "外国", "亚洲",
            "世界", "全球", "省", "市", "城", "城市", "市区", "郊区", "区",
            "村", "农村", "家乡", "老家", "外地", "首都", "小区", "各地", "国籍",
            "国际", "民族", "社会", "商店", "超市", "商场", "书店", "药店",
            "市场", "学校", "校园", "教室", "图书馆", "操场", "体育馆",
            "健身房", "公司", "办公室", "工厂", "厂", "银行", "医院", "公园",
            "花园", "动物园", "电影院", "剧院", "使馆", "大厅", "室", "园",
        },
        excludes={"省钱"},
        keywords=[
            "country", "china", "asia", "world", "global", "province", "city",
            "suburb", "village", "rural", "hometown", "capital", "supermarket",
            "shopping mall", "bookstore", "library", "playground", "gymnasium",
            "gym", "office", "factory", "bank", "park", "garden", "zoo",
            "cinema", "theater", "embassy", "lobby",
        ],
        pos_require={"noun"},
    ),
    ThemeSpec(
        id="education_study",
        label="Education, school & study",
        description="Learning activities, academic levels, exams, courses, stationery, and subjects.",
        seeds={
            "学", "学习", "自学", "自习", "读书", "阅读", "读", "写", "教",
            "教学", "教育", "练", "练习", "预习", "复习", "考", "考试",
            "笔试", "报考", "高考", "上学", "放学", "开学", "入学", "上课",
            "下课", "毕业", "留学", "小学", "中学", "初中", "高中", "大学",
            "学院", "本科", "硕士", "博士", "班", "班级", "年级", "学期",
            "期中", "期末", "专业", "课", "课程", "课堂", "课本", "课文",
            "作业", "功课", "题", "试题", "难题", "问题", "答案", "成绩",
            "分数", "奖学金", "学费", "书", "电子书", "词典", "字典", "笔",
            "铅笔", "本子", "笔记本", "笔记", "黑板", "数学", "历史", "体育",
            "科学", "知识", "文化", "研究", "基础", "水平", "材料",
        },
        excludes={"上班", "下班", "加班", "航班"},
        keywords=[
            "study", "self-study", "teach", "education", "exam", "examination",
            "graduate", "primary school", "middle school", "high school",
            "university", "college", "undergraduate", "semester", "midterm",
            "curriculum", "classroom", "textbook", "homework", "schoolwork",
            "scholarship", "tuition", "dictionary", "pencil", "notebook",
            "blackboard", "mathematics", "history", "science", "knowledge",
        ],
    ),
    ThemeSpec(
        id="language_communication",
        label="Language, writing & communication",
        description="Languages, linguistic units, publications, speaking, listening, and correspondence.",
        seeds={
            "语言", "汉语", "中文", "普通话", "外语", "口语", "语法", "听力",
            "流利", "字", "汉字", "文字", "词", "词语", "句", "句子", "文章",
            "作文", "日记", "小说", "故事", "报纸", "杂志", "说明书", "文件",
            "资料", "内容", "说", "说话", "讲", "谈", "聊", "聊天儿", "对话",
            "交流", "讨论", "商量", "问", "请问", "回答", "答", "回复", "告诉",
            "介绍", "说明", "解释", "翻译", "通知", "提醒", "表扬", "批评",
            "道歉", "打招呼", "喊", "听", "听见", "听说", "收听", "信", "回信",
            "短信", "邮件", "电话", "打电话", "消息", "信息", "新闻", "联系",
            "说法", "声", "声音", "响", "填写", "表格", "名单", "例子",
        },
        excludes={"相信", "信心", "信用卡"},
        keywords=[
            "language", "mandarin", "grammar", "character", "sentence", "essay",
            "article", "composition", "diary", "novel", "newspaper", "magazine",
            "manual", "document", "dialogue", "conversation", "translate",
            "translation", "explain", "discuss", "chat", "apologize", "praise",
            "criticize", "letter", "text message", "news",
        ],
    ),
    ThemeSpec(
        id="work_business",
        label="Work, career & business",
        description="Employment, office tasks, meetings, job applications, management, and income.",
        seeds={
            "工作", "上班", "下班", "加班", "打工", "干活儿", "干", "办",
            "办公", "办事", "办理", "出差", "请假", "休假", "放假", "职业",
            "任务", "责任", "负责", "单位", "部门", "会", "会议", "开会",
            "面试", "应聘", "招聘", "申请", "报名", "管理", "服务", "生意",
            "经济", "工资", "收入", "奖金", "赚", "计划", "安排", "总结",
            "成功", "失败", "经验", "经历", "能力", "技术", "合作", "竞争",
            "发展", "产生", "提供", "举行", "举办", "进行", "规定", "标准",
            "合格", "有效", "质量", "法", "法律", "小组", "机会", "条件",
            "过程", "情况", "事", "事情", "效果",
        },
        excludes={"干杯", "干净", "饼干"},
        keywords=[
            "overtime", "occupation", "profession", "meeting", "interview",
            "recruit", "hire", "apply for a job", "salary", "wage", "income",
            "bonus", "business", "economy", "manage", "responsibility",
        ],
    ),
    ThemeSpec(
        id="money_shopping",
        label="Money, prices & shopping",
        description="Currency, payments, banking cards, prices, discounts, renting, and shopping.",
        seeds={
            "钱", "现金", "零钱", "零花钱", "红包", "卡", "银行卡", "信用卡",
            "买", "卖", "购买", "购物", "网购", "逛", "付", "支付", "花",
            "结账", "收费", "免费", "打折", "扫码", "租", "出租", "房租",
            "借", "还", "存", "节约", "浪费", "贵", "便宜", "价格", "价钱",
            "高价", "低价", "降价", "费", "费用", "商品", "货", "牌子", "值",
            "值得", "快递",
        },
        excludes={"花2", "鲜花", "开花", "花园", "出租车", "还是", "还有", "关注", "注意"},
        keywords=[
            "money", "cash", "pocket money", "credit card", "bank card",
            "buy", "sell", "purchase", "shop", "to pay", "payment", "discount",
            "free of charge", "rent", "expensive", "cheap", "price", "cost",
            "expense", "fee", "commodity", "product", "brand", "express delivery",
        ],
    ),
    ThemeSpec(
        id="technology_media",
        label="Technology, internet & media",
        description="Electronics, computers, internet, digital media, photography, and broadcasting.",
        seeds={
            "电脑", "手机", "电视", "相机", "打印机", "耳机", "电", "互联网",
            "网上", "线上", "线下", "上网", "网站", "网页", "网址", "邮箱",
            "密码", "信号", "视频", "图片", "照片", "图", "广播", "广告",
            "节目", "电影", "电视剧", "开机", "关机", "打印", "复印", "拍照",
            "照相", "照", "播放", "发送", "转发", "发出", "查找", "查看",
            "查", "科技",
        },
        excludes={"电梯", "电动车", "电影院"},
        keywords=[
            "computer", "cell phone", "television", "camera", "printer",
            "earphone", "electricity", "internet", "online", "offline",
            "website", "webpage", "mailbox", "password", "video", "photo",
            "photograph", "broadcast", "advertisement", "movie", "film",
        ],
    ),
    ThemeSpec(
        id="sports_arts_leisure",
        label="Sports, arts & entertainment",
        description="Sports, ball games, exercise, music, visual/performing arts, games, and hobbies.",
        seeds={
            "运动", "锻炼", "健身", "比赛", "参赛", "大赛", "运动会", "球",
            "篮球", "足球", "网球", "排球", "乒乓球", "羽毛球", "球队",
            "球场", "跑", "跑步", "走", "走路", "散步", "游", "游泳", "跳",
            "跳舞", "踢", "爬", "功夫", "赢", "赢得", "输", "打败", "得分",
            "获奖", "奖", "玩", "好玩儿", "游戏", "音乐", "歌", "歌声", "唱",
            "演唱", "琴", "钢琴", "弹", "画", "艺术", "表演", "演出", "演",
            "话剧", "京剧", "晚会", "聚会", "爱好", "兴趣", "感兴趣", "礼物",
            "庆祝", "热闹", "有意思", "有趣", "精彩",
        },
        excludes={"地球", "全球"},
        keywords=[
            "sports", "basketball", "soccer", "football", "tennis", "volleyball",
            "table tennis", "badminton", "jogging", "swim", "dance", "kung fu",
            "compete", "competition", "music", "song", "sing", "piano",
            "painting", "art", "perform", "drama", "opera", "hobby", "game",
        ],
    ),
    ThemeSpec(
        id="emotion_personality",
        label="Emotions, feelings & personality",
        description="Moods, emotional states, interpersonal attitudes, and character traits.",
        seeds={
            "高兴", "快乐", "开心", "愉快", "幸福", "喜欢", "喜爱", "爱",
            "爱情", "爱心", "满意", "不满", "舒服", "轻松", "放心", "感动",
            "感人", "激动", "兴奋", "热情", "骄傲", "得意", "生气", "伤心",
            "难过", "着急", "急", "担心", "害怕", "怕", "恐怕", "紧张", "烦",
            "烦恼", "无聊", "没意思", "讨厌", "吃惊", "失望", "后悔", "害羞",
            "羡慕", "抱歉", "可惜", "受不了", "哭", "笑", "好笑", "笑话",
            "开玩笑", "心情", "心里", "内心", "感情", "感觉", "感受", "感到",
            "脾气", "性格", "态度", "聪明", "笨", "认真", "努力", "懒",
            "仔细", "细心", "粗心", "耐心", "诚实", "勇敢", "自信", "信心",
            "冷静", "活泼", "幽默", "友好", "友情", "友谊", "客气", "礼貌",
            "严格", "尊重", "鼓励", "吸引", "浪漫", "可爱", "压力",
        },
        excludes={"爱人", "爱好", "病人"},
        keywords=[
            "happy", "joyful", "cheerful", "happiness", "excited", "thrilled",
            "satisfied", "dissatisfied", "comfortable", "relaxed", "proud",
            "angry", "sad", "heartbroken", "anxious", "worry", "afraid",
            "nervous", "annoyed", "boring", "disappointed", "regret", "shy",
            "envy", "mood", "emotion", "temper", "smart", "clever", "foolish",
            "hardworking", "lazy", "careful", "careless", "patient", "honest",
            "brave", "confident", "calm", "humorous", "friendly", "polite",
        ],
    ),
    ThemeSpec(
        id="cognition_mental",
        label="Thinking, memory & opinion",
        description="Mental verbs, knowledge, memory, judgment, intentions, and viewpoints.",
        seeds={
            "想", "觉得", "认为", "以为", "考虑", "判断", "决定", "打算",
            "猜", "估计", "怀疑", "相信", "懂", "懂得", "明白", "清楚",
            "了解", "理解", "知道", "认识", "认得", "熟悉", "误会", "记",
            "记得", "忘", "忘记", "难忘", "回忆", "注意", "关心", "关注",
            "重视", "希望", "愿意", "同意", "反对", "拒绝", "答应", "建议",
            "要求", "允许", "禁止", "原谅", "看法", "想法", "意见", "主意",
            "意思", "印象", "理想", "梦", "梦想", "做梦", "目标", "目的",
            "原因", "结果", "办法", "方法", "方式", "做法", "解决", "选择",
            "选", "发现", "检查", "调查", "证明", "保证", "放弃", "坚持",
            "优点", "缺点", "好处", "坏处", "特点", "方面", "人生",
        },
        excludes={"有意思", "没意思", "不好意思"},
        keywords=[
            "think", "consider", "believe", "understand", "comprehend",
            "recognize", "remember", "forget", "misunderstand", "decide",
            "decision", "guess", "doubt", "agree", "oppose", "refuse",
            "suggest", "opinion", "impression", "dream", "goal", "purpose",
        ],
    ),
    ThemeSpec(
        id="politeness_greeting",
        label="Greetings & polite expressions",
        description="Everyday greetings, thanks, apologies, farewells, and well-wishes.",
        seeds={
            "你好", "请", "请问", "谢谢", "感谢", "不客气", "对不起",
            "没关系", "没事", "不好意思", "抱歉", "再见", "晚安", "欢迎",
            "喂", "打招呼", "祝", "祝贺", "麻烦", "打扰",
        },
        excludes=set(),
        keywords=[
            "hello", "goodbye", "good night", "you’re welcome", "you're welcome",
            "never mind", "thank", "welcome", "congratulate",
        ],
    ),
    ThemeSpec(
        id="movement_action",
        label="Movement & physical actions",
        description="Directional motion, posture, hand actions, daily routines, and state changes.",
        seeds={
            "来", "去", "回", "进", "出", "入", "过", "到", "到来", "到达",
            "离开", "进来", "进去", "出来", "出去", "回来", "回去", "上来",
            "上去", "下来", "下去", "过来", "过去", "起来", "起", "出门",
            "外出", "经过", "进入", "起床", "睡", "睡觉", "醒", "坐", "站",
            "躺", "动", "动作", "活动", "拿", "带", "背", "提", "抬", "举",
            "抱", "放", "挂", "扔", "丢", "拉", "推", "按", "敲", "指",
            "点头", "抬头", "掉", "落", "倒", "破", "开", "打开", "关",
            "找", "看", "看见", "观看", "闻", "等", "接", "送", "寄", "给",
            "收", "收到", "受", "受到", "接受", "取", "取得", "获得", "获取",
            "得", "得到", "失去", "留", "留下", "流", "帮", "帮忙", "帮助",
            "陪", "照顾", "保护", "修", "修理", "准备", "开始", "继续",
            "停", "停止", "暂停", "推迟", "取消", "结束", "完", "完成",
            "休息", "放松", "变", "变成", "变化", "改", "改变", "换",
            "提高", "降低", "下降", "增长", "超过", "达到", "出现", "发生",
            "遇到", "遇见", "见面", "约", "约会", "聚", "排队", "参加",
            "加入", "做", "做客", "用", "使用", "试", "装", "弄", "分",
            "分开", "分为", "转", "适应", "符合", "适合", "养成", "引起",
            "影响", "支持",
        },
        excludes={"过去"},
        pos_require={"verb"},
    ),
    ThemeSpec(
        id="quality_state_modifier",
        label="Qualities, states & degree adverbs",
        description="Descriptive adjectives (size, speed, difficulty, quality) and frequency/degree/modal adverbs.",
        seeds={
            "大", "小", "大小", "长", "短", "远", "近", "快", "慢", "快速",
            "多", "少", "好", "坏", "新", "旧", "对", "错", "错误", "正确",
            "真", "真正", "假", "忙", "累", "困", "难", "困难", "容易",
            "简单", "复杂", "方便", "不便", "安全", "危险", "安静", "重",
            "轻", "厚", "粗", "细", "深", "亮", "光", "满", "空", "全",
            "整", "整个", "完全", "一样", "相同", "同样", "不同", "相反",
            "差不多", "一般", "普通", "普遍", "正常", "正式", "基本",
            "重要", "主要", "关键", "特别", "有名", "著名", "有用", "不错",
            "棒", "优秀", "厉害", "合适", "顺利", "成功", "详细", "准确",
            "准", "直接", "突然", "常见", "常用", "少见", "日常", "丰富",
            "多样", "实在", "专门", "随便", "自由",
            "很", "非常", "十分", "太", "最", "更", "更加", "越", "挺",
            "真", "实在", "确实", "稍微", "稍", "有点儿", "几乎", "差点儿",
            "大大", "不", "没", "没有", "无", "别", "不要", "不用", "不必",
            "不得不", "只好", "必须", "一定", "肯定", "也许", "可能", "大概",
            "好像", "当然", "其实", "实际上", "基本上", "原来", "本来",
            "竟然", "忽然", "终于", "到底", "马上", "赶紧", "赶快", "先",
            "首先", "再", "又", "重", "重新", "再次", "还", "也", "都",
            "全都", "共", "共同", "一起", "一块儿", "一边", "互相", "相互",
            "已经", "已", "正在", "正", "正好", "一直", "总是", "总", "老是",
            "从来", "经常", "常", "常常", "往往", "有时", "偶尔", "不断",
            "仍", "仍然", "只", "只是", "仅", "仅仅", "至少", "尤其",
            "最好", "最后", "最终", "顺便", "故意", "白",
            "会", "能", "能够", "可以", "要", "应该", "该", "得", "需要",
            "敢", "够", "不够", "无法", "不行", "只能", "来得及", "来不及",
        },
        pos_require={"adjective", "adverb", "verb"},
    ),
    ThemeSpec(
        id="grammar_connector_particle",
        label="Particles, prepositions & conjunctions",
        description="Structural/aspect particles, prepositions, conjunctions, and discourse markers.",
        seeds={
            "的", "得", "地", "了", "着", "过", "吧", "啊", "嗯", "的话",
            "之", "等", "就是", "和", "跟", "与", "或", "或者", "还是",
            "但", "但是", "可", "可是", "不过", "然而", "却", "而", "虽然",
            "尽管", "因为", "由于", "所以", "因此", "于是", "如果", "要是",
            "不但", "不仅", "不光", "而且", "并且", "此外", "加上", "再说",
            "甚至", "否则", "无论", "不论", "不管", "即使", "既然", "既",
            "只要", "只有", "除了", "在", "从", "从此", "从中", "自", "来自",
            "往", "向", "离", "对", "对于", "关于", "有关", "按照", "按",
            "根据", "通过", "随着", "为了", "为", "被", "把", "让", "叫",
            "由", "连", "作为", "比如", "例如", "举例", "接着", "然后",
            "同时", "子", "们", "员", "者", "家", "感", "性",
        },
        excludes={"吗", "呢"},
        pos_require={"auxiliary", "conjunction", "preposition", "interjection", "suffix", "prefix"},
    ),
]


def load_char_components(dictionary_path: Path) -> dict[str, set[str]]:
    """Load optional character -> canonical radical/component mapping from Make Me a Hanzi."""
    comp_map: dict[str, set[str]] = {}
    if not dictionary_path.exists():
        return comp_map
    with dictionary_path.open(encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            entry = json.loads(line)
            ch = entry.get("character")
            if not ch:
                continue
            decomp = entry.get("decomposition", "") or ""
            radical = entry.get("radical", "") or ""
            parts = {VARIANTS.get(c, c) for c in (decomp + radical) if "\u4e00" <= c <= "\u9fff"}
            parts.add(VARIANTS.get(ch, ch))
            comp_map[ch] = parts
    return comp_map


def score_word_for_theme(
    record: dict[str, str],
    spec: ThemeSpec,
    comp_map: dict[str, set[str]],
) -> float:
    raw_word = record["word"].strip()
    word = clean_hanzi(raw_word)
    if raw_word in spec.excludes or word in spec.excludes:
        return 0.0

    pos_tags = parse_pos_tags(record["part_of_speech"])
    meaning_main = primary_meaning(record["meaning"])
    meaning_full = (record["meaning"] or "").lower()

    score = 0.0

    # 1. Curated seed anchor match (disambiguate homographs with POS when needed)
    if raw_word in spec.seeds or word in spec.seeds:
        if spec.id == "plant_nature" and word == "花" and "spend" in meaning_main:
            return 0.0
        if spec.id == "money_shopping" and word == "花" and "flower" in meaning_main:
            return 0.0
        if spec.id == "money_shopping" and word == "还" and record["pinyin"].lower() != "huán":
            return 0.0
        if spec.id == "measure_word" and "classifier" not in pos_tags:
            score += 0.0
        elif spec.id == "grammar_connector_particle" and word in {"得", "过", "等", "为", "家", "叫"}:
            if pos_tags & spec.pos_require:
                score += 10.0
        else:
            score += 10.0

    # 2. English gloss whole-word regex match
    if spec._kw_re:
        if spec._kw_re.search(meaning_main):
            if not spec.pos_require or (pos_tags & spec.pos_require) or not pos_tags:
                score += 6.0
        elif spec._kw_re.search(meaning_full):
            if not spec.pos_require or (pos_tags & spec.pos_require):
                score += 3.0

    # 3. Classifier / POS structural signal
    if spec.id == "measure_word" and "classifier" in pos_tags and "measure word" in meaning_full:
        score += 8.0
    if spec.id == "grammar_connector_particle" and pos_tags and pos_tags.issubset(
        {"conjunction", "preposition", "auxiliary", "interjection"}
    ):
        score += 6.0

    # 4. Morphological suffix / prefix + semantic confirmation (helps HSK 5-6 words)
    if len(word) >= 2:
        if spec.hanzi_suffixes and word.endswith(spec.hanzi_suffixes):
            if spec._kw_re and spec._kw_re.search(meaning_full):
                score += 3.0
        if spec.hanzi_prefixes and word.startswith(spec.hanzi_prefixes):
            if spec._kw_re and spec._kw_re.search(meaning_full):
                score += 3.0

    # 5. Radical / component bonus (e.g. 犭/鸟/鱼 for animals when gloss/POS aligns)
    if spec.components and comp_map and (not spec.pos_require or (pos_tags & spec.pos_require)):
        word_comps = set()
        for ch in word:
            word_comps |= comp_map.get(ch, set())
        if word_comps & spec.components and score > 0:
            score += 1.5

    return score


def load_vocabulary(input_path: Path, levels: set[str] | None = None) -> list[dict[str, str]]:
    records: list[dict[str, str]] = []
    with input_path.open(encoding="utf-8-sig", newline="") as source:
        for line_number, row in enumerate(csv.reader(source, delimiter="\t"), 1):
            if not row or all(not cell.strip() for cell in row):
                continue
            if line_number == 1 and row[0].strip().lower() in {"word", "hanzi"}:
                continue
            if len(row) < 5 or not row[0].strip():
                raise ValueError(f"Invalid five-column vocabulary row at line {line_number}: {row!r}")
            word, pinyin, pos, meaning, level = (cell.strip() for cell in row[:5])
            # Handle occasional swapped POS/meaning columns in raw TSVs (e.g. '为什么\twèi shénme\twhy\t\thsk-2')
            if not meaning and pos and not parse_pos_tags(pos) & {
                "noun", "verb", "adjective", "adverb", "pronoun", "number",
                "classifier", "preposition", "conjunction", "auxiliary",
                "interjection", "prefix", "suffix",
            }:
                meaning, pos = pos, ""
            if levels and level.lower() not in levels:
                continue
            records.append(
                dict(
                    id=len(records),
                    word=word,
                    clean_word=clean_hanzi(word),
                    pinyin=pinyin,
                    part_of_speech=pos,
                    meaning=meaning,
                    level=level,
                )
            )
    return records


def build_theme_groups(
    records: list[dict[str, str]],
    comp_map: dict[str, set[str]],
    *,
    exclusive: bool = False,
    min_score: float = 5.0,
) -> dict:
    theme_entries: dict[str, list[dict]] = defaultdict(list)
    word_themes: list[dict] = []
    unclassified: list[dict] = []

    for rec in records:
        scored: list[tuple[float, int, ThemeSpec]] = []
        for order_idx, spec in enumerate(THEME_SPECS):
            s = score_word_for_theme(rec, spec, comp_map)
            if s >= min_score:
                scored.append((s, -order_idx, spec))

        scored.sort(reverse=True)

        # Fallback by primary POS if no semantic rule triggered
        if not scored:
            pos_tags = parse_pos_tags(rec["part_of_speech"])
            fallback_id = (
                "measure_word" if "classifier" in pos_tags
                else "pronoun_determiner" if "pronoun" in pos_tags
                else "number_quantity" if "number" in pos_tags
                else "grammar_connector_particle" if pos_tags & {"conjunction", "preposition", "auxiliary", "interjection", "suffix", "prefix"}
                else "quality_state_modifier" if pos_tags & {"adjective", "adverb"}
                else "movement_action" if "verb" in pos_tags
                else None
            )
            if fallback_id:
                fb_spec = next(sp for sp in THEME_SPECS if sp.id == fallback_id)
                scored.append((min_score, 0, fb_spec))

        if not scored:
            unclassified.append(rec)
            continue

        chosen_specs = [scored[0][2]] if exclusive else [item[2] for item in scored]
        # Keep specific semantic themes ahead of broad catch-all themes
        broad_ids = {"movement_action", "quality_state_modifier", "grammar_connector_particle"}
        if len(chosen_specs) > 1 and any(sp.id not in broad_ids for sp in chosen_specs):
            chosen_specs = [sp for sp in chosen_specs if sp.id not in broad_ids]

        primary = chosen_specs[0].id
        theme_ids = [sp.id for sp in chosen_specs]
        word_themes.append(
            dict(
                word=rec["word"],
                pinyin=rec["pinyin"],
                part_of_speech=rec["part_of_speech"],
                meaning=rec["meaning"],
                level=rec["level"],
                primary_theme=primary,
                themes=theme_ids,
            )
        )
        for sp in chosen_specs:
            theme_entries[sp.id].append(rec)

    themes_out = []
    for spec in THEME_SPECS:
        members = theme_entries.get(spec.id, [])
        if not members:
            continue
        unique_words = list(dict.fromkeys(m["clean_word"] for m in members))
        themes_out.append(
            dict(
                id=spec.id,
                label=spec.label,
                description=spec.description,
                word_count=len(unique_words),
                entry_count=len(members),
                words=unique_words,
                entries=[
                    dict(
                        word=m["word"],
                        pinyin=m["pinyin"],
                        part_of_speech=m["part_of_speech"],
                        meaning=m["meaning"],
                        level=m["level"],
                    )
                    for m in members
                ],
            )
        )

    return dict(
        themes=themes_out,
        word_themes=word_themes,
        unclassified=[
            dict(
                word=u["word"],
                pinyin=u["pinyin"],
                part_of_speech=u["part_of_speech"],
                meaning=u["meaning"],
                level=u["level"],
            )
            for u in unclassified
        ],
    )


def write_outputs(
    grouped: dict,
    input_path: Path,
    output_dir: Path,
    *,
    exclusive: bool,
) -> tuple[Path, Path]:
    output_dir.mkdir(parents=True, exist_ok=True)
    json_path = output_dir / "word-themes.json"
    tsv_path = output_dir / "word-themes.tsv"

    total_entries = len(grouped["word_themes"]) + len(grouped["unclassified"])
    by_word: dict[str, list[str]] = {}
    for wt in grouped["word_themes"]:
        w = clean_hanzi(wt["word"])
        if w not in by_word:
            by_word[w] = list(wt["themes"])
        else:
            for tid in wt["themes"]:
                if tid not in by_word[w]:
                    by_word[w].append(tid)

    compact_themes = [
        dict(
            id=t["id"],
            label=t["label"],
            description=t["description"],
            word_count=t["word_count"],
            words=t["words"],
        )
        for t in grouped["themes"]
    ]

    payload = dict(
        metadata=dict(
            input=input_path.name,
            input_sha256=hashlib.sha256(input_path.read_bytes()).hexdigest(),
            vocabulary_rows=total_entries,
            classified_rows=len(grouped["word_themes"]),
            unclassified_rows=len(grouped["unclassified"]),
            theme_count=len(compact_themes),
            exclusive=exclusive,
        ),
        themes=compact_themes,
        by_word=by_word,
    )
    if grouped["unclassified"]:
        payload["unclassified"] = [u["word"] for u in grouped["unclassified"]]

    json_path.write_text(
        json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )

    with tsv_path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.writer(handle, delimiter="\t")
        writer.writerow(["theme_id", "theme_label", "word", "pinyin", "part_of_speech", "meaning", "level"])
        for theme in grouped["themes"]:
            for entry in theme["entries"]:
                writer.writerow(
                    [
                        theme["id"],
                        theme["label"],
                        entry["word"],
                        entry["pinyin"],
                        entry["part_of_speech"],
                        entry["meaning"],
                        entry["level"],
                    ]
                )

    return json_path, tsv_path


def format_theme_bullets(themes: list[dict], filter_ids: set[str] | None = None, sample_limit: int = 15) -> str:
    lines = []
    for theme in themes:
        if filter_ids and theme["id"] not in filter_ids:
            continue
        words = theme["words"]
        shown_list = words if sample_limit <= 0 else words[:sample_limit]
        shown = "，".join(shown_list)
        suffix = f" … (+{len(words) - sample_limit} more)" if sample_limit > 0 and len(words) > sample_limit else ""
        lines.append(f"- {theme['label']} ({theme['id']}, {len(words)}): {shown}{suffix}")
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--input",
        type=Path,
        default=ROOT / "data/hsk-1-4-words.tsv",
        help="Path to 5-column vocabulary TSV (word, pinyin, pos, meaning, level).",
    )
    parser.add_argument(
        "--dictionary",
        type=Path,
        default=ROOT / "data/character-source/dictionary.jsonl",
        help="Optional Make Me a Hanzi dictionary.jsonl for component/radical signals.",
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=ROOT / "data",
        help="Directory to write word-themes.json and word-themes.tsv.",
    )
    parser.add_argument(
        "--level",
        nargs="*",
        default=None,
        help="Optional HSK level filter, e.g. --level hsk-1 hsk-2",
    )
    parser.add_argument(
        "--theme",
        nargs="*",
        default=None,
        help="Optional theme IDs to display in console output, e.g. --theme question_particle position animal",
    )
    parser.add_argument(
        "--sample-limit",
        type=int,
        default=15,
        help="Max words shown per theme in console summary (0 = show all).",
    )
    parser.add_argument(
        "--exclusive",
        action="store_true",
        help="Assign each word only to its single highest-scoring primary theme.",
    )
    parser.add_argument(
        "--no-write",
        action="store_true",
        help="Print theme groups to stdout without writing output files.",
    )
    args = parser.parse_args()

    level_filter = {lvl.lower() for lvl in args.level} if args.level else None
    records = load_vocabulary(args.input, levels=level_filter)
    comp_map = load_char_components(args.dictionary)
    grouped = build_theme_groups(records, comp_map, exclusive=args.exclusive)

    if not args.no_write:
        json_path, tsv_path = write_outputs(
            grouped,
            args.input,
            args.output_dir,
            exclusive=args.exclusive,
        )
        print(
            f"Classified {len(grouped['word_themes'])}/{len(records)} entries "
            f"into {len(grouped['themes'])} themes "
            f"({len(grouped['unclassified'])} unclassified)."
        )
        print(f"Wrote: {json_path}")
        print(f"Wrote: {tsv_path}\n")

    filter_ids = set(args.theme) if args.theme else None
    print(format_theme_bullets(grouped["themes"], filter_ids=filter_ids, sample_limit=args.sample_limit))


if __name__ == "__main__":
    main()
