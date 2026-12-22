"""Writes protocol/examples. Run it after changing the protocol; the files are what the mods are tested against."""
import json, os, copy
d=os.path.join(os.path.dirname(os.path.abspath(__file__)),'protocol','examples')
def w(n,o): open(os.path.join(d,n+'.json'),'w').write(json.dumps(o,indent=2,ensure_ascii=False)+'\n')
R='run_0000000000000000000001'; H='a1b2c3d4e5f60718293a4b5c6d7e8f9001122334'; H2='00112233445566778899aabbccddeeff00112233'; U='3f2b8c1e-5d47-4a0c-9b1e-6a7f0c2d9e11'
w('game.hello',{'type':'hello','protocol':1,'mod':{'version':'0.1.0','platform':'pc','gameVersion':'1.40.8'},'account':{'id':'76561190000000001','name':'Example'},'fresh':True,'runId':None,'unsent':[]})
w('game.hello.again',{'type':'hello','protocol':1,'mod':{'version':'0.1.0','platform':'quest','gameVersion':'1.40.8_7379'},'account':None,'fresh':False,'runId':R,'unsent':['run_0000000000000000000000']})
w('game.link.new',{'type':'link.new'})
w('game.link.resume',{'type':'link.resume','linkId':'link_1','secret':'not-a-real-secret'})
w('game.take',{'type':'take'}); w('game.unlink',{'type':'unlink'}); w('game.ping',{'type':'ping','t':123456.5})
w('game.progress.downloading',{'type':'progress','runId':R,'state':'downloading','percent':42})
w('game.progress.loaded',{'type':'progress','runId':R,'state':'loaded'})
w('game.progress.failed',{'type':'progress','runId':R,'state':'failed','error':'The map could not be downloaded.'})
w('game.live',{'type':'live','runId':R,'songTime':61.25,'score':402113,'maxSoFar':431250,'combo':118,'misses':2,'health':0.93,'failed':False,'paused':False})
w('game.result',{'type':'result','id':U,'runId':R,'end':'clear','hash':H,'score':851234,'maxScore':900000,'shownScore':851234,'failed':False,'modifiers':['NF'],'goodCuts':798,'badCuts':1,'misses':1,'bombs':0,'walls':0,'maxCombo':512,'pauses':0,'songTime':150.2,'startedAt':1767999600000,'endedAt':1767999750200})
w('server.welcome',{'type':'welcome','protocol':1,'linked':True,'time':1767999590000})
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
P=lambda i,n:{'id':i,'name':n,'avatar':None}
def m(i,h,n,st='open',team=None,order=None,**k):
    o={'id':i,'hash':h,'difficulty':'ExpertPlus','mode':'Standard','name':n,'artist':'Artist','mapper':'Mapper','label':'Expert+','category':'Tech','bpm':174,'duration':150,'status':st,'teamId':team,'order':order,'played':False,'winnerId':None,'lineups':{},'scores':[]}; o.update(k); return o
s={'type':'state','rev':1,'you':{'id':'p1','name':'Erin','avatar':None,'teamId':'A','teamName':'Maroon','teamColor':'#7a0019'},'active':True,'event':{'id':'t1','name':'Winter Cup'},'match':None,'run':None,'stopped':[]}
w('server.state.no-match',s)
s=copy.deepcopy(s); s['rev']=2
s['match']={'id':'m1','name':'Maroon vs White','state':'PICKBAN','scheduledAt':1767999000000,'teams':[{'id':'A','name':'Maroon','color':'#7a0019','color2':'#d9c79f','logo':'msu','wins':1,'players':[P('p1','Erin'),P('p2','Trey')]},{'id':'B','name':'White','color':'#e8e8e8','color2':'#7a0019','logo':None,'wins':0,'players':[P('p3','Kaiden'),P('p4','Žofie 音')]}],'winnerId':None,'turn':{'teamId':'B','action':'PICK','waitingForMapId':None},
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
for p in s['run']['players']: p.update(state='ready')
w('server.state.starting',s)
s=copy.deepcopy(s); s['rev']=6; s['run']=None; s['stopped']=[R]
w('server.state.stopped',s)
