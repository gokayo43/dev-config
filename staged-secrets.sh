#!/bin/sh
# Scans what is staged for secrets, whatever git is set to on this machine.
#
# gitleaks reads `git diff --staged`, takes output it cannot parse for nothing
# to scan, and ends with 0. Without the settings below, these hide added lines
# from it (probed, gitleaks 8.30.1 and git 2.47.3): colour, an attribute that
# calls a file binary or gives it a textconv, and a low size limit for text.
# `diff.noprefix` cuts the first folder off the path .gitleaksignore is matched
# on. git has no switch for .git/info/attributes, so that file still counts.
#
# They are given as `-c`, which git also hands to the git that gitleaks starts
# when an alias starts gitleaks. The GIT_CONFIG_COUNT variables lose to the `-c`
# of a `git -c color.diff=always commit`.
GIT_ATTR_NOSYSTEM=1 exec git \
  -c color.diff=false \
  -c core.attributesFile=/dev/null \
  -c attr.tree="$(git hash-object -t tree /dev/null)" \
  -c core.bigFileThreshold=512m \
  -c diff.noprefix=false \
  -c alias.staged-secrets='!gitleaks git --staged --redact --no-banner .' \
  staged-secrets
