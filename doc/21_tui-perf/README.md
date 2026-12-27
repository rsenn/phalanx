# Harness of doc/21_TUI-PERF.md (snapshot, 2026-12-27)

`drive.py` runs the real phalanx in a private tmux server (`-L qbench`) against `mock.py`, one `perf record` +
`perf stat` per phase; `an.py OUT phase...` and `st.py OUT phase symbol` read the result; `fa.js` is the array
microbenchmark. The paths at the top of `drive.py` point into a session scratchpad: set `S`, and build qjsm and
libquickjs with `-fno-omit-frame-pointer` for call chains. `PH=DIR` profiles another copy of phalanx.
