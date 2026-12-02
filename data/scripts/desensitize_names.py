# -*- coding: utf-8 -*-
"""desensitize_names.py — 把记录/深档案/引文中的户主全名改为「姓+某」。

只保留姓氏（如 张志新 → 张某），全名仍见原公告链接；
目的是不给住户带来二次伤害。门牌号本次不动。
"""
import json, os, sys

ROOT = '/Users/joyfon620/Documents/deepseek/default-workspace/qoder-2026'

# id -> [(原文片段, 替换)]
MAP = {
    '330702020008': [('张志新', '张某')],
    '330328010069': [('朱明洋', '朱某')],
    '330328010058': [('徐开妙', '徐某')],
    '330328010097': [('周月局', '周某')],
    '330328010084': [('王国荣', '王某')],
    '330328010107': [('徐世才', '徐某')],
    '330328010077': [('杨时荣', '杨某')],
    '330127010066': [('方立训', '方某')],
    '330127010068': [('王仙花', '王某')],
    '330127020070': [('张爱珠', '张某')],
    '330127020059': [('钱立生', '钱某')],
    '330127010064': [('吕国堂', '吕某')],
    '330127020066': [('潘楷龙', '潘某')],
    '330127020069': [('章长福', '章某')],
    '330127020072': [('潘满香', '潘某')],
    '330127020074': [('方剑', '方某')],
    '330127020075': [('吴晶龙', '吴某')],
    '330127020076': [('管凤梅', '管某'), ('罗来清', '罗某')],
    '330127020073': [('童海正', '童某')],
    '330127020077': [('程知法', '程某')],
    '331125010020': [('蓝雷祥', '蓝某')],
    '330382010031': [('杨荣桃', '杨某')],
    '330702020009': [('张建鹏', '张某')],
    '330702020010': [('张水贤', '张某')],
    '330326010160': [('李圣宠', '李某')],
    '330326010161': [('陈承兵', '陈某')],
    '330326010162': [('王节利', '王某')],
    '330326010164': [('林厚凯', '林某')],
    '330326010165': [('苏尔在', '苏某')],
    '330326010168': [('李和助', '李某')],
    '330326P002':   [('郑书军', '郑某')],
    '330324010181': [('赵世众', '赵某')],
    '330324010200': [('朱亮友', '朱某')],
    '330110-136':   [('董德才', '董某')],
    '330110-137':   [('张永国', '张某')],
    '330110-140':   [('王国强', '王某'), ('李根娣', '李某')],
    '330111E001':   [('叶国华', '叶某'), ('宣依水', '宣某')],
    '330726020021': [('贾伟镇', ''), ('贾荣贵', '贾某')],
    '330304-162':   [('黄周锋', '黄某')],
    '330304-164':   [('王长华', '王某')],
    '330304-165':   [('徐银华', '徐某')],
    '330304-169':   [('温良宗', '温某')],
    '330304-171':   [('黄周锋', '黄某')],
    '330304-172':   [('林郁同', '林某')],
    '330304-174':   [('谢兴华', '谢某')],
    '330304-176':   [('王长华', '王某')],
    '331122010040': [('施星明', '施某')],
    '331125P002':   [('张成仁', '张某')],
    '331124P003':   [('季关荣', '季某')],
    '331122P001':   [('杨广青', '杨某')],
    '330329E001':   [('林上贵', '林某')],
    '330329E002':   [('林章河', '林某')],
    '330602P002':   [('潘关兴', '潘某')],
    '330683P003':   [('竺章娟', '竺某'), ('徐雄斌', '徐某')],
    '330822P001':   [('周光平', '周某')],
    '330881P003':   [('袁宗欣', '袁某')],
}

# 深档案：无 id 的文本字段按片段替换（施星明出现在 arc04 的 facts/timeline）
ARC_REPL = [('施星明', '施某')]


def apply(text, pairs):
    if not isinstance(text, str):
        return text
    for a, b in pairs:
        text = text.replace(a, b)
    return text


def walk(obj, pairs):
    if isinstance(obj, str):
        return apply(obj, pairs)
    if isinstance(obj, list):
        return [walk(x, pairs) for x in obj]
    if isinstance(obj, dict):
        return {k: walk(v, pairs) for k, v in obj.items()}
    return obj


def main(write=False):
    recs_path = f'{ROOT}/web/data/recs.json'
    d = json.load(open(recs_path, encoding='utf-8'))
    changed, missed = 0, []
    for r in d['recs']:
        pairs = MAP.get(r['id'])
        if not pairs:
            continue
        before = json.dumps(r, ensure_ascii=False)
        src_names = [a for a, _ in pairs if a]
        # 只在 name 与 quote 里替换，其他字段不碰
        for field in ('name', 'quote'):
            if r.get(field):
                r[field] = apply(r[field], pairs)
        after = json.dumps(r, ensure_ascii=False)
        if before != after:
            changed += 1
        if any(n in (r.get('name') or '') + (r.get('quote') or '') for n in src_names):
            missed.append(r['id'])
    print('recs changed:', changed, '| still containing full names:', missed)

    arc_path = f'{ROOT}/web/data/archives.json'
    a = json.load(open(arc_path, encoding='utf-8'))
    before_arc = json.dumps(a, ensure_ascii=False)
    a = walk(a, ARC_REPL)
    after_arc = json.dumps(a, ensure_ascii=False)
    print('archives changed:', before_arc != after_arc)
    left = [n for n, _ in ARC_REPL if n in after_arc]
    print('archives still containing names:', left)

    if write:
        json.dump(d, open(recs_path, 'w', encoding='utf-8'), ensure_ascii=False)
        json.dump(a, open(arc_path, 'w', encoding='utf-8'), ensure_ascii=False)
        print('written.')
    else:
        # 预览：打印受影响名称的前后对照
        for r in d['recs']:
            if r['id'] in MAP:
                print(' ', r['id'], '→', r['name'])
        print('(dry run; pass --write to save)')


if __name__ == '__main__':
    main(write='--write' in sys.argv)
