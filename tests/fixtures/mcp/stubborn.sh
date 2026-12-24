#!/bin/sh
trap '' TERM HUP INT
( trap '' TERM HUP INT; sleep 60 ) &
echo "$!" > "$1"
while true; do sleep 1; done
