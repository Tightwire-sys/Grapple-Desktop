#!/bin/sh
/usr/bin/env | /usr/bin/grep -Ev "^(PWD|SHLVL|_)=" | /usr/bin/sort >&2
/bin/cat >/dev/null
