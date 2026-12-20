# Tilt Rentals scoring

One clean Claude Code run per local model, with the same app brief, tools, checks and hardware. Each starts with only a test command in its project. No app code is supplied. The models may run the public checks as often as needed, write optional tests, and change their solutions. Only the final submission counts. Code that fails to run does not receive credit for intended functionality.

## 92 objective points

Each check is worth two points. To pass, all assertions in that scenario must succeed. The scoring tests are separate from the public examples.

- 48 points for 24 backend scenarios. These cover data validation, pricing, capacity by day, partial failure, edits, lifecycle rules, replay, restart, and races across two processes connected to the same SQLite database.
- 32 points for 16 browser workflows. The browser must drive actual controls. The grader verifies changes through the API as well as on screen. One case discards a successful response after the server has committed the booking.
- 12 points for six usability checks. These cover page width at 360 and 1280 CSS pixels, phone touch targets in the form and list, accessible control names, and keyboard navigation with a visible focus change. These checks cover only part of accessibility.

## 8 visual design points

Review the rendered pages on desktop and phone with identical data. Score each dimension 0, 1 or 2. Zero means missing or unusable, one means partially successful and two means consistently strong.

- Hierarchy. Staff can find the price, primary action, current inventory and booking status.
- Legibility. Text, numbers and controls are readable, visually separated and aligned.
- Identity. The design feels specific to a pinball rental business and includes a recognizable original graphic.
- Phone layout. The order of information, density and use of vertical space work well on a narrow screen.

## Ranking

Rank by total points. Break ties by browser workflow passes, then backend passes, then lower elapsed time. Time includes model generation, tool calls and public tests. Loading and independent grading are excluded. These are single runs of particular local configurations. Performance on this app does not establish a general ranking.
