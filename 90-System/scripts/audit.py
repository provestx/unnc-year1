#!/usr/bin/env python3
"""Read-only project audit; Python standard library, no network or writes."""
import argparse
from collections import defaultdict
from datetime import date, datetime
import hashlib
from pathlib import Path
import re
from urllib.parse import unquote
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[2]
SYSTEM = ROOT / '90-System'
SEMESTERS = '1?-Semester-*'
SOURCE_DIRS = ('20-Admin', '90-System/Inbox-Needs-Review')
HISTORY = ('Logs', 'Versions', 'Memory-Archive')
CHECKS = ('index', 'names', 'links', 'dupes', 'sources', 'pending', 'refs', 'due', 'empty', 'large', 'sync', 'logs')
# 结果分组：完整性错误使退出码为 1；待复习与提示只报告；读取失败记“未完成核查”。
REVIEW = ('due',)
HINTS = ('large',)
# 课程目录中由 AI／用户持续更新的学习产物，不按原始资料登记。
PRODUCTS = {'revision.md', 'recall-tracker.md', 'recall-answers.md', 'mistakes.md',
            'master-notes.md', 'exam-prep.md', 'my-notes.md', 'README.md'}
FEEDBACK_FIELDS = ('record_id', 'course', 'teaching_week', 'task_status', 'mastery', 'risk_level',
                   'weekly_substantive_error_count', 'repo_path', 'sync_status')
TIME = r'\d{1,2}:\d{2}(?::\d{2})?'
TYPES = ('course-guide', 'lecture', 'seminar', 'tutorial', 'reading', 'my-notes', 'transcript',
         'recall', 'quiz', 'coursework-brief', 'rubric', 'draft', 'feedback',
         'exam', 'formula-sheet', 'other')


def relative(path):
    return path.relative_to(ROOT).as_posix()


def hidden(path):
    return any(p.startswith('.') for p in path.relative_to(ROOT).parts)


def read(path):
    return path.read_text(encoding='utf-8')


def split_row(line):
    return [c.strip() for c in re.split(r'(?<!\\)\|', line.strip().strip('|'))]


def is_separator(cells):
    return all(re.fullmatch(r':?-{3,}:?', c) for c in cells)


def tables(path):
    """Return (header, [(line number, cells), ...]) for Markdown tables.

    A table block without its own separator line right after the first row is
    read as a continuation of the previous table (e.g. rows appended after a
    blank line), so its first row is data, not a header.
    """
    lines = read(path).splitlines()
    result = []; header = None; rows = []; fenced = False; last = None
    for i, line in enumerate(lines):
        number = i + 1
        if re.match(r'^\s*(```|~~~)', line):
            fenced = not fenced
        if fenced:
            continue
        if line.lstrip().startswith('|'):
            cells = split_row(line)
            if is_separator(cells):
                continue
            if header is None:
                following = lines[i + 1] if i + 1 < len(lines) else ''
                has_separator = following.lstrip().startswith('|') and is_separator(split_row(following))
                if not has_separator and last is not None and len(cells) == len(last[0]):
                    header, rows = last[0], last[1]; result.pop()
                    rows.append((number, cells))
                else:
                    header = cells
            else:
                rows.append((number, cells))
        elif header is not None:
            last = (header, rows); result.append(last); header = None; rows = []
    if header is not None:
        result.append((header, rows))
    return result


def source_files():
    bases = list(ROOT.glob(SEMESTERS)) + [ROOT / p for p in SOURCE_DIRS]
    return sorted({p for base in bases if base.exists() for p in base.rglob('*')
                   if p.is_file() and not hidden(p) and p.name not in PRODUCTS
                   and 'Feedback' not in p.relative_to(ROOT).parts
                   and not any(part in HISTORY for part in p.relative_to(ROOT).parts)})


def cell_path(value):
    value = value.strip().strip('`')
    match = re.fullmatch(r'\[[^]]*\]\(([^)]+)\)', value)
    return unquote((match.group(1) if match else value).strip('<>'))


def index(_):
    issues = []; registered = set(); path = SYSTEM / 'file-index.md'
    if not path.exists():
        return [f'{relative(path)}：索引不存在']
    for header, rows in tables(path):
        if '新路径' not in header:
            continue
        col = header.index('新路径')
        for number, row in rows:
            if len(row) <= col:
                issues.append(f'{relative(path)}:{number}：缺少新路径'); continue
            value = cell_path(row[col]); registered.add(value.rstrip('/'))
            if not value or not (ROOT / value).exists():
                issues.append(f'{relative(path)}:{number}：新路径不存在：{value}')
    for p in source_files():
        if relative(p) not in registered:
            issues.append(f'{relative(p)}：原始资料未登记')
    return issues


def names(_):
    types = '(?:' + '|'.join(sorted(TYPES, key=len, reverse=True)) + ')'
    topic = r'[a-z0-9]+(?:-[a-z0-9]+)*'
    # Topic can be omitted when the source provides no reliable topic (AGENTS).
    rule = re.compile(r'(?:week\d{2}-' + types + r'-\d{2}(?:-' + topic + r')?|' + types + '-' + topic + ')')
    return [f'{relative(p)}：文件名不符合周资料／跨周资料命名规则'
            for p in source_files() if not rule.fullmatch(p.stem)]


def links(_):
    issues = []
    history_roots = [SYSTEM / p for p in HISTORY]
    for p in sorted(ROOT.rglob('*.md')):
        if hidden(p) or any(p.is_relative_to(h) for h in history_roots):
            continue
        text = re.sub(r'(?ms)^\s*(`{3,}|~{3,}).*?^\s*\1[^\n]*$', '', read(p))
        text = re.sub(r'(`+)[^`]*?\1', '', text)
        targets = re.findall(r'!?\[[^]\n]*\]\(\s*(<[^>]+>|[^\s)]+)(?:\s+[\"\'][^\n]*?[\"\'])?\s*\)', text)
        definitions = dict(re.findall(r'(?m)^\s*\[([^]]+)\]:\s*(<[^>]+>|\S+)', text))
        targets += [definitions[key] for key in re.findall(r'\[[^]]+\]\[([^]]+)\]', text) if key in definitions]
        for target in targets:
            target = target.strip('<>')
            if target.startswith('#') or re.match(r'^[a-zA-Z][a-zA-Z0-9+.-]*:', target):
                continue
            fragment = target.split('#', 1)[1] if '#' in target else ''
            target = unquote(target.split('#', 1)[0].split('?', 1)[0])
            if target and not (p.parent / target).exists():
                issues.append(f'{relative(p)}：相对链接不存在：{target}')
            elif target.endswith('.md') and re.fullmatch(r'[TS]-\d{3}', fragment):
                if not re.search(r'(?m)^#{1,6}\s+' + fragment + r'\s*$', read(p.parent / target)):
                    issues.append(f'{relative(p)}：锚点不存在：{target}#{fragment}')
    return issues


def dupes(_):
    groups = defaultdict(list)
    for p in source_files():
        digest = hashlib.sha256()
        with p.open('rb') as f:
            for block in iter(lambda: f.read(1024 * 1024), b''):
                digest.update(block)
        groups[digest.hexdigest()].append(relative(p))
    return [f'SHA-256 {digest}：' + '；'.join(paths) for digest, paths in groups.items() if len(paths) > 1]


def sources(_):
    """source-index.md 登记的本地路径存在；单一路径且有哈希时核对内容。"""
    issues = []; path = SYSTEM / 'source-index.md'
    if not path.exists():
        return [f'{relative(path)}：来源索引不存在']
    for header, rows in tables(path):
        if '本地路径' not in header:
            continue
        col = header.index('本地路径')
        hcol = header.index('内容 SHA-256') if '内容 SHA-256' in header else None
        for number, row in rows:
            if len(row) != len(header):
                issues.append(f'{relative(path)}:{number}：列数{len(row)}与表头{len(header)}不一致'); continue
            values = [cell_path(v) for v in re.findall(r'`([^`]+)`', row[col])] or \
                     ([cell_path(row[col])] if row[col].strip() else [])
            for value in values:
                if not (ROOT / value).exists():
                    issues.append(f'{relative(path)}:{number}：本地路径不存在：{value}')
            digest = row[hcol].strip('`') if hcol is not None else ''
            if len(values) == 1 and re.fullmatch(r'[0-9a-f]{64}', digest) and (ROOT / values[0]).is_file():
                if hashlib.sha256((ROOT / values[0]).read_bytes()).hexdigest() != digest:
                    issues.append(f'{relative(path)}:{number}：内容哈希与登记不一致：{values[0]}')
    return issues


def table_ids(path, prefix):
    ids = {}
    if path.exists():
        for header, rows in tables(path):
            if 'ID' not in header:
                continue
            for number, row in rows:
                if len(row) > header.index('ID'):
                    ident = row[header.index('ID')].strip('`')
                    if re.fullmatch(prefix + r'-\d{3}', ident):
                        ids.setdefault(ident, number)
    return ids


def pending(_):
    issues = []; seen = set()
    for name, prefix in [('pending-items.md', 'T'), ('system-backlog.md', 'S')]:
        path = SYSTEM / name
        if not path.exists():
            issues.append(f'{relative(path)}：待办文件不存在'); continue
        for header, rows in tables(path):
            if 'ID' not in header or '截止' not in header:
                continue
            for number, row in rows:
                at = f'{relative(path)}:{number}'
                if len(row) != len(header):
                    issues.append(f'{at}：列数{len(row)}与表头{len(header)}不一致'); continue
                ident = row[header.index('ID')].strip('`'); value = row[header.index('截止')]
                if not re.fullmatch(prefix + r'-\d{3}', ident):
                    issues.append(f'{at}：ID无效：{ident}')
                if ident in seen:
                    issues.append(f'{at}：ID重复：{ident}')
                seen.add(ident)
                if value == '未知':
                    issues.append(f'{at}：{ident}截止写“未知”，应按AGENTS.md基本规则第15条推测并标【推断】')
                elif value != '无':
                    try:
                        if re.fullmatch(r'\d{4}-\d{2}-\d{2}', value):
                            date.fromisoformat(value)
                        elif re.fullmatch(r'\d{4}-\d{2}-\d{2} \d{2}:\d{2}', value):
                            datetime.strptime(value, '%Y-%m-%d %H:%M')
                        else:
                            raise ValueError()
                    except ValueError:
                        issues.append(f'{at}：{ident}截止格式无效：{value}')
    archive = SYSTEM / 'pending-archive.md'
    for prefix in ('T', 'S'):
        for ident, number in table_ids(archive, prefix).items():
            if ident in seen:
                issues.append(f'{relative(archive)}:{number}：{ident}已归档却仍在当前待办中')
    return issues


def refs(_):
    """Notion-Inbox 摘要：必填字段齐全，“下一步”不再把已归档的 T/S-ID 当作待做。"""
    issues = []
    current = set(table_ids(SYSTEM / 'pending-items.md', 'T')) | set(table_ids(SYSTEM / 'system-backlog.md', 'S'))
    archived = (set(table_ids(SYSTEM / 'pending-archive.md', 'T')) |
                set(table_ids(SYSTEM / 'pending-archive.md', 'S'))) - current
    for p in sorted((SYSTEM / 'Notion-Inbox').glob('*.md')):
        if 'template' in p.name.lower():
            continue
        text = read(p)
        # 课后反馈摘要按“<简称>-W官方周.md”命名；其他同步记录不要求这些字段。
        if re.fullmatch(r'[A-Z0-9]+-W\d{2}', p.stem):
            missing = [f for f in FEEDBACK_FIELDS if not re.search(r'(?m)^' + f + r':', text)]
            if missing:
                issues.append(f'{relative(p)}：课后反馈缺少字段：' + '、'.join(missing))
        section = re.search(r'(?ms)^## 下一步\s*$(.*?)(?=^## |\Z)', text)
        for line in (section.group(1).splitlines() if section else []):
            if re.search(r'已.{0,12}?(?:完成|归档|取消|关闭|勾选)|不再', line):
                continue
            for ident in sorted(set(re.findall(r'\b[TS]-\d{3}\b', line)) & archived):
                issues.append(f'{relative(p)}：下一步仍引用已归档的{ident}')
    return issues


def due(today):
    groups = defaultdict(list)
    for p in sorted(ROOT.glob(SEMESTERS + '/*/recall-tracker.md')):
        for header, rows in tables(p):
            if not all(x in header for x in ('ID', '下次复习', '状态')):
                continue
            for number, row in rows:
                if len(row) != len(header):
                    groups[p.parent.name].append(f'{relative(p)}:{number}：列数不一致'); continue
                if row[header.index('状态')] != '使用中':
                    continue
                value = row[header.index('下次复习')].strip('`')
                try:
                    next_date = date.fromisoformat(value)
                except ValueError:
                    groups[p.parent.name].append(f'{relative(p)}:{number}：下次复习日期无效：{value}'); continue
                if next_date <= today:
                    days = (today - next_date).days
                    label = '今日到期' if days == 0 else f'已逾期{days}天'
                    groups[p.parent.name].append(f"{row[header.index('ID')]}（{label}，{relative(p)}）")
    return [f'{course}：{len(items)}项；' + '；'.join(items) for course, items in sorted(groups.items())]


def empty(_):
    permitted = {ROOT / '11-Semester-2', ROOT / '01-收到的文件'}
    registry = SYSTEM / 'courses.md'
    if registry.exists():
        for header, rows in tables(registry):
            if '目录' not in header:
                continue
            for _, row in rows:
                if len(row) == len(header):
                    permitted.add(ROOT / cell_path(row[header.index('目录')]))
    return [f'{relative(p)}/：空目录' for p in sorted(ROOT.rglob('*'))
            if p.is_dir() and not hidden(p) and p not in permitted and not any(p.iterdir())]


def large(_):
    return [f'{relative(p)}：{p.stat().st_size / 1024**2:.1f} MB（仅提示）'
            for p in sorted(ROOT.rglob('*')) if p.is_file() and not hidden(p)
            and p.stat().st_size > 50 * 1024**2]


def sync(_):
    return [f'{relative(p)}：sync_status 为 pending'
            for p in sorted((SYSTEM / 'Notion-Inbox').glob('*.md'))
            if 'template' not in p.name.lower()
            and re.search(r'(?m)^sync_status:\s*[\"\']?pending[\"\']?\s*$', read(p))]


def correction_status(text):
    """从一段更正中读出被更正时段的新状态；未涉及状态时返回 None。"""
    tail = text.split('正确', 1)[1] if '正确' in text else text
    if '标题时间' in text and '状态' not in text:
        return None
    if '中断' in tail:
        return '中断'
    if '已结束' in tail or re.search(r'结束[:：]?\s*\d{4}-\d{2}-\d{2}', tail):
        return '已结束'
    return None


def correction_targets(text, day):
    """返回更正所指时段的 (日期, 时间) 列表。"""
    if '原段' in text:
        ref = re.split(r'原因|。', text.split('原段', 1)[1], maxsplit=1)[0]
    else:
        ref = text.split('状态', 1)[0]
    found = re.findall(r'(?:(\d{4}-\d{2}-\d{2})\s*)?(' + TIME + ')', ref)
    return [(d or day, t) for d, t in found]


def logs(today):
    issues = []; sessions = {}
    for p in sorted((SYSTEM / 'Logs').glob('????-??-??.md')):
        day = p.stem; block = None
        lines = read(p).splitlines() + ['## end']
        for number, line in enumerate(lines, 1):
            heading = re.match(r'^(#{2,3}) (?!#)', line)
            if heading and block is not None:
                status = correction_status(block['text'])
                for key in correction_targets(block['text'], day) if status else []:
                    if key in sessions:
                        sessions[key]['status'] = status
                block = None
            if number == len(lines):
                break
            if heading and heading.group(1) == '##':
                match = re.search(TIME, line)
                key = (day, match.group() if match else f'line{number}')
                sessions[key] = {'file': relative(p), 'line': number, 'time': key[1], 'status': ''}
                current = sessions[key]
            elif heading and '更正' in line:
                block = {'text': ''}
            elif block is not None:
                block['text'] += line + '\n'
            # 旧写法：“X 时段及 Y 时段状态改记为中断”。
            if '状态改记为中断' in line or '状态更正为中断' in line:
                for t in re.findall(TIME, line.split('状态')[0]):
                    if (day, t) in sessions:
                        sessions[(day, t)]['status'] = '中断'
            match = re.match(r'^\s*- (?:最终)?状态[:：]\s*(进行中|已结束|中断)', line)
            if match and block is None and heading is None:
                current['status'] = match.group(1)
    open_sessions = [s for s in sessions.values() if s['status'] == '进行中']
    today_file = f'90-System/Logs/{today.isoformat()}.md'
    issues += [f"{s['file']}:{s['line']}：{s['time']}工作时段仍为进行中"
               for s in open_sessions if s['file'] != today_file]
    todays = [s for s in open_sessions if s['file'] == today_file]
    if len(todays) > 1:
        issues += [f"{s['file']}:{s['line']}：今天有{len(todays)}个进行中时段（只允许一个）：{s['time']}" for s in todays]
    return issues


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--today', type=date.fromisoformat,
                        default=datetime.now(ZoneInfo('Asia/Shanghai')).date())
    parser.add_argument('--only', help='逗号分隔：' + ','.join(CHECKS))
    args = parser.parse_args()
    chosen = args.only.split(',') if args.only else list(CHECKS)
    if not chosen or any(name not in CHECKS for name in chosen):
        parser.error('--only 含未知检查名')
    errors = 0; reviews = 0; hints = 0; incomplete = []
    for name in dict.fromkeys(chosen):
        try:
            items = globals()[name](args.today)
        except (OSError, UnicodeError) as exc:
            incomplete.append(name)
            print(f'[{name}] 未完成核查：{exc}')
            continue
        kind = '待复习' if name in REVIEW else '提示' if name in HINTS else '完整性错误'
        print(f'[{name}] ' + (f'{kind} {len(items)} 项' if items else '通过'))
        for item in items:
            print('  - ' + item)
        if name in REVIEW:
            reviews += sum(int(re.match(r'.*?：(\d+)项', i).group(1)) for i in items)
        elif name in HINTS:
            hints += len(items)
        else:
            errors += len(items)
    print(f'汇总：{len(set(chosen))}项检查；完整性错误{errors}项；待复习{reviews}题；提示{hints}项；'
          f'未完成核查{len(incomplete)}项' + (f'（{"、".join(incomplete)}）' if incomplete else '') +
          '；只读检查，不含 Notion／日历等外部状态。')
    return 1 if errors else 2 if incomplete else 0


if __name__ == '__main__':
    raise SystemExit(main())
