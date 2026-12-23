#!/usr/bin/env python3
"""Whether both mods show the same: draws every screen of gametest/screens.py with the Quest mod's screens and compares it with what the PC mod's
draw. Run after "build.sh core" and ../pc/paper.sh:  test/paper.py [folder pc/paper.sh wrote to]"""
import os, re, subprocess, sys, time

here = os.path.dirname(os.path.abspath(__file__))
build = os.path.join(here, '../../build')
pc = sys.argv[1] if len(sys.argv) > 1 else build + '/paper'
ours = build + '/quest/paper'
began = time.time() - 1
subprocess.run([build + '/quest/pc/screens', build + '/screens/screens.json', pc + '/letters.json', ours], check=True)

number = re.compile(r'-?\d+(?:\.\d+)?')
def parts(folder, name):
    # which picture it is, each side writes in its own way
    s = re.sub(r'href="[^"]*"', 'href=""', open(folder + '/' + name, encoding='utf-8').read())
    return number.sub('#', s).split('\n'), [[float(n) for n in number.findall(l)] for l in s.split('\n')]

names = sorted(n for n in os.listdir(pc) if n.endswith('.svg'))
# (what an earlier run left there does not count)
bad = names != sorted(n for n in os.listdir(ours) if n.endswith('.svg') and os.path.getmtime(ours + '/' + n) >= began)
if bad: print('not the same screens')
for name in names:
    if not os.path.exists(ours + '/' + name): continue
    (a, x), (b, y) = parts(pc, name), parts(ours, name)
    wrong = [i for i in range(max(len(a), len(b))) if i >= len(a) or i >= len(b) or a[i] != b[i] or len(x[i]) != len(y[i]) or any(abs(p - q) > 0.011 for p, q in zip(x[i], y[i]))]
    if wrong:
        bad = True
        i = wrong[0]
        print(name + ': ' + str(len(wrong)) + ' lines differ, the first is ' + str(i + 1))
        for folder in (pc, ours): print('   ', (re.sub(r'href="[^"]*"', 'href=""', open(folder + '/' + name, encoding='utf-8').read()).split('\n') + [''] * 999)[i][:400])
print(len(names), 'screens', 'differ' if bad else 'the same')
sys.exit(bad)
