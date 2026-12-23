"""Writes protocol/examples. Run it after changing the protocol; the files are what the mods are tested against."""
import json, os, copy, struct, hashlib
d=os.path.join(os.path.dirname(os.path.abspath(__file__)),'protocol','examples')
def w(n,o): open(os.path.join(d,n+'.json'),'w').write(json.dumps(o,indent=2,ensure_ascii=False)+'\n')
R='run_0000000000000000000001'; H='a1b2c3d4e5f60718293a4b5c6d7e8f9001122334'; H2='00112233445566778899aabbccddeeff00112233'; U='3f2b8c1e-5d47-4a0c-9b1e-6a7f0c2d9e11'
w('game.hello',{'type':'hello','protocol':2,'mod':{'version':'0.1.0','platform':'pc','gameVersion':'1.40.8'},'account':{'id':'76561190000000001','name':'Example'},'fresh':True,'runId':None,'unsent':[]})
w('game.hello.again',{'type':'hello','protocol':2,'mod':{'version':'0.1.0','platform':'quest','gameVersion':'1.40.8_7379'},'account':None,'fresh':False,'runId':R,'unsent':['run_0000000000000000000000']})
w('game.hello.old',{'type':'hello','protocol':1,'mod':{'version':'0.1.0','platform':'pc','gameVersion':'1.40.8'},'account':None,'fresh':True,'runId':None,'unsent':[]})
w('game.link.new',{'type':'link.new'})
w('game.link.resume',{'type':'link.resume','linkId':'link_1','secret':'not-a-real-secret'})
w('game.take',{'type':'take'}); w('game.unlink',{'type':'unlink'}); w('game.ping',{'type':'ping','t':123456.5})
w('game.progress.downloading',{'type':'progress','runId':R,'state':'downloading','percent':42})
w('game.progress.loaded',{'type':'progress','runId':R,'state':'loaded'})
w('game.progress.failed',{'type':'progress','runId':R,'state':'failed','error':'The map could not be downloaded.'})
w('game.live',{'type':'live','runId':R,'songTime':61.25,'score':402113,'maxSoFar':431250,'combo':118,'misses':2,'health':0.93,'failed':False,'paused':False})
w('game.result',{'type':'result','id':U,'runId':R,'end':'clear','hash':H,'score':851234,'maxScore':900000,'shownScore':851234,'failed':False,'modifiers':['NF'],'goodCuts':798,'badCuts':1,'misses':1,'bombs':0,'walls':0,'maxCombo':512,'pauses':0,'songTime':150.2,'startedAt':1767999600000,'endedAt':1767999750200})
w('server.welcome',{'type':'welcome','protocol':2,'linked':True,'time':1767999590000})
w('server.update',{'type':'update','message':'This version of One Fifteen is too old for the tournament. Get the new one at bs.treyo.dev.'})
w('server.link.code',{'type':'link.code','linkId':'link_1','secret':'not-a-real-secret','code':'K7PX4M','expiresAt':1768000200000})
w('server.link.asked',{'type':'link.asked','linkId':'link_1','by':'Vee'})
w('server.link.expired',{'type':'link.expired','linkId':'link_1'})
w('server.linked',{'type':'linked','key':'of15_'+'x'*43,'player':'Erin'})
w('server.unlinked',{'type':'unlinked'})
w('server.pong',{'type':'pong','t':123456.5,'time':1767999590123})
w('server.ack',{'type':'ack','id':U,'counted':True,'reason':None})
w('server.ack.not-counted',{'type':'ack','id':U,'counted':False,'reason':'An organiser stopped this map.'})
w('server.error',{'type':'error','message':'That message could not be read.'})
P=lambda i,n,**k:{'id':i,'name':n,'avatar':None,**k}
def m(i,h,n,st='open',team=None,order=None,**k):
    o={'id':i,'hash':h,'difficulty':'ExpertPlus','mode':'Standard','name':n,'artist':'Artist','mapper':'Mapper','label':'Expert+','category':'Tech','bpm':174,'duration':150,'status':st,'teamId':team,'order':order,'played':False,'winnerId':None,'lineups':{},'scores':[]}; o.update(k); return o
s={'type':'state','rev':1,'you':{'id':'p1','name':'Erin','avatar':None,'teamId':'A','teamName':'Maroon','teamColor':'#7a0019'},'active':True,'event':{'id':'t1','name':'Winter Cup'},'match':None,'run':None,'stopped':[]}
w('server.state.no-match',s)
s=copy.deepcopy(s); s['rev']=2
s['match']={'id':'m1','name':'Maroon vs White','state':'PICKBAN','scheduledAt':1767999000000,'teams':[{'id':'A','name':'Maroon','color':'#7a0019','color2':'#d9c79f','logo':'msu','picture':'0f1e2d3c4b5a69788796a5b4c3d2e1f0','wins':1,'players':[P('p1','Erin',picture='00112233445566778899aabbccddeeff'),P('p2','Trey')]},{'id':'B','name':'White','color':'#e8e8e8','color2':'#7a0019','logo':None,'picture':None,'wins':0,'players':[P('p3','Kaiden',picture=None),P('p4','Žofie 音')]}],'winnerId':None,'turn':{'teamId':'B','action':'PICK','waitingForMapId':None},
 'maps':[m('pm1',H2,'First Song','picked','A',1,played=True,winnerId='A',lineups={'A':['p1','p2'],'B':['p3','p4']},scores=[{'playerId':'p1','teamId':'A','accuracy':0.9512},{'playerId':'p3','teamId':'B','accuracy':0.9401}]),m('pm2',H,'Second "Song" \\ é'),m('pm3','f'*40,'Banned Song','banned','B',artist=None,mapper=None,category=None),m('pm4','e'*40,'Last Song','tiebreaker')]}
w('server.state.picking',s)
s=copy.deepcopy(s); s['rev']=3; s['match']['turn']={'teamId':'A','action':'BAN','waitingForMapId':'pm2'}; s['match']['maps'][1].update(status='picked',teamId='B',order=2,lineups={'A':['p1','p2'],'B':['p3','p4']})
pl=lambda i,n,t,st,on=True,pc=None,e=None:{'id':i,'name':n,'teamId':t,'state':st,'online':on,'percent':pc,'error':e}
s['run']={'id':R,'mapId':'pm2','hash':H,'difficulty':'ExpertPlus','mode':'Standard','attempt':1,'phase':'loading','mine':True,'enter':False,'startAt':None,'noFail':True,'players':[pl('p1','Erin','A','loaded'),pl('p2','Trey','A','downloading',pc=42),pl('p3','Kaiden','B','waiting',False),pl('p4','Žofie 音','B','failed',e='The map could not be downloaded.')],'waitingFor':'The map did not load for Žofie 音'}
w('server.state.loading',s)
s=copy.deepcopy(s); s['rev']=4; s['run'].update(phase='entering',enter=True,waitingFor='Waiting for Trey to be ready')
for p,st in zip(s['run']['players'],['ready','entering','ready','ready']): p.update(state=st,online=True,percent=None,error=None)
w('server.state.entering',s)
s=copy.deepcopy(s); s['rev']=5; s['run'].update(phase='playing',startAt=1767999600000,waitingFor=None)
for p in s['run']['players']: p.update(state='ready',waived=False)
s['run']['players'][1].update(state='loading',online=False,waived=True)
w('server.state.starting',s)
s=copy.deepcopy(s); s['rev']=6; s['run']=None; s['stopped']=[R]
w('server.state.stopped',s)

w('server.live.have',{'type':'live.have','runId':R,'next':412})
w('server.live.send',{'type':'live.send','runId':R,'next':0})
w('server.live.send.unwanted',{'type':'live.send','runId':R,'next':None})

# --- replays: the answers over HTTP, and a small whole .bsor
w('replay.wanted',{'status':'wanted'})
w('replay.not-kept',{'status':'not-kept','reason':'This tournament does not keep replays.'})
w('replay.again',{'status':'again','reason':'The result of this run has not arrived yet.'})
def raw(n,b): open(os.path.join(d,n),'wb').write(b)
bs=lambda t:struct.pack('<i',len(t.encode()))+t.encode()
# every value here is exact in 32 bits
place=lambda x,y,z,q=(0,0,0,1):struct.pack('<7f',x,y,z,*q)
b=struct.pack('<iB',0x442d3d69,1)
b+=b'\0'+b''.join(map(bs,['0.2.0','1.40.8','1767999600','76561190000000001','Erin','steam','OpenXR','Example Headset','Example Controller',H.upper(),'Second "Song"','Mapper','ExpertPlus']))
b+=struct.pack('<i',57)+bs('Standard')+bs('DefaultEnvironment')+bs('NF')+struct.pack('<fBffff',18.5,0,1.75,0,0,0)
b+=b'\1'+struct.pack('<i',3)+b''.join(struct.pack('<fi',t,90)+place(0,1.75,0)+place(-.25,1,.5)+place(.25,1,.5,(.5,.5,.5,.5)) for t in (0,.5,1))
cut=struct.pack('<4B',1,1,1,0)+struct.pack('<4f',32,0,-1,0)+struct.pack('<i',1)+struct.pack('<12f',.015625,-2.5,.5,1,.75,1,0,0,.125,.125,1,1)
b+=b'\2'+struct.pack('<i',3)
b+=struct.pack('<iffi',3*10000+2*1000+0*100+1*10+1,.5,.515625,0)+cut
b+=struct.pack('<iffi',3*10000+1*1000+0*100+0*10+1,.75,.625,2)
b+=struct.pack('<iffi',2*10000+0*1000+0*100+3*10+9,.875,.875,3)
b+=b'\3'+struct.pack('<iifff',1,3*100+0*10+1,.25,.9375,.875)
b+=b'\4'+struct.pack('<iff',1,1.7265625,.25)
b+=b'\5'+struct.pack('<iqf',1,4,.625)
raw('replay.bsor',b)
w('replay.kept',{'status':'kept','sha256':hashlib.sha256(b).hexdigest()})

# --- the live picture: binary batches, each with what is in it as JSON
TT=lambda t:round(t*10000)
def q(p,r): # as the bytes hold them, so the JSON is what a reader gets
    P=[round(v*4000) for v in p]; Q=[round(v*32767) for v in r]
    return struct.pack('<7h',*P,*Q),{'position':[v/4000 for v in P],'rotation':[v/32767 for v in Q]}
def sec(k,b): return struct.pack('<BH',k,len(b))+b
def head(seq,last,at,f,t,fps,run=R): return struct.pack('<BBBBIdiiHH',1,last,len(run),0,seq,at,TT(f),TT(t),fps,0)+run.encode()
def batch(n,seq,at,f,t,fps,begin=None,poses=(),notes=(),numbers=(),walls=(),heights=(),pauses=(),end=None,extra=b''):
    o={'runId':R,'seq':seq,'last':end is not None,'at':at,'from':f,'to':t,'fps':fps,'begin':begin,'poses':[],'notes':[],'numbers':[],'walls':[],'heights':[],'pauses':[],'end':end}
    b=head(seq,int(end is not None),at,f,t,fps)
    if begin: b+=sec(1,json.dumps(begin,separators=(',',':')).encode())
    if poses:
        s=b''
        for (time,h,l,r) in poses:
            parts=[q(*x) for x in (h,l,r)]
            s+=struct.pack('<H',TT(time)-TT(f))+b''.join(x[0] for x in parts)
            o['poses'].append({'time':time,'head':parts[0][1],'left':parts[1][1],'right':parts[2][1]})
        b+=sec(2,s)
    if notes:
        s=b''
        for m in notes:
            c=m['cut']; s+=struct.pack('<ifBbhhhbB',TT(m['time']),m['noteTime'],['good','bad','miss','bomb'].index(m['end']),m['colorType'],m['lineIndex'],m['lineLayer'],m['cutDirection'],m['scoringType'],m['gameplayType'])
            s+=struct.pack('<BB16f',c['saberType'],c['speedOk']+2*c['directionOk']+4*c['saberTypeOk']+8*c['tooSoon'],c['saberSpeed'],*c['saberDirection'],c['timeDeviation'],c['directionDeviation'],*c['point'],*c['normal'],c['distanceToCenter'],c['angle'],c['before'],c['after']) if c else bytes(66)
            o['notes'].append(m)
        b+=sec(3,s)
    if numbers:
        s=b''
        for (time,score,mx,combo,miss,energy,mult,prog,failed) in numbers:
            e=round(energy*65535); p=round(prog*255); s+=struct.pack('<iIIHHHBBB3x',TT(time),score,mx,combo,miss,e,mult,p,failed)
            o['numbers'].append({'time':time,'score':score,'maxSoFar':mx,'combo':combo,'misses':miss,'energy':e/65535,'multiplier':mult,'progress':p/255,'failed':failed})
        b+=sec(4,s)
    if walls:
        b+=sec(5,b''.join(struct.pack('<iff4hf',TT(x['time']),x['wallTime'],x['duration'],x['lineIndex'],x['lineLayer'],x['width'],x['height'],x['energy']) for x in walls)); o['walls']=list(walls)
    if heights:
        b+=sec(6,b''.join(struct.pack('<if',TT(x['time']),x['height']) for x in heights)); o['heights']=list(heights)
    if pauses:
        b+=sec(7,b''.join(struct.pack('<diB3x',x['at'],TT(x['time']),x['paused']) for x in pauses)); o['pauses']=list(pauses)
    b+=extra
    if end: b+=sec(8,json.dumps(end,separators=(',',':')).encode())
    raw('play.'+n+'.bin',b); w('play.'+n,o); return b
I=(0,0,0,1)
hands=lambda t,x:(t,((x,1.72,.05),I),((-.3,1.1,.4),(.1,-.2,.3,.9273618495495704)),((.3,1.1,.4),(-.5,.5,-.5,.5)))
note=lambda t,nt,end,color,line,layer,cd,cut=None,st=1,gt=0:{'time':t,'noteTime':nt,'end':end,'colorType':color,'lineIndex':line,'lineLayer':layer,'cutDirection':cd,'scoringType':st,'gameplayType':gt,'cut':cut}
c={'saberType':1,'speedOk':True,'directionOk':True,'saberTypeOk':True,'tooSoon':False,'saberSpeed':32.0,'saberDirection':[0.0,-1.0,0.0],'timeDeviation':0.015625,'directionDeviation':-2.5,'point':[0.5,1.0,0.75],'normal':[1.0,0.0,0.0],'distanceToCenter':0.125,'angle':0.25,'before':1.0,'after':0.875}
T0=1767999600000
first=batch('first',0,T0+262.5,-0.01,.25,90,begin={'mod':{'version':'0.2.0','platform':'pc','gameVersion':'1.40.8'},'hash':H,'difficulty':'ExpertPlus','mode':'Standard','modifiers':['NF'],'startedAt':T0,'leftHanded':False,'height':1.75,'jumpDistance':18.5,'environment':'DefaultEnvironment','colors':{'left':'#a82020','right':'#2064a8'}},
  poses=[hands(-0.01,0),hands(.0067,.01),hands(.0233,-.02),hands(.25,-9.0+.9)],numbers=[(0,0,0,0,0,.5,1,0,False)],heights=[{'time':0,'height':1.75}])
batch('middle',7,T0+2000.25,1.75,2.0,72,poses=[hands(1.75,0),hands(1.7667,.01),hands(2.0,.02)],
  notes=[note(1.8,1.8125,'good',1,2,0,1,c),note(1.6,1.625,'bad',0,1,2,8,dict(c,saberType=1,directionOk=False,saberTypeOk=False,before=0.0,after=0.0)),note(1.95,1.8125,'miss',0,1,0,0),note(1.9,1.9375,'bomb',-1,0,0,9,None,0,1),note(1.99,2.0,'good',1,1003,-2,4,c,5,3)],
  numbers=[(1.8,115,115,1,0,.51,1,.5,False),(1.95,4294967295,4294967295,65535,65535,1,8,1,True)],walls=[{'time':1.97,'wallTime':1.875,'duration':0.5,'lineIndex':3,'lineLayer':0,'width':1,'height':5,'energy':0.25}])
batch('paused',8,T0+6000,2.0,2.0,0,pauses=[{'at':T0+2010.5,'time':2.0,'paused':True},{'at':T0+5900,'time':2.0,'paused':False}])
batch('last',9,T0+6250,2.0,2.2,90,poses=[hands(2.1,0)],numbers=[(2.1,230,230,2,0,.52,2,0,False)],end={'end':'clear'})
# a section of a kind nobody knows yet, in the middle: skipped
batch('new-section',10,T0+6500,2.2,2.4,90,poses=[hands(2.3,0)],extra=sec(200,b'something new'),end={'end':'quit'})
# none of these may be read, and none may do any harm
raw('play.bad.cut-short.bin',first[:-5]); raw('play.bad.half-a-pose.bin',head(3,0,T0,1,2,90)+sec(2,bytes(45)))
raw('play.bad.kind.bin',b'\x09'+first[1:]); raw('play.bad.no-begin.bin',head(0,0,T0,0,1,90)); raw('play.bad.empty.bin',b'')
raw('viewer.batch.bin',b'\x02\x02p1'+first)

# --- viewers
w('viewer.watch',{'type':'watch','matchId':'m1','have':[]})
w('viewer.watch.again',{'type':'watch','matchId':'m1','have':[{'runId':R,'playerId':'p1','next':412},{'runId':R,'playerId':'p3','next':0}]})
w('viewer.ping',{'type':'ping','t':123456.5})
w('feed.watching.nothing',{'type':'watching','matchId':'m1','run':None})
w('feed.watching',{'type':'watching','matchId':'m1','run':{'id':R,'mapId':'pm2','hash':H,'difficulty':'ExpertPlus','mode':'Standard','attempt':1,'phase':'playing','startAt':T0,'players':[{'id':'p1','name':'Erin','teamId':'A','state':'playing','online':True},{'id':'p3','name':'Kaiden','teamId':'B','state':'playing','online':False}]}})
w('feed.numbers',{'type':'numbers','at':T0+61250,'runId':R,'players':[{'playerId':'p1','songTime':61.25,'score':402113,'maxSoFar':431250,'combo':118,'misses':2,'health':0.93,'failed':False,'paused':False}]})
w('feed.pong',{'type':'pong','t':123456.5,'time':T0})
w('feed.error',{'type':'error','message':'That message could not be read.'})
