# -*- coding: utf-8 -*-
"""infer_tags.py — 给原公告未写成因的 74 条记录补一组"推断成因线索" itags。
推断只依据：灾害类型、隐患点名称用词、浙江地质/气候背景、同批公告旁证；
每条 why 都写明推断依据，前端抽屉以灰色免责小字与公告原文严格分开。
已有 tags 的 107 条一个字不动。
"""
import json, re

P = '/Users/joyfon620/Documents/deepseek-harness/default-workspace/qoder-2026/web/data/recs.json'
RANK_COLOR = ['#c0392b', '#2c6fa8', '#2f7d4f']

def T(factor, w, why):
    return {'factor': factor, 'w': w, 'why': why}

def cut_slope(name):
    if re.search(r'停车场|厂区', name):
        return T('人类活动·场地切坡', 0.62, '名称带停车场／厂区字样；场地平整切坡形成临空边坡——按名称推断。')
    if re.search(r'公路|村道|道路|沿线', name) or (re.search(r'路', name) and not re.search(r'\d+号', name)):
        return T('人类活动·道路切坡', 0.62, '名称带道路字样；修路切坡削掉坡脚支撑、形成临空面——按名称与区域常见情形推断。')
    if re.search(r'采石|采矿|宕', name):
        return T('人类活动·采矿采石切坡', 0.62, '名称带采矿采石字样；开挖扰动坡体结构——按名称推断。')
    if re.search(r'屋后|后山|后坡|房后|房前', name):
        return T('人类活动·屋后切坡', 0.62, '名称写明屋后／后山；建房切坡去掉坡脚支撑——按名称与区域常见情形推断。')
    return T('人类活动·屋后切坡', 0.6, '浙江滑坡隐患点主体是屋后切坡；建房切坡去掉坡脚支撑——按区域常见情形推断，公告未证实。')

RAIN_L = T('气象·降雨入渗', 0.55, '浙江滑坡多由梅雨与台风降雨诱发；雨水入渗软化滑带、抬高坡体重量——按区域诱发气候推断。')
WEATHER_L = T('地质条件·风化松散层', 0.42, '丘陵坡面广泛覆盖全强风化层与残坡积物，饱水后易沿基岩面滑动——按区域地质背景推断。')

def landslide(name):
    return [cut_slope(name), RAIN_L, WEATHER_L]

def collapse(name):
    f3 = cut_slope(name)
    f3['w'] = 0.4
    return [
        T('地质条件·陡坡与风化裂隙', 0.6, '崩塌需要陡峻临空面；风化裂隙把岩体切割成不稳定块体——按灾害机理与区域地貌推断。'),
        T('气象·降雨与冻融', 0.5, '雨水入渗裂隙产生静水压力、软化结构面，冬季冻融撑开裂隙——按区域气候推断。'),
        f3]

def debris(name):
    return [
        T('气象·短时强降雨', 0.66, '泥石流是水沙俱下；浙江泥石流多由台风、梅雨期短时强降雨激发——按机理与区域气候推断。'),
        T('地质条件·沟谷松散物源', 0.55, '名称多带坑／沟／坞字样；山区沟谷纵坡陡，风化崩落与坡积物供给松散固体——按名称与地貌推断。'),
        T('人类活动·切坡与弃渣', 0.38, '修路建房切坡、弃渣堆放不当会加大沟谷松散物源——按区域常见情形推断，公告未证实本沟存在。')]

def subsidence(name):
    f2 = (T('人类活动·采矿采空区', 0.5, '名称带采矿字样；采空区顶板垮落波及地表——按名称推断。')
          if re.search(r'采石|采矿|宕', name) else
          T('人类活动·抽汲地下水', 0.5, '抽汲地下水加速土洞形成与塌落——按区域常见诱发因素推断。'))
    return [
        T('地质条件·岩溶土洞', 0.6, '浙江塌陷以岩溶塌陷为主；地下水水位波动使覆盖层土洞塌落——按类型与区域地质背景推断。'),
        f2,
        T('气象·降雨入渗', 0.4, '降雨入渗改变土洞水动力条件、常诱发塌陷——按机理推断。')]

def other(r):
    name, town = r.get('name') or '', r.get('town') or ''
    if '危岩' in name:
        return collapse(name)
    if '不稳定斜坡' in name:
        ls = landslide(name)
        ls[0] = T('人类活动·屋后或道路切坡', 0.6, '名称为不稳定斜坡；多为屋后或道路切坡所致——按名称与区域常见情形推断。')
        return ls
    if '风险防范区' in name:
        if '中泰' in town:
            return [
                T('人类活动·切坡', 0.5, '风险防范区未写明灾种；屋后田边切坡是可能机理之一——推断，不能排除其他。'),
                T('地质条件·岩溶与地下水', 0.45, '中泰一带属杭州西部覆盖型岩溶区，岩溶塌陷历史上多发——按区域地质背景推断，不能排除。'),
                T('气象·降雨', 0.4, '无论切坡还是岩溶，降雨都是常见诱发因素——按机理推断。')]
        ls = landslide(name)
        ls[0] = T('人类活动·屋后切坡', 0.55, '同批公告周边核减点多为屋后边坡崩塌；本区按同类切坡推断——依据同批公告旁证。')
        return ls
    return landslide(name)

BUILD = {'滑坡': landslide, '崩塌': collapse, '泥石流': debris,
         '塌陷': subsidence, '地面塌陷': subsidence}

d = json.load(open(P))
n = 0
for r in d['recs']:
    if r.get('tags'):
        continue
    fn = BUILD.get(r.get('type'))
    tags = fn(r.get('name') or '') if fn else other(r)
    for i, t in enumerate(tags[:3]):
        t['rank'] = i + 1
        t['color'] = RANK_COLOR[i]
    r['itags'] = tags[:3]
    n += 1
d['meta']['inferred'] = n
json.dump(d, open(P, 'w'), ensure_ascii=False, indent=1)
print('inferred', n, 'records')