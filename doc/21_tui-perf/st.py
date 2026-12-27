import sys, collections
exec(open('an.py').read().split("for name in sys.argv[2:]:")[0])
want = sys.argv[3]; c = collections.Counter(); tot = 0
for per, fr in stacks(f'{O}/{sys.argv[2]}.data'):
    tot += per
    if any(want == s for s, d in fr):
        c[' < '.join(s for s, d in fr[:40])] += per
for k, v in c.most_common(3): print(f'{100*v/tot:.1f}% {k}')
