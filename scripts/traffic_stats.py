#!/usr/bin/env python3
"""Summarize today's Nginx combined access log with a persistent byte cursor."""

import argparse
from collections import Counter
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit

TZ = timezone(timedelta(hours=8))
VERSION = 1
BLOCK = 65536
MONTHS = {name: i + 1 for i, name in enumerate(
    ('Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'))}
STAMP = re.compile(rb'\[(\d{2})/([A-Za-z]{3})/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})\]')
ENTRY = re.compile(rb'^(\S+).*?\[[^\]]+\]\s+"([^"]*)"\s+(\d{3})\s+\S+\s+"[^"]*"\s+"([^"]*)"')
BOTS = re.compile(r'bot|spider|crawler|slurp|headless|curl|wget', re.I)
PAGES = re.compile(r'^/(?:(?:zh-CN|zh-Hant|es|pt-BR|ja|ko|vi|id)(?:/|$))?(?:orders(?:/[^/]+)*|account|guide)?/?$')


def timestamp(line):
    match = STAMP.search(line)
    if not match:
        return None
    day, month, year, hour, minute, second, sign, hours, minutes = match.groups()
    try:
        offset = timedelta(hours=int(hours), minutes=int(minutes))
        if sign == b'-':
            offset = -offset
        return datetime(int(year), MONTHS[month.decode('ascii')], int(day),
                        int(hour), int(minute), int(second), tzinfo=timezone(offset)).astimezone(TZ)
    except (ValueError, KeyError):
        return None


def reverse_lines(log, end):
    """Yield (byte offset, line) backwards, reading at most one block ahead."""
    position, carry = end, b''
    while position:
        size = min(BLOCK, position)
        position -= size
        log.seek(position)
        data = log.read(size) + carry
        pieces = data.split(b'\n')
        line_end = position + len(data)
        for line in reversed(pieces[1:]):
            start = line_end - len(line)
            if line:
                yield start, line
            line_end = start - 1
        carry = pieces[0]
    if carry:
        yield 0, carry


def today_start(log, size, today):
    # Standard Nginx access logs are appended in approximately chronological order.
    # Include the entire boundary block to tolerate minor write reordering.
    for offset, line in reverse_lines(log, size):
        moment = timestamp(line)
        if moment and moment.date() < today:
            start = max(0, offset - BLOCK)
            if start:
                log.seek(start)
                log.readline()
                start = log.tell()
            return start
    return 0


def fingerprint(log, offset):
    log.seek(max(0, offset - 512))
    return hashlib.sha256(log.read(min(offset, 512))).hexdigest()


def new_state(path, today, stat):
    return dict(version=VERSION, path=str(path), day=today.isoformat(),
                device=stat.st_dev, inode=stat.st_ino, offset=0, anchor='',
                requests=0, ips=[], pages={}, paths={}, last={})


def update(log, path, state, today):
    stat = os.fstat(log.fileno())
    same_file = (state and state.get('version') == VERSION and state.get('path') == str(path)
                 and state.get('device') == stat.st_dev and state.get('inode') == stat.st_ino)
    reusable = (same_file and 0 <= state.get('offset', -1) <= stat.st_size
                and fingerprint(log, state['offset']) == state.get('anchor'))
    previous_day = state.get('day') if reusable else None
    if not reusable:
        state = new_state(path, today, stat)
        state['offset'] = today_start(log, stat.st_size, today)
        mode = '首次定位／重建'
    elif previous_day != today.isoformat():
        offset = state['offset']
        state = new_state(path, today, stat)
        state['offset'] = offset
        mode = '跨日增量'
    else:
        mode = '增量读取'

    start = state['offset']
    ips = set(state['ips'])
    pages, paths = Counter(state['pages']), Counter(state['paths'])
    log.seek(start)
    scanned, skipped = 0, 0
    while log.tell() < stat.st_size:
        position = log.tell()
        line = log.readline(stat.st_size - position)
        if not line.endswith(b'\n'):
            log.seek(position)
            break  # Retry an incomplete trailing line on the next run.
        scanned += 1
        moment, match = timestamp(line), ENTRY.match(line)
        if not moment or not match:
            skipped += 1
            continue
        if moment.date() != today:
            continue
        ip, request, status, agent = (part.decode('utf-8', errors='replace') for part in match.groups())
        state['requests'] += 1
        ips.add(ip)
        parts = request.split()
        if len(parts) < 2 or parts[0] != 'GET' or not 200 <= int(status) < 300 or BOTS.search(agent):
            continue
        try:
            route = urlsplit(parts[1]).path
        except ValueError:
            continue
        if PAGES.fullmatch(route):
            pages[ip] += 1
            paths[route] += 1
            stamp = moment.isoformat()
            state['last'][ip] = max(stamp, state['last'].get(ip, stamp))
    state['offset'] = log.tell()
    state['anchor'] = fingerprint(log, state['offset'])
    state.update(ips=sorted(ips), pages=dict(pages), paths=dict(paths))
    return state, dict(mode=mode, scanned=scanned, skipped=skipped, read=state['offset'] - start)


@contextmanager
def locked(path):
    with path.open('a+b') as handle:
        if os.name == 'nt':
            import msvcrt
            handle.seek(0)
            if not handle.read(1):
                handle.write(b'0')
                handle.flush()
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        try:
            yield
        finally:
            if os.name == 'nt':
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(handle, fcntl.LOCK_UN)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('log', nargs='?', default='/www/wwwlogs/pact_lock.log')
    parser.add_argument('--rebuild', action='store_true', help="Rebuild today's cache from the log tail")
    args = parser.parse_args()
    path = Path(args.log).resolve()
    cache = Path.home() / '.cache' / 'pact-lock-traffic'
    cache.mkdir(mode=0o700, parents=True, exist_ok=True)
    key = hashlib.sha256(str(path).encode()).hexdigest()[:24]
    target = cache / (key + '.json')
    with locked(cache / (key + '.lock')):
        try:
            state = None if args.rebuild else json.loads(target.read_text(encoding='utf-8'))
            if not isinstance(state, dict):
                state = None
        except (FileNotFoundError, ValueError):
            state = None
        with path.open('rb') as log:
            state, info = update(log, path, state, datetime.now(TZ).date())
        temporary = target.with_suffix('.tmp')
        with temporary.open('w', encoding='utf-8') as output:
            os.chmod(temporary, 0o600)
            json.dump(state, output, ensure_ascii=False)
        os.replace(temporary, target)

    print('\n日期：{}（北京时间）'.format(state['day']))
    print('全部请求数：{}\n全部请求独立 IP：{}'.format(state['requests'], len(state['ips'])))
    print('有效页面请求数：{}\n页面访问独立 IP：{}'.format(sum(state['pages'].values()), len(state['pages'])))
    print('\n页面访问 IP 排行（前 20）：')
    for ip, count in Counter(state['pages']).most_common(20):
        print('{:>8}  {}  {}'.format(count, state['last'][ip][11:19], ip))
    print('\n页面访问排行（前 20）：')
    for route, count in Counter(state['paths']).most_common(20):
        print('{:>8}  {}'.format(count, route))
    print('\n本次：{}，处理 {} 行、{} 字节，格式不匹配 {} 行。'.format(
        info['mode'], info['scanned'], info['read'], info['skipped']))
    print('缓存：{}'.format(target))


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError) as error:
        print('统计失败：{}（请检查日志权限、缓存或是否有另一个统计进程运行）'.format(error), file=sys.stderr)
        sys.exit(1)
