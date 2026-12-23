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
z = z.getvalue(); H = 'a' * 40; served = {'map': z}
def files(method, path, h, body, c):
    check('the key is in the header', h.get('authorization') == 'Bearer of15_test')
    return (200, served['map']) if path == '/mod/maps/%s.zip' % H else (200, b'jpg') if path == '/mod/covers/' + H else (404, b'')
good.handle = files
def get(d): return exe('core-test', 'map', tmp + '/ours.pem', 'wss://localhost:%d/mod/ws' % good.port, H, d).split('\n')
d = tmp + '/files'; os.mkdir(d); a = get(d)
check('a map comes', 'done:' in a and '100%' in a and 'cover:3' in a, a)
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
    def __init__(self, server, match, folder=None, **settings):
        server.socket, server.handle = match.socket, match.http
        self.dir = folder or tempfile.mkdtemp(dir=tmp)
        if not folder: open(self.dir + '/device.key', 'w').write(KEY + '\n')
        self.p = subprocess.Popen([*run_with, os.path.join(build, 'core-sim'), 'wss://localhost:%d/mod/ws' % server.port, self.dir], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env={**os.environ, 'SIM_CA': tmp + '/ours.pem'})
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
    if os.path.exists(tsx := os.path.join(here, '../../../bscompstats/packages/mod/dist/play.js')):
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
check('hello', m.hellos[0]['protocol'] == 2 and m.hellos[0]['fresh'] and m.hellos[0]['mod']['platform'] == 'quest')
check('numbers four times a second', 9 <= sum(x['type'] == 'live' for x in m.said) <= 14)

# the line goes again and again, once for all of the second half; batches get lost on the way
m = Match(); m.drop_after = 3; s = Sim(good, m, songMs=5000); play(m, s); time.sleep(2.5); s.tell('away'); m.drop_after = None
e = until('the song goes on alone', lambda: s.has('ended')); check('for exactly as long', abs(e['at'] - s.has('began')['at'] - 5000) < 60)
until('the result is on the disk', lambda: os.listdir(s.dir + '/results')); check('no replay before its result was confirmed', not m.calls)
m.ignore = 5; s.tell('back'); whole(m, 5); after(m, s); s.end()
check('dropped often', m.conns > 4, m.conns); check('says it is back, not new', not m.hellos[-1]['fresh'] and m.hellos[-1]['unsent'] == [R])

# nothing is confirmed: at most 32 batches ahead, and the rest once it is
m = Match(); m.confirm = False; s = Sim(good, m, songMs=11000); play(m, s); time.sleep(9.5)
check('no more than 32 unconfirmed', len(m.batches) == 32, len(m.batches))
m.confirm = True; m.ws.say(type='live.have', runId=R, next=32); whole(m, 11); s.end()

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
print('net: ok,', ok, 'checks', flush=True)
os._exit(0)
