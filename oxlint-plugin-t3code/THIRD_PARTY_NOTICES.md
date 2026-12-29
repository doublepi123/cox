# Effect lint rules

`rules/require-error-cause.ts` was adapted from `require-cause-when-narrowing`
in [anti-slop](https://github.com/K-Mistele/anti-slop). The previous
`no-unbounded-retry` implementation (introduced in `a1a0306b2`) also credited
that project. The current retry rule uses Cox's import resolver, an AST
classification of schedule expressions and the local rule fixtures. It does
not distribute an upstream rule file.

`rules/prefer-redacted-config.ts` was adapted from
[enfect](https://github.com/mpsuesser/enfect) (MIT). The upstream commit
`bda449f0fd051fb977378e3bdf617319fb7abcb8` is the rule and license verification
reference for this notice, not the revision of the original adaptation. The
local rule is a simplified, lint-only implementation with its own tests; no
enfect runtime code is distributed.

## enfect

MIT License

Copyright (c) 2026 Marc Suesser

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

The historical retry implementation cited [cevr/effect-oxlint](https://github.com/cevr/effect-oxlint)
via anti-slop. `oxlint-plugin-effect` 0.32.4 at `c3326134ce0151d845ea103aeac08c1461355939`
declares MIT in its package metadata and README. The inspected archive did not
identify a separate copyright holder or include a standalone license for that
rule. Its third-party notices credit [dmmulroy/anti-slop](https://github.com/dmmulroy/anti-slop)
at `c44ef22ca116d0ba62a3ff663a0bd13a3f3fa40b` for synced rules. Its rat-stack
notice concerns a different rule (`noUnknownParameters`). The notice below
applies to anti-slop, not as a substitute for a missing grant from another author.

## anti-slop

MIT License

Copyright (c) 2026 Dillon Mulroy

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
