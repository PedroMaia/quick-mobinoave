# MAVE — Design system

**Direction: a stop sign you read at a glance.** Quiet surfaces, one loud thing: the minutes until the next bus. Line numbers look like the signs on the bus. The palette is the river Ave (blue) and the bus-stop pole (yellow).

Used on a phone, outdoors, in a hurry: legibility and contrast beat decoration.

All tokens live at the top of `css/style.css` (`:root` for light, `:root[data-bs-theme="dark"]` for dark). The theme follows the phone setting (inline script in `index.html`). Bootstrap 5.3 reads the `--bs-*` hooks, so its components follow the tokens.

**Dark frame, clear content.** Header, status card and tab bar are deep teal (`--frame`, `--frame-raised`) with thin cyan lines (`--frame-line`). The content between them is pale and easy to read. The cyan `--glow` marks only the active tab and the followed bus. Dark mode keeps the same layout with deep teal cards.

**Map markers.** Buses are teal pills (`--bus`) with the line number; only the direction arrow turns. Overlapping buses become a circle with a count. Stops are square teal pins without a number, favourites are yellow. Official line colours stay on line signs and in the bus popup. Every map gets its tiles from `Geo.addTiles`; they stay light in both themes, softened by a CSS filter.

## Rules
- Never write a hex colour, radius or shadow outside the token block. If something needs a new value, add a token with a light **and** a dark value.
- Text contrast ≥ 4.5:1 (≥ 3:1 for text ≥ 1.5rem bold, icons and borders that carry meaning), in both themes.
- Numbers (minutes, times, line numbers, distances) use `font-variant-numeric: tabular-nums`, except on the favourite cards, where proportional figures read better.
- Arrival times on the Paragens tab use the text colour. A small green dot means live; only a late bus is red (`--late`).
- Touch targets ≥ 44px on touch screens.
- Keyboard focus is always visible: a 3px `--focus` outline with a 2px gap. Elements filled with `--ave` also get a `--surface` ring in the gap.
- Motion: `--dur-fast` for hover/press, `--dur` for panels. All motion is off with `prefers-reduced-motion`.
- Style by grouping existing selectors. Class names come from the JS templates, so don't rename them.

## Colour

| Token | Light | Dark | Use |
|---|---|---|---|
| `--ink` | `#15242c` | `#e4ebee` | Text |
| `--ink-soft` | `#465860` | `#9fb0b7` | Secondary text (≥ 4.5:1 on paper and surface) |
| `--paper` | `#dbe8ec` | `#08212a` | Page background |
| `--surface` | `#f7fbfc` | `#0f3440` | Cards, inputs, floating parts |
| `--rule` | `#b9ced5` | `#24535f` | Borders, separators |
| `--frame` / `--frame-raised` | `#06303d` / `#0b4a5e` | `#04222c` / `#0b4a5e` | Header and tab bar / status card and active tab |
| `--on-frame` / `--on-frame-soft` | `#ffffff` / `#b5d3dc` | same | Text on the frame |
| `--cyan` | `#3fd6e6` | same | Lines and focus on the frame, glow |
| `--bus` | `#0b5b75` | same | Bus pills and stop pins |
| `--hover` | ink 8% | white 8% | Neutral hover/press overlay |
| `--ave` | `#0b5b75` | `#6cc0db` | Primary: actions, links, selected |
| `--on-ave` | `#ffffff` | `#0f1a1f` | Text and icons on `--ave` |
| `--ave-tint` | `#d2e6ec` | `#17475a` | Soft primary background (hover, selected rows, tags) |
| `--track` | `#98a8af` | `#4f6d78` | Slider bar, part not covered yet (the covered part is `--ave`) |
| `--focus` | = `--ave` | = `--ave` | Focus outline |
| `--signal` | `#ffc20e` | `#ffc20e` | Bus-stop yellow: "arriving now", next trip, alerts |
| `--signal-ink` | `#3a2c00` | `#2a2000` | Text on `--signal` |
| `--signal-tint` | `#fff6d6` | `#33290a` | Soft yellow background ("add favorite" mode) |
| `--fav-ink` | `#b07a00` | `#ffc20e` | Star / pin icons (≥ 3:1) |
| `--heart` | `#c81e52` | `#ff7aa0` | Active favorite heart |
| `--warn-bg` / `--warn-ink` | `#fff3cd` / `#664d03` | `#332701` / `#ffda6a` | Warning notices |
| `--stop` | `#b3261e` | `#ff8a80` | Errors, destructive |
| `--stop-tint` | `#fbe9e7` | `#3b1d1b` | Error notice background |
| `--live` | `#17694a` | `#5fd3a0` | Real-time data |
| `--live-tint` | `#e2f2ea` | `#16352a` | Real-time background |
| `--late` / `--early` / `--on-time` | `#b02a37` / `#b35c00` / `#146c43` | `#f1828d` / `#ffb366` / `#75b798` | Bus delay in the map popup |

Line colours come from the API (inline `background-color`). Text on them is white with a faint shadow (`.line-sign`).

## Type
Font: **Atkinson Hyperlegible Next** (400 / 600 / 700), system fallback.

| Token | Size | Use |
|---|---|---|
| `--fs-xs` | 0.75rem | Uppercase section labels, tab labels, tiny tags, footnotes |
| `--fs-sm` | 0.875rem | Secondary text, chips, buttons in dense rows, metadata |
| `--fs-base` | 1rem | Body, inputs, list titles |
| `--fs-md` | 1.125rem | Card titles, popup headers, secondary countdowns |
| `--fs-lg` | 1.375rem | Page title (h1), sheet title, "now" badge, glyph icons |
| `--fs-xl` | 1.75rem | Large glyph icons |
| `--fs-display` | 2.25rem | The next-bus countdown. Only one per card. |

Weights: 400 body, 600 controls and emphasis, 700 titles, numbers and line signs.

## Space (base 4px)
`--sp-1` 0.25rem · `--sp-2` 0.5rem · `--sp-3` 0.75rem · `--sp-4` 1rem · `--sp-5` 1.5rem · `--sp-6` 2rem.
Card padding is `--sp-3`/`--sp-4`. Gaps inside a row are `--sp-2`. Gaps between sections are `--sp-4`.

## Radius
| Token | Value | Use |
|---|---|---|
| `--r-sign` | 4px | Line numbers, small tags, schedule times |
| `--r-ctl` | 8px | Inputs, buttons, notices, list rows |
| `--r-box` | 18px | Cards, maps, panels |
| `--r-float` | 16px | Parts floating over a map (search, toast, locate, popup) |
| `--r-sheet` | 20px | Bottom sheet |
| `--r-pill` | 999px | Chips, countdown pills |

Circles (icon buttons, markers) use `50%`.

## Elevation
| Token | Use |
|---|---|
| `--shadow-chip` | Chips over the map |
| `--float` | Floating parts: search, sheet, toast, banners, dropdown lists |
| `--shadow-marker` | Map markers |

Cards on the page don't get a shadow. They use a 1px `--rule` border.

## Components
- **Button** (`.btn` + Bootstrap variants). `--r-ctl`, weight 600. Primary is `--ave` / `--on-ave`. Secondary is surface with a rule border. Outline-danger is for destructive actions.
- **Icon button**: round, 40px (in cards), 44px (header), 48–52px (over the map, `--r-float`). Group: `.icon-btn`, `.sheet-icon-btn`, `.settings-gear`, `.stops-filter-btn`, `.stops-locate`.
- **Chip**: pill, weight 600, `--fs-sm`. Group: `.line-chip`, `.stops-chip`, `.map-view-btn`. When active it is filled with the line colour or `--ave`.
- **Line sign**: `.line-sign` (base), `.fav-sign` (small), `.fav-sign-xs` (tiny), `.line-badge`, `.bus-popup-line`. `--r-sign`, 700, tabular.
- **Card**: `.card`, `.fav-card`, `.nearby-panel`, `.line-schedule`. Surface, rule border, `--r-box`.
- **Callout card**: card with a 4px left bar. Yellow = alerts and daily trip (`.alerts-bar`, `.fav-commute`). Blue = info (`.install-banner`, `.follow-card`).
- **Section label**: one style. Uppercase, `--fs-xs`, 700, letter-spacing 0.05em, `--ink-soft`.
- **Countdown**: `.live-countdown.next` (display), `.live-countdown` (md), `.live-countdown.now` (signal fill).
- **Notice**: hint (`--ave-tint`/`--ave`), warning (`--warn-*`), error (`--stop-tint`/`--stop`).
- **Bottom sheet**: `.stop-sheet`, `--r-sheet`, `--float`. On ≥ 768px it floats at the left, 400px wide.
- **Empty state**: centred `--ink-soft` text with an optional action. Never a blank box.
