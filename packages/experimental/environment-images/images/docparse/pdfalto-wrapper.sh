#!/bin/sh
# Runs the GROBID pdfalto binary on the glibc 2.39 loader and libraries shipped beside it: the binary needs GLIBC_2.38 and the
# Debian bookworm base of env-gui has 2.36. System libraries such as fontconfig are still found through the triplet directories.
here="$(dirname "$0")"
triplet="$(uname -m)-linux-gnu"
exec /opt/grobid/compat/ld.so --library-path "/opt/grobid/compat/lib:/usr/lib/$triplet:/lib/$triplet" "$here/pdfalto.real" "$@"
