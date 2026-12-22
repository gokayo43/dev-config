import subprocess,re,sys
RF='run-folder.ts'; C='container.ts'; T='tests/run-container.test.ts'
NEXT="and its folder goes with the next start, which leaves that of a run that still lives"
LONG="has a socket at the longest path and no network, and leaves nothing once disposal returns"
SLASHTMP="stands in /tmp where its socket's path would not fit in the temporary folder"
REFUSED="refuses a socket whose path is one byte over the limit in /tmp too, before Docker is asked to run"
NOFLOCK="is refused where there is no `flock`, before Docker is asked to run"
WINDOW="is left alone by a start that runs before it is locked"
RUNTIMES="is left alone by starts under"
ANSWER="stays where the question whether its run lives ends with"
UNLISTED="is made in a temporary folder that can be written and not listed"
OTHERS="is made where others are in the way, of which only those of runs that are gone go"
CLEAR='    if (status === 0) await rm(folder, { recursive: true, force: true });\n'
TRY='    const { status } = await flock(fd, "-n", "-x");\n'
# (name, edits, the case that must fail, or the part of its title that is the same in every row)
M=[
("the folder in the caller's scratch again",[(C,'  const own = made.use(await runFolder(beneath));\n','  process.env["OWED_SCRATCH"] = resolve(input.scratch);\n  const own = made.use(await runFolder(beneath));\n'),(RF,'  const own = resolve(tmpdir());\n','  const own = resolve(process.env["OWED_SCRATCH"] ?? tmpdir());\n')],LONG),
('a folder open to all',[(RF,'  await rename(unfinished, finished);\n','  await rename(unfinished, finished);\n  await (await import("node:fs/promises")).chmod(finished, 0o755);\n')],LONG),
('a folder left after disposal',[(RF,'  made.defer(async () => await rm(path, { recursive: true, force: true }));\n','')],LONG),
("the answer's folder is the mounted one",[(C,'  const { folder, socket, output } = place;\n','  const { mounted: folder, socket, output } = place;\n')],LONG),
('a limit of one byte less',[(RF,'const SOCKET_PATH_BYTES = 107;','const SOCKET_PATH_BYTES = 106;')],LONG),
('a limit of one byte more',[(RF,'const SOCKET_PATH_BYTES = 107;','const SOCKET_PATH_BYTES = 108;')],REFUSED),
('no /tmp where the temporary folder is too deep',[(RF,'  if (bytesIn("/tmp") > SOCKET_PATH_BYTES) {\n','  if (bytesIn(own) > SOCKET_PATH_BYTES) {\n')],SLASHTMP),
('no sweep',[(RF,'  await sweep(root);\n','')],NEXT),
('a sweep that locks a folder and leaves it',[(RF,CLEAR,'')],NEXT),
('a sweep that asks nobody',[(RF,TRY,'    const status = 0;\n')],NEXT),
('no lock of its own',[(RF,'  await lock(fd);\n','')],RUNTIMES),
('a descriptor closed as soon as the lock is taken',[(RF,'  held.defer(() => closeSync(fd));\n',''),(RF,'  await lock(fd);\n','  await lock(fd);\n  closeSync(fd);\n')],RUNTIMES),
('shared locks',[(RF,'await flock(fd, "-x")','await flock(fd, "-s")'),(RF,TRY,'    const { status } = await flock(fd, "-n", "-s");\n')],RUNTIMES),
('a lock taken after the rename',[(RF,'  await between();\n  await lock(fd);\n',''),(RF,'  path = finished;\n','  path = finished;\n  await between();\n  await lock(fd);\n')],WINDOW),
('a folder a start can find before it is locked',[(RF,'const UNFINISHED = "run-container.";','const UNFINISHED = "run-container-";')],WINDOW),
('any answer but "held" read as a free lock',[(RF,CLEAR,CLEAR.replace('=== 0','!== 1'))],ANSWER),
('folders left open once they are asked about',[(RF,'  } finally {\n    closeSync(fd);\n  }\n','  } finally {\n  }\n')],ANSWER),
('a missing `flock` that refuses nothing',[(RF,'    if (!hasCode(error, "ENOENT")) throw error;\n','    if (hasCode(error, "ENOENT")) return { status: 0, said: "" };\n')],NOFLOCK),
('a start that fails on a temporary folder it cannot list',[(RF,'await readdir(root).catch(() => [])','await readdir(root)')],UNLISTED),
('a start that fails on a folder it cannot remove',[(RF,'await removeLeft(join(root, name)).catch(() => {});','await removeLeft(join(root, name));')],OTHERS),
('a sweep that takes the folder of another user',[(RF,'    if (fstatSync(fd).uid !== process.geteuid?.()) return;\n','')],OTHERS),
('a sweep that takes a link to a folder',[(RF,' | constants.O_NOFOLLOW','')],OTHERS),
('a sweep that takes a file',[(RF,' | constants.O_DIRECTORY','')],OTHERS),
]
MODE=sys.argv[1]   # check | run, from the root of a checkout
bad=0
def cases(t,want): return len(re.findall(r'(?:test|\]\))\(\s*(["`])(?:(?!\1).)*'+re.escape(want),open(t).read()))
for i,(name,edits,want) in enumerate(M):
    src={}; mut={}
    for f,a,b in edits:
        if f not in src: src[f]=mut[f]=open(f).read()
        if src[f].count(a)!=1 or mut[f].count(a)!=1 or a==b: print('OWED BAD',src[f].count(a),mut[f].count(a),name,repr(a[:60])); bad+=1; break
        mut[f]=mut[f].replace(a,b)
    else:
        if cases(T,want)!=1: print('OWED BAD no such case:',want); bad+=1; continue
        if MODE!='run': continue
        try:
            for f in mut: open(f,'w').write(mut[f])
            only=re.sub(r'([\\^$.*+?()\[\]{}|])',r'\\\1',want)
            r=subprocess.run(['timeout','-k','10','400','bun','test','--timeout','120000',T,'-t',only],stdin=subprocess.DEVNULL,capture_output=True,text=True); out=r.stdout+r.stderr; code=r.returncode
        except Exception as e: out,code=repr(e),-1
        finally:
            for f in src: open(f,'w').write(src[f])
        out=re.sub(r'\x1b\[[0-9;]*m','',out)
        fails=sorted(set(re.sub(r' \[?[0-9.]+ ?m?s\]?$','',l.strip()) for l in out.splitlines() if re.match(r'\s*\(fail\)',l)))
        word='SURVIVED' if code==0 else 'KILLED' if fails else f'ERROR({code})'
        right=word=='KILLED' and any(want in x for x in fails)
        why=[l for l in out.splitlines() if re.match(r'\s*(error:|Expected|Received|\w*Error:|[+-] )',l)][:12]
        lines=[f'OWED M{i} {"RIGHT" if right else "WRONG"} {word} {name}']+[f'OWED-CASE {x[:230]}' for x in fails]+[f'OWED-WHY {x[:230]}' for x in why]
        if not right: lines+=['OWED-LOG '+l for l in out.splitlines()[-40:]]
        print('\n'.join(lines)); sys.stdout.flush()
print(f'OWED-END {MODE} bad {bad} of {len(M)}'); sys.exit(1 if bad else 0)
