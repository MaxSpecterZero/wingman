# Wingman app: references and design direction (2026-12-16)

These are screens studied on Mobbin. Only patterns are borrowed; nothing is copied.

## Run / trace views
- **Browserbase, agent run:**
  - A header with a status pill, id chip, duration and step count.
  - A thin coloured *tick strip* (one tick per step, coloured by type) above the step list.
  - Left: steps with a type badge (Prompt / Reason / Tool) and a right-aligned mono timestamp. Right: detail cards.
- **LangSmith trace:** a nested tree (workflow → span) with per-node duration and token chips. A detail pane uses tabs (Feedback / Input / Output / Attributes).
- **Retool agent logs:** a dense table with a mono timestamp, a TYPE column in caps, a ✓ Completed status and the tool name. Strong for audits, weak for glancing.
- **n8n logs:** bottom log panel; "Success in 0s / Running for 1s" text next to each node, with a spinner while running.
- **Devin test run:** a right rail of "✓ It should …" steps with a time gutter (0:42, 0:14). It shows the passed/failed counts at the top.
- **Railway deployment:** a FAILED row tinted red, an expanded failing step with the error in red mono, then a "Diagnosis" block with action buttons (Fix / Continue in chat). This is the model for *failed-check → audit*.

## Lists and status
- **Vercel deployments:** each row has an id + env, a status dot + word ("● Ready", "● Error") + duration, the project, a mono commit line and a relative time + avatar. Filters sit in one pill row above. The status uses a dot, not a big badge.
- **Sentry releases:** a two-part row card (identity left, metrics table right) with tiny sparklines in cells.
- **Laravel Cloud:** a calm white card, a green check circle per deployment and a mono short hash.

## Metrics (dark)
- **Vapi metrics:** 4 KPI cards, each with a tinted area chart in its own hue (green/amber/purple/blue), and a big mono number. This is the model for the credit, job, trust and test cards.
- **StackAI analytics:** neutral grey charts, the number large at the top-left and a small info icon. Calm and professional.
- **Apollo:** KPI with a delta chip (▲ 50% green / ▼ red, "From Mar 2").

## Switch lists
- **Linear "Coding tools":** an icon + name + one-line grey description, with the toggle right-aligned, in a single card with hairline dividers. Note that Claude Code and Codex are themselves listed as tools.
- **Langdock:** a master switch on top ("General access") with the per-item toggles below; an off switch turns its row grey.
- **Mistral admin:** a table with an "Enabled" column of toggles; a toast "Integration disabled successfully" bottom-right.

## Measured / observed system
- **Sidebar:** 220–240 px, items 28–32 px tall, 13 px labels, section headings 11 px caps grey.
- **Body:** 13–14 px text. Page title 20–24 px semibold. Mono for ids, times and numbers.
- **Radius:** 8–12 px on cards, 6 px on controls, full on pills and toggles.
- **Dark surfaces** (Vapi/StackAI): base ≈ #0b0b0f, card ≈ #141419, hairline ≈ rgba(255,255,255,.08).
- **Status colours:** green ready, red error, amber warning, blue running; always shown as a dot + word.

## Direction for Wingman
1. **Shell:** a native Windows 11 window (dark Mica title bar) with a left sidebar holding four views:
   - **Overview:** KPI cards plus live crew and timeline.
   - **Chats:** the per-chat switches.
   - **Jobs:** a Vercel-style list with a detail drawer.
   - **Inspector:** the scorecard and test results.
2. **Chats view = Linear/Langdock pattern:**
   - A master line ("Wingman is off everywhere except the chats you switch on").
   - Then one row per recent chat: title, folder, last active and a toggle.
   - The toggle is the hero control. A toast confirms each flip.
3. **Jobs:** each row is a status dot + word, title, a model chip, kind, credits and a relative time. A failed-check row is tinted like Railway's, with an "Audit" hint.
4. **Overview KPI cards** (Vapi-style: hue per metric, big mono number):
   - credits today against the cap;
   - jobs running and waiting for review;
   - trusted pairs;
   - last test score.
5. **Timeline:** Browserbase-style type badges (Claude / Codex / Check / Note), with a mono time gutter.
6. **Type:**
   - **Geist** for UI and **Geist Mono** for numbers, ids and times. Both are OFL and bundled locally, so no internet is needed.
   - Weights 400/500/600 only.
   - Scale 11 / 12 / 13 / 15 / 20 / 28.
7. **Spacing:** an 8 px scale (4 for tight). Card padding 16–20. The content max-width is fluid.
8. **Colour:** one brand accent, an electric *wing violet* #8b7bff, used for the active nav item, the toggles that are on and focus rings. Status colours are kept separate from the brand colour.
9. **Icon:** a stylised pair of wings forming a "W" over a violet-to-cyan gradient squircle. It must read at 16 px (simplified silhouette).
