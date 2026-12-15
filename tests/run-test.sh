#!/bin/sh
# run-test.sh FILE: qjsm test run that exits 1 when the module's top level throws or rejects.
# Plain `qjsm FILE` exits 0 when the failure comes after a top-level await.
f=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
exec qjsm -e "globalThis.scriptArgs = ['$f']; import('$f').then(() => 0, e => import('std').then(s => { console.log(e.stack ?? e.message); s.exit(1); }))"
