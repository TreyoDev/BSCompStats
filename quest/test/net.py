#!/usr/bin/env python3
"""The core's network side against a server of our own that misbehaves: certificates, HTTP, and a whole match over an encrypted WebSocket
with the live picture and the replay, through drops. Needs openssl. Run after "build.sh core":  test/net.py [folder with core-test and core-sim]"""
import base64, hashlib, io, json, os, socket, ssl, struct, subprocess, sys, tempfile, threading, time, zipfile

here = os.path.dirname(os.path.abspath(__file__))
build = sys.argv[1] if len(sys.argv) > 1 else os.path.join(here, '../../build/quest/pc')
run_with = os.environ.get('RUN_WITH', '').split()
tmp = tempfile.mkdtemp(prefix='onefifteen-net-')
ok = 0
def check(what, good, more=''):
    global ok
    if not good: print('FAILED', what, more, flush=True); os._exit(1)
    ok += 1
def until(what, f, s=15):
    end = time.time() + s
    while time.time() < end:
        v = f()
        if v: return v
        time.sleep(.01)
    check(what, False, 'not within %d s' % s)

# ------------------------------------------------------------ certificates
def openssl(*a): subprocess.run(['openssl', *a], check=True, cwd=tmp, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
def authority(n): openssl('req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', n + '.key', '-out', n + '.pem', '-days', '30', '-subj', '/CN=' + n)
def cert(n, ca, host, *dates):
    openssl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', n + '.key', '-out', n + '.csr', '-subj', '/CN=' + host)
    open(tmp + '/' + n + '.ext', 'w').write('subjectAltName=DNS:' + host)
    openssl('x509', '-req', '-in', n + '.csr', '-CA', ca + '.pem', '-CAkey', ca + '.key', '-CAcreateserial', '-out', n + '.pem', '-extfile', n + '.ext', *(dates or ('-days', '30')))
authority('ours'); authority('other')
cert('good', 'ours', 'localhost'); cert('wronghost', 'ours', 'example.org'); cert('stranger', 'other', 'localhost')
cert('expired', 'ours', 'localhost', '-not_before', '20200101000000Z', '-not_after', '20210101000000Z')

# ------------------------------------------------------------ the server
class Server:
    def __init__(self, name=None, version=None):
        self.s = socket.create_server(('127.0.0.1', 0))
        self.port = self.s.getsockname()[1]
        self.tls = None
        if name:
            self.tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            self.tls.load_cert_chain('%s/%s.pem' % (tmp, name), '%s/%s.key' % (tmp, name))
            if version: self.tls.minimum_version = self.tls.maximum_version = version
        self.handle = lambda method, path, head, body, c: (200, b'hello')
        self.socket = None
        self.instead = None # what is said in place of taking the WebSocket
        self.seen = [] # every request's address and key
        threading.Thread(target=self.accept, daemon=True).start()
    def accept(self):
        while True:
            c, _ = self.s.accept()
            threading.Thread(target=self.serve, args=(c,), daemon=True).start()
    def serve(self, c):
        try:
            c.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            if self.tls: c = self.tls.wrap_socket(c, server_side=True)
            data = b''
            while b'\r\n\r\n' not in data:
                d = c.recv(65536)
                if not d: return
                data += d
            head, rest = data.split(b'\r\n\r\n', 1)
            lines = head.decode().split('\r\n')
            method, path, _ = lines[0].split(' ')
            h = {k.lower(): v for k, v in (l.split(': ', 1) for l in lines[1:])}
            h[':path'] = path; self.seen.append((path, h.get('authorization')))
            instead = self.instead(h) if callable(self.instead) else self.instead
            if instead and h.get('upgrade'): c.sendall(instead); return
            if h.get('upgrade') == 'websocket':
                accept = base64.b64encode(hashlib.sha1((h['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').encode()).digest()).decode()
                c.sendall(('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: %s\r\n\r\n' % accept).encode())
                return self.socket(Ws(c, rest, h))
            size = int(h.get('content-length', 0))
            while len(rest) < size:
                d = c.recv(65536)
                if not d: return
                rest += d
            a = self.handle(method, path, h, rest, c)
            if a: c.sendall(b'HTTP/1.1 %d X\r\nContent-Length: %d\r\n\r\n' % (a[0], len(a[1])) + a[1])
        except (OSError, ConnectionError, EOFError): pass
        finally:
            try: c.close()
            except OSError: pass
class Ws:
    def __init__(self, c, rest, head): self.c, self.b, self.head, self.lock, self.pongs = c, rest, head, threading.Lock(), []
    def take(self, n):
        while len(self.b) < n:
            d = self.c.recv(65536)
            if not d: raise EOFError
            self.b += d
        r, self.b = self.b[:n], self.b[n:]
        return r
    def read(self):
        while True:
            a, n = self.take(2)
            check('one whole masked frame', a & 128 and n & 128)
            n &= 127
            if n == 126: n = struct.unpack('>H', self.take(2))[0]
            elif n == 127: n = struct.unpack('>Q', self.take(8))[0]
            m = self.take(4); d = bytes(x ^ m[i & 3] for i, x in enumerate(self.take(n)))
            if a & 15 == 10: self.pongs.append(d); continue
            return json.loads(d) if a & 15 == 1 else d
    def raw(self, first, d):
        n = len(d)
        self.c.sendall(bytes([first]) + (bytes([n]) if n < 126 else b'\x7e' + struct.pack('>H', n) if n < 65536 else b'\x7f' + struct.pack('>Q', n)) + d)
    def say(self, **m):
        with self.lock: self.raw(0x81, json.dumps(m).encode())

exe = lambda n, *a, **k: subprocess.run([*run_with, os.path.join(build, n), *a], capture_output=True, text=True, timeout=60, **k).stdout.strip()
def fetch(s, path='/', ca='ours', host='localhost'): return exe('core-test', 'fetch', tmp + '/' + ca + '.pem', '%s://%s:%d%s' % ('https' if s.tls else 'http', host, s.port, path))

# ------------------------------------------------------------ who is trusted
good = Server('good')
check('a good certificate', fetch(good).startswith('200 5'), fetch(good))
for v in (ssl.TLSVersion.TLSv1_2, ssl.TLSVersion.TLSv1_3): check(str(v), fetch(Server('good', v)).startswith('200 5'))
for n in ('wronghost', 'stranger', 'expired'):
    a = fetch(Server(n))
    check(n + ' is refused', a.startswith("error the server's certificate is not good"), a)
check('an address instead of the name is refused', fetch(good, host='127.0.0.1').startswith('error'))
check('nobody there', fetch(type('', (), {'tls': None, 'port': 1})).startswith('error'))

# ------------------------------------------------------------ HTTP
plain = Server()
def odd(method, path, h, body, c):
    if path == '/chunks':
        c.sendall(b'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n')
        for n in (1, 70000, 3): c.sendall(b'%x;x=y\r\n' % n + b'a' * n + b'\r\n')
        c.sendall(b'0\r\n\r\n')
    elif path == '/bytewise':
        for b in b'HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nabcde': c.sendall(bytes([b])); time.sleep(.002)
    elif path == '/short': c.sendall(b'HTTP/1.1 200 OK\r\nContent-Length: 50\r\n\r\nabc')
    elif path == '/shortchunk': c.sendall(b'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n40\r\nabc')
    elif path == '/noend': c.sendall(b'HTTP/1.1 200 OK\r\n\r\nabc')
    elif path == '/silent': time.sleep(5)
    elif path == '/nonsense': c.sendall(b'\x00\x01\x02' * 40000)
    elif path == '/404': return 404, b'{"error":"no"}'
plain.handle = good.handle = odd
for s in (plain, good):
    for path, want in {'/chunks': '200 70004', '/bytewise': '200 5', '/noend': '200 3', '/404': '404 0 {"error":"no"}'}.items(): a = fetch(s, path); check(path, a.startswith(want), a)
    for path in ('/short', '/shortchunk', '/silent', '/nonsense'): a = fetch(s, path); check(path, a.startswith('error'), a)

# ------------------------------------------------------------ a map
z = io.BytesIO()
with zipfile.ZipFile(z, 'w', zipfile.ZIP_DEFLATED) as f:
    f.writestr('Info.dat', '{"a":1}' * 1000); f.writestr('song.egg', os.urandom(300000), zipfile.ZIP_STORED); f.writestr('Ünicode é.dat', 'x')
    f.writestr('../evil.dat', 'x'); f.writestr('folder/inside.dat', 'x'); f.writestr('empty.dat', '')
z = z.getvalue(); H = 'a' * 40; JPG = bytes.fromhex('ffd8ffe000040102ffc000110801900190') + bytes(20); served = {'map': z}
def files(method, path, h, body, c):
    check('the key is in the header', h.get('authorization') == 'Bearer of15_test')
    return (200, served['map']) if path == '/mod/maps/%s.zip' % H else (200, JPG) if path == '/mod/covers/' + H else (404, b'')
good.handle = files
def get(d): return exe('core-test', 'map', tmp + '/ours.pem', 'wss://localhost:%d/mod/ws' % good.port, H, d).split('\n')
d = tmp + '/files'; os.mkdir(d); a = get(d)
check('a map comes', 'done:' in a and '100%' in a and 'cover:%d' % len(JPG) in a, a)
check('what lies flat in it is there, and nothing else', sorted(os.listdir(d + '/map')) == ['Info.dat', 'empty.dat', 'song.egg', 'Ünicode é.dat'], os.listdir(d + '/map'))
check('as it was', open(d + '/map/Info.dat').read() == '{"a":1}' * 1000 and os.listdir(d) == ['map', 'temp'] or os.listdir(d) == ['temp', 'map'])
check('and nothing is left over', os.listdir(d + '/temp') == [])
a = get(d); check('over an old one', 'done:' in a, a)
for name, bad in {'cut short': z[:-3000], 'damaged': z[:2000] + bytes([z[2000] ^ 255]) + z[2001:], 'not a zip': b'x' * 5000, 'empty': b''}.items():
    served['map'] = bad; d = tmp + '/files-' + name.replace(' ', ''); os.mkdir(d); a = get(d)
    check(name, 'done:The map could not be saved.' in a and not os.path.exists(d + '/map') and os.listdir(d + '/temp') == [], a)
served['map'] = z
for i in range(0, len(z), 9973): # any byte, any damage: an answer, never a crash
    served['map'] = z[:i] + bytes([z[i] ^ 0x55]) + z[i + 1:]; a = get(tmp + '/files'); check('damage at %d' % i, any(x.startswith('done:') for x in a), a)
served['map'] = z[:-60] + bytes(60)
check('a broken directory', 'done:The map could not be saved.' in get(tmp + '/files'))

# ------------------------------------------------------------ a match
KEY = 'of15_' + 'k' * 43; R = 'run_1'
class Match:
    def __init__(self):
        self.ws = None; self.said = []; self.batches = {}; self.start = None; self.enter = False; self.run = True; self.hellos = []; self.acks = True; self.stopped = []
        self.ask = True; self.conns = 0; self.replay = 'wanted'; self.calls = []; self.file = None; self.drop_after = None; self.most_ahead = 0; self.silent = False; self.ignore = 0; self.confirm = True; self.players = []
    def state(self):
        run = {'id': R, 'mapId': 'pm', 'hash': H, 'difficulty': 'ExpertPlus', 'mode': 'Standard', 'attempt': 1, 'phase': 'loading', 'mine': True, 'enter': self.enter, 'startAt': self.start, 'noFail': True, 'players': self.players, 'waitingFor': None}
        self.ws.say(type='state', rev=1, you={'id': 'p', 'name': 'P'}, active=True, event=None, match=None, run=run if self.run else None, stopped=self.stopped)
    def next(self): return len(self.batches)
    def socket(self, ws):
        self.conns += 1; me = self.conns
        check('the key', ws.head.get('authorization') == 'Bearer ' + KEY)
        got = 0
        while True:
            m = ws.read()
            if self.silent: continue
            if isinstance(m, bytes):
                seq = struct.unpack('<I', m[4:8])[0]; got += 1
                self.most_ahead = max(self.most_ahead, seq - self.next())
                if self.ignore: self.ignore -= 1; continue
                if seq == self.next(): self.batches[seq] = m
                elif seq > self.next() and seq % 8 == 0: ws.say(type='live.send', runId=R, next=self.next())
                if self.confirm and (seq % 8 == 7 or m[1] & 1): ws.say(type='live.have', runId=R, next=self.next())
                if self.drop_after and got >= self.drop_after: ws.c.shutdown(socket.SHUT_RDWR); return
                continue
            if m['type'] == 'ping': ws.say(type='pong', t=m['t'], time=int(time.time() * 1000)); continue
            self.said.append(m)
            if m['type'] == 'hello':
                self.hellos.append(m); self.ws = ws
                ws.say(type='welcome', protocol=2, linked=True, time=int(time.time() * 1000)); self.state()
                with ws.lock: ws.raw(0x89, b'are you there')
                # in pieces, with a ping in between
                with ws.lock: ws.raw(0x01, b'{"type":"err'); ws.raw(0x89, b'x'); ws.raw(0x80, b'or","message":"in pieces"}')
                if self.ask and any(x.get('state') == 'playing' for x in self.said): ws.say(type='live.send', runId=R, next=self.next())
            if m['type'] == 'progress' and m['state'] == 'playing' and self.ask: ws.say(type='live.send', runId=R, next=self.next())
            if m['type'] == 'result' and self.acks: ws.say(type='ack', id=m['id'], counted=True, reason=None)
    def http(self, method, path, h, body, c):
        check('the key with a replay', h.get('authorization') == 'Bearer ' + KEY and path == '/mod/replays/' + R)
        self.calls.append(method)
        if method == 'GET': return 200, json.dumps({'status': self.replay, 'reason': 'because', 'sha256': '0' * 64}).encode()
        check('its sum', h['x-sha256'] == hashlib.sha256(body).hexdigest())
        if self.calls.count('PUT') == 1: return 503, b'<html>not JSON'
        self.file = body; self.replay = 'kept'
        return 200, json.dumps({'status': 'kept', 'sha256': h['x-sha256']}).encode()
    def drop(self): self.ws.c.shutdown(socket.SHUT_RDWR)
    def mine(self, state): self.players = [{'id': 'p', 'name': 'P', 'teamId': 'A', 'state': state, 'online': True}]; self.state()
    says = lambda self, state: any(m['type'] == 'progress' and m['state'] == state for m in self.said)
class Sim:
    def __init__(self, server, match, folder=None, env={}, **settings):
        server.socket, server.handle = match.socket, match.http
        self.dir = folder or tempfile.mkdtemp(dir=tmp)
        if not folder: open(self.dir + '/device.key', 'w').write(KEY + '\n')
        self.p = subprocess.Popen([*run_with, os.path.join(build, 'core-sim'), 'wss://localhost:%d/mod/ws' % server.port, self.dir], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env={**os.environ, 'SIM_CA': tmp + '/ours.pem', **env})
        self.news = []; self.err = []
        threading.Thread(target=lambda: [self.news.append(json.loads(l[2:])) for l in self.p.stdout if l.startswith('@@')], daemon=True).start()
        threading.Thread(target=lambda: [self.err.append(l) for l in self.p.stderr], daemon=True).start()
        for k, v in settings.items(): self.tell('set %s %s' % (k, v))
    def tell(self, s): self.p.stdin.write(s + '\n'); self.p.stdin.flush()
    def has(self, ev): return next((n for n in self.news if n['ev'] == ev), None)
    def end(self): self.p.kill(); self.p.wait(); check('the key is in no log', KEY not in ''.join(self.err)); return ''.join(self.err)
def play(m, s):
    until('loaded', lambda: m.says('loaded'))
    m.enter = True; m.state()
    until('ready', lambda: m.says('ready')); time.sleep(.4)
    check('held until told', not s.has('began'))
    m.start = int(time.time() * 1000) + 500; m.state()
    b = until('began', lambda: s.has('began'))
    check('at the moment said', abs(b['at'] - m.start) < 25, b['at'] - m.start)
def whole(m, song):
    until('the last batch', lambda: m.batches and m.batches[len(m.batches) - 1][1] & 1)
    to = None
    for i in range(len(m.batches)):
        b = m.batches[i]; f, t = struct.unpack('<ii', b[16:24])
        check('no hole in the times', to is None or f == to, (i, f, to)); to = t
    check('all of the song', abs(to / 10000 - song) < .4, to)
    if os.path.exists(tsx := os.path.join(here, '../../site/packages/mod/dist/play.js')):
        os.makedirs(tmp + '/batches', exist_ok=True)
        for i, b in m.batches.items(): open('%s/batches/%05d' % (tmp, i), 'wb').write(b)
        n = subprocess.run(['node', '--input-type=module', '-e', '''import {readPlayBatch} from %s; import fs from "fs"; const d=%s; let n=0,c=0; for (const f of fs.readdirSync(d).sort()) { const b=readPlayBatch(new Uint8Array(fs.readFileSync(d+"/"+f))); if (!b) throw new Error("unreadable "+f); n+=b.poses.length; c+=b.notes.length } console.log(n,c)''' % (json.dumps('file://' + os.path.abspath(tsx)), json.dumps(tmp + '/batches'))], capture_output=True, text=True)
        check("the server's own code reads every batch", n.returncode == 0, n.stderr)
        poses, notes = map(int, n.stdout.split()); check('60 poses a second, every note', abs(poses - song * 60) < song * 6 and abs(notes - song * 5) <= 2, n.stdout)
        for f in os.listdir(tmp + '/batches'): os.replace(tmp + '/batches/' + f, tmp + '/old-batch')
def after(m, s):
    until('the replay', lambda: m.file)
    check('asked first, tried again after nonsense', m.calls == ['GET', 'PUT', 'GET', 'PUT'], m.calls)
    check('a replay', m.file[:5] == struct.pack('<iB', 0x442d3d69, 1) and H.upper().encode() in m.file)
    check('kept here too', open(s.dir + '/replays/' + R + '.bsor', 'rb').read() == m.file)
    until('and marked as done', lambda: os.listdir(s.dir + '/replays') == [R + '.bsor'])

# all well
m = Match(); s = Sim(good, m, songMs=3000); play(m, s); whole(m, 3); after(m, s)
check('pings are answered', set(m.ws.pongs) == {b'are you there', b'x'}); check('a message in pieces', 'in pieces' in s.end())
check('hello', m.hellos[0]['protocol'] == 3 and m.hellos[0]['fresh'] and m.hellos[0]['mod']['platform'] == 'quest')
check('numbers ten times a second', 27 <= sum(x['type'] == 'live' for x in m.said) <= 31)

# the line goes again and again, once for all of the second half; batches get lost on the way
m = Match(); m.drop_after = 3; s = Sim(good, m, songMs=5000); play(m, s); time.sleep(2.5); s.tell('away'); m.drop_after = None
e = until('the song goes on alone', lambda: s.has('ended')); check('for exactly as long', abs(e['at'] - s.has('began')['at'] - 5000) < 60)
until('the result is on the disk', lambda: os.listdir(s.dir + '/results')); check('no replay before its result was confirmed', not m.calls)
m.ignore = 5; s.tell('back'); whole(m, 5); after(m, s); s.end()
check('dropped often', m.conns > 4, m.conns); check('says it is back, not new', not m.hellos[-1]['fresh'] and m.hellos[-1]['unsent'] == [R])

# nothing is confirmed: at most 32 batches ahead, and the rest once it is
m = Match(); m.confirm = False; s = Sim(good, m, songMs=11000); play(m, s); time.sleep(9.5)
check('no more than 32 unconfirmed', len(m.batches) == 32, len(m.batches))
m.confirm = True; m.ws.say(type='live.have', runId=R, next=32); whole(m, 11); s.end(); OLD = m

# not wanted; and the replay is not either
m = Match(); m.ask = False; m.replay = 'not-kept'; s = Sim(good, m, songMs=600); play(m, s); until('ended', lambda: s.has('ended'))
until('the last word', lambda: os.path.exists(s.dir + '/replays') and os.listdir(s.dir + '/replays') == [R + '.bsor']); check('nothing sent unasked', not m.batches and m.calls == ['GET']); s.end()

# a crash before the ack: the next start sends the result, then the replay
m = Match(); m.acks = False; s = Sim(good, m, songMs=600); play(m, s); until('on disk', lambda: s.has('ended') and os.path.exists(s.dir + '/replays/' + R + '.bsor')); time.sleep(.2); s.end()
check('one result', len({x['id'] for x in m.said if x['type'] == 'result'}) == 1 and not m.calls)
n = Match(); n.run = False; t = Sim(good, n, s.dir); after(n, t); check('the same result', {x['id'] for x in n.said if x['type'] == 'result'} == {x['id'] for x in m.said if x['type'] == 'result'}); t.end()

# stopped by an organiser; a held song is stepped out of when its run is gone
m = Match(); s = Sim(good, m, songMs=60000); play(m, s); time.sleep(.5); m.run = False; m.stopped = [R]; m.state(); until('left', lambda: s.has('ended'))
r = until('the result', lambda: next((x for x in m.said if x['type'] == 'result'), None)); check('says why', r['end'] == 'stopped'); s.end()

# out of a held song: said before the menu is back, and a start that comes then is not taken up
def hold(m, s):
    until('loaded', lambda: m.says('loaded')); m.enter = True; m.state(); until('ready', lambda: m.says('ready')); m.said.clear()
def again(m, s, what, run):
    n = len(m.hellos); m.drop(); until('back', lambda: len(m.hellos) > n); check(what, m.hellos[-1].get('runId') == run, m.hellos[-1])
m = Match(); s = Sim(good, m, leaveMs=1500); hold(m, s); s.tell('stepout'); until('left is said', lambda: m.says('left'), 1)
check('before the menu is back', not s.has('ended')); m.start = int(time.time() * 1000) + 100; m.state(); time.sleep(.4)
m.said.clear(); again(m, s, 'nor in hello', None); until('left, said again after a drop', lambda: m.says('left'), 1)
check('nothing began', not s.has('ended') and not m.says('ready') and not m.says('playing')); m.start = None; m.enter = False; m.state()
until('loads it again', lambda: m.says('loaded')); check('it never began', s.has('began')['at'] is None); s.end()

# the same while the line is gone, or dead without anybody knowing: the server still counts them as ready
for how in ('gone', 'dead'):
    m = Match(); s = Sim(good, m); hold(m, s)
    if how == 'gone': s.tell('away'); time.sleep(.2)
    else: m.silent = True
    s.tell('stepout'); until('out', lambda: s.has('ended')); time.sleep(.2); m.silent = False; m.players = [{'id': 'p', 'name': 'P', 'teamId': 'A', 'state': 'ready', 'online': False}]
    if how == 'gone': n = len(m.hellos); s.tell('back'); until('back', lambda: len(m.hellos) > n); check('hello does not name the run', 'runId' not in m.hellos[-1])
    else: again(m, s, 'hello does not name the run', None)
    until('says where it stands', lambda: m.says('loaded')); again(m, s, how + ': nor while the server still has them as ready', None)
    m.mine('loaded'); time.sleep(.2); again(m, s, how + ': it does once the server knows', R)
    check(how + ': not back in by itself', sum(n['ev'] == 'entered' for n in s.news) == 1)
    m.said.clear(); s.tell('stepin'); until('back in by hand', lambda: m.says('ready')); s.end()

# in place, but the sound cannot be played
m = Match(); s = Sim(good, m, silent='true'); until('loaded', lambda: m.says('loaded')); m.enter = True; m.state()
until('out again', lambda: m.says('left')); time.sleep(.3); check('never ready, and not in by itself', not m.says('ready') and sum(n['ev'] == 'entered' for n in s.news) == 1); s.end()

# a server that says nothing any more is left after ten seconds, for another try
m = Match(); s = Sim(good, m); until('connected', lambda: m.hellos); m.silent = True; t = time.time(); until('left', lambda: m.conns > 1, 20); check('after 10 seconds', 8 < time.time() - t < 13); s.end()

# ------------------------------------------------------------ looking around, organisers, watching, other sites
class Site:
    """A server that knows protocol 3, or an old one."""
    def __init__(self, can=('look', 'watch', 'manage'), name='Test Site'):
        self.site = {'name': name, 'can': list(can)} if can is not None else None
        self.said = []; self.keys = []; self.ws = None; self.run = None; self.conns = 0; self.watches = []; self.watched = []; self.ended = 0; self.on_watch = lambda ws, m: None
    def state(self, phase=None, **more):
        self.run = phase and {'id': R, 'mapId': 'pm', 'hash': H, 'difficulty': 'ExpertPlus', 'mode': 'Standard', 'attempt': 1, 'phase': phase, 'mine': True, 'enter': phase == 'entering', 'startAt': None, 'noFail': True, 'players': [], 'waitingFor': None, **more}
        self.ws.say(type='state', rev=1, you={'id': 'p', 'name': 'P'}, active=True, event=None, match=None, run=self.run, stopped=[])
    def socket(self, ws):
        self.keys.append(ws.head.get('authorization'))
        if ws.head[':path'] == '/mod/watch':
            self.watches.append(ws)
            try:
                while True:
                    m = ws.read()
                    if m['type'] == 'ping': ws.say(type='pong', t=m['t'], time=int(time.time() * 1000))
                    else: self.watched.append(m); self.on_watch(ws, m)
            finally: self.ended += 1
        self.conns += 1
        while True:
            m = ws.read()
            if m['type'] == 'ping': ws.say(type='pong', t=m['t'], time=int(time.time() * 1000)); continue
            self.said.append(m)
            if m['type'] == 'hello':
                self.ws = ws
                ws.say(type='welcome', protocol=3 if self.site else 2, linked=True, time=int(time.time() * 1000), **({'site': self.site} if self.site else {}))
                self.state() if not self.run else ws.say(type='state', rev=1, you={'id': 'p', 'name': 'P'}, active=True, event=None, match=None, run=self.run, stopped=[])
            if m['type'] == 'result': ws.say(type='ack', id=m['id'], counted=True, reason=None)
            if m['type'] == 'unlink': ws.say(type='unlinked')
    def http(self, *a): return 200, b'{"status":"not-kept"}'
    def drop(self): self.ws.c.shutdown(socket.SHUT_RDWR)
    of = lambda self, t: [m for m in self.said if m['type'] == t]
    says = lambda self, state: any(m['state'] == state for m in self.of('progress'))
examples = os.environ.get('EXAMPLES') or os.path.join(here, '../../site/packages/mod/protocol/examples')
def page(name, **at):
    p = json.load(open('%s/server.page.%s.json' % (examples, name))); p['at'].update(at); return p
def count(s, ev): return sum(n['ev'] == ev for n in s.news)
def last(s, ev): return next((n for n in reversed(s.news) if n['ev'] == ev), None)
def answer(s, command, ev):
    n = count(s, ev); s.tell(command); until(command, lambda: count(s, ev) > n); return last(s, ev)['ok']
def met(m): until('met', lambda: m.of('hello')); time.sleep(.1)

# Ready is pressed by the player, once the map is there and only until the song is gone into
def ready(on): return answer(s, 'ready ' + on, 'readied')
r = Site(['ready']); s = Sim(good, r, loadMs=700); met(r); r.state('loading'); time.sleep(.2); check('not before the map is there', not r.says('loaded') and not ready('on'))
until('loaded', lambda: r.says('loaded')); check('pressed', ready('on')); until('said', lambda: r.of('ready')); check('as the protocol has it', r.of('ready') == [{'type': 'ready', 'runId': R, 'ready': True}], r.of('ready'))
check('and taken back', ready('off')); until('said', lambda: len(r.of('ready')) == 2); check('as not ready', r.of('ready')[1]['ready'] is False and not s.has('entered'))
r.state('entering'); until('in the song', lambda: s.has('entered')); check('not any more once it is gone into', not ready('on') and len(r.of('ready')) == 2); s.end()
r = Site(); s = Sim(good, r); met(r); r.state('loading'); until('loaded', lambda: r.says('loaded')); check('not on a site without it', not ready('on') and not r.of('ready')); s.end()

# pages: only the one that was asked for, asked again after a drop
m = Site(); s = Sim(good, m); met(m)
check('home', answer(s, 'look home', 'look')); until('asked', lambda: m.of('look')); check('for home', m.of('look')[0]['at'] == {'page': 'home'})
m.ws.say(**page('home')); until('a page', lambda: count(s, 'page') == 1)
s.tell('look match m1'); until('asked', lambda: len(m.of('look')) == 2)
m.ws.say(**page('home')); m.ws.say(**page('match', id='m2')); time.sleep(.2); check('others are thrown away', answer(s, 'act stop', 'pressed') is False)
m.said.clear(); m.drop(); until('asked again', lambda: [x['at'] for x in m.of('look')] == [{'page': 'match', 'id': 'm1'}])

# a press: once, whatever becomes of the line
m.ws.say(**page('match.manage')); n = count(s, 'page'); until('a page', lambda: count(s, 'page') >= 2); time.sleep(.1)
check('pressed', answer(s, 'act undo', 'pressed')); a = until('sent', lambda: m.of('act'))[0]
check('with what was on screen', a['matchId'] == 'm1' and a['action'] == 'undo' and a['after'] == page('match.manage')['page']['manage']['after'], a)
check('one at a time', not answer(s, 'act stop', 'pressed'))
m.ws.say(type='done', id='somebody', ok=True, error=None); time.sleep(.1); check("another's answer is none", last(s, 'acting')['on'])
m.ws.say(type='done', id=a['id'], ok=False, error='That start is gone.'); until('answered', lambda: not last(s, 'acting')['on']); check('why not', last(s, 'acting')['error'] == 'That start is gone.')
check('again', answer(s, 'act stop', 'pressed')); until('sent', lambda: len(m.of('act')) == 2); m.said.clear(); m.drop()
until('lost', lambda: not last(s, 'acting')['on']); check('said so', last(s, 'acting')['error'] == 'Connection lost')
until('back', lambda: m.of('look')); time.sleep(.3); check('never sent again', not m.of('act'))
s.tell('away'); time.sleep(.2); check('not without a line', not answer(s, 'act stop', 'pressed') and last(s, 'acting')['error'] == 'No connection')
m.said.clear(); s.tell('back'); until('back', lambda: m.of('look')); time.sleep(.3); check('nor later', not m.of('act')); s.end()
m = Site(); s = Sim(good, m, env={'SIM_ACT_MS': '400'}); met(m); s.tell('look match m1'); until('asked', lambda: m.of('look')); m.ws.say(**page('match.manage')); until('a page', lambda: s.has('page')); time.sleep(.1)
s.tell('act stop'); until('let go of', lambda: (last(s, 'acting') or {}).get('error') == 'No answer', 2); time.sleep(.3); check('sent once', len(m.of('act')) == 1); s.end()

# the player's own run: everything is closed, and said, before the map is loaded; nothing in the song, nor after a drop in it
m = Site(); s = Sim(good, m, songMs=2500); met(m); s.tell('look match m1'); until('asked', lambda: m.of('look')); m.ws.say(**page('match')); until('a page', lambda: s.has('page'))
check('another one', answer(s, 'add x.test', 'added')); check('watching', answer(s, 'watch m1', 'watches')); until('watching', lambda: m.watched)
m.state('loading'); until('loaded', lambda: m.says('loaded')); l = s.has('load')
check('closed before it loads', not l['looking'] and not l['watching'] and s.news.index(s.has('closing')) < s.news.index(l), l)
until('the watching is over', lambda: m.ended == 1, 2)
order = [(x['type'], x.get('at'), x.get('state')) for x in m.said]; check('said first', order.index(('look', None, None)) < next(i for i, x in enumerate(order) if x[0] == 'progress'), order)
check('nothing opens', not answer(s, 'look home', 'look') and not answer(s, 'watch m1', 'watches') and not answer(s, 'use x.test', 'used'))
m.state('entering'); until('ready', lambda: m.says('ready')); m.state('starting', enter=True, startAt=int(time.time() * 1000) + 300); until('began', lambda: s.has('began')); pages = count(s, 'page')
m.said.clear(); m.ws.say(**page('match')); m.ws.say(**page('home')); check('nor in the song', not answer(s, 'look home', 'look') and not answer(s, 'watch m1', 'watches') and not answer(s, 'act stop', 'pressed')); time.sleep(.2)
check('a page does not get through', count(s, 'page') == pages); m.drop(); until('back', lambda: m.of('hello')); time.sleep(.3); check('nothing is asked for', not m.of('look') and not m.of('act') and not m.of('watch') and len(m.watches) == 1)
until('over', lambda: s.has('ended')); m.run = None; m.state(); until('counted', lambda: m.of('result')); time.sleep(.3); check('nothing comes back by itself', not m.of('look') and len(m.watches) == 1)
check('but by hand', answer(s, 'look home', 'look')); s.tell('set other true'); until('another song: closed', lambda: m.of('look') and m.of('look')[-1]['at'] is None); check('nor there', not answer(s, 'look home', 'look')); s.end()

# nothing is taken down in a song, ours or not: neither for the next run nor when the key is gone. After it, before the map loads
m = Site(); s = Sim(good, m, songMs=1500); met(m); m.state('entering'); until('ready', lambda: m.says('ready')); m.state('starting', enter=True, startAt=int(time.time() * 1000) + 100); until('began', lambda: s.has('began')); n = count(s, 'closing')
m.state('loading', id='run_next'); m.ws.say(type='unlinked'); until('unlinked', lambda: last(s, 'key')['key'] == ''); time.sleep(.2); check('left as it is', count(s, 'closing') == n and not s.has('ended')); s.end()
m = Site(); s = Sim(good, m); met(m); s.tell('set other true'); time.sleep(.2); n = count(s, 'closing'); m.state('loading'); until('not now', lambda: m.says('failed')); check('left as it is there too', count(s, 'closing') == n)
s.tell('set other false'); until('loads', lambda: s.has('load')); check('closed before it', 'closing' in [x['ev'] for x in s.news[-8:s.news.index(s.has('load'))]] and count(s, 'closing') == n + 1); s.end()

# the room's buttons
m = Site(); s = Sim(good, m); met(m)
def room(what): n = count(s, 'open'); s.tell('room ' + what); until(what, lambda: count(s, 'open') > n); return last(s, 'open')
room('home'); room('scroll 3'); room('tournament t1'); o = room('match m1'); check('three deep', [p['page'] for p in o['path']] == ['home', 'tournament', 'match'] and o['path'][0]['first'] == 3, o)
until('asked', lambda: m.of('look') and m.of('look')[-1]['at'].get('id') == 'm1'); check('nothing to watch yet', not room('watch')['watching'])
def give(**manage): p = page('match.manage'); p['page']['manage'].update(manage); n = count(s, 'page'); m.ws.say(**p); until('a page', lambda: count(s, 'page') > n); time.sleep(.05)
def finish(): a = m.of('act')[-1]; m.ws.say(type='done', id=a['id'], ok=True, error=None); until('done', lambda: not last(s, 'acting')['on'])
give(); check('asks first', room('press undo')['sure']); check('no', room('no')['sure'] is None and not m.of('act'))
room('press undo'); give(); room('yes'); until('yes, to a page that offers the same', lambda: len(m.of('act')) == 1)
m.ws.say(type='done', id=m.of('act')[-1]['id'], ok=True, error=None); time.sleep(.2); check('done, but the old page: nothing to press', last(s, 'acting')['on'] and not answer(s, 'act stop', 'pressed')); give(); check('the new one', not last(s, 'acting')['on'] and last(s, 'acting').get('error') is None)
room('press undo'); give(after=4); check('the last one is another by now', room('yes')['sure'] is None); time.sleep(.2); check('nothing is done', len(m.of('act')) == 1)
room('press undo'); room('press undo'); until('pressed twice is yes', lambda: len(m.of('act')) == 2); check('to what there is now', m.of('act')[1]['after'] == 4); finish()
room('press stop'); until('without a question at once', lambda: len(m.of('act')) == 3); finish()
check('chosen', room('choose pm1')['map'] == 'pm1' and room('choose pm1')['map'] is None)
check('one back', len(room('back')['path']) == 2 and len(room('back')['path']) == 1 and room('back')['path'] == []); until('said', lambda: m.of('look')[-1]['at'] is None)
room('sites'); room('starttyping'); room('type exa mple'); check('no name', room('typed')['note'] == "Not a site's name"); room('starttyping'); room('type x.testt'); room('erase'); check('asked first', room('typed')['trust'] == 'x.test'); room('trust'); until('gone to at once', lambda: last(s, 'site')['host'] == 'x.test'); check('there', last(s, 'open')['typed'] is None and last(s, 'open')['sites']); n = m.conns; room('use bs.treyo.dev'); until('and back', lambda: m.conns > n and last(s, 'site')['host'] == 'bs.treyo.dev'); time.sleep(.2)
room('starttyping'); room('type X.test'); check('once', room('typed')['note'] == 'Already there'); check('no keyboard', room('back')['typed'] is None and last(s, 'open')['sites'])
check('asks before it goes', room('askremove x.test')['remove'] == 'x.test' and room('no')['remove'] is None); room('askremove bs.treyo.dev'); check('ours stays', room('remove')['note'] == 'Not possible now')
room('match m1'); until('asked', lambda: m.of('look')[-1]['at']); p = page('match'); p['page']['run']['phase'] = 'playing'; n = count(s, 'page'); m.ws.say(**p); until('a page', lambda: count(s, 'page') > n); time.sleep(.05); check('watching', room('watch')['watching']); until('its line', lambda: m.watched)
check('nothing else beside it', len(room('home')['path']) == 1); room('starttyping'); m.state('loading'); until('loaded', lambda: m.says('loaded')); o = room('home'); check('all closed, and stays so', o['path'] == [] and not o['watching'] and not o['sites'] and room('sites')['sites'] is False and room('starttyping')['typed'] is None, o); s.end()

# a captain in their own match: asked first, sent once, let go of when their match shows it
m = Site(); s = Sim(good, m); met(m); turn = json.load(open(examples + '/server.state.captain.json')); turn['run'] = None; bans = [c['mapId'] for c in turn['manage']['can']]
def told(after=None, manage=True): t = json.loads(json.dumps(turn)); t['manage']['after'] = after or t['manage']['after']; None if manage else t.pop('manage'); n = count(s, 'seen'); m.ws.say(**t); until('told', lambda: count(s, 'seen') > n); time.sleep(.05)
told(); o = room('choose ' + bans[0]); check('chosen, and asked first', o['map'] == bans[0] and o['sure'] == turn['manage']['can'][0]['sure'], o); o = room('no'); check('no', o['map'] is None and o['sure'] is None); room('yes'); time.sleep(.2); check('nothing is sent', not m.of('act'))
check('one that is not offered', room('choose nothing')['map'] is None); room('choose ' + bans[0]); room('yes'); a = until('pressed', lambda: m.of('act'))[0]
check('in their own match', (a['matchId'], a['action'], a['mapId'], a['after']) == (turn['match']['id'], 'ban', bans[0], turn['manage']['after']), a); check('one at a time', room('choose ' + bans[0])['sure'] is None and not answer(s, 'act ban', 'pressed'))
m.ws.say(type='done', id=a['id'], ok=True, error=None); time.sleep(.2); check('done, and not to be pressed again', last(s, 'acting')['on']); told(manage=False); check('until their match shows it', not last(s, 'acting')['on'] and not answer(s, 'act ban', 'pressed'))
told(); room('choose ' + bans[0]); room('yes'); until('again', lambda: len(m.of('act')) == 2); m.ws.say(type='done', id=m.of('act')[1]['id'], ok=False, error='No.'); until('refused', lambda: last(s, 'acting').get('error') == 'No.' and not last(s, 'acting')['on'])
told(); check('still there', last(s, 'acting').get('error') == 'No.'); told(4); check('gone with the next step', last(s, 'acting').get('error') is None)
room('choose ' + bans[0]); told(5); room('yes'); time.sleep(.2); check('a yes to what was before is none', len(m.of('act')) == 2)
room('match m1'); until('asked', lambda: m.of('look')); check('not from under a page', not answer(s, 'act ban', 'pressed') and room('choose ' + bans[0])['sure'] is None); time.sleep(.2); check('nothing sent', len(m.of('act')) == 2)
room('back'); room('choose ' + bans[0]); m.state('loading'); until('loads', lambda: s.has('load')); time.sleep(.1); o = room('nothing'); check('a run closes the question', o['sure'] is None and o['map'] is None); s.end()

# maps that are over: only where there are plays, once, back at the match by themselves; and gone before a run of their own is loaded
m = Site(); s = Sim(good, m); met(m); asked = []; hold_plays = threading.Event(); hold_plays.set()
plays_bin = open(examples + '/plays.bin', 'rb').read(); batches = len(json.load(open(examples + '/plays.json')))
def plays(method, path, h, body, c):
    if not path.startswith('/mod/plays/'): return m.http()
    check('the key with it', h.get('authorization') == 'Bearer ' + KEY); asked.append(path)
    if not hold_plays.is_set():
        c.sendall(b'HTTP/1.1 200 OK\r\nContent-Length: %d\r\n\r\n' % len(plays_bin) + plays_bin[:100])
        try: check('broken off', c.recv(1) == b''); asked.append('broken off')
        except OSError: asked.append('broken off')
        return
    return (404, b'{"error":"no"}') if path.endswith('/p3') else (200, plays_bin)
good.handle = plays
room('watch pm1'); check('no page, nothing to watch', not s.has('watching')); room('match m1'); until('asked', lambda: m.of('look')); n = count(s, 'page'); m.ws.say(**page('match.plays')); until('a page', lambda: count(s, 'page') > n)
check('not one nobody has played', not room('watch pm2')['watching'] and not room('watch nothing')['watching'] and not s.has('watching'))
check('one that is over', room('watch pm1')['watching']); w = last(s, 'watching'); check('by its place in the match', w['match'] == 'm1' and w['what'] == 'mm1', w)
until('both plays', lambda: count(s, 'play') == 2); check('all of one, and one that is not to be had', {n['player']: n['batches'] for n in s.news if n['ev'] == 'play'} == {'p1': batches, 'p3': 0} and sorted(asked) == ['/mod/plays/mm1/p1', '/mod/plays/mm1/p3'], asked)
room('watch pm1'); check('once', count(s, 'watching') == 1); n = count(s, 'closing')
o = room('watched'); check('over: back at the match', not o['watching'] and o['path'][-1]['id'] == 'm1' and count(s, 'closing') == n + 1, o); o = room('watched'); check('and no further', o['path'][-1]['id'] == 'm1' and count(s, 'closing') == n + 1, o)
hold_plays.clear(); asked.clear(); check('again', room('watch pm1')['watching']); until('on their way', lambda: len(asked) == 2); m.state('loading'); until('loads', lambda: s.has('load')); l = s.has('load')
check('a run of their own ends it, before it loads', not l['watching'] and not l['looking'] and 'closing' in [x['ev'] for x in s.news[-12:s.news.index(l)]], l); until('and what was on its way', lambda: asked.count('broken off') == 2, 2)
n = count(s, 'watching'); room('watch pm1'); check('nothing begins while that is on', count(s, 'watching') == n and not last(s, 'open')['watching'] and not m.watches); s.end()
# a play by itself: too large, no play at all, and names that are no part of an address
def a_play(who): return exe('core-test', 'play', tmp + '/ours.pem', 'wss://localhost:%d/mod/ws' % good.port, 'mm1', who, tmp + '/files').split('\n')
def odd_plays(method, path, h, body, c):
    asked.append(path)
    if path.endswith('/large'): c.sendall(b'HTTP/1.1 200 OK\r\nContent-Length: 90000000\r\n\r\n'); [c.sendall(bytes(1 << 20)) for _ in range(90)]; return
    return 200, plays_bin[:-9] if path.endswith('/cut') else plays_bin
good.handle = odd_plays; asked.clear()
a = a_play('p1'); check('five at once', a.count('play:%d' % batches) == 5, a); a = a_play('cut'); check('one that is cut off', a.count('play:0') == 5, a); a = a_play('large'); check('one that is too large', a.count('play:0') == 5 and any('too large' in x for x in a), a)
n = len(asked); a = a_play('..'); check('no name', a.count('play:0') == 5 and len(asked) == n, a); a_play('a/../b?c'); check('stays one part of it', asked[-1] == '/mod/plays/mm1/a%2F..%2Fb%3Fc', asked[-1])

# a run whose id or map would be a file elsewhere is left alone, and the next one is taken
m = Site(); s = Sim(good, m); met(m)
for bad in ({'id': '../x'}, {'id': ''}, {'id': 'a' * 65}, {'id': 'a\nb'}, {'id': 'é'}, {'hash': '../../' + 'a' * 34}, {'hash': 'a' * 39}, {'hash': 'g' * 40}, {'hash': 'a' * 40 + '\n'}): m.state('loading', **bad); time.sleep(.05)
check('none of them', not s.has('load') and not m.of('progress')); m.state('loading'); until('a good one', lambda: m.says('loaded')); s.end()

# an old server
m = Site(None); s = Sim(good, m, songMs=300); met(m); check('nothing to see', not answer(s, 'look home', 'look') and not answer(s, 'watch m1', 'watches') and not answer(s, 'act stop', 'pressed'))
m.state('loading'); until('loaded', lambda: m.says('loaded')); m.state('entering'); until('ready', lambda: m.says('ready')); m.state('starting', enter=True, startAt=int(time.time() * 1000) + 200)
until('a result as ever', lambda: m.of('result')); check('told nothing it does not know', {x['type'] for x in m.said} <= {'hello', 'progress', 'live', 'result'}, {x['type'] for x in m.said}); s.end()

# two sites: each its own key, a redirect is not followed
other = Server(); KEY2 = 'of15_' + 'z' * 43; m = Site(); o = Site(name='Other'); other.socket, other.handle = o.socket, o.http; host = 'localhost:%d' % other.port
good.seen.clear(); s = Sim(good, m); met(m); there = s.dir + '/sites/localhost_%d' % other.port
check('taken, not twice what is no host', answer(s, 'add ' + host, 'added') and not answer(s, 'add http://x.org', 'added') and not answer(s, 'add me@' + host, 'added'))
os.makedirs(there, exist_ok=True); open(there + '/device.key', 'w').write(KEY2)
check('gone to', answer(s, 'use ' + host, 'used')); until('there', lambda: o.of('hello')); time.sleep(.3); check('its key only', set(o.keys) == {'Bearer ' + KEY2}, len(o.keys))
check('and no line to the first', m.ws and m.conns == 1); s.tell('watch m1'); until('watching there', lambda: o.watched)
s.tell('use bs.treyo.dev'); until('back at the first', lambda: m.conns == 2); until('watching ended', lambda: o.ended >= 1); check('the first has its own', set(m.keys) == {'Bearer ' + KEY})
check('no key of the one at the other', {k for _, k in good.seen} == {'Bearer ' + KEY} and {k for _, k in other.seen} == {'Bearer ' + KEY2})
s.tell('use ' + host); until('there again', lambda: o.conns == 2); check('not while it is the one in use', not answer(s, 'remove ' + host, 'removing'))
s.tell('use bs.treyo.dev'); until('home', lambda: last(s, 'site')['host'] == 'bs.treyo.dev' and m.conns == 3)
# a result that waits keeps it, and its key
one = json.load(open(examples + '/game.result.json')); waits = there + '/results/' + one['id'] + '.json'; json.dump(one, open(waits, 'w'))
check('asked', answer(s, 'remove ' + host, 'removing')); until('refused', lambda: s.has('removed')); check('with why', s.has('removed').get('why') and os.path.exists(there + '/device.key') and not o.of('unlink')); os.replace(waits, tmp + '/waited.json')
check('now', answer(s, 'remove ' + host, 'removing')); until('told', lambda: o.of('unlink')); until('removed', lambda: count(s, 'removed') == 2); check('gone', last(s, 'removed').get('why') is None and not os.path.exists(there + '/device.key'))
check('ours is not', open(s.dir + '/device.key').read().strip() == KEY and m.conns == 3 and not m.of('unlink')); check('not in the list', not answer(s, 'use ' + host, 'used')); check('and still no key at the wrong one', {k for _, k in other.seen} == {'Bearer ' + KEY2}); s.end()
for code in ('302 Found', '307 Temporary Redirect', '101 Switching'):
    o2 = Server(); o2.socket = Site().socket; t = 'http://localhost:%d/mod/ws' % o2.port
    good.instead = ('HTTP/1.1 %s\r\nLocation: %s\r\nContent-Length: 0\r\n\r\n' % (code, t)).encode(); s = Sim(good, Site()); n = len(good.seen); until('tried', lambda: len(good.seen) > n + 1); time.sleep(.2); s.end(); check('%s is not followed' % code, not o2.seen)
good.instead = None

# watching: the song of before, 10 s behind, through a cut line; a key taken back ends it
song = OLD.batches; first = struct.unpack('<d', song[0][8:16])[0]; shift = 0
wrap = lambda p, b: b'\x02' + bytes([len(p)]) + p.encode() + b[:8] + struct.pack('<d', struct.unpack('<d', b[8:16])[0] + shift) + b[16:]
def feed(ws, w, more=()):
    ws.say(type='watching', matchId='m1', run={'id': R, 'mapId': 'pm', 'hash': H, 'difficulty': 'ExpertPlus', 'mode': 'Standard', 'attempt': 1, 'phase': 'playing', 'startAt': None, 'players': [{'id': i, 'name': i, 'teamId': 'A', 'state': 'playing', 'online': True} for i in ('p1', 'p2')]})
    for i in range(sent):
        for p in ('p1', 'p2'):
            if i >= next((h['next'] for h in w['have'] if h['playerId'] == p), 0):
                with ws.lock: ws.raw(0x82, wrap(p, song[i]))
sent = 42; m = Site(); m.on_watch = feed; s = Sim(good, m); met(m); shift = time.time() * 1000 - struct.unpack('<d', song[41][8:16])[0]
s.tell('watch m1'); until('a picture', lambda: (last(s, 'watch') or {}).get('time') is not None); check('with nothing yet', m.watched[0] == {'type': 'watch', 'matchId': 'm1', 'have': []}, m.watched[0]); time.sleep(1.5)
def off(): n = last(s, 'watch'); return n['at'] - ((struct.unpack('<d', song[0][8:16])[0] + shift - struct.unpack('<i', song[0][20:24])[0] / 10) + n['time'] * 1000) # ms from that moment of the song to its showing
check('ten seconds behind', abs(off() - 10000) < 400, off()); check('both of them', all(p['any'] and p['playing'] and not p['waiting'] for p in last(s, 'watch')['players']), last(s, 'watch'))
bad = [f for f in os.listdir(examples) if f.startswith('play.bad') and f.endswith('.bin')]
for f in bad:
    b = open(examples + '/' + f, 'rb').read(); ws = m.watches[0]
    with ws.lock: ws.raw(0x82, b); ws.raw(0x82, b'\x02\x02p1' + b)
with m.watches[0].lock: m.watches[0].raw(0x82, wrap('p1', song[3])); m.watches[0].raw(0x82, wrap('stranger', song[3])); m.watches[0].raw(0x81, b'{"type":')
time.sleep(.3); check('bad ones do nothing', len(m.watches) == 1 and abs(off() - 10000) < 400); m.watches[0].c.shutdown(socket.SHUT_RDWR); until('again', lambda: len(m.watched) == 2)
check('with what it has', sorted(m.watched[1]['have'], key=lambda h: h['playerId']) == [{'runId': R, 'playerId': p, 'next': 42} for p in ('p1', 'p2')], m.watched[1]); time.sleep(.5); check('and goes on', abs(off() - 10000) < 400 and last(s, 'watch')['status'] == '', last(s, 'watch'))
m.watches[1].raw(0x88, struct.pack('>H', 4003)); until('over', lambda: last(s, 'watch')['status'] == 'Over'); time.sleep(.6); check('not tried again', len(m.watches) == 2); s.tell('unwatch'); check('the match itself goes on', m.conns == 1); s.end()
m = Site(); m.on_watch = feed; s = Sim(good, m, env={'SIM_ROOM': '200000'}); met(m); s.tell('watch m1'); until('a picture', lambda: (last(s, 'watch') or {}).get('held', 0) > 150000); time.sleep(.5)
check('no more than allowed is held', max(n['held'] for n in s.news if n['ev'] == 'watch') <= 200000, max(n['held'] for n in s.news if n['ev'] == 'watch')); s.end()
# opened and closed a hundred times, and between two sites: no thread, no line and little memory more than before
m = Site(); m.on_watch = feed; s = Sim(good, m); met(m); there = 'localhost:%d' % other.port; other.socket = Site(name='Other').socket; answer(s, 'add ' + there, 'added')
def has(): time.sleep(.5); v = dict(l.split(':', 1) for l in open('/proc/%d/status' % s.p.pid)); return int(v['Threads']), len(os.listdir('/proc/%d/fd' % s.p.pid)), int(v['VmRSS'].split()[0])
def rounds(n):
    for i in range(n): s.tell('look match m1'); s.tell('watch m1'); time.sleep(.02 if i % 2 else 0); s.tell('unwatch'); s.tell('look nothing')
    for h in (there, 'bs.treyo.dev') * (n // 10): n = count(s, 'site'); s.tell('use ' + h); until('gone to', lambda: count(s, 'site') > n)
rounds(30); a = has(); rounds(100); b = has(); check('nothing stays', b[0] <= a[0] and b[1] <= a[1] and b[2] < a[2] + 20000, (a, b)); s.end()

# ------------------------------------------------------------ the log
def logged(s, n=''): return open('%s/logs/log%s.txt' % (s.dir, n), encoding='utf-8').read()
# a whole match, and what is written of it
m = Match(); s = Sim(good, m, songMs=700); play(m, s); after(m, s); time.sleep(1.2); t = logged(s); s.end()
order = ['Connected to localhost with a key', 'Welcome: linked', 'This is P (p)', 'Run run_1: loading', 'Loading the map, run run_1', 'Loaded in ', 'Run run_1: loading, go in', 'Going into the song, run run_1', 'Held before the first note', 'Begins in ', 'Began, ',
    'Over: clear, 800000 of 900000', ' was sent', 'Back in the menu', ' arrived and counts', 'Sending the replay of run_1', 'The replay of run_1 is on the server']
at = [t.find(o) for o in order]; check('all of it is in the log', -1 not in at, [o for o, i in zip(order, at) if i < 0]); check('in its order', at[:12] == sorted(at[:12]), at)
check('the clock too', 'The clock: there and back in ' in t); check('how far off it began', 0 <= int(t.split('Began, ')[1].split(' ')[0]) < 25)
import re; check('every line is one', all(re.match(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z (INFO |WARN |ERROR) \S|    ', l) for l in t.splitlines()), [l for l in t.splitlines() if not re.match(r'\d{4}-', l)])
check('no key', KEY not in t and 'of15_' not in t)
# killed: known at the next start; nothing of the song's middle in it
i, j = t.index('Began, '), t.index('Over: '); check('nothing while it is on but what others do', not re.search('Run |This is|Page', t[i:j]), t[i:j])
n = Match(); n.run = False; q = Sim(good, n, s.dir); until('up', lambda: n.hellos); time.sleep(.2); check('it knows of the crash', 'WARN  Last time the game ended without closing' in logged(q)); check('the last one is kept', logged(q, '.1') == t)
q.p.stdin.close(); q.p.wait(5); check('closed', logged(q).endswith('INFO  closed\n')); q = Sim(good, n, s.dir); time.sleep(.4); check('and this time it was', 'Last time' not in logged(q)); q.end()

# the others beside a player while they play: their scores by default, their lanes, or nothing; a connection of its own from before "ready" to before the result, two seconds behind
class Lanes(Site):
    def __init__(self, can=('look', 'watch', 'manage', 'beside'), others=('p2', 'p3', 'p4'), run=R, cut=None, keep=True):
        super().__init__(can); self.others, self.shows, self.cut, self.keep, self.start, self.gone, self.result = others, run, cut, keep, None, [], None
        self.match = page('match')['page']['match']; self.match['id'] = 'm1'
        for t, i in zip(self.match['teams'], 'AB'): t['id'] = i
        self.players = [{'id': i, 'name': i.upper(), 'teamId': 'A' if i in ('p', 'p2') else 'B', 'state': 'playing', 'online': True} for i in ('p', *others)]
    def state(self, phase=None, **more):
        self.run = phase and {'id': R, 'mapId': 'pm', 'hash': H, 'difficulty': 'ExpertPlus', 'mode': 'Standard', 'attempt': 1, 'phase': phase, 'mine': True, 'enter': phase != 'loading', 'startAt': self.start, 'noFail': True, 'players': self.players, 'waitingFor': None, **more}
        self.ws.say(type='state', rev=1, you={'id': 'p', 'name': 'P', 'teamId': 'A'}, active=True, event=None, match=self.match, run=self.run, stopped=[])
    def socket(self, ws):
        try: super().socket(ws)
        finally:
            if ws in self.watches: self.gone.append(time.time())
    def of(self, t):
        if t == 'result' and not self.result and super().of(t): self.result = time.time()
        return super().of(t)
    def on_look(self, ws, w):
        ws.say(type='watching', matchId='m1', run={**self.run, 'id': self.shows, 'phase': 'playing', 'players': self.players[1:]})
        threading.Thread(target=self.feed, args=(ws, w), daemon=True).start()
    def feed(self, ws, w):
        """Each batch when its game would have sent it."""
        have = {h['playerId']: h['next'] for h in w['have']}
        try:
            while not self.start: time.sleep(.01)
            for i in range(len(song)):
                to = self.start / 1000 + struct.unpack('<i', song[i][20:24])[0] / 10000
                if i < min(have.get(p, 0) for p in self.others): continue
                time.sleep(max(0, to + .04 - time.time()))
                if self.cut and to > self.start / 1000 + self.cut: self.cut = None; ws.c.shutdown(socket.SHUT_RDWR); return
                for p in self.others:
                    if i >= have.get(p, 0):
                        with ws.lock: ws.raw(0x82, b'\x02' + bytes([len(p)]) + p.encode() + song[i][:8] + struct.pack('<d', to * 1000) + song[i][16:])
        except OSError: pass
def lanes(m, songMs=5000, on='lanes', folder=None, **settings):
    """A whole song with them, and what is the same however it goes: it begins at its moment, goes on to its end, and its result counts."""
    global s
    m.on_watch = m.on_look; d = folder or tempfile.mkdtemp(dir=tmp); open(d + '/device.key', 'w').write(KEY)
    if on: open(d + '/beside.txt', 'w').write(on + '\n')
    s = Sim(good, m, d, songMs=songMs, **settings); met(m); m.state('loading'); until('loaded', lambda: m.says('loaded')); m.state('entering'); until('ready', lambda: m.says('ready')); m.early = len(m.watches); time.sleep(.3)
    m.start = int(time.time() * 1000) + 500; m.state('starting'); b = until('began', lambda: s.has('began')); check('at the moment said', abs(b['at'] - m.start) < 25, b['at'] - m.start)
    e = until('ended', lambda: s.has('ended')); check('as long as it is', abs(e['at'] - b['at'] - songMs) < 60, e['at'] - b['at']); until('the result', lambda: m.of('result')); time.sleep(.2); return s
seen = lambda s: [n for n in s.news if n['ev'] == 'beside']
m = Lanes(); d = tempfile.mkdtemp(dir=tmp); lanes(m, 1000, 'off', d); check('off: no connection', not m.watches and not seen(s)); m.run = None; m.state()
check('off', room('sites')['beside'] == 'off'); check('then scores', room('beside')['beside'] == 'scores'); check('then lanes', room('beside')['beside'] == 'lanes'); until('kept', lambda: open(d + '/beside.txt').read() == 'lanes\n'); s.end()
m = Lanes(); lanes(m, 7000, None, d); w = m.watches[0].head; a = seen(s)
check('on after a restart, before ready', m.early == 1 and len(m.watches) == 1); check('the header', w.get('x-beside') == '1' and w.get('authorization') == 'Bearer ' + KEY and m.watched[0] == {'type': 'watch', 'matchId': 'm1', 'have': []}, w)
check('each at their place', [l['id'] for l in a[-1]['lanes']] == ['p2-1', 'p0', 'p3+1', 'p4+2'], a[-1]); check('nobody before the song', all(l['numbers'] == 'waiting' for l in a[0]['lanes']) and not any(l['here'] or l['place'] for l in a[0]['lanes']) and a[0]['lead'] == '', a[0])
late = [n['at'] - m.start - n['time'] * 1000 for n in a if n['time'] > 1.5]; check('two seconds behind', len(late) > 5 and all(1700 < x < 2300 for x in late), late)
check('all of them', all(l['here'] for l in a[-1]['lanes'] if l['id'] != 'p0'), a[-1]); check('zeros of their own while that is too long ago', any(n['lanes'][1]['numbers'] == '0' and n['lanes'][0]['numbers'] != 'waiting' for n in a), a[:6]); check('ranks and a lead', all(l['place'] and l['numbers'] != 'waiting' for l in a[-1]['lanes']) and a[-1]['lead'] != '', a[-1])
check('gone before the result', m.gone and m.gone[0] < m.result + .02 and not last(s, 'alone')['letGo'], (m.gone, m.result)); err = s.end(); check('nothing went wrong', 'WARN' not in err, err)
# lost in the middle: it comes back by itself, with what is missing
check('nothing is made in its frames', last(s, 'alone')['made'] == 0 and last(s, 'alone')['pictures'] > 1000, last(s, 'alone'))
m = Lanes(cut=2.6); lanes(m, 7000); check('again', len(m.watches) == 2 and m.watches[1].head.get('x-beside') == '1' and all(h['next'] > 5 for h in m.watched[1]['have']) and len(m.watched[1]['have']) == 3, m.watched); a = seen(s); check('and goes on', a[-1]['time'] > 4.5 and all(l['here'] for l in a[-1]['lanes'] if l['id'] != 'p0'), a[-1]); s.end()
# and stays away, or never was there
def refuse(h): return b'HTTP/1.1 409 Conflict\r\n\r\n' if h[':path'] == '/mod/watch' and (m.start is None or refuse.always or time.time() > m.start / 1000 + 2) else None
refuse.always = True; good.instead = refuse; m = Lanes(); n = len(good.seen); lanes(m, 3000); tries = sum(p == '/mod/watch' for p, _ in good.seen[n:]); a = seen(s)
check('409: tried again, and nobody there', tries > 2 and not m.watches and not any(l['here'] for n in a for l in n['lanes']), (tries, a[-1:])); err = s.end(); check('said once', err.count('not connected') == 1, err)
good.instead = lambda h: b'HTTP/1.1 409 Conflict\r\n\r\n' if h[':path'] == '/mod/watch' and m.watches else None; m = Lanes(cut=2.6); lanes(m, 6000); a = seen(s); check('lost for good: they stand where they were', len(m.watches) == 1 and max(n['time'] for n in a) < 2.8, a[-1]); s.end(); good.instead = None
# too much for the headset
m = Lanes(); lanes(m, 5000, frameMs=30); a = seen(s); check('let go of', a[-1]['hidden'] and last(s, 'alone')['letGo'] and m.gone[0] < m.result - 2, (a[-1], m.gone, m.result)); check('and not again', len(m.watches) == 1); err = s.end(); check('it is said, once', err.count('did not keep up, with 33 frames a second of 90: the others are not shown any more in this song') == 1, err)
m = Lanes(); lanes(m, 3000, frameMs=30, hz=0); check('it does not say how fast it is: as fast as while the song was held', not last(s, 'alone')['letGo']); s.end()
m = Lanes(run='run_2'); lanes(m, 3500); check("another run's are not theirs", len(m.watches) == 1 and not any(l['here'] for n in seen(s) for l in n['lanes'])); s.end()
m = Lanes(can=('look', 'watch')); lanes(m, 500); check('a site without it', not m.watches and not seen(s)); m.run = None; m.state(); check('nor a button', room('sites')['beside'] is None); s.end()
m = Lanes(others=()); lanes(m, 500); check('nobody else in it', not m.watches and not seen(s)); s.end()
# left while it is held
m = Lanes(); m.on_watch = m.on_look; d = tempfile.mkdtemp(dir=tmp); open(d + '/device.key', 'w').write(KEY); open(d + '/beside.txt', 'w').write('lanes\n'); s = Sim(good, m, d); met(m); m.state('loading'); until('loaded', lambda: m.says('loaded')); m.state('entering'); until('ready', lambda: m.says('ready')); until('there', lambda: m.watches); s.tell('stepout'); until('left', lambda: s.has('ended')); until('that too', lambda: m.gone, 2); s.end()

# only the scores, which is what everybody has who has not chosen: no picture, at once, and all of the same tenth of a second
class Scores(Lanes):
    """`late`: how long each player's take to come, in seconds. `stops`: who says nothing any more, from when until when in the song."""
    def __init__(self, late={}, stops={}, **k): super().__init__(**k); self.late, self.stops = late, stops
    def feed(self, ws, w):
        try:
            while not self.start: time.sleep(.005)
            todo = sorted((n / 10 + .003 + self.late.get(p, .03), n, p) for n in range(200) for p in self.others)
            for at, n, p in todo:
                a, b = self.stops.get(p, (99, 99)); wait = self.start / 1000 + at - time.time()
                if wait < -.3 or a <= n / 10 < b: continue
                time.sleep(max(0, wait))
                if self.cut and at > self.cut: self.cut = None; ws.c.shutdown(socket.SHUT_RDWR); return
                ws.say(type='numbers', time=time.time() * 1000, runId=self.shows, players=[{'playerId': p, 'songTime': n / 10 + .003, 'score': (n + 1) * 1000 + int(p[1]), 'maxSoFar': (n + 1) * 2000, 'combo': n, 'misses': 0, 'health': 1, 'failed': False, 'paused': False}])
        except OSError: pass
def moments(m, s):
    """[(when it was shown, which tenth of a second, who is waiting)], once it is sure that all in it are of that one, the player's own too."""
    own = {}
    for l in m.of('live'): own[int(l['songTime'] * 10 + 1e-6)] = l['score']
    out = []
    for e in seen(s):
        n = {l['id'][:2] if l['id'] != 'p0' else 'p': l['numbers'] for l in e['lanes']}; k = {int(v) // 1000 - 1 for p, v in n.items() if p != 'p' and v != 'waiting'}
        if not k: continue
        check('all of one moment', len(k) == 1 and (max(k) not in own or n['p'] == str(own[max(k)])), (n, own.get(max(k)))); out.append((e['at'], max(k), [p for p, v in n.items() if v == 'waiting']))
    check('never back', all(a[1] <= b[1] for a, b in zip(out, out[1:])), out); return out
m = Scores(); lanes(m, 4000, None); a = moments(m, s); check('without having chosen', len(m.watches) == 1 and m.watches[0].head.get('x-beside') == '1' and m.watched[0] == {'type': 'watch', 'matchId': 'm1', 'have': [], 'picture': False}, m.watched)
check('nearly every tenth', len({k for _, k, _ in a}) > 30, a); wait = sorted(at - m.start - k * 100 for at, k, _ in a); check('at once', wait[len(wait) // 2] < 70, wait); check('nobody missing', not any(w for _, _, w in a[3:]), a)
check('no lanes', not any(l['here'] for e in seen(s) for l in e['lanes'])); check('places and a lead', seen(s)[-1]['lead'] != '' and all(l['place'] for l in seen(s)[-1]['lanes']), seen(s)[-1])
t = [x['songTime'] for x in m.of('live')]; check('live once in every tenth, at its beginning', len(t) > 35 and len({int(x * 10 + 1e-6) for x in t}) == len(t) and sorted(x * 10 % 1 for x in t if x > .05)[len(t) // 2] < .3, t)
check('gone before the result', m.gone and m.gone[0] < m.result + .02); check('nothing is made in its frames', last(s, 'alone')['made'] == 0, last(s, 'alone')); err = s.end(); check('it is said how late', err.count("Everybody's scores: shown ") == 1 and 'WARN' not in err, err)
# one is later than the rest: all wait for them. Much later, or silent for a while: nobody does
m = Scores(late={'p3': .4}); lanes(m, 4000, 'scores'); a = moments(m, s); wait = sorted(at - m.start - k * 100 for at, k, _ in a); check('all as late as the last', 380 < wait[len(wait) // 2] < 480 and not any(w for _, k, w in a if k > 5), a); s.end()
m = Scores(stops={'p4': (1, 4)}); lanes(m, 6000, 'scores'); a = moments(m, s); check('not waited for, and back again', any(w == ['p4'] for _, k, w in a if 26 < k < 39) and a[-1][1] > 55 and not a[-1][2], a); s.end()
m = Scores(cut=1.5); lanes(m, 4000, 'scores'); a = moments(m, s); check('lost and found', len(m.watches) == 2 and m.watched[1].get('picture') is False and a[-1][1] > 35 and not a[-1][2], (m.watched, a[-1])); s.end()
good.instead = lambda h: b'HTTP/1.1 409 Conflict\r\n\r\n' if h[':path'] == '/mod/watch' else None; m = Scores(); lanes(m, 1500, 'scores'); check('409: nobody there', not m.watches and all(l['numbers'] == 'waiting' for e in seen(s) for l in e['lanes'] if l['id'] != 'p0')); s.end(); good.instead = None
m = Scores(); lanes(m, 5000, 'scores', frameMs=30); check('let go of too', seen(s)[-1]['hidden'] and last(s, 'alone')['letGo']); s.end()

# by itself, once the player has said yes
class Logs(Site):
    """One that takes logs, or says why not."""
    def __init__(self, answer=(200, b'{"kept":true}'), **k):
        super().__init__(can=('look', 'watch', 'manage', 'logs'), **k); self.answer, self.got = answer, []
    def http(self, method, path, h, body, c):
        if not path.startswith('/mod/logs/'): return super().http(method, path, h, body, c)
        a = self.answer; self.got.append((method, path[10:], h, body.decode('utf-8'), time.time()))
        return a(c) if callable(a) else a
class Bare(Logs):
    def socket(self, ws):
        while True:
            x = ws.read()
            if x['type'] == 'hello': self.said.append(x); ws.say(type='welcome', protocol=3, linked=False, time=1, site=self.site)
            if x['type'] == 'link.new': ws.say(type='link.code', linkId='idid', secret='sesese', code='K7PX4M', expiresAt=0)
QUICK = {'SIM_LOG_EVERY': '400', 'SIM_LOG_GAP': '150'}
def choice(s): p = s.dir + '/send-logs.txt'; return open(p).read() if os.path.exists(p) else None
def idof(s, n=''): return re.match(r'\S+ INFO  Start ([0-9a-f-]{36})$', logged(s, n).split('\n')[0]).group(1)
def size(s, n=''): return os.path.getsize('%s/logs/log%s.txt' % (s.dir, n))
def still(m, s=.9): time.sleep(1.5); n = len(m.got); time.sleep(s); return len(m.got) == n # nothing more comes, once the clock is known and said
m = Logs(); s = Sim(good, m, env=QUICK); met(m)
check('never asked', room('sites')['logs'] == 'ask' and still(m) and not m.got and choice(s) is None); check('asked', room('asklogs')['log'])
o = room('logs off'); check('no, and back to the list', o['logs'] == 'off' and not o['log'] and o['sites']); until('written', lambda: choice(s) == 'off\n'); check('no is no', still(m) and not m.got)
s.tell('log secret Bearer %s and %s in /home/anna/ModData/com.beatgames.beatsaber/x' % (KEY, KEY)); s.tell('log ünï\u2028 😀'); room('asklogs'); check('yes', room('logs on')['logs'] == 'on'); until('at once', lambda: m.got, 1)
method, id, h, body, _ = m.got[0]
check('as agreed', method == 'PUT' and id == idof(s) and h['content-type'].startswith('text/plain') and int(h['content-length']) == len(body.encode()) and h['authorization'] == 'Bearer ' + KEY and h['x-game'] == 'quest 0.1.1 1.40.8_7379', h)
check('whole, without the key', body.split('\n')[0].endswith('INFO  Start ' + id) and KEY not in body and 'secret Bearer ... and ... in .../com.beatgames.beatsaber/x' in body and 'anna' not in body and '😀' in body, body[-600:])
check('nothing new: not again', still(m)); check('how much is there', choice(s) == 'on\n%s %d\n' % (id, size(s)), choice(s)); n = len(m.got)
s.tell('log it grew'); until('again', lambda: len(m.got) == n + 1, 2); check('all of it, by the same name', m.got[-1][1] == id and 'it grew' in m.got[-1][3] and m.got[-1][3].startswith(body[:200])); check('and quiet', still(m))
check('never two at once', all(b[4] - a[4] > .14 for a, b in zip(m.got, m.got[1:])))
# off needs no question, and is at once; what is on its way is broken off
gone = []
def hangs(c):
    try:
        while c.recv(1000): pass
    except OSError: pass
    gone.append(time.time())
m.answer = hangs; n = len(m.got); s.tell('log more'); until('on its way', lambda: len(m.got) > n); t = time.time(); o = room('asklogs'); check('off', o['logs'] == 'off' and not o['log']); check('broken off', until('let go', lambda: gone)[0] - t < 1)
until('written', lambda: choice(s) == 'off\n'); m.answer = (200, b'{"kept":true}'); s.tell('log private'); check('nothing more', still(m) and 'private' not in m.got[-1][3]); s.p.kill(); s.p.wait() # (the key is in this one: we said it)

# a crash in the first moment, before anything was sent: the next start brings it, the older first; and never one that nobody said yes to
d = tempfile.mkdtemp(dir=tmp); open(d + '/device.key', 'w').write(KEY); os.mkdir(d + '/logs'); open(d + '/logs/log.txt', 'w').write('2026-12-23T20:00:00.000Z INFO  Start 00000000-0000-4000-8000-000000000001\n2026-12-23T20:00:00.001Z INFO  This is Somebody Else (p2), match m1\nnot for you\n')
open(d + '/send-logs.txt', 'w').write('on\n00000000-0000-4000-8000-000000000009 17\nrubbish\n../../x 3\n')
p = subprocess.Popen([*run_with, os.path.join(build, 'core-sim'), 'wss://localhost:1/mod/ws', d], stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, text=True)
until('on the list before anything else', lambda: ' 0\n' in open(d + '/send-logs.txt').read()); p.stdin.write('log last words\n'); p.stdin.flush(); until('said', lambda: 'last words' in open(d + '/logs/log.txt').read()); p.kill(); p.wait()
m = Logs(); s = Sim(good, m, d, env=QUICK); until('both', lambda: len(m.got) >= 2); check('the crashed one first, whole', m.got[0][1] == idof(s, '.1') and 'last words' in m.got[0][3]); check('then this one', m.got[1][1] == idof(s) and 'ended without closing' in m.got[1][3])
check('and no other', still(m) and {g[1] for g in m.got} == {idof(s), idof(s, '.1')} and choice(s) == 'on\n%s %d\n%s %d\n' % (idof(s, '.1'), size(s, '.1'), idof(s), size(s)), (choice(s), size(s, '.1'), size(s), [(g[1], len(g[3])) for g in m.got], logged(s))); check('the old one once', sum(g[1] == idof(s, '.1') for g in m.got) == 1)
# unlinked: forgotten, for the next one may be somebody else
m.ws.say(type='unlinked'); until('forgotten', lambda: choice(s) is None); check('asked again', room('sites')['logs'] == 'ask' and still(m)); s.end()

# a yes is for the older ones too: this player's and nobody's, not somebody else's
def begun(d, n, *lines, start=None):
    os.makedirs(d + '/logs', exist_ok=True); i = start or '00000000-0000-4000-8000-%012d' % n
    open('%s/logs/log.%d.txt' % (d, n) if n else d + '/logs/log.txt', 'w').write(''.join('2026-12-23T20:00:00.000Z INFO  %s\n' % l for l in ('Start ' + i, *lines))); return i
def fresh(answer=None, key=KEY):
    d = tempfile.mkdtemp(dir=tmp)
    if key: open(d + '/device.key', 'w').write(key)
    if answer: open(d + '/send-logs.txt', 'w').write(answer)
    return d
ids = lambda m: [g[1] for g in m.got]
d = fresh('off\n'); mine = begun(d, 9, 'This is Erin (x) (p), match m1', 'the trouble'); theirs = begun(d, 2, 'This is Erin (p), match m1', 'This is Somebody Else (p2), match m1', 'not for you'); nobodys = begun(d, 1, 'A code to link with is shown'); bare = begun(d, 0, 'This is P (p), match', 'no match then')
m = Logs(); s = Sim(good, m, d, env=QUICK); met(m); s.tell('log before the yes'); check('no is no', still(m) and not m.got and choice(s) == 'off\n'); room('sites'); room('asklogs'); room('logs on'); until('four of the five', lambda: len(m.got) >= 4); check('and quiet', still(m))
check('oldest first, each once', ids(m)[:4] == [mine, nobodys, bare, idof(s)] and set(ids(m)[4:]) <= {idof(s)}, ids(m)); check('each whole', 'the trouble' in m.got[0][3] and 'before the yes' in m.got[3][3]); check("somebody else's stays", theirs not in choice(s) and choice(s).count('\n') == 5, choice(s)); check('named as the server reads it', re.search(r'^\S+ INFO {2}This is P \(p\), match$', logged(s), re.M))
# off for a start, on in the next one: what happened meanwhile, and all of before again
room('asklogs'); until('off', lambda: choice(s) == 'off\n'); s.end(); m = Logs(); s = Sim(good, m, d, env=QUICK); met(m); s.tell('log while it was off'); time.sleep(1); off = idof(s); check('nothing', not m.got); s.end()
m = Logs(); s = Sim(good, m, d, env=QUICK); met(m); check('still off', still(m) and not m.got); room('asklogs'); room('logs on'); until('that too', lambda: any(g[1] == off and 'while it was off' in g[3] for g in m.got) and idof(s) in ids(m)); check("still not somebody else's", still(m) and theirs not in ids(m)); s.end()
# nobody is linked: only what is nobody's. Then somebody is: theirs come, the others do not
m = Bare(); d = fresh('off\n', None); mine = begun(d, 3, 'This is P (p), match m1'); theirs = begun(d, 2, 'This is Else (p2), match m1'); nobodys = begun(d, 1, 'x'); s = Sim(good, m, d, env=QUICK); until('met', lambda: m.said); time.sleep(.2); room('asklogs'); room('logs on'); until('two', lambda: len(m.got) >= 2); check("nobody's, and this one", still(m) and set(ids(m)) == {nobodys, idof(s)}, ids(m)); s.end()
open(d + '/device.key', 'w').write(KEY); m = Logs(); s = Sim(good, m, d, env=QUICK); until('mine now', lambda: mine in ids(m)); check('and no other', still(m) and theirs not in ids(m)); s.end()
# the very first start of all ends at once, never linked, never asked. The next one links, says yes, and it is there
d = fresh(None, None); p = subprocess.Popen([*run_with, os.path.join(build, 'core-sim'), 'wss://localhost:1/mod/ws', d], stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, text=True); p.stdin.write('log my first and last words\n'); p.stdin.flush()
until('said', lambda: os.path.exists(d + '/logs/log.txt') and 'last words' in open(d + '/logs/log.txt').read()); p.kill(); p.wait(); check('nobody was asked', not os.path.exists(d + '/send-logs.txt')); open(d + '/device.key', 'w').write(KEY)
m = Logs(); s = Sim(good, m, d, env=QUICK); met(m); check('nor sent without a yes', still(m) and not m.got); room('logs on'); until('both', lambda: len(m.got) >= 2); check('the first crash of all arrives', m.got[0][1] == idof(s, '.1') and 'my first and last words' in m.got[0][3] and m.got[1][1] == idof(s) and 'ended without closing' in m.got[1][3]); s.end()

# what goes wrong is said once, tried again, and does not make the log grow by itself
for bad in ((503, b'{"error":"The server is busy. Try again in a moment."}'), (429, b'{"error":"That is enough for today."}'), (500, b'<html>'), (302, b''), (200, b'{}'), (200, b'nonsense'), (lambda c: None), (lambda c: c.sendall(b'HTTP/1.1 200 OK\r\nContent-Length: 50\r\n\r\n{"kept"'))):
    m = Logs(bad); d = tempfile.mkdtemp(dir=tmp); open(d + '/device.key', 'w').write(KEY); open(d + '/send-logs.txt', 'w').write('on\n'); s = Sim(good, m, d, env=QUICK); until('tried again', lambda: len(m.got) >= 4); check('said once', logged(s).count('could not be sent') == 1, logged(s)); check('nothing is taken for there', choice(s).endswith(' 0\n'))
    m.answer = (200, b'{"kept":true}'); until('works again', lambda: 'Logs can be sent again' in m.got[-1][3]); check('then it is quiet', still(m) and logged(s).count('can be sent again') == 1 and choice(s).endswith(' %d\n' % size(s))); s.end()
for bad in ((404, b'Not found'), (413, b'{"error":"It is too long."}')):
    m = Logs(bad); d = tempfile.mkdtemp(dir=tmp); open(d + '/device.key', 'w').write(KEY); open(d + '/send-logs.txt', 'w').write('on\n'); s = Sim(good, m, d, env=QUICK); until('tried', lambda: m.got); s.tell('log more'); check('%d: not again' % bad[0], still(m) and len(m.got) == 1); s.end()

# a site that takes none; and without a link, from the list
good.seen.clear(); m = Site(); d = tempfile.mkdtemp(dir=tmp); open(d + '/device.key', 'w').write(KEY); open(d + '/send-logs.txt', 'w').write('on\n'); s = Sim(good, m, d, env=QUICK); met(m); room('sites'); o = room('asklogs'); check('no logs, no question', not o['log'] and o.get('logs') is None); time.sleep(.6); check('nothing goes there', not any('/logs/' in p for p, _ in good.seen)); s.end()
m = Bare(); s = Sim(good, m, tempfile.mkdtemp(dir=tmp), env=QUICK); until('met', lambda: m.said); time.sleep(.2); room('sites'); room('asklogs'); room('logs on'); until('sent', lambda: m.got); check('without a key', 'authorization' not in m.got[0][2]); check('neither code nor secret', 'K7PX4M' not in m.got[0][3] and 'sesese' not in m.got[0][3] and 'A code to link with is shown' in m.got[0][3]); s.end()

# another site has its own answer, and gets nothing of it
m = Logs(); s = Sim(good, m, env=QUICK); met(m); o = Logs(name='Other'); other.socket, other.handle = o.socket, o.http; there = 'localhost:%d' % other.port; room('asklogs'); room('logs on'); until('sent', lambda: m.got); answer(s, 'add ' + there, 'added'); answer(s, 'use ' + there, 'used'); until('there', lambda: o.of('hello')); time.sleep(.2)
n = len(m.got); check('not asked there yet', room('sites')['logs'] == 'ask' and still(o) and not o.got and len(m.got) == n); room('asklogs'); room('logs on'); until('there too', lambda: o.got); s.tell('use bs.treyo.dev'); until('back', lambda: m.conns == 2); until('as it was', lambda: len(m.got) > n); check('on', room('sites')['logs'] == 'on'); s.end()

# a run of the player's own: what is on its way is broken off at once, the question closes, nothing in all of it, and after it the rest
m = Logs(); s = Sim(good, m, songMs=1200, env=QUICK); met(m); room('sites'); room('asklogs'); room('logs on'); until('sent', lambda: m.got); check('quiet', still(m)); gone.clear(); m.answer = hangs; n = len(m.got); s.tell('log more'); until('on its way', lambda: len(m.got) > n); t = time.time(); m.state('loading')
until('loaded', lambda: m.says('loaded')); check('broken off', until('let go', lambda: gone)[0] - t < 1); m.answer = (200, b'{"kept":true}'); n = len(m.got); check('closed', not last(s, 'open')['log'] and not room('starttyping')['sites'])
m.state('entering'); until('ready', lambda: m.says('ready')); m.state('starting', enter=True, startAt=int(time.time() * 1000) + 300); until('over', lambda: s.has('ended')); check('nothing in it', len(m.got) == n); until('a result', lambda: m.of('result')); m.run = None; m.state()
until('after it', lambda: len(m.got) > n); until('with the song in it', lambda: 'Over: clear' in m.got[-1][3] and 'arrived and counts' in m.got[-1][3]); check('and quiet', still(m)); check('not taken for a fault', 'could not be sent' not in logged(s)); s.end()
m = Logs(); s = Sim(good, m, env=QUICK); met(m); room('sites'); check('open', room('asklogs')['log']); m.state('loading'); until('loads', lambda: s.has('load')); time.sleep(.1); s.tell('room asklogs'); time.sleep(.2); check('closed, and does not open', not last(s, 'open')['log']); s.end()

# ------------------------------------------------------------ newer versions: only signed ones, only when wanted, only in the menu
import random, re
def signing(n, bits='3072'): openssl('genrsa', '-out', n + '.key', bits); return base64.b64encode(bytes.fromhex(subprocess.run(['openssl', 'rsa', '-in', n + '.key', '-noout', '-modulus'], cwd=tmp, capture_output=True, text=True).stdout.strip().split('=')[1])).decode()
MODKEY, ELSE = signing('mod'), signing('else')
def sign(data, by='mod', how='-sha256', *more): open(tmp + '/said', 'wb').write(data); openssl('dgst', how, *more, '-sign', by + '.key', '-out', 'sig', 'said'); return open(tmp + '/sig', 'rb').read()
def signed(data, sig, key=MODKEY): open(tmp + '/said', 'wb').write(data); open(tmp + '/sig', 'wb').write(sig); return exe('core-test', 'signed', key, tmp + '/said', tmp + '/sig')
said = b'{"version":"0.1.1","files":{}}'; g = sign(said); N = int.from_bytes(base64.b64decode(MODKEY), 'big')
check('signed by us', signed(said, g) == 'yes 0.1.1', signed(said, g))
def raw(block): d = int(re.sub(r'[\s:]', '', re.search(r'privateExponent:([\s0-9a-f:]+)', subprocess.run(['openssl', 'rsa', '-in', 'mod.key', '-noout', '-text'], cwd=tmp, capture_output=True, text=True).stdout).group(1)), 16); return pow(int.from_bytes(block, 'big'), d, N).to_bytes(384, 'big')
info = bytes.fromhex('3031300d060960864801650304020105000420') + hashlib.sha256(said).digest()
check('the same made by hand', raw(b'\0\1' + b'\xff' * (381 - len(info)) + b'\0' + info) == g)
for what, sig in {'nothing': b'', 'short': g[:-1], 'long': g + b'\0', 'zeros': bytes(384), 'one': bytes(383) + b'\1', 'ones': b'\xff' * 384, 'altered': g[:200] + bytes([g[200] ^ 1]) + g[201:], 'the first byte': bytes([g[0] ^ 128]) + g[1:], 'by somebody else': sign(said, 'else'), 'the same and the modulus': (int.from_bytes(g, 'big') + N).to_bytes(385, 'big'),
    'SHA-1': sign(said, 'mod', '-sha1'), 'SHA-512': sign(said, 'mod', '-sha512'), 'PSS': sign(said, 'mod', '-sha256', '-sigopt', 'rsa_padding_mode:pss'), 'short padding, rubbish after it': raw(b'\0\1' + b'\xff' * 8 + b'\0' + info + b'\x5a' * (373 - len(info))),
    'rubbish in the padding': raw(b'\0\1' + b'\xff' * (380 - len(info)) + b'\xfe\0' + info), 'the kind for secrets': raw(b'\0\2' + b'\xff' * (381 - len(info)) + b'\0' + info), 'no hash named': raw(b'\0\1' + b'\xff' * 349 + b'\0' + hashlib.sha256(said).digest())}.items(): check('not signed: ' + what, signed(said, sig).startswith('no: it is not signed by us'), signed(said, sig))
for d in (said + b' ', said[:-1], said.replace(b'0.1.1', b'0.1.2'), b''): check('not what was signed', signed(d, g).startswith('no: it is not signed'))
check('a key that is none', signed(said, g, 'rubbish!').startswith('no') and signed(said, g, base64.b64encode(b'\0' * 384).decode()).startswith('no'))
OURS = re.search(r'Ours = "([^"]+)"', open(os.path.join(here, '../core/Updates.hpp')).read()).group(1); check('our key, the same as in the PC mod', len(base64.b64decode(OURS)) == 384 and OURS in open(os.path.join(here, '../../pc/Core/Updates.cs')).read())

class Releases:
    """Where the releases are, as GitHub has them: "latest" leads to a version, and that to another place."""
    def __init__(self): self.there, self.asked, self.slow, self.to, self.s = {}, [], 0, None, Server('good'); self.s.handle = self.answer; self.home = 'https://localhost:%d/releases/' % self.s.port
    def answer(self, method, path, h, body, c):
        if path.startswith('/kept/'): what = self.there.get(path[6:].split('?')[0])
        else:
            path = path[len('/releases/'):]; self.asked.append(path); check('no key goes there', 'authorization' not in h)
            what = self.there.get(path)
            if what is not None: c.sendall(('HTTP/1.1 302 Found\r\nLocation: %s\r\nContent-Length: 5\r\n\r\nthere' % (self.to or '/kept/%s?x=' + 'y' * 900).replace('%s', path)).encode()); return
        if what is None: return 404, b'no'
        n = len(what) // 2 if self.slow and '/v' in path else len(what)
        c.sendall(b'HTTP/1.1 200 OK\r\nContent-Length: %d\r\n\r\n' % len(what) + what[:n])
        if n < len(what): time.sleep(self.slow); c.sendall(what[n:])
    count = lambda self, start='': sum(a.startswith(start) for a in self.asked)
    def put(self, v, by='mod', platform='quest 1.40.8', instead=None, name='libonefifteen.so', size=None):
        mod = random.Random(v).randbytes(100000)
        d = json.dumps({'version': v, 'later': 1, 'files': {'pc 1.40.8': {'name': 'OneFifteen.dll', 'size': 5, 'sha256': 'x'}, platform: {'name': name, 'size': size or len(mod), 'sha256': hashlib.sha256(mod).hexdigest()}}}).encode()
        self.there.update({'latest/download/update.json': d, 'latest/download/update.sig': sign(d, by), 'download/v%s/libonefifteen.so' % v: instead if instead is not None else mod}); return mod
OLD = b'the version before' * 1000
def updater(r, d=None, m=None, version='0.1.0', **env):
    global s
    if not d: d = tempfile.mkdtemp(dir=tmp); open(d + '/device.key', 'w').write(KEY); os.mkdir(d + '/loader'); open(d + '/loader/libonefifteen.so', 'wb').write(OLD)
    m = m or Site(); s = Sim(good, m, d, env={'SIM_RELEASES': r.home, 'SIM_RELEASE_KEY': MODKEY, 'SIM_VERSION': version, **env}); met(m); return m
def its(name='loader/libonefifteen.so'): p = s.dir + '/' + name; return open(p, 'rb').read() if os.path.exists(p) else None
now = lambda k: room('nothing')[k]
def yes(): room('sites'); check('asked first', room('askupdates')['update']); o = room('update on'); check('yes', o['updates'] == 'on' and not o['update'])
r = Releases(); m = updater(r); mod = r.put('0.1.1'); until('there is one', lambda: now('newest') == '0.1.1'); check('never asked: it only says so', now('updates') is None and now('ready') is None)
room('sites'); room('askupdates'); room('update off'); time.sleep(.6); check('no is no', r.count('download/') == 0 and its() == OLD and its('updates.txt') == b'off\n' and now('newest') == '0.1.1')
yes(); until('there for the next start', lambda: now('ready') == '0.1.1'); check('whole', its() == mod and its('update-before.bin') == OLD and its('update-trial.txt') == b'0.1.1 0\n' and its('update.part') is None and os.listdir(s.dir + '/loader') == ['libonefifteen.so']); time.sleep(.7); check('once is enough', r.count('download/') == 1)
mod = r.put('0.1.2'); until('a newer one takes its place', lambda: now('ready') == '0.1.2'); check('and the way back stays', its() == mod and its('update-before.bin') == OLD)
o = room('askupdates'); check('off needs no question', o['updates'] == 'off' and not o['update']); until('taken back', lambda: now('ready') is None and its() == OLD); check('nothing is left', its('update-before.bin') is None and its('update-trial.txt') is None)
yes(); until('and yes again', lambda: now('ready') == '0.1.2'); d = s.dir; s.end()
# the next start is the new one. It gets to the menu: the one before goes
m = updater(r, d, version='0.1.2'); check('the answer is kept', now('updates') == 'on' and now('ready') is None); until('it works', lambda: its('update-before.bin') is None and its('update-trial.txt') is None); time.sleep(.5); check('and stays', its() == mod); s.end()
# one that never gets there: twice, then the one before is back, and it is not fetched again until the player says yes anew
r.put('0.1.3'); m = updater(r, d, version='0.1.2'); until('ready', lambda: now('ready') == '0.1.3'); s.end(); new = its()
for i in range(2): updater(r, d, version='0.1.3', SIM_SETTLE='60000'); check('it tries', 'first start of 0.1.3' in ''.join(s.err) and its() == new); s.end()
p = subprocess.run([*run_with, os.path.join(build, 'core-sim'), 'wss://localhost:1/mod/ws', d], env={**os.environ, 'SIM_VERSION': '0.1.3'}, capture_output=True, text=True); check('off, and the one before is back', p.returncode == 3 and its() == mod, p.stderr)
n = r.count('download/'); m = updater(r, d, version='0.1.2'); until('it says so', lambda: now('newest') == '0.1.3'); time.sleep(.6); check('not again', r.count('download/') == n and its() == mod); room('sites'); room('askupdates'); yes(); until('until they say so', lambda: now('ready') == '0.1.3'); s.end()
# this once, whatever the answer to always is
for no in (False, True):
    r = Releases(); r.slow = .3; m = updater(r, SIM_EVERY='60000'); until('it has looked', lambda: r.count('latest/') > 0); time.sleep(.3); mod = r.put('0.1.1')
    if no: room('sites'); room('askupdates'); room('update off')
    room('sites'); until('looked at again', lambda: now('newest') == '0.1.1'); check('it only says there is one', now('updating') is None and r.count('download/') == 0)
    check('said at once', room('updatenow')['updating'] == 'now'); room('updatenow'); until('there for the next start', lambda: now('ready') == '0.1.1'); until('done', lambda: now('updating') is None); time.sleep(.3)
    check('once, and the answer is what it was', its() == mod and its('update-before.bin') == OLD and r.count('download/') == 1 and now('updates') == ('off' if no else None)); s.end()
r = Releases(); r.put('0.1.1', instead=bytes(100000)); m = updater(r); until('there is one', lambda: now('newest') == '0.1.1'); room('updatenow'); until('it did not come, and that is said', lambda: now('updating') == 'failed'); check('the old one stays', its() == OLD and now('ready') is None)
mod = r.put('0.1.1'); room('updatenow'); until('and it comes', lambda: now('ready') == '0.1.1'); check('whole', its() == mod and now('updating') is None); s.end()
# what must never be taken
def changed(x): x.put('0.1.1'); k = 'latest/download/update.json'; x.there[k] = x.there[k].replace(b'0.1.1', b'0.1.2')
def without(x, sig): x.put('0.1.1'); x.there['latest/download/update.sig'] = sig
for what, put in {'signed by somebody else': lambda x: x.put('0.1.1', 'else'), 'changed after it was signed': changed, 'an empty signature': lambda x: without(x, b''), 'no signature': lambda x: without(x, None), 'another file than was signed': lambda x: x.put('0.1.1', instead=bytes(100000)), 'half a file': lambda x: x.put('0.1.1', instead=bytes(50000)),
    'a longer file': lambda x: x.put('0.1.1', instead=bytes(200000)), 'a name that leads elsewhere': lambda x: x.put('0.1.1', name='../v0.1.1/libonefifteen.so'), 'far too large': lambda x: x.put('0.1.1', size=1 << 30), 'for another version of the game': lambda x: x.put('0.1.1', platform='quest 1.42.0'), 'for PC': lambda x: x.put('0.1.1', platform='pc 1.40.8'), 'the same version': lambda x: x.put('0.1.0'), 'an older version': lambda x: x.put('0.0.9'), 'nothing at all': lambda x: None,
    'without encryption': lambda x: (x.put('0.1.1'), setattr(x, 'to', 'http://localhost:%d/kept/%%s' % plain.port)), 'another kind of address': lambda x: (x.put('0.1.1'), setattr(x, 'to', 'file:///%s')), 'in circles': lambda x: (x.put('0.1.1'), setattr(x, 'to', '/releases/%s'))}.items():
    r = Releases(); put(r); m = updater(r); yes(); until('looked twice', lambda: r.count('latest/download/update.json') >= 2); time.sleep(.1); check('never taken: ' + what, its() == OLD and now('ready') is None and its('update.part') is None and its('update-trial.txt') is None); s.end()
# a match comes in the middle of it
r = Releases(); r.slow = 1.5; mod = r.put('0.1.1'); m = updater(r); yes(); until('half of it is here', lambda: r.count('download/') == 1); time.sleep(.2); m.state('loading'); until('loads', lambda: s.has('load')); time.sleep(.1); n = r.count(); time.sleep(2); check('it stops at once, and nothing is asked for in it', its() == OLD and now('ready') is None and r.count() == n)
r.slow = 0; m.run = None; m.state(); until('and goes on after it', lambda: now('ready') == '0.1.1'); check('whole', its() == mod); s.end()
# it cannot be written: the old one stays, it is said, and not fetched over and over
if os.getuid():
    r = Releases(); r.put('0.1.1'); m = updater(r); os.chmod(s.dir + '/loader', 0o555); yes(); until('said', lambda: any('could not be put in its place' in l for l in s.err)); time.sleep(.6); check('the old one stays', its() == OLD and now('ready') is None and now('newest') == '0.1.1' and r.count('download/') == 1 and not any(its(f) for f in ('update.part', 'update-trial.txt', 'update-before.bin'))); os.chmod(s.dir + '/loader', 0o755); s.end()
r = Releases(); r.put('0.1.1'); m = updater(r, SIM_FIXED='1'); until('only said', lambda: now('newest') == '0.1.1'); room('sites'); check('no question', not room('askupdates')['update'] and now('updates') is None and r.count('download/') == 0); s.end()

print('net: ok,', ok, 'checks', flush=True)
os._exit(0)
