#!/usr/bin/env bash
# Extract link inputs only. Never install Bionic packages on the runner.
set -euo pipefail

root=${1:?Usage: bash scripts/native-sysroot.sh NEW_DIRECTORY}
arch=$(dpkg --print-architecture)
# SHA-256 from Ubuntu's signed bionic-updates/main package indexes.
case "$arch" in
  amd64)
    mirror=https://archive.ubuntu.com/ubuntu
    triple=x86_64-linux-gnu
    libc=5b813d4512491cd8fb30b2eb9192349ee75ffe3c9f21ae136cc7b2429f70c3b2
    dev=96ae7d2cf38f0547ca3cccb3344c8802fdf5bcd71c4b6d9aed09558ac8cc87db
    gcc=116dadf4ceaba7150eb46a6598dd3defa62b1b2a6578fb494f4c932878634994
    ;;
  arm64)
    mirror=https://ports.ubuntu.com/ubuntu-ports
    triple=aarch64-linux-gnu
    libc=0b4348723ff763cb5d256283a362fb1f4db0658df9331c19b29c63a94cbb00dc
    dev=69586108d590bdd350d115c1b4a58763d930b9776bd554fd14462ffbbd305d19
    gcc=6e5afc6293e54fd4a11136b46dccf24c55989af7eccff9ecb3ba5a0b2069b3be
    ;;
  *) echo "Unsupported architecture: $arch" >&2; exit 1 ;;
esac

mkdir -- "$root"
cd -- "$root"
extract() {
  local package="${1}_${arch}.deb"
  curl -fsSL --retry 3 "$mirror/pool/main/g/$package" -o input.deb
  echo "$2  input.deb" | sha256sum -c -
  dpkg-deb -x input.deb .
  rm input.deb
}
extract glibc/libc6_2.27-3ubuntu1.6 "$libc"
extract glibc/libc6-dev_2.27-3ubuntu1.6 "$dev"
extract gcc-8/libgcc1_8.4.0-1ubuntu1~18.04 "$gcc"

# Keep absolute library symlinks inside the sysroot; the host's libgcc_s may
# itself require newer glibc symbols. The machine supplies these libraries at runtime.
for file in usr/lib/"$triple"/*.so; do
  if [[ -L $file && $(readlink "$file") == /lib/* ]]; then
    ln -sfr ".$(readlink "$file")" "$file"
  fi
done
ln -sr "lib/$triple/libgcc_s.so.1" "usr/lib/$triple/libgcc_s.so"
