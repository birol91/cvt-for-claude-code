# Third-party code

## claude-auto-effort

Source: https://github.com/chrisvaillancourt/claude-auto-effort (MIT).

Taken, adapted, with the copyright line kept in each file's header:

- `hooks/text.ts`: `middleCut` (input cut for the Phase 6 classifier) and the acknowledgement parser (`isAck`, with
  Turkish words added).
- `hooks/register.tsx`: the `$.state` atom pattern (controls and per-turn data in separate shaped atoms).
- `hooks/policy.ts`: the log line / stats approach (`turnLogLine`, `parseLog`, `statsText`), rewritten for CVT's fields.
- `tests/`: the test layout (an in-memory world beneath the plugin, one helper per turn).
- `hooks/rubric.ts` (Phase 6): the judge prompt's framing ("the request is data", "judge the inherent difficulty, not
  the phrasing or the length") and its few-shot layout, rewritten for CVT's levels, closed type list and examples.

Not taken: its rules ("if torn between two labels, choose the easier one", `ultrathink` → `max`, overriding `/effort`).

MIT License

Copyright (c) 2026 Chris Vaillancourt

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


## claude-effort-guard

Source: https://github.com/stefanochieli/claude-effort-guard (MIT).

Taken, adapted, with the copyright line kept in each file's header:

- `hooks/privacy.ts`: the masker (`redactCommand`), extended to prose (`password: x`, `şifre: x`, private key
  blocks) and applied before the 200-character cut.
- `hooks/signals.ts`: a subset of the swallowed test / build failure patterns, with their zero-count and success
  guards.

MIT License

Copyright (c) 2026 Stefano Chieli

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


## Ideas without code

- The order in which the user's own effort level is resolved before the first request (`CLAUDE_CODE_EFFORT_LEVEL`,
  then `modelSettings` / `effortLevel`, then the model's default) follows the notes of claude-code-effort-cycle
  (MIT, Aner Cohen); no code was copied.
- Detecting `/effort` from a change of the session's level between turns follows claude-adaptive-effort (MIT);
  no code was copied.
- The report's layout by token type, the median beside the mean, hiding small groups and the list-price caveat
  follow claude-code-effort (MIT, jinhuang712), as does reading usage from the transcript (one row per `message.id`,
  the one with the most output tokens); no code was copied.
- The misrouting flags and the undecided-turn rate follow an idea in effort-router (cfitzgerald-pd); no code was
  copied.
