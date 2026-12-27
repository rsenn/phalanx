import subprocess, sys, re, collections, os
O = sys.argv[1]
def stacks(f):
    p = subprocess.run(['perf', 'script', '-i', f, '-F', 'period,ip,sym,dso'], capture_output=True, text=True, errors='replace').stdout
    for block in p.split('\n\n'):
        ls = block.strip().split('\n')
        if len(ls) < 2: continue
        per = int(ls[0].split()[0])
        fr = []
        for l in ls[1:]:
            m = re.match(r'\s*[0-9a-f]+ (.*) \((.*)\)', l)
            if m: fr.append((m.group(1), os.path.basename(m.group(2))))
        if fr: yield per, fr
engine = 'libquickjs.so.1.4'
def modname(d): return d not in (engine,) and d.endswith('.so') and not d.startswith(('libc', 'ld-', 'libm'))
for name in sys.argv[2:]:
    tot = 0; cat = collections.Counter(); self_ = collections.Counter(); bind = collections.Counter(); inc = collections.Counter(); unk = 0
    for per, fr in stacks(f'{O}/{name}.data'):
        tot += per
        syms = [s for s, d in fr]; leaf, ld = fr[0]
        self_[(leaf, ld)] += per
        has = lambda *a: any(any(x in s for s in syms) for x in a)
        if ld.startswith('[kernel') or ld == '[unknown]': c = 'kernel'
        elif has('JS_RunGC', 'gc_decref', 'gc_scan', 'gc_free_cycles'): c = 'cycle GC'
        elif has('lre_exec'): c = 'regexp exec'
        elif leaf.startswith('JS_CallInternal'): c = 'interpreter'
        elif re.search('malloc|free|realloc|js_def_', leaf): c = 'malloc/free'
        elif modname(ld): c = 'module ' + ld
        elif re.search('memcpy|memmove|memset|memchr|memcmp|strlen', leaf): c = 'libc mem*'
        elif re.search('string|String|concat|Atom|atom', leaf): c = 'strings/atoms'
        elif re.search('array|Array|SubArray', leaf): c = 'arrays'
        elif re.search('Property|property|shape|find_own', leaf): c = 'property access'
        else: c = 'other engine' if ld == engine else 'other'
        cat[c] += per
        # innermost binding in a native module (a function the JS called)
        for s, d in fr:
            if modname(d) and s.startswith(('js_', 'quickjs_', 'textcode_')): bind[(s, d)] += per; break
        seen = set()
        for s, d in fr:
            if d == engine and re.match(r'js_(array|string|regexp|object|json|number|function)_', s) and s not in seen: seen.add(s); inc[s] += per
    pc = lambda v: 100 * v / tot
    print(f'\n=== {name}: {tot/1e6:.0f} ms-samples' if tot > 1e6 else f'\n=== {name}: total {tot}')
    print(' categories: ' + ', '.join(f'{k} {pc(v):.0f}%' for k, v in cat.most_common() if pc(v) >= 2))
    print(' self: ' + ', '.join(f'{s}[{d.split(".")[0]}] {pc(v):.1f}' for (s, d), v in self_.most_common(14)))
    print(' builtins(incl): ' + ', '.join(f'{s} {pc(v):.1f}' for s, v in inc.most_common(8)))
    print(' module bindings(incl): ' + ', '.join(f'{s}[{d.split(".")[0]}] {pc(v):.1f}' for (s, d), v in bind.most_common(12) if pc(v) >= .5))
