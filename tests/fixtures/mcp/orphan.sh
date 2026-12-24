#!/bin/sh
( trap '' TERM HUP INT; sleep 60 ) </dev/null >/dev/null 2>&1 &
echo "$!" > "$1"
/bin/cat >/dev/null
exit 0
