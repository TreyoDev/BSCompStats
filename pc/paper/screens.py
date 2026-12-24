#!/usr/bin/env python3
"""screens.py [out folder]   Everything the in-headset screens can show, as made-up states: screens.json, covers/<hash> and pictures/<id>.
pc/paper.sh draws them without the game. The real finals pool is in local/, which git does not
have: screens.py --finals <finals.json> puts it there, with its covers from the net. Without it those screens are left out."""
import copy, hashlib, json, os, re, shutil, subprocess, sys, urllib.request
here = os.path.dirname(os.path.abspath(__file__)); local = os.path.join(here, 'local')

if sys.argv[1:2] == ['--finals']:
    os.makedirs(os.path.join(local, 'covers'), exist_ok=True)
    maps = json.load(open(sys.argv[2]))
    for m in maps:
        h, url = m['map']['hash'].lower(), m['map']['coverImage']
        assert re.fullmatch('[0-9a-f]{40}', h) and re.match(r'https://[a-z0-9.]*beatsaver\.com/', url), (h, url)
        to = os.path.join(local, 'covers', h)
        if not os.path.exists(to):
            data = urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'}), timeout=30).read(5_000_000)
            open(to, 'wb').write(data)
        print(h, m['map']['name'])
    json.dump(maps, open(os.path.join(local, 'finals.json'), 'w'), indent=1, ensure_ascii=False)
    sys.exit()

out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(here, '../../build/screens')
os.makedirs(os.path.join(out, 'covers'), exist_ok=True)
os.makedirs(os.path.join(out, 'pictures'), exist_ok=True)
def picture(name, kind, *how):
    """As the server hands them out: 128 x 128, a JPEG for a player, a PNG for a logo."""
    h = hashlib.sha256(name.encode()).hexdigest()[:32]; to = os.path.join(out, 'pictures', h)
    if not os.path.exists(to): subprocess.run(['magick', *how, '-depth', '8', kind + ':' + to], check=True)
    return h
# some people have a picture and some have none
def face(name):
    h = hashlib.sha1(name.encode()).hexdigest()
    if name in ('Trey', 'Mia', 'Jo', 'Robin') or name.startswith('\\'): return None
    return picture('face ' + name, 'jpg', '-size', '128x128', f'gradient:#{h[:6]}-#{h[6:12]}', '-fill', '#f0d0b0', '-draw', 'circle 64,52 64,26', '-fill', '#' + h[12:18], '-draw', 'ellipse 64,128 46,44 180,360')
shield = lambda: picture('shield', 'png', '-size', '128x128', 'xc:none', '-fill', '#f4f4f4', '-draw', 'path "M14,4 L114,4 L114,84 L64,124 L14,84 Z"', '-fill', '#7a0019', '-draw', 'path "M30,20 L98,20 L98,76 L64,102 L30,76 Z"')
wide = lambda: picture('wide', 'png', '-size', '128x128', 'xc:none', '-fill', '#4db8ff', '-draw', 'roundrectangle 2,40 126,88 10,10', '-fill', '#ffffff', '-draw', 'path "M20,78 L44,48 L64,72 L84,48 L108,78 Z"')
person = lambda i, n: {'id': i, 'name': n, 'picture': face(n)}
def team(i, name, color, second, wins, names, logo=None): return {'id': i, 'name': name, 'color': color, 'color2': second, 'picture': logo, 'wins': wins, 'players': [person(i + str(n), p) for n, p in enumerate(names)]}

def made(name, difficulty='ExpertPlus', category='Tech', **k):
    h = hashlib.sha1(name.encode()).hexdigest(); to = os.path.join(out, 'covers', h)
    if not os.path.exists(to):
        subprocess.run(['magick', '-size', '512x512', '-seed', str(int(h[:6], 16)), f'plasma:#{h[:6]}-#{h[6:12]}', '-blur', '0x6', 'png:' + to], check=True)
    return dict({'id': h[:8], 'hash': h, 'name': name, 'difficulty': difficulty, 'label': difficulty, 'category': category, 'duration': 150, 'status': 'open', 'order': None, 'played': False, 'scores': [], 'lineups': {}}, **k)

M, W = ['Erin', 'Trey'], ['Kaiden', 'Žofie 音']
def match(maps, a=1, b=0, state='PICKBAN', m=M, w=W, logos=(None, None), **k):
    return dict({'id': 'm1', 'name': 'x', 'state': state, 'teams': [team('A', 'Maroon', '#7a0019', '#d9c79f', a, m, logos[0]), team('B', 'White', '#e8e8e8', '#7a0019', b, w, logos[1])], 'turn': None, 'maps': maps}, **k)
def turn(t, action, waiting=None): return {'teamId': t, 'action': action, 'waitingForMapId': waiting}
def pick(m, t, n, won=None, scores=None):
    m = dict(m, status='picked', teamId=t, order=n)
    if won: m.update(played=True, winnerId=won, scores=[{'playerId': p, 'teamId': p[0], 'accuracy': a} for p, a in (scores or [('A0', .9512), ('A1', .934), ('B0', .9401), ('B1', .9177)])])
    return m
ban = lambda m, t: dict(m, status='banned', teamId=t)

all_ = []
def show(name, match=None, sure=False, you='Erin', team='A', active=True, run=None, **k):
    t = next((t for t in match['teams'] if t['id'] == team), None) if match else {'name': 'Maroon', 'color': '#7a0019'}
    state = {'rev': 1, 'active': active, 'event': {'id': 'e', 'name': 'Winter Cup'}, 'you': {'id': team + '0', 'name': you, 'teamId': team, 'teamName': t and t['name'], 'teamColor': t and t['color']}, 'match': match, 'run': run}
    all_.append({'name': name, 'sure': sure, 'view': dict({'linked': True, 'connected': True, 'state': state}, **k)})
def bare(name, **k): all_.append({'name': name, 'sure': False, 'view': dict({'linked': False, 'connected': True}, **k)})

bare('code', code='K7PX4M')
bare('code-used', code='K7PX4M', askedBy='Vee')
bare('connecting', connected=False)
bare('too-old', tooOld='x')
show('no-match')
show('other-game', active=False)

seven = [made('First Song'), made('Second Song', category='Speed'), made('Banned Song', 'Hard', 'Acc'), made('Paper Lanterns', category='Balanced'), made('Northbound Overnight Express', 'Expert', 'Midspeed'), made('Petals', category='Extreme'), dict(made('Last Song'), status='tiebreaker')]
show('not-started', match(seven, 0, 0, 'SETUP', scheduledAt=1893456000000))
picked = [pick(seven[0], 'A', 1, 'A'), pick(seven[1], 'B', 2), ban(seven[2], 'B'), seven[3], seven[4], ban(seven[5], 'A'), seven[6]]
one, both = (shield(), None), (shield(), wide())
picking = match(picked, turn=turn('A', 'BAN'), logos=one)
show('pick-ban', picking)
show('not-you', picking, sure=True)

def run(players, phase='loading', waiting='x'):
    return {'id': 'r', 'mapId': seven[1]['id'], 'hash': seven[1]['hash'], 'phase': phase, 'mine': True, 'waitingFor': waiting,
            'players': [dict({'id': i, 'teamId': i[0], 'name': n, 'state': s, 'online': True, 'percent': None}, **k) for i, n, s, k in players]}
four = lambda *s: [(i, n, *x) for (i, n), x in zip([('A0', 'Erin'), ('A1', 'Trey'), ('B0', 'Kaiden'), ('B1', 'Žofie 音')], s)]
show('loading', picking, run=run(four(('loaded', {}), ('downloading', {'percent': 42}), ('loaded', {}), ('loaded', {}))))
show('everyone-ready', picking, run=run(four(*[('loaded', {})] * 4)))
show('started-without-one', picking, run=run(four(('ready', {'waived': False}), ('loading', {'waived': True, 'online': False}), ('ready', {'waived': False}), ('entering', {'waived': False})), 'entering'))
show('go-back-in', picking, run=run(four(('loaded', {}), ('ready', {}), ('ready', {}), ('ready', {})), 'entering'), steppedOut=True)
six = match(picked, turn=turn('A', 'BAN'), m=M + ['Mia'], w=W + ['Alex'], logos=both)
show('loading-trouble', six, run=run([('A0', 'Erin', 'loaded', {}), ('A1', 'Trey', 'loading', {}), ('A2', 'Mia', 'loaded', {}), ('B0', 'Kaiden', 'waiting', {'online': False}), ('B1', 'Žofie 音', 'failed', {}), ('B2', 'Alex', 'loaded', {})]))
many = [('A' + str(n), p, 'loaded', {}) for n, p in enumerate(M + ['Mia', 'Sam', 'Robin', 'Noor'])] + [('B' + str(n), p, 'downloading', {'percent': n * 15}) for n, p in enumerate(W + ['Alex', 'Kim', 'Jo', 'Ash'])]
show('six-a-team', match(picked, m=[p[1] for p in many[:6]], w=[p[1] for p in many[6:]], logos=both), run=run(many))

show('map-won', match(picked, turn=turn('A', 'BAN', seven[1]['id'])), news=seven[0]['id'])
show('map-won-then-pick', match([picked[0]] + seven[1:], turn=turn('B', 'PICK')), news=seven[0]['id'])
# as on match day: a map is picked, played, and only then is the next one picked. Its scores are not closed yet
show('map-won-scores-open', match([picked[0]] + seven[1:], turn=turn('B', 'PICK', seven[0]['id'])))
show('first-map-next', match([pick(seven[0], 'A', 1)] + seven[1:], 0, 0, turn=turn('B', 'PICK', seven[0]['id'])))
over = [picked[0], pick(seven[1], 'B', 2, 'B'), ban(seven[2], 'B'), pick(seven[3], 'B', 4, 'A'), pick(seven[4], 'A', 3, 'A'), ban(seven[5], 'A'), seven[6]]
show('match-over', match(over, 3, 1, 'COMPLETE', winnerId='A', logos=both))

# whatever people call themselves, their teams and their maps
odd = ['<color=#f00>red</color>', '\\u003Csize=300%>big', '𝕱𝖆𝖓𝖈𝖞 🎉 𝟙𝟝', 'A Name As Long As The Site Lets Anyone Have It']
long = copy.deepcopy(match(picked, turn=turn('B', 'PICK'), m=odd[:2], w=odd[2:], logos=both))
long['teams'][0].update(name='University of Minnesota Twin Cities', color='#123bff', color2='#d9c79f'); long['teams'][1].update(name='Minnesota State Mankato', color='#1a40f0', color2='#1236ee', wins=12)
long['maps'][3]['name'] = '超長い曲名のテスト・バージョン 2026 (feat. だれか)'; long['maps'][4]['name'] = 'Donaudampfschifffahrtsgesellschaftskapitän'; long['maps'][0]['name'] = '🎉🎉'; long['maps'][6]['category'] = None
show('odd-names', long, you=odd[3], team='B')
show('odd-names-loading', long, you=odd[3], team='B', run=run([('A0', odd[0], 'loaded', {}), ('A1', odd[1], 'downloading', {'percent': 7}), ('B0', odd[2], 'failed', {}), ('B1', odd[3], 'waiting', {'online': False})]))
show('odd-names-won', long, you=odd[3], team='B', news=long['maps'][0]['id'])

for n in 8, 9, 12:
    maps = copy.deepcopy((picked[:-1] + [made(x, 'Expert', 'Acc') for x in ['Glasshouse', 'Tin Robot', 'Fernweh', 'Signal Path', 'Low Tide', 'Old Bridge']])[:n - 1] + picked[-1:])
    show(f'pool-of-{n}', match(maps, turn=turn('B', 'PICK')))

# ---- since 3: looking around, organisers, watching, other sites
SITE = {'name': 'One Fifteen', 'can': ['look', 'watch', 'manage']}
OURS = 'bs.treyo.dev'
def at(page, id=None, first=0): return {'at': dict({'page': page}, **({'id': id} if id else {})), 'first': first}
home_, cup = at('home'), at('tournament', 't1')
def around(name, page=None, path=(home_,), own=None, pointed=0, open=None, you='Erin', **k):
    """What is open over the player's own match."""
    o = dict(open or {})
    if page and page.get('manage'):
        if 'map' in o: o['mapFor'] = f"{page['manage']['after']} {(page['run'] or {}).get('id', '')}"
        if 'sure' in o: o['after'] = page['manage']['after']
    show(name, own, you=you, **dict({'site': SITE, 'host': OURS, 'sites': [OURS], 'page': page, 'open': dict({'path': list(path)}, **o)}, **k))
    all_[-1]['pointed'] = pointed

LONG = ['University of Minnesota Twin Cities', 'Minnesota State Mankato', 'Donaudampfschifffahrtsgesellschaft', '<color=#f00>red</color>', '𝕱𝖆𝖓𝖈𝖞 🎉 𝟙𝟝', '超長い名前のチーム']
teams = [('Maroon', '#7a0019', shield()), ('White', '#e8e8e8', None), ('Blue Line', '#123bff', wide()), ('Night Shift', '#1b1b2a', None), ('Lakers', '#1fa36b', None), ('Overtime', '#c4481f', shield())]
def card(n, state='PLAYING', long=False, live=False, name=None, wins=(1, 0), at=None, won=None):
    pair = [dict(id=x, name=LONG[(n + i) % 6] if long else teams[(n * 2 + i) % 6][0], color=teams[(n * 2 + i) % 6][1], color2='#d9c79f', picture=teams[(n * 2 + i) % 6][2], wins=wins[i]) for i, x in enumerate('AB')]
    return {'id': f'm{n}', 'name': name or f'Round {n // 4 + 1}, match {n % 4 + 1}', 'state': state, 'scheduledAt': at, 'teams': pair, 'winnerId': won, 'live': live, 'mine': n == 0}
def cup_(n, name, live=0, matches=12, pic=None): return {'id': f't{n}', 'name': name, 'picture': pic, 'live': live, 'matches': matches, 'mine': n == 1, 'manage': n == 1, 'playable': True}
cups = [cup_(1, 'Winter Cup', 2, 12, shield()), cup_(2, 'Žofie 音 Open', 0, 1), cup_(3, 'Upper Midwest Collegiate Beat Saber Championship 2026, Qualifiers and Playoffs', 0, 127, wide()), cup_(4, 'Friday Night', 0, 0)]
def homepage(live, tours): return {'page': 'home', 'live': live, 'tournaments': tours}

nothing = dict(site=SITE, host=OURS, sites=[OURS])
show('own-matches', picking, **nothing)
show('own-matches-no-match', **nothing)
show('own-matches-over', match(over, 3, 1, 'COMPLETE', winnerId='A', logos=both), **nothing)
show('own-not-you', picking, sure=True, **nothing)
show('own-matches-11-maps', match(copy.deepcopy(picked[:-1] + [made(x, 'Expert', 'Acc') for x in ['Glasshouse', 'Tin Robot', 'Fernweh', 'Signal Path']] + picked[-1:]), turn=turn('B', 'PICK')), **nothing)
show('own-run', picking, run=run(four(*[('loaded', {})] * 4)), busy=True, **nothing)
show('own-matches-odd-names', long, you=odd[3], team='B', site={'name': 'The Beat Saber Tournaments Of Everyone', 'can': ['look']}, host='tournaments.beatsaber.example.org:8443', sites=[OURS, 'tournaments.beatsaber.example.org:8443'])
bare('code-with-site', code='K7PX4M', **nothing)
bare('code-other-site', code='K7PX4M', site={'name': '', 'can': []}, host='tournaments.beatsaber.example.org:8443', sites=[OURS, 'tournaments.beatsaber.example.org:8443'])
bare('too-old-other-site', tooOld='x', host='example.org', sites=[OURS, 'example.org'])
around('home-loading')
around('home-empty', homepage([], []))
around('home-0-live', homepage([], cups))
around('home-1-live', homepage([card(0, live=True)], cups), pointed=1)
around('home-6-live', homepage([card(n, live=True, long=n == 1, name='The Grand Final Of The Whole Winter Season' if n == 1 else None) for n in range(6)], cups))
forty = [cup_(n, f'Cup {n}', int(n == 6), n) for n in range(5, 41)]
around('home-20-live-40-tournaments', homepage([card(n, live=True) for n in range(20)], cups + forty))
around('home-further-down', homepage([card(n, live=True) for n in range(20)], cups + forty), path=[at('home', first=6)])
around('home-reconnecting', homepage([card(n, live=True) for n in range(20)], cups + forty), path=[at('home', first=20)], connected=False)
day = 1893456000000
def list_(n, long=False):
    a = [card(i, live=i == 0, long=long) if i < 2 else card(i, 'SETUP', long, wins=(0, 0), at=day + i * 3600000 if i % 3 else None) if i < n * .7 else card(i, 'COMPLETE', long, wins=(3, i % 3), won='A') for i in range(n)]
    if n > 1: a[1]['state'] = 'PICKBAN'
    return a
def tour(c, matches): return {'page': 'tournament', 'tournament': c, 'matches': matches}
for n in 0, 1, 6, 40: around(f'tournament-{n}', tour(cups[0], list_(n)), [home_, cup], pointed=3 if n == 6 else 0)
around('tournament-40-last', tour(cups[0], list_(40)), [home_, at('tournament', 't1', 36)])
around('tournament-odd-names', tour(cups[2], list_(40, True)), [home_, at('tournament', 't1', 24)])
around('tournament-reconnecting', tour(cups[2], list_(40)), [home_, cup], connected=False)
around('gone', {'page': 'gone'}, [home_, at('match', 'm1')])

deep = [home_, cup, at('match', 'm1')]
def matchpage(m, run=None, can=None, after=3): return {'page': 'match', 'tournament': {'id': 't1', 'name': 'Winter Cup'}, 'match': m, 'run': run, 'manage': None if can is None else {'after': after, 'can': can}}
def can(action, label, map=None, run=None, sure=None): return {'action': action, 'label': label, 'mapId': map and map['id'], 'runId': run, 'sure': sure}
def running(phase, *s): return dict(run(four(*s), phase), mine=False)
plays = running('playing', ('playing', {}), ('playing', {}), ('playing', {}), ('finished', {}))
around('match-pick-ban', matchpage(picking), deep)
around('match-playing', matchpage(picking, plays), deep)
around('match-between', matchpage(match(picked, turn=turn('A', 'BAN', seven[1]['id']))), deep)
around('match-over', matchpage(match(over, 3, 1, 'COMPLETE', winnerId='A', logos=both)), deep)

waits = running('loading', ('loaded', {}), ('downloading', {'percent': 42}), ('waiting', {'online': False}), ('failed', {}))
undo = can('undo', 'Undo last ban', sure='Take back the last ban?')
def again(m, left=False, run=None): return can('restart', 'Restart', m, run, f"Play {m['name']} again from the beginning?{' Whoever is in the song leaves it.' if left else ''} Every score of this go is taken back.")
load = [can('load', 'Load map', seven[1]), can('reopen', 'Open scores', seven[0])]
bans = [can('reopen', 'Open scores', seven[0])] + [can('ban', 'Ban', m) for m in (seven[3], seven[4])]
next_ = match(picked, turn=turn('A', 'BAN', seven[1]['id']), logos=one)
# a captain, in their own match
def captain(name, m, action, open=None, **k):
    label = action.capitalize()
    can_ = [can(action, label, x, sure=f"{label} {x['name']}?") for x in m['maps'] if x['status'] == 'open']
    o = dict(open or {})
    if 'map' in o: o.update(mapFor='3 ', after=3, sure=next(c for c in can_ if c['mapId'] == o['map']))
    show(name, m, **dict(nothing, open=o, **k)); all_[-1]['view']['state']['manage'] = {'after': 3, 'can': can_}
captain('captain-to-ban', picking, 'ban')
captain('captain-asks', picking, 'ban', {'map': seven[4]['id']})
captain('captain-to-pick-11-maps', match(copy.deepcopy(picked[:-1] + [made(x, 'Expert', 'Acc') for x in ['Glasshouse', 'Tin Robot', 'Fernweh', 'Signal Path']] + picked[-1:]), turn=turn('A', 'PICK')), 'pick')
captain('captain-error', picking, 'ban', actError='The picks and bans have changed. Look again.')
captain('captain-odd-names', long, 'pick', {'map': long['maps'][4]['id']}, you=odd[3], team='B')
# the map that is waited for is chosen by itself
around('run-it', matchpage(next_, None, load + [undo]), deep)
around('run-it-to-ban', matchpage(picking, None, bans + [undo]), deep)
around('run-it-map-chosen', matchpage(picking, None, bans + [undo]), deep, open={'map': seven[3]['id']})
around('run-it-played-map', matchpage(next_, None, load + [undo]), deep, open={'map': seven[0]['id']})
# played, but somebody has no score, so nobody has closed it
halfway = match(picked[:1] + [dict(picked[1], scores=picked[0]['scores'][:3])] + picked[2:], turn=turn('A', 'BAN', seven[1]['id']), logos=one)
left_over = [again(seven[1]), can('close', 'Close scores', seven[1], sure='Not everyone has a score for Second Song. Close it anyway?')] + load[1:]
around('run-it-one-score-missing', matchpage(halfway, None, left_over), deep)
around('run-it-asks', matchpage(halfway, None, left_over), deep, open={'sure': left_over[1]})
around('run-it-error', matchpage(next_, None, load + [undo]), deep, actError='The picks and bans have changed. Look again.')
around('run-it-sent', matchpage(next_, None, load + [undo]), deep, acting=True)
starts = [can('anyway', 'Start without them', run='r', sure='Start without Trey, Kaiden, Žofie 音? They do not play this time.'), can('stop', 'Stop', run='r', sure='Stop Second Song? It has to be loaded again.')]
around('run-it-loading', matchpage(next_, waits, starts + [again(seven[1])] + load[1:]), deep)
around('run-it-loading-map-chosen', matchpage(next_, waits, starts + [again(seven[1])] + load[1:]), deep, open={'map': seven[1]['id']})
around('run-it-loading-asks', matchpage(next_, waits, starts + load[1:]), deep, open={'sure': starts[0]})
all_ready = running('loading', *[('loaded', {})] * 4)
around('run-it-everyone-ready', matchpage(next_, all_ready, [can('start', 'Start', run='r')] + starts[1:] + load[1:]), deep)
around('run-it-playing', matchpage(next_, plays, starts[1:]), deep)
around('run-it-over', matchpage(match(over, 3, 1, 'COMPLETE', winnerId='A', logos=both), None, [again(over[0]), can('reopen', 'Open scores', over[0])]), deep, open={'map': over[0]['id']})
eight = [p for p in many if p[0][1] in '0123']
around('run-it-eight-players', matchpage(match(picked, m=[p[1] for p in eight[:4]], w=[p[1] for p in eight[4:]], logos=both, turn=turn('A', 'BAN', seven[1]['id'])), dict(run(eight), mine=False), starts + [again(seven[1])]), deep, open={'map': seven[1]['id']})
crowd = match(picked, m=[p[1] for p in many[:6]], w=[p[1] for p in many[6:]], logos=both, turn=turn('A', 'BAN', seven[1]['id']))
around('run-it-six-a-team', matchpage(crowd, dict(run(many), mine=False), starts + [undo]), deep)
around('run-it-six-a-team-idle', matchpage(crowd, None, load + [undo]), deep)
eleven = copy.deepcopy(picked[:-1] + [made(x, 'Expert', 'Acc') for x in ['Glasshouse', 'Tin Robot', 'Fernweh', 'Signal Path']] + picked[-1:])
around('run-it-11-maps', matchpage(match(eleven, turn=turn('B', 'BAN')), None, [can('ban', 'Ban', m) for m in eleven if m['status'] == 'open'] + [undo]), deep, open={'map': eleven[7]['id']}, pointed=5)
around('run-it-banned-map-chosen', matchpage(next_, None, [can('pick', 'Pick', seven[2]), undo]), deep, open={'map': seven[2]['id']})
around('run-it-odd-names', matchpage(long, None, [again(long['maps'][4]), can('close', 'Close scores', long['maps'][4]), undo]), deep, open={'map': long['maps'][4]['id']}, you=odd[3])
stop = again(dict(long['maps'][4], name='A Song With A Name As Long As Some Of Them Really Are (feat. Somebody Else) [Extended Mix]'), left=True)
around('run-it-odd-names-asks', matchpage(long, None, [stop, undo]), deep, open={'map': stop['mapId'], 'sure': stop}, you=odd[3])
# what else may be so
around('home-loading-reconnecting', connected=False)
around('match-reconnecting', matchpage(picking), deep, connected=False)
around('match-playing-reconnecting', matchpage(long, plays), deep, connected=False, you=odd[3])
bald = match([dict(m, hash='0' * 40) for m in picked], turn=turn('A', 'BAN'))
for t in bald['teams']:
    for p in t['players']: p['picture'] = None
around('match-no-pictures', matchpage(bald), deep)
twins = match(picked, turn=turn('B', 'BAN')); twins['teams'][1].update(color='#7a0a1f', color2='#80001c')
around('match-alike-colours', matchpage(twins), deep)
around('match-not-started', matchpage(match(seven, 0, 0, 'SETUP', scheduledAt=1893456000000), None, []), deep)
around('match-no-maps', matchpage(match([], 0, 0, 'SETUP')), deep)

def watched(status='', people=None, m=None, late=0):
    people = people or [('A0', 'Erin'), ('A1', 'Trey'), ('B0', 'Kaiden'), ('B1', 'Žofie 音')]
    return {'status': status, 'map': m or seven[1], 'runId': 'r', 'players': [{'id': i, 'name': n, 'teamId': i[0], 'playing': k != 3, 'waiting': late == 1 and k == 1, 'failed': k == 2, 'accuracy': [.9512, .934, .8841, .97, 1, .0312][k % 6], 'misses': [0, 12, 104, 3][k % 4], 'combo': [1204, 88, 7, 0][k % 4], 'score': 1} for k, (i, n) in enumerate(people)]}
watch = lambda name, w, m=picking, **k: around(name, matchpage(m, plays, k.pop('can', None)), deep, open={'watching': True}, watch=w, **k)
watch('watching', watched(), sound=True)
watch('watching-connecting', None)
watch('watching-one-waits', watched('Waiting', late=1), can=starts[1:])
watch('watching-one-each', watched('Over', [('A0', 'Erin'), ('B0', 'Kaiden')]))
watch('watching-six-a-team', watched('Reconnecting', [(p[0], p[1]) for p in many]), crowd)
watch('watching-eight-players', watched('', [(p[0], p[1]) for p in eight]), crowd)
watch('watching-odd-names', watched('', [('A0', odd[0]), ('A1', odd[1]), ('B0', odd[2]), ('B1', odd[3])], long['maps'][4]), long, sound=True)

# from the live picture into its map, and maps that are over
watch('watching-going-in', dict(watched(), going='Downloading 40%'), sound=True)
watch('watching-not-in', dict(watched(), going='The map could not be downloaded.', trouble=True))
def filmed(m, *which): return dict(m, maps=[dict(x, plays=['A0', 'B0'], matchMapId='mm' + x['id']) if x['id'] in which else x for x in m['maps']])
watch('watching-past', {'past': True, 'map': over[0], 'players': [], 'status': '', 'going': 'Downloading 40%'}, filmed(match(over, 3, 1, 'COMPLETE', winnerId='A', logos=both), over[0]['id']))
around('match-over-map-chosen', matchpage(filmed(match(over, 3, 1, 'COMPLETE', winnerId='A', logos=both), over[0]['id'], over[1]['id'])), deep, open={'map': over[0]['id']})
around('match-between-played', matchpage(filmed(match(over[:2] + seven[2:], 1, 1, turn=turn('A', 'PICK'), logos=both), over[0]['id'], over[1]['id'])), deep)

some = [OURS, 'example.org', 'tournaments.beatsaber.example.org:8443']
def sites(name, own=picking, **k): around(name, None, (), own, **dict({'open': {'sites': True}, 'sites': some}, **k))
sites('sites-ours-only', sites=[OURS])
sites('sites', pointed=2)
sites('sites-other-in-use', host=some[2], sites=some + [f'cup{n}.example.org' for n in range(6)])
sites('sites-further-down', sites=some + [f'cup{n}.example.org' for n in range(6)], open={'sites': True, 'firstSite': 4})
sites('sites-remove', open={'sites': True, 'remove': some[2]})
sites('sites-removing', removing=some[1], open={'sites': True})
sites('sites-logs-off', logs='off')
sites('sites-logs-on', logs='on')
sites('sites-opponents-off', logs='on', beside='off')
sites('sites-opponents-scores', logs='on', beside='scores')
sites('sites-opponents-lanes', logs='off', beside='lanes')
sites('sites-updates-off', logs='off', beside='scores', updates='off', version='0.1.0')
sites('sites-updates-newer', logs='off', beside='scores', updates='off', version='0.1.0', newest='0.1.1')
sites('sites-updates-ready', logs='on', beside='scores', updates='on', version='0.1.0', newest='0.1.1', ready='0.1.1')
sites('sites-updates-now', logs='on', beside='scores', updates='off', version='0.1.0', newest='0.1.1', updating='now')
sites('sites-updates-failed', logs='on', beside='scores', updates='off', version='0.1.0', newest='0.1.1', updating='failed')
for n, k in {'newer': {}, 'now': {'updating': 'now'}, 'failed': {'updating': 'failed'}, 'ready': {'ready': '0.1.1'}, 'newer-in-a-run': {'busy': True}}.items():
    around('update-' + n, None, (), picking, logs='on', updates='off', version='0.1.0', newest='0.1.1', **k)
sites('updates-ask', logs='off', updates='off', open={'sites': True, 'update': True})
around('updates-ask-first', None, (), picking, logs='on', updates='ask')
around('updates-ask-after-logs', None, (), picking, logs='ask', updates='ask')
around('logs-ask-first', None, (), picking, logs='ask')
sites('logs-ask', logs='off', open={'sites': True, 'log': True})
sites('logs-ask-long-name', host=some[2], logs='off', open={'sites': True, 'log': True})
bare('logs-ask-unlinked', code='K7PX4M', site=SITE, host=OURS, sites=[OURS], logs='ask', open={'path': [], 'sites': True, 'log': True})
sites('sites-not-sent', open={'sites': True, 'note': 'Results are not sent yet.'})
bare('connecting-other-site', connected=False, host=some[1], sites=some, open={'path': [], 'sites': True})
show('other-game-with-site', active=False, **nothing)
sites('site-typing', open={'sites': True, 'typed': ''})
sites('site-typed-wrong', open={'sites': True, 'typed': 'http:tournaments.beatsaber.example.org:8443-and-more', 'note': "Not a site's name"})
sites('site-trust', open={'sites': True, 'typed': 'x', 'trust': some[2]})
bare('site-trust-not-linked', code='K7PX4M', site=SITE, host=OURS, sites=[OURS], open={'path': [], 'sites': True, 'typed': 'example.org', 'trust': 'example.org'})

# the Ready button, on a site that has it
READY = dict(site=dict(SITE, can=SITE['can'] + ['ready']), host=OURS, sites=[OURS], busy=True)
show('ready-to-press', picking, run=run(four(('loaded', {'readied': False}), ('loaded', {'readied': True}), ('loaded', {'readied': False}), ('downloading', {'percent': 42}))), **READY)
show('ready-pressed', picking, run=run(four(('loaded', {'readied': True}), ('loaded', {'readied': True}), ('loaded', {'readied': False}), ('loaded', {'readied': True}))), **READY)
show('ready-three-a-team', six, run=run([('A0', 'Erin', 'loaded', {'readied': False}), ('A1', 'Trey', 'loading', {}), ('A2', 'Mia', 'loaded', {'readied': True}), ('B0', 'Kaiden', 'waiting', {'online': False}), ('B1', 'Žofie 音', 'failed', {}), ('B2', 'Alex', 'loaded', {'readied': True})]), **READY)

if os.path.exists(os.path.join(local, 'finals.json')):
    pool = []
    for m in json.load(open(os.path.join(local, 'finals.json'))):
        h = m['map']['hash'].lower()
        shutil.copyfile(os.path.join(local, 'covers', h), os.path.join(out, 'covers', h))
        pool.append({'id': h[:8], 'hash': h, 'name': m['map']['name'], 'difficulty': m['diff'], 'label': m['custom'] or m['diff'], 'category': m['cat'], 'duration': m['dur'], 'status': 'tiebreaker' if m['tb'] else 'open', 'order': None, 'played': False, 'scores': [], 'lineups': {}})
    p = pool
    mixed = [pick(p[0], 'A', 1, 'A'), ban(p[1], 'B'), p[2], ban(p[3], 'A'), pick(p[4], 'B', 2, 'B'), ban(p[5], 'B'), p[6], pick(p[7], 'A', 3), p[8], ban(p[9], 'A'), p[10]]
    show('finals-fresh', match(p, 0, 0, turn=turn('A', 'BAN'), logos=both))
    show('finals-pool', match(mixed, 1, 1, turn=turn('B', 'PICK'), logos=both))
    show('finals-reconnecting', match(mixed, 1, 1, turn=turn('B', 'PICK'), logos=both), connected=False)
    show('finals-map-won', match(mixed, 1, 1, turn=turn('B', 'PICK', p[7]['id']), logos=both), news=p[4]['id'])
    last = [pick(p[0], 'A', 1, 'A'), ban(p[1], 'B'), pick(p[2], 'B', 4, 'B'), ban(p[3], 'A'), pick(p[4], 'B', 2, 'B'), pick(p[5], 'B', 6, 'B'), pick(p[6], 'A', 5, 'A'), pick(p[7], 'A', 3, 'A'), dict(p[8], order=7, played=True, winnerId='A'), ban(p[9], 'A'), p[10]]
    show('finals-over', match(last, 4, 3, 'COMPLETE', winnerId='A'))
else: print('no finals pool in local/: see the top of screens.py', file=sys.stderr)
json.dump(all_, open(os.path.join(out, 'screens.json'), 'w'), indent=1, ensure_ascii=False)
print(len(all_), 'screens in', os.path.join(out, 'screens.json'))
