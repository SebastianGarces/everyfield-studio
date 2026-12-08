#!/bin/sh
# Start, stop or check the live app (the production build: `bun run start`).
#
#   scripts/live.sh start | stop | status
#
# `start` runs the app in a session and process group of its own. `nohup … &` keeps the caller's process group, so
# when the shell, terminal or agent that started it is torn down with a signal to its group, the app goes with it
# and its log only says `script "start" was terminated by signal SIGTERM`. `stop` signals only the app's own group
# and first writes who asked into the app's log, so a stop that is not in the log came from outside this script.
#
# STUDIO_LIVE_DIR holds the log and live.pid (default ~/studio-backups). WEB_PORT and API_PORT default to 3000, 3001.
set -eu

cd "$(dirname "$0")/.."
dir=${STUDIO_LIVE_DIR:-$HOME/studio-backups}
pidfile=$dir/live.pid
web_port=${WEB_PORT:-3000}
api_port=${API_PORT:-3001}

# The group id in live.pid, if a process of that group is still running and it is the app this script started from
# this checkout (the id was not reused). The group can outlive its leader, so a web or API process left behind by a
# crashed `bun run start` still counts, and `stop` can clean it up.
live_pid() {
  [ -f "$pidfile" ] || return 1
  pid=$(sed -n 1p "$pidfile")
  case $pid in '' | *[!0-9]*) return 1 ;; esac
  kill -0 -- "-$pid" 2>/dev/null || return 1
  if ps -p "$pid" >/dev/null 2>&1; then
    # Just after start the leader is still nohup or perl, before it execs bun.
    case $(ps -o command= -p "$pid") in
      "bun run start"* | nohup\ perl* | perl\ -MPOSIX*) ;;
      *) return 1 ;;
    esac
    [ "$(lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')" = "$(pwd -P)" ] || return 1
  fi
  echo "$pid"
}
live_log() { sed -n 2p "$pidfile"; }
listening() { lsof -nP -iTCP:"$1" -sTCP:LISTEN 2>/dev/null | tail -n +2; }
stamp() { date '+%F %T %Z'; }

case ${1:-} in
  start)
    if pid=$(live_pid); then
      echo "The live app is already running (pid $pid, log $(live_log))." >&2
      exit 1
    fi
    for port in "$web_port" "$api_port"; do
      if [ -n "$(listening "$port")" ]; then
        echo "Port $port is in use, so the app can't start. Stop what holds it first:" >&2
        listening "$port" >&2
        exit 1
      fi
    done
    mkdir -p "$dir"
    log=$dir/app-$(git rev-parse --short HEAD)-$(date +%F-%H%M).log
    echo "$(stamp) live.sh start: $(git rev-parse --short HEAD) in $(pwd)" >>"$log"
    # macOS has no setsid(1); perl's POSIX::setsid makes the new session. exec keeps the pid, so pid = group = session.
    nohup perl -MPOSIX -e 'defined(POSIX::setsid()) or die "setsid: $!\n"; exec @ARGV or die "exec: $!\n"' \
      bun run start </dev/null >>"$log" 2>&1 &
    printf '%s\n%s\n' "$!" "$log" >"$pidfile"
    i=0
    until [ -n "$(listening "$web_port")" ] && [ -n "$(listening "$api_port")" ]; do
      i=$((i + 1))
      if ! live_pid >/dev/null || [ "$i" -gt 60 ]; then
        echo "The live app did not come up on :$web_port and :$api_port. The end of its log:" >&2
        tail -n 20 "$log" >&2
        exit 1
      fi
      sleep 0.5
    done
    echo "The live app is running (pid $(live_pid), its own session). Log: $log"
    ;;

  stop)
    if ! pid=$(live_pid); then
      echo "No live app started by this script is running."
      [ -z "$(listening "$web_port")$(listening "$api_port")" ] || {
        echo "Something else holds :$web_port or :$api_port:"
        listening "$web_port"
        listening "$api_port"
      }
      exit 0
    fi
    log=$(live_log)
    echo "$(stamp) live.sh stop: SIGTERM to the app's group $pid, asked by pid $PPID ($(ps -o command= -p "$PPID" | cut -c1-120))" >>"$log"
    kill -TERM -- "-$pid" 2>/dev/null || true
    i=0
    while kill -0 -- "-$pid" 2>/dev/null; do
      i=$((i + 1))
      if [ "$i" -gt 40 ]; then
        echo "The live app (group $pid) is still running 20 s after SIGTERM. Check the log: $log" >&2
        exit 1
      fi
      sleep 0.5
    done
    rm -f "$pidfile"
    echo "The live app stopped. Log: $log"
    ;;

  status)
    if pid=$(live_pid); then
      echo "running: pid $pid, log $(live_log)"
    else
      echo "not running (no app started by this script)"
    fi
    for port in "$web_port" "$api_port"; do
      echo ":$port $(listening "$port" | awk '{print $1, "pid", $2}' | sort -u | tr '\n' ' ')"
    done
    ;;

  *)
    echo "usage: scripts/live.sh start | stop | status" >&2
    exit 2
    ;;
esac
