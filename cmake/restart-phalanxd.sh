#!/bin/sh
# restart-phalanxd.sh SERVER_JS: stop the web server that runsv supervises,
# so that runsv starts the installed one. no root needed: it runs as the
# service user. a server started by hand is left alone.
for pid in $(pgrep -f "^[^ ]*qjsm $1( |\$)"); do
  ppid=$(ps -o ppid= -p "$pid" | tr -d ' ')
  [ "$(ps -o comm= -p "$ppid")" = runsv ] || continue
  if kill "$pid" 2>/dev/null; then
    echo "-- phalanxd: restarting"
  else
    echo "-- phalanxd: may not stop pid $pid, run: sudo sv restart phalanxd"
  fi
done
