# libghostty-vt third-party notices

`native/libghostty-vt` vendors libghostty-vt headers at Ghostty revision
`573c4a21e02311ae87844af26b6a7a179f82858e` (libghostty-vt version `1.0.2`).
Upstream source: https://github.com/ghostty-org/ghostty/tree/573c4a21e02311ae87844af26b6a7a179f82858e

Ghostty is licensed under the MIT License; the verbatim license is in
`native/libghostty-vt/LICENSE`.

Upstream `deps/libghostty-vt-third-party.json` at that revision lists five
linked inputs as the union across supported targets, plus one build-only input.
Cox builds the shipped wasm with `apps/web/scripts/build-libghostty-wasm.sh`
(`wasm32-freestanding`, no `-Dsimd` and no `-Dvt-features`).

## Linked in the wasm32-freestanding build

- uucode `0.2.0` (`1fb73433bba5d93366c57f23ff2e9d7939746500`, manifest
  expression `MIT AND Unicode-3.0`) is linked into the wasm for Unicode tables
  and grapheme breaks. Its MIT grant (`Copyright (c) 2026 Jacob Sandlund`) is
  in `licenses/uucode-LICENSE.txt`, the Unicode License V3 (`Copyright ©
  1991-2025 Unicode, Inc.`) is in `licenses/uucode-LICENSE_unicode.txt`, the
  Bjoern Hoehrmann notice is in
  `licenses/uucode-LICENSE_Bjoern_Hoehrmann.txt`, and all inherited
  wcwidth/utf8proc texts are in `licenses/uucode-wcwidth-*.txt` (including
  Yasuhiro Matsumoto, The Rust Project Developers, Oliver Kuederle, Steven G.
  Johnson / Public Software Group / Unicode, Inc., wcwidth, zg and ziglyph).

## Union-linked upstream inputs excluded from this freestanding wasm build

The following four inputs are marked `linked` by the upstream cross-target
manifest but are excluded from this `wasm32-freestanding` artifact, and their
complete grants and holders are still included conservatively because Cox
vendors the shared headers and tracks the upstream dependency manifest:

- Highway `1.2.0` (`66486a10623fa0d72fe91260f96c892e41aceb06`, manifest
  expression `Apache-2.0 OR BSD-3-Clause`) is excluded because SIMD is disabled
  for wasm/freestanding. `Copyright (c) The Highway Project Authors`; Apache-2.0
  grant in `licenses/highway-LICENSE-Apache.txt`, BSD-3-Clause grant in
  `licenses/highway-LICENSE-BSD3.txt`.
- simdutf `9.0.0` (vendored at upstream `pkg/simdutf/vendor`, tag `v9.0.0`
  commit `ca7acbcea967b5dcbab490066e99e3a6e6925539`; manifest expression
  `Apache-2.0 OR MIT`) is excluded because SIMD is disabled for
  wasm/freestanding. `Copyright 2021 The simdutf authors`; Apache-2.0 grant in
  `licenses/simdutf-LICENSE-APACHE.txt`, MIT grant in
  `licenses/simdutf-LICENSE-MIT.txt`.
- translate_c `2.0.0` (`02ff0c523fb92a38939b04d0145c4a9602a74d56`, MIT) is
  excluded because it enters only through wuffs/non-library build targets.
  `Copyright (c) Zig contributors`; MIT grant in
  `licenses/translate_c-LICENSE.txt`.
- Wuffs `0.4.0-alpha.10` (`7411f488fe2e2c205c3d3b3d28638b7356522930`, manifest
  expression `Apache-2.0 OR MIT`) is excluded because freestanding targets force
  `kitty_graphics` off. `Copyright 2023 The Wuffs Authors`; MIT and Apache-2.0
  grants in `licenses/wuffs-LICENSE.txt`.

Build-only input: aro `0.0.0` (`d0c8c4d9c55daa7ef6e40cf0f630a5b5e900989b`,
manifest `use=build`) is used only to build translate_c and is not linked into
libghostty-vt; it is not shipped with libghostty-vt.
