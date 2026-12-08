# Changelog

What changed in each published version of the plugin. The version in force is the one in
`plugin/.claude-plugin/plugin.json`.

## 0.8.12 (2026-12-08)

- A save turn ("save to your own notes first", `renewalSave`) that takes longer than 30 seconds no longer makes the
  approved renewal give up. Since 0.8.9 the save starts beside the handoff note; once the note was ready, the
  approved phase still had its own 30-second limit, so a long save (two minutes with a very large context) let the
  renewal expire and nothing switched. While the save runs, the renewal now waits for it up to the save's own limit
  (5 minutes).

## 0.8.11 (2026-12-07)

- At a renewal the old session's last prompt and its answer go to the end of the handoff note word for word, copied
  by CVT from the session rather than summarised: a table or a plan made just before the renewal, which the work goes
  on from, is now in the new session too. The save turn and CVT's own turns are not counted; a longer answer is cut
  at 12,000 characters (the prompt at 2,000) and says so. The rest of the note is unchanged.

## App 0.3.1 (2026-12-06, plugin unchanged at 0.8.10)

- One chip per conversation: a session that went on in a newer one of the same project and app (an app restart that
  resumes a copy of the conversation, which no CVT renewal links) leaves the list as soon as the new one starts after
  its last line. Two sessions of a project that run at the same time both stay.

## App update (2026-12-06, plugin unchanged at 0.8.10)

- The context arc is full at the renewal threshold (before: at 1.5 × the threshold, with a white tick marking it).

## 0.8.10 (2026-12-06)

- MANUAL asks about a message with attachments (an image, a file) too; before, it was not asked at all. Such a
  message is never held, since a held message would lose its attachments: answered, it goes at the level you picked;
  unanswered, at the session's own level.
- App: `gears.js` takes `plainArc: true` for a context arc that keeps its colour however full the context is (the
  app itself keeps its colours).

## 0.8.9 (2026-12-06)

- The save turn ("save to your own notes first", `renewalSave`) no longer waits for the handoff note: approved while
  the note is still being written, it starts at once and the two run side by side; the switch follows when both are
  done. A message you type meanwhile waits for the new session. In a terminal check, approval to switch went from
  13.7 s to 8.6 s.
- App: the gears keep turning through a renewal, from your approval to the new session's first answer.

## 0.8.8 (2026-12-06)

- With "New session asks" (`renewalLoad`) set, the new session starts at once: right after the switch CVT sends the
  handoff note with that request, and the answer follows without a message from you. MANUAL asks that turn's level
  first where the surface can show the question; AUTO uses at least `high`. Without `renewalLoad` the note still waits
  for your next message.
- Checked live in an interactive terminal: the save turn, the switch and the new session's own first answer work. The
  terminal shows no plugin question outside a turn, so there the save turn and the new session's first turn go at
  `high`; name the save turn's level with `/cvt renew <level>`.

## 0.8.7 (2026-12-06)

- `/cvt renew <low|medium|high|xhigh>` approves a renewal and names the level of the save turn (the optional
  "save to your own notes first" message, `renewalSave`).
- Without a level, MANUAL asks for it when you approve (`high` if the question is dismissed or cannot be shown).
  AUTO and an unattended renewal use `high`; before, the save turn always went at `medium`.
- In AUTO the first message after a renewal (the handoff note, the optional `renewalLoad` request and your message)
  goes at least at `high`. In MANUAL it is asked about like any other message.
- The log now records the level really sent for these two turns.

## 0.8.6 (2026-12-06)

- Fix: a background agent that finishes now comes back as a `[Subagent hand-back]` message, not as a task
  notification. CVT did not count it, kept the background job open and so never offered a renewal again in that
  session (seen with a context of 378k and no offer). The hand-back now closes the job, in every surface.

## 0.8.5 (2026-12-05)

- The default renewal threshold is 250k (was 200k). The app's context choices are 250k, 500k, 750k and 1M.
- App: the gears are drawn in the full tone and do not fade when idle; they stop turning as soon as a turn ends.

## 0.8.4 (2026-12-05)

- First public version: the plugin (OFF / MANUAL / AUTO, the Haiku classifier and its safety rules, per-project
  mode, renewal through a handoff note, keep-warm, local logs and reports) and the CVT for Claude app.
