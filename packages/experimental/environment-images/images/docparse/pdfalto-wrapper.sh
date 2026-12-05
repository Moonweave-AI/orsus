#!/bin/sh
# Runs the GROBID pdfalto binary on the glibc 2.39 loader and the libraries copied from the upstream image: the binary needs
# GLIBC_2.38 and the Debian bookworm base of env-gui has 2.36.
exec /opt/grobid/compat/ld.so --library-path /opt/grobid/compat/lib "$(dirname "$0")/pdfalto.real" "$@"
